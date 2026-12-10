/**
 * check_dj30_long_dt_is.mjs — Strictly 2021-2024 In-Sample Digital Twin ablation on DJ30_14NY_LONG:
 * Compares:
 *   V1: LONG Mon-Thu [1.5, 2.5, 4.0] (1 open max)
 *   V2: LONG Mon-Fri [1.5, 2.5, 4.0] (1 open max)
 *   V3: LONG Mon-Thu Pure 2.2R Bracket (fast turnover, 1 open max)
 *   V4: LONG Mon-Fri [1.5, 2.5, 4.0] w/ maxConcurrentPerModel (singleTradePerModelPerSymbol: false, 18h cd)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { getEetDayOfWeek, getTradingDayKey } from '../../../lib/time.js';
import { getNyTime } from './strategies_dj30_v1.js';

const SCRATCH = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;

function mapBar(b) {
  const t = Number(b.t ?? b.time);
  return { t, time: t, open: Number(b.o ?? b.open), high: Number(b.h ?? b.high), low: Number(b.l ?? b.low), close: Number(b.c ?? b.close), volume: Number(b.v ?? b.volume ?? 1), closed: true, timestampSemantics: 'UTC_INSTANT' };
}
function load1mYear(year) {
  const fp = year <= 2021 ? path.join(SCRATCH, `dj30_1m_${year}.json`) : path.resolve(`tick-data/DJ30/dj30_1m_${year}.json`);
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  return (Array.isArray(raw) ? raw : raw.bars || []).map(mapBar).sort((a, b) => a.t - b.t);
}
function buildEetDailyBars(m15) {
  const eetDays = []; let cur = null;
  for (const b of m15) {
    const dk = getTradingDayKey(b.t); const dow = getEetDayOfWeek(b.t);
    if (dow === 0 || dow === 6) continue;
    if (!cur || cur.dayKey !== dk) { if (cur) eetDays.push({ ...cur, closeTime: b.t }); cur = { dayKey: dk, t: b.t, time: b.t, open: b.open, high: b.high, low: b.low, close: b.close, v: b.volume || 1 }; }
    else { if (b.high > cur.high) cur.high = b.high; if (b.low < cur.low) cur.low = b.low; cur.close = b.close; }
  }
  if (cur) eetDays.push({ ...cur, closeTime: cur.t + 86400 });
  return eetDays;
}
function calcEma(bars, span) {
  const k = 2 / (span + 1); let e = null;
  return bars.map((b) => { e = e == null ? b.close : (b.close * k + e * (1 - k)); return e; });
}
function calcD1Atr10(d1) {
  if (d1.length < 11) return 0;
  let sum = 0; const init = Math.min(10, d1.length);
  for (let i = 1; i < init; i++) sum += Math.max(d1[i].high - d1[i].low, Math.abs(d1[i].high - d1[i-1].close), Math.abs(d1[i].low - d1[i-1].close));
  let a = sum / (init - 1);
  for (let i = init; i < d1.length; i++) a = a * 0.9 + Math.max(d1[i].high - d1[i].low, Math.abs(d1[i].high - d1[i-1].close), Math.abs(d1[i].low - d1[i-1].close)) * 0.1;
  return a;
}
function advance(arr, cur, cc, tf, useCt = false) {
  let i = cur; while (i + 1 < arr.length && (useCt ? arr[i+1].closeTime : arr[i+1].t + tf) <= cc) i++; return i;
}

async function runVar(year, pre, variant, exactResting) {
  const { M15: m15, H1: h1, D1: d1 } = pre.masterFrames.DJ30;
  const spec = pre.paperSpecs.DJ30;
  let m15j = -1, h1j = -1, d1j = -1, lastH1T = -1;
  const firedDates = new Set();
  const rnd = (v) => Number(Number(v).toFixed(spec.digits));
  const pure = variant.pure;
  const allowFri = variant.fri;

  const res = await runDigitalTwinReplay({
    symbols: ['DJ30'], startDate: pre.startDate, endDate: pre.endDate, preloadedData: pre, initialBalance: 100000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: variant.singlePerModel, singleTradePerSymbol: false, maxConcurrentPerSymbol: 4,
      exactRestingFills: exactResting, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: !pure, retailTrapMaxTp1RR: pure ? 999 : 1.50, breakevenTriggerR: pure ? 999 : 1.50,
      intradayCloseMinutesEet: 0, enableHalfRiskCushion: false, enforceSymbolSessions: false, maxDailyLossPct: 100,
      vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
      enabledModels: { [variant.id]: true },
      experimentalScanUniverse: ({ now, masterFrames }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        m15j = advance(m15, m15j, cc, 900); h1j = advance(h1, h1j, cc, 3600); d1j = advance(d1, d1j, cc, 86400, true);
        if (h1j < 55 || d1j < 60) return { ok: true, primeSetups: [], totalScanned: 1, rankedPairs: [] };
        const hSlice = masterFrames.DJ30.H1.slice(0, h1j + 1);
        const hBar = hSlice[hSlice.length - 1];
        if (!hBar || hBar.t <= lastH1T) return { ok: true, primeSetups: [], totalScanned: 1, rankedPairs: [] };
        lastH1T = hBar.t;
        if (cc - (hBar.t + 3600) > 300) return { ok: true, primeSetups: [], totalScanned: 1, rankedPairs: [] };
        const ny = getNyTime(hBar.t);
        if (ny.totalMinutes !== 840) return { ok: true, primeSetups: [], totalScanned: 1, rankedPairs: [] };
        if (ny.dow < 1 || ny.dow > (allowFri ? 5 : 4)) return { ok: true, primeSetups: [], totalScanned: 1, rankedPairs: [] };
        if (firedDates.has(ny.dateKey)) return { ok: true, primeSetups: [], totalScanned: 1, rankedPairs: [] };
        const dSlice = masterFrames.DJ30.D1.slice(0, d1j + 1);
        const dE50 = calcEma(dSlice, 50).at(-1); const da = calcD1Atr10(dSlice);
        const hE20 = calcEma(hSlice, 20).at(-1); const hE50 = calcEma(hSlice, 50).at(-1);
        const c = hBar.close, c4 = hSlice[hSlice.length - 5].close;
        if (!(c > dE50 && hE20 > hE50 && (c - c4)/c4 > 0.0035)) return { ok: true, primeSetups: [], totalScanned: 1, rankedPairs: [] };
        const r = Math.max(16 * spec.spread, 0.75 * da);
        const entry = rnd(c), sl = rnd(entry - r);
        const tp1 = rnd(entry + 1.5*r), tp2 = rnd(entry + 2.5*r), tpFinal = rnd(entry + (pure ? variant.rr : 4.0)*r);
        firedDates.add(ny.dateKey);
        return {
          ok: true, totalScanned: 1, rankedPairs: [],
          primeSetups: [{
            symbol: 'DJ30', canonicalSymbol: 'DJ30', tradeableSymbol: 'DJ30', permitted: true, dir: 1, dirLabel: 'BUY',
            currentPrice: m15[m15j]?.close ?? c, opportunityScore: 90,
            scenario: { id: 'day', label: 'Day', badge: 'H1', horizonCode: 2, tf: 'H1' },
            entryModel: { id: variant.id, name: variant.id, badge: variant.id, type: 'dj30_v1' },
            stagedLevel: {
              entry, sl, tp: tpFinal, targetRR: pure ? variant.rr : 4.0, tf: 'H1', modelId: variant.id,
              entryOrderType: 'market', orderType: 'market', pendingExpiryMinutes: 5, closeAtEetMinutes: 0,
              allowWeekendHold: true, cooldownMinutes: 720, lossCooldownMinutes: 720,
              respectCustomTargets: true, skipPropTargetResolver: true, skipLegacyPreEntry: true,
              skipRevalidation: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
              pureBracket: pure, usePartialExits: !pure, expiresAt: null,
              targets: pure
                ? [{ id: 'tp1', price: tpFinal, fraction: 1.0, rr: variant.rr, kind: 'target' }]
                : [{ id: 'tp1', price: tp1, fraction: 0.4, rr: 1.5, kind: 'partial_tp1' }, { id: 'tp2', price: tp2, fraction: 0.3, rr: 2.5, kind: 'partial_tp2' }, { id: 'runner', price: tpFinal, fraction: 0.3, rr: 4.0, kind: 'target' }],
              evidence: { portfolioModel: true, pureBracket: pure, usePartialExits: !pure },
            },
          }],
        };
      },
    },
  });
  return (res.rawDocs || []).filter((d) => d.realizedR != null && d.closedAt).map((d) => ({ year, r: Number(d.realizedR), fa: d.filledAt, ca: d.closedAt }));
}

const VARS = [
  { id: 'V1_L_MTH_PART_1OPEN', fri: false, pure: false, singlePerModel: true },
  { id: 'V2_L_MFR_PART_1OPEN', fri: true,  pure: false, singlePerModel: true },
  { id: 'V3_L_MTH_BR22_1OPEN', fri: false, pure: true,  rr: 2.2, singlePerModel: true },
  { id: 'V4_L_MFR_BR22_1OPEN', fri: true,  pure: true,  rr: 2.2, singlePerModel: true },
  { id: 'V5_L_MTH_PART_MULTI', fri: false, pure: false, singlePerModel: false },
];

if (process.env.W_YR) {
  const year = Number(process.env.W_YR);
  const warm = load1mYear(year - 1), curr = load1mYear(year);
  const all1m = [...warm.filter((b) => b.t < curr[0].t), ...curr];
  const m15 = resampleBars(all1m, 900);
  const pre = {
    activeSymbols: ['DJ30'],
    masterFrames: { DJ30: { M5: resampleBars(curr, 300), M15: m15, M30: [], H1: resampleBars(all1m, 3600), H4: resampleBars(all1m, 14400), D1: buildEetDailyBars(m15) } },
    barMaps: { DJ30: new Map(curr.map((b) => [b.t, b])) },
    paperSpecs: { DJ30: { ...KNOWN_ASSET_SPECS.DJ30, symbol: 'DJ30', volume_min: 0.1, volume_max: 100.0, volume_step: 0.1 } },
    startDate: `${year}-01-02T00:00:00Z`, endDate: new Date((curr.at(-1).t - 60)*1000).toISOString(),
  };
  const out = {};
  for (const v of VARS) {
    out[v.id] = { F: await runVar(year, pre, v, false), T: await runVar(year, pre, v, true) };
  }
  process.send({ year, out });
} else {
  const rows = await Promise.all([2021, 2022, 2023, 2024].map((y) => new Promise((res, rej) => {
    const ch = fork(fileURLToPath(import.meta.url), [], { env: { ...process.env, W_YR: String(y) } });
    ch.on('message', res); ch.on('exit', (c) => c && rej(new Error(`exit ${c}`)));
  })));
  rows.sort((a, b) => a.year - b.year);
  console.log('\n=== DJ30_14NY LONG VARIANTS: 2021-2024 1m GOLDEN DT IN-SAMPLE ===');
  for (const v of VARS) {
    for (const [fn, fk] of [['exactF', 'F'], ['exactT', 'T']]) {
      const tr = rows.flatMap((r) => r.out[v.id][fk]).sort((a, b) => new Date(a.ca) - new Date(b.ca));
      let gw=0, gl=0, w=0, cum=0, pk=0, dd=0; const rs=[];
      for (const t of tr) { const x = t.r - 0.04; rs.push(x); cum += x; if (cum>pk) pk=cum; if (pk-cum>dd) dd=pk-cum; if (x>0.05){w++; gw+=x;} else gl+=-x; }
      const n=rs.length, m=cum/n, sd=Math.sqrt(rs.reduce((a,x)=>a+(x-m)**2,0)/(n-1)), ts=(m/sd)*Math.sqrt(n);
      const yrS = rows.map((r) => `${r.year%100}:${r.out[v.id][fk].reduce((a,t)=>a+t.r-0.04,0).toFixed(1)}`).join(' ');
      console.log(`  ${v.id} [${fn}] | N=${String(n).padStart(2)} WR=${(100*w/n).toFixed(1)}% Net04=${cum>=0?'+':''}${cum.toFixed(1)}R PF=${(gw/gl).toFixed(2)} t=${ts>=0?'+':''}${ts.toFixed(2)} DD=${dd.toFixed(1)}R Net08=${(cum-0.04*n).toFixed(1)}R | ${yrS}`);
    }
  }
}
