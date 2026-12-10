import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { NAS100_V2_IDS, Nas100V2State, evaluateNas100V2 } from './strategies_nas100_v2.js';
import { liquidityMap } from '../../../lib/bias/liquidity.js';
import { detectSetup } from '../../../lib/bias/playbook.js';
import { avgRange } from '../../../lib/patterns/core.js';
import { getEetDayOfWeek, getEetTime, getTradingDayKey } from '../../../lib/time.js';

const YEARS = [2022, 2023, 2024];

function rnd(v, d = 2) { return Number(Number(v).toFixed(d)); }
function bodyPct(b) { const r = b.high - b.low; return r > 0 ? Math.abs(b.close - b.open) / r : 0; }
function calcEmaSeries(bars, span) {
  const k = 2 / (span + 1); let e = null; const out = [];
  for (const b of bars) { e = e == null ? b.close : (b.close * k + e * (1 - k)); out.push(e); }
  return out;
}

class ProbeState {
  constructor(digits = 2, spread = 1.8) {
    this.base = new Nas100V2State('NAS100', digits, spread);
    this.lastD1 = -1; this.lastM15 = -1; this.ibsPrev = NaN; this.curDay = null; this.fired = new Set(); this.seen = new Set();
  }
}

const PROBE_IDS = ['vwap_pb_wide_sl', 'ibs25_open', 'lon_1130_1330_pb'];

