import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { CausalV3State } from './strategies_v3_2024.js';
import { getEetTime, getTradingDayKey, getTradingDateString } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40'];
const YEARS   = [2024, 2025, 2026];
const NATIVE_CASH = { NAS100: [900, 1290], SP500: [900, 1290], DJ30: [900, 1290], GER40: [540, 1080] };
const OUT_PATH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/top2_2024_2026_verify.json';

function rnd(v, d) { return Number(Number(v).toFixed(d)); }
function buildGeom({ dir, entry, rawSl, atrRef, spread, targetRR, digits, minMult = 1.35, maxMult = 2.8 }) {
  const minRisk = Math.max(atrRef * minMult, spread * 7.0);
  const maxRisk = Math.max(minRisk * 1.15, atrRef * maxMult);
  let rawDist = dir === 1 ? (entry - rawSl) : (rawSl - entry);
  if (!(rawDist > 0)) rawDist = minRisk;
  const dist = Math.min(maxRisk, Math.max(minRisk, rawDist));
  if (spread / dist > 0.16) return null;
  return { entry: rnd(entry, digits), sl: rnd(entry - dir * dist, digits), tp: rnd(entry + dir * dist * targetRR, digits), dist, targetRR };
}

function makeSetup({ symbol, dir, modelId, tf, currentPrice, geom, orderType = 'limit', expiryMin = 60, cooldown = 60, now }) {
  return {
    symbol, tradeableSymbol: symbol, permitted: true, dir, dirLabel: dir === 1 ? 'BUY' : 'SELL', currentPrice,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId.slice(0, 4).toUpperCase() },
    stagedLevel: {
      entry: geom.entry, sl: geom.sl, tp: geom.tp, targetRR: geom.targetRR, tf,
      modelId, orderType, pendingExpiryMinutes: expiryMin, closeAtEetMinutes: 1365,
      cooldownMinutes: cooldown, lossCooldownMinutes: cooldown,
      pureBracket: true, skipPropTargetResolver: true, skipLegacyPreEntry: true, skipRevalidation: true,
      skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      expiresAt: orderType === 'market' ? null : new Date(now + expiryMin * 60_000),
    },
  };
}

class Top2State extends CausalV3State {
  constructor(sym, digits, spread) {
    super(sym, digits, spread);
    this.orLdn = { high: -Infinity, low: Infinity, count: 0 };
    this.orNy  = { high: -Infinity, low: Infinity, count: 0 };
    this.extDay = null;
  }
  advanceExt(master, indices, closeCutoff) {
    const prevM5 = this.m5Ptr;
    this.advance(master, indices, closeCutoff);
    const m5Bars = master.M5 || [];
    for (let k = Math.max(0, prevM5 + 1); k <= this.m5Ptr; k++) {
      const b = m5Bars[k];
      const dk = getTradingDayKey(b.t);
      if (dk !== this.extDay) {
        this.extDay = dk;
        this.orLdn = { high: -Infinity, low: Infinity, count: 0 };
        this.orNy  = { high: -Infinity, low: Infinity, count: 0 };
      }
      const om = getEetTime(b.t).totalMinutes;
      if (om >= 600 && om < 630) { this.orLdn.high = Math.max(this.orLdn.high, b.high); this.orLdn.low = Math.min(this.orLdn.low, b.low); this.orLdn.count++; }
      if (om >= 990 && om < 1020) { this.orNy.high = Math.max(this.orNy.high, b.high); this.orNy.low = Math.min(this.orNy.low, b.low); this.orNy.count++; }
    }
  }
}

function evalTop2({ sym, master, indices, state, closeCutoff, now, orbRequireM15Ema }) {
  if (!indices || indices.m5Idx < 40 || indices.m15Idx < 25 || indices.h1Idx < 25) return [];
  const m5Bars = master.M5, m15Bars = master.M15;
  const i = indices.m5Idx, j = indices.m15Idx;
  const b = m5Bars[i], prev = m5Bars[i - 1], prev2 = m5Bars[i - 2];
  const m15b = m15Bars[j], m15p = m15Bars[j - 1], m15p2 = m15Bars[j - 2];
  const m5Atr = state.m5Atr14 || 0, m15Atr = state.m15AdxState.atr || 0;
  if (!(m5Atr > 0) || !(m15Atr > 0)) return [];
  const cMin = getEetTime(closeCutoff).totalMinutes;
  const [w0, w1] = NATIVE_CASH[sym];
  const { digits, spread } = state;
  const setups = [];

  if (state.newM15 && cMin >= w0 && cMin <= w1 && state.m15AdxState.adx >= 20) {
    const midR = m15p.high - m15p.low, midB = Math.abs(m15p.close - m15p.open);
    if (midR >= 1.0 * m15Atr && midB >= 0.50 * midR) {
      const bullGap = m15b.low - m15p2.high;
      if (bullGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close > m15p.open && state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50) {
        const geom = buildGeom({ dir: 1, entry: m15b.low - 0.20 * bullGap, rawSl: Math.min(m15p2.low, m15p.low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_fvg_trend_pullback', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 90, cooldown: 60, now }));
      }
      const bearGap = m15p2.low - m15b.high;
      if (bearGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close < m15p.open && state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50) {
        const geom = buildGeom({ dir: -1, entry: m15b.high + 0.20 * bearGap, rawSl: Math.max(m15p2.high, m15p.high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_fvg_trend_pullback', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 90, cooldown: 60, now }));
      }
    }
  }

  const win = (sym === 'GER40')
    ? (cMin > 630 && cMin <= 780 && state.orLdn.count >= 4 ? state.orLdn : null)
    : (cMin > 1020 && cMin <= 1170 && state.orNy.count >= 4 ? state.orNy : null);
  if (win) {
    const midR = prev.high - prev.low, midB = Math.abs(prev.close - prev.open);
    if (midR >= 0.8 * m5Atr && midB >= 0.5 * midR) {
      const bullGap = b.low - prev2.high;
      const m15OkBuy = !orbRequireM15Ema || b.close > state.m15Ema20;
      if (m15OkBuy && bullGap >= Math.max(0.25 * m5Atr, spread * 1.5) && prev.close > prev.open && b.low >= win.high - 0.5 * m5Atr && b.close > win.high) {
        const geom = buildGeom({ dir: 1, entry: b.low - 0.2 * bullGap, rawSl: Math.min(prev2.low, prev.low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'orb_fvg_pullback', tf: 'M5', currentPrice: b.close, geom, orderType: 'limit', expiryMin: 45, cooldown: 60, now }));
      }
      const bearGap = prev2.low - b.high;
      const m15OkSell = !orbRequireM15Ema || b.close < state.m15Ema20;
      if (m15OkSell && bearGap >= Math.max(0.25 * m5Atr, spread * 1.5) && prev.close < prev.open && b.high <= win.low + 0.5 * m5Atr && b.close < win.low) {
        const geom = buildGeom({ dir: -1, entry: b.high + 0.2 * bearGap, rawSl: Math.max(prev2.high, prev.high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'orb_fvg_pullback', tf: 'M5', currentPrice: b.close, geom, orderType: 'limit', expiryMin: 45, cooldown: 60, now }));
      }
    }
  }
  return setups;
}

function summarize(trades, comm = 0.04) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, peak = 0, dd = 0;
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - comm;
    cum += r; if (cum > peak) peak = cum; if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += Math.abs(r); } else { if (r >= 0) gw += r; else gl += Math.abs(r); }
  }
  const n = sorted.length, netR = +(gw - gl).toFixed(2), pf = gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0);
  const wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, wr, netR, pf, maxDdR: +dd.toFixed(2) };
}

async function runOne(sym, year, pre, exact, maxConc) {
  const state = new Top2State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
  const m15 = pre.masterFrames[sym].M15;
  const startDate = `${year}-01-15T00:00:00Z`;
  const endDate   = new Date((m15[m15.length - 1].t - 60) * 1000).toISOString();
  const res = await runDigitalTwinReplay({
    symbols: [sym], startDate, endDate, preloadedData: pre,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: maxConc,
      exactRestingFills: exact, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: false, enforceSymbolSessions: false, maxDailyLossPct: 100,
      vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
      enabledModels: { m15_fvg_trend_pullback: true, orb_fvg_pullback: true },
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const setups = [];
        for (const s of activeSymbols) {
          const idx = getCausalIndices(s, cc);
          state.advanceExt(masterFrames[s], idx, cc);
          setups.push(...evalTop2({ sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now, orbRequireM15Ema: false }));
        }
        return { ok: true, primeSetups: setups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({
    year, symbol: d.symbol, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0), closedAt: d.closedAt,
  }));
}

async function runWorker() {
  const sym = process.env.T2_SYM, year = Number(process.env.T2_YEAR);
  const pre = preloadSymbolData([sym], year);
  const ex = await runOne(sym, year, pre, true, 6);
  const noEx = await runOne(sym, year, pre, false, 6);
  process.send({ sym, year, ex, noEx });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const jobs = [];
  for (const year of YEARS) for (const sym of SYMBOLS) jobs.push({ year, sym });
  const results = { 2024: {}, 2025: {}, 2026: {} };
  let idx = 0;
  console.log('=== STEP3 TOP2 (m15_fvg_trend_pullback + orb_fvg_pullback) 2024 IS vs 2025-2026 BLIND OOS ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= jobs.length) return resolve();
      const { year, sym } = jobs[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, T2_W: '1', T2_SYM: sym, T2_YEAR: String(year) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${year} ${sym}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${year} ${sym} ${code}`));
        results[year][sym] = msg;
        const a = summarize(msg.ex), b = summarize(msg.noEx);
        console.log(`[${year} ${sym.padEnd(6)}] Exact: N=${a.n} ${a.wr}% ${a.netR>=0?'+':''}${a.netR}R pf${a.pf} | NoExact: N=${b.n} ${b.wr}% ${b.netR>=0?'+':''}${b.netR}R pf${b.pf}`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);

  for (const [lbl, k] of [['EXACT RESTING = TRUE', 'ex'], ['EXACT RESTING = FALSE (Slippage Stress)', 'noEx']]) {
    console.log(`\n=== ${lbl} ===`);
    for (const [yLbl, yrs] of [['2024 IS', [2024]], ['2025 OOS', [2025]], ['2026 OOS', [2026]], ['2025-2026 OOS', [2025, 2026]], ['2024-2026 ALL', [2024, 2025, 2026]]]) {
      const tr = yrs.flatMap(y => SYMBOLS.flatMap(s => results[y][s][k]));
      const st = summarize(tr);
      const m1 = summarize(tr.filter(t => t.modelId === 'm15_fvg_trend_pullback'));
      const m2 = summarize(tr.filter(t => t.modelId === 'orb_fvg_pullback'));
      console.log(`${yLbl.padEnd(14)}: N=${st.n} WR=${st.wr}% NET=${st.netR>=0?'+':''}${st.netR}R PF=${st.pf} DD=${st.maxDdR}R | M15_FVG=${m1.netR>=0?'+':''}${m1.netR}R(${m1.wr}%,pf${m1.pf}) | ORB_FVG=${m2.netR>=0?'+':''}${m2.netR}R(${m2.wr}%,pf${m2.pf})`);
    }
  }
  fs.writeFileSync(OUT_PATH, JSON.stringify({ results }, null, 2));
}
if (process.env.T2_W === '1') runWorker();
else runCoord();