function evalProbes({ sym, master, indices, state, closeCutoff, now }) {
  const baseSetups = evaluateNas100V2({ sym, master, indices, state: state.base, closeCutoff, now, enabledIds: ['nas_vwap_pb_long'], usePartials: true });
  const dow = getEetDayOfWeek(closeCutoff);
  if (dow === 0 || dow === 6) return [];
  const eet = getEetTime(closeCutoff), cm = eet.totalMinutes, dk = getTradingDayKey(closeCutoff);
  if (state.curDay !== dk) { state.curDay = dk; state.fired.clear(); }

  const dc = state.base.d1Ctx;
  const out = [];
  const { digits, spread } = state.base;

  // 1) Wide-SL VWAP PB: take the exact signal from nas_vwap_pb_long, just enforce minRisk >= 0.18 * D1_ATR10!
  for (const s of baseSetups) {
    if (s.entryModel.id === 'nas_vwap_pb_long' && dc) {
      const entry = s.stagedLevel.entry;
      const rawDist = Math.abs(entry - s.stagedLevel.sl);
      const dist = Math.min(dc.dAtr10 * 0.45, Math.max(dc.dAtr10 * 0.18, rawDist));
      const sl = rnd(entry - dist, digits);
      out.push({
        ...s,
        entryModel: { id: 'vwap_pb_wide_sl', name: 'vwap_pb_wide_sl', badge: 'VWAPW' },
        stagedLevel: {
          ...s.stagedLevel, modelId: 'vwap_pb_wide_sl', sl,
          tp: rnd(entry + dist * 4.0, digits),
          targets: [
            { id: 'tp1', price: rnd(entry + dist * 1.5, digits), fraction: 0.40, rr: 1.5, kind: 'partial_tp1' },
            { id: 'tp2', price: rnd(entry + dist * 2.5, digits), fraction: 0.30, rr: 2.5, kind: 'partial_tp2' },
            { id: 'runner', price: rnd(entry + dist * 4.0, digits), fraction: 0.30, rr: 4.0, kind: 'target' },
          ],
        },
      });
    }
  }

  if (indices.m15Idx === state.lastM15 || !dc) return out;
  state.lastM15 = indices.m15Idx;
  const lastD = master.D1[indices.d1Idx];
  const prevIbs = (lastD.high - lastD.low) > 0 ? (lastD.close - lastD.low) / (lastD.high - lastD.low) : 0.5;
  const bar = master.M15[indices.m15Idx];

  // 2) IBS < 0.25 at Open (when RSI2 >= 20 so strictly non-overlapping with nas_rsi2_open!)
  if (cm === 1005 && !state.fired.has('ibs') && dc.pdc > dc.e50 && prevIbs < 0.25 && dc.rsi2 >= 20) {
    const dist = Math.min(dc.dAtr10 * 0.50, Math.max(dc.dAtr10 * 0.18, 0.35 * dc.dAtr10));
    const e = rnd(bar.close, digits);
    state.fired.add('ibs');
    out.push({
      symbol: sym, tradeableSymbol: sym, permitted: true, dir: 1, dirLabel: 'BUY', currentPrice: bar.close,
      opportunityScore: 85, scenario: { id: 'day', label: 'Day', horizonCode: 2 },
      entryModel: { id: 'ibs25_open', name: 'ibs25_open', badge: 'IBS' },
      stagedLevel: {
        entry: e, sl: rnd(e - dist, digits), tp: rnd(e + dist * 4.0, digits), targetRR: 4.0, tf: 'M15', modelId: 'ibs25_open',
        orderType: 'market', pendingExpiryMinutes: 5, closeAtEetMinutes: 1365, cooldownMinutes: 30, lossCooldownMinutes: 30,
        skipPropTargetResolver: true, skipLegacyPreEntry: true, skipRevalidation: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
        pureBracket: false, usePartialExits: true, expiresAt: null,
        targets: [
          { id: 'tp1', price: rnd(e + dist * 1.5, digits), fraction: 0.40, rr: 1.5, kind: 'partial_tp1' },
          { id: 'tp2', price: rnd(e + dist * 2.5, digits), fraction: 0.30, rr: 2.5, kind: 'partial_tp2' },
          { id: 'runner', price: rnd(e + dist * 4.0, digits), fraction: 0.30, rr: 4.0, kind: 'target' },
        ],
      },
    });
  }

  // 3) London Playbook Sweep+MSS 11:30..13:30 EET (cm 690..810)
  if (cm >= 690 && cm < 810 && !state.fired.has('lonpb')) {
    const m15 = master.M15.slice(Math.max(0, indices.m15Idx - 159), indices.m15Idx + 1);
    const avg = avgRange(m15);
    if (avg > 0) {
      const liq = liquidityMap(m15, avg);
      const pb = detectSetup(liq.sweeps, m15);
      if (pb && pb.mssAgeMin === 0) {
        const sw = liq.sweeps.find(s => s.name === pb.pool && -s.side === pb.dir);
        const rec = m15.slice(-Math.min(12, pb.sweptAgo + 2));
        const ext = pb.dir === 1 ? Math.min(m15[sw?.sweptAt]?.low ?? bar.low, ...rec.map(b => b.low)) : Math.max(m15[sw?.sweptAt]?.high ?? bar.high, ...rec.map(b => b.high));
        const rawSl = ext - pb.dir * 0.25 * avg;
        const dist = Math.min(avg * 3.8, Math.max(avg * 1.15, spread * 7.5, Math.abs(bar.close - rawSl)));
        const key = `${pb.pool}:${bar.time}`;
        if (!state.seen.has(key) && spread / dist <= 0.16) {
          state.seen.add(key); state.fired.add('lonpb');
          const e = rnd(bar.close, digits);
          out.push({
            symbol: sym, tradeableSymbol: sym, permitted: true, dir: pb.dir, dirLabel: pb.dir === 1 ? 'BUY' : 'SELL', currentPrice: bar.close,
            opportunityScore: 85, scenario: { id: 'day', label: 'Day', horizonCode: 2 },
            entryModel: { id: 'lon_1130_1330_pb', name: 'lon_1130_1330_pb', badge: 'LPB' },
            stagedLevel: {
              entry: e, sl: rnd(e - pb.dir * dist, digits), tp: rnd(e + pb.dir * dist * 4.0, digits), targetRR: 4.0, tf: 'M15', modelId: 'lon_1130_1330_pb',
              orderType: 'market', pendingExpiryMinutes: 5, closeAtEetMinutes: 1365, cooldownMinutes: 30, lossCooldownMinutes: 30,
              skipPropTargetResolver: true, skipLegacyPreEntry: true, skipRevalidation: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
              pureBracket: false, usePartialExits: true, expiresAt: null,
              targets: [
                { id: 'tp1', price: rnd(e + pb.dir * dist * 1.5, digits), fraction: 0.40, rr: 1.5, kind: 'partial_tp1' },
                { id: 'tp2', price: rnd(e + pb.dir * dist * 2.5, digits), fraction: 0.30, rr: 2.5, kind: 'partial_tp2' },
                { id: 'runner', price: rnd(e + pb.dir * dist * 4.0, digits), fraction: 0.30, rr: 4.0, kind: 'target' },
              ],
            },
          });
        }
      }
    }
  }
  return out;
}

async function runYear(year, pre, exactResting) {
  const st = new ProbeState(pre.paperSpecs.NAS100.digits, pre.paperSpecs.NAS100.spread);
  const m15 = pre.masterFrames.NAS100.M15;
  const res = await runDigitalTwinReplay({
    symbols: ['NAS100'], startDate: `${year}-01-10T00:00:00Z`, endDate: new Date((m15[m15.length - 1].t - 60) * 1000).toISOString(),
    preloadedData: pre, initialBalance: 250000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: 10,
      exactRestingFills: exactResting, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: true, retailTrapMaxTp1RR: 1.50, breakevenTriggerR: 1.50, intradayCloseMinutesEet: 0,
      enableHalfRiskCushion: false, enforceSymbolSessions: false, maxDailyLossPct: 100, vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
      enabledModels: Object.fromEntries(PROBE_IDS.map(id => [id, true])),
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        return { ok: true, primeSetups: evalProbes({ sym: 'NAS100', master: masterFrames.NAS100, indices: getCausalIndices('NAS100', cc), state: st, closeCutoff: cc, now }), totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({ year, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0), closedAt: d.closedAt, filledAt: d.filledAt }));
}

async function runWorker() {
  const y = Number(process.env.NV3_Y);
  const pre = preloadSymbolData(['NAS100'], y);
  const exactT = await runYear(y, pre, true);
  const exactF = await runYear(y, pre, false);
  process.send({ y, exactT, exactF });
}

function summarize(tr) {
  const s = [...tr].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0;
  for (const t of s) {
    const r = Number(t.realizedR || 0) - 0.04; cum += r; if (cum > pk) pk = cum; if (pk - cum > dd) dd = pk - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += -r; } else { if (r >= 0) gw += r; else gl += -r; }
  }
  return { n: s.length, wr: w + l ? +(w * 100 / (w + l)).toFixed(1) : 0, net: +(gw - gl).toFixed(2), pf: gl ? +(gw / gl).toFixed(2) : 99, dd: +dd.toFixed(2) };
}

async function runCoord() {
  const sp = fileURLToPath(import.meta.url);
  const res = {};
  for (const y of YEARS) {
    let msg = null;
    await new Promise((resolve, reject) => {
      const c = fork(sp, [], { env: { ...process.env, NV3_W: '1', NV3_Y: String(y) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.on('exit', code => code === 0 && msg ? resolve() : reject(new Error(code)));
    });
    res[y] = msg;
  }
  for (const mode of ['exactT', 'exactF']) {
    console.log(`\n=== PROBE ${mode.toUpperCase()} (2022-2024) ===`);
    for (const id of PROBE_IDS) {
      const all = YEARS.flatMap(y => res[y][mode].filter(t => t.modelId === id));
      const s = summarize(all);
      const ys = YEARS.map(y => { const sy = summarize(res[y][mode].filter(t => t.modelId === id)); return `${y}:${sy.net}R(${sy.wr}%,N=${sy.n})`; }).join(' | ');
      console.log(`  ${id.padEnd(20)}: TOT=${s.net}R PF=${s.pf} WR=${s.wr}% N=${s.n} DD=${s.dd}R | ${ys}`);
    }
  }
}

if (process.env.NV3_W === '1') runWorker(); else runCoord();
