import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { CausalV3State, evaluateStrategiesV3 } from './strategies_v3_2024.js';
import { getEetTime, getTradingDayKey } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40', 'BTCUSD'];
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';
const NATIVE_CASH = { NAS100: [900, 1290], SP500: [900, 1290], DJ30: [900, 1290], GER40: [540, 1080], BTCUSD: [360, 1320] };

const STRATS_6 = [
  'm15_fvg_trend_pullback',
  'orb_fvg_pullback',
  'rsi3_trend_flush_reclaim',
  'm15_donchian_pullback_adx',
  'm15_squeeze_breakout_cash',
  'm15_donchian_retest_limit',
];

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

class PortfolioState extends CausalV3State {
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

function evalExtra({ sym, master, indices, state, closeCutoff, now, orbRequireM15Ema }) {
  if (!indices || indices.m5Idx < 40 || indices.m15Idx < 25 || indices.h1Idx < 25) return [];
  const m5Bars = master.M5, m15Bars = master.M15;
  const i = indices.m5Idx, j = indices.m15Idx;
  const b = m5Bars[i], prev = m5Bars[i - 1], prev2 = m5Bars[i - 2];
  const m15b = m15Bars[j], m15p = m15Bars[j - 1], m15p2 = m15Bars[j - 2];
  const m5Atr = state.m5Atr14 || 0, m15Atr = state.m15AdxState.atr || 0;
  if (!(m5Atr > 0) || !(m15Atr > 0) || !(state.twap > 0)) return [];
  const cMin = getEetTime(closeCutoff).totalMinutes;
  const [w0, w1] = NATIVE_CASH[sym];
  const { digits, spread } = state;
  const setups = [];

  // 1. M15 FVG Trend Pullback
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

  // 2. ORB FVG Pullback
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

  // 3. M15 Donchian Retest Limit
  if (state.newM15 && cMin >= w0 && cMin <= w1 && state.m15DonchianHigh20 != null && state.m15AdxState.adx >= 20) {
    const r = m15b.high - m15b.low, body = Math.abs(m15b.close - m15b.open);
    if (r >= 0.9 * m15Atr && r <= 2.8 * m15Atr && body >= 0.50 * r) {
      if (m15b.close > state.m15DonchianHigh20 && m15p.close <= state.m15DonchianHigh20 && m15b.close > state.h1Ema20 && state.h1Ema20 > state.h1Ema50) {
        const entryPx = Math.min(m15b.close - 0.20 * m15Atr, state.m15DonchianHigh20 + 0.10 * m15Atr);
        const geom = buildGeom({ dir: 1, entry: entryPx, rawSl: Math.min(m15b.low, m15p.low, state.m15Ema20) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom && entryPx < m15b.close) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_donchian_retest_limit', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 60, cooldown: 75, now }));
      } else if (m15b.close < state.m15DonchianLow20 && m15p.close >= state.m15DonchianLow20 && m15b.close < state.h1Ema20 && state.h1Ema20 < state.h1Ema50) {
        const entryPx = Math.max(m15b.close + 0.20 * m15Atr, state.m15DonchianLow20 - 0.10 * m15Atr);
        const geom = buildGeom({ dir: -1, entry: entryPx, rawSl: Math.max(m15b.high, m15p.high, state.m15Ema20) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom && entryPx > m15b.close) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_donchian_retest_limit', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 60, cooldown: 75, now }));
      }
    }
  }
  return setups;
}

function summarize(trades, daysDiv = 252) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw=0, gl=0, w=0, l=0, cum=0, peak=0, dd=0;
  const monthly = {};
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - 0.04;
    cum += r; if (cum > peak) peak = cum; if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += Math.abs(r); } else { if (r >= 0) gw += r; else gl += Math.abs(r); }
    const m = String(t.closedAt).slice(0, 7);
    monthly[m] = +((monthly[m] || 0) + r).toFixed(2);
  }
  const n = sorted.length, netR = +(gw - gl).toFixed(2), pf = gl > 0 ? +(gw / gl).toFixed(2) : 99, wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, wr, netR, pf, maxDdR: +dd.toFixed(2), perDay: +(n / daysDiv).toFixed(2), monthly };
}

async function runWorker() {
  const sym = process.env.S3_SYM;
  const maxConc = Number(process.env.S3_CONC || 6);
  const orbEma = process.env.S3_ORB_EMA === '1';
  const pre = preloadSymbolData([sym], 2024);
  const state = new PortfolioState(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
  const v3Keep = ['rsi3_trend_flush_reclaim', 'm15_donchian_pullback_adx', 'm15_squeeze_breakout_cash'];
  const enabledModels = Object.fromEntries(STRATS_6.map(id => [id, true]));

  const r = await runDigitalTwinReplay({
    symbols: [sym], startDate: START_DATE, endDate: END_DATE, preloadedData: pre,
    configOverrides: {
      quietReplay: true, scanStepSec: 300, singleTradePerModelPerSymbol: true, maxConcurrentPerSymbol: maxConc,
      singleTradePerSymbol: true, exactRestingFills: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: false, enforceSymbolSessions: false, maxDailyLossPct: 100, vetoExcessiveFriction: true,
      maxSpreadToRisk: 0.25, enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const setups = [];
        for (const s of activeSymbols) {
          const idx = getCausalIndices(s, cc);
          state.advanceExt(masterFrames[s], idx, cc);
          setups.push(...evaluateStrategiesV3({ sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, enabledStrategyIds: v3Keep }));
          setups.push(...evalExtra({ sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now, orbRequireM15Ema: orbEma }));
        }
        return { ok: true, primeSetups: setups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  const closed = (r.rawDocs || []).filter(d => d.realizedR != null)
    .map(d => ({ symbol: d.symbol, modelId: d.modelId, dir: d.dir, realizedR: d.realizedR, closedAt: d.closedAt }));
  process.send({ sym, closed });
}

async function runVariant(label, maxConc, orbEma) {
  const scriptPath = fileURLToPath(import.meta.url);
  const bySym = {};
  let idx = 0;
  console.log(`\n=== ${label} (maxConcurrentPerSymbol=${maxConc}, orbM15Ema=${orbEma}) ===`);
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= SYMBOLS.length) return resolve();
      const sym = SYMBOLS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, S3_W: '1', S3_SYM: sym, S3_CONC: String(maxConc), S3_ORB_EMA: orbEma ? '1' : '0' }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${sym} ${code}`));
        bySym[sym] = msg.closed;
        const st = summarize(msg.closed, sym === 'BTCUSD' ? 351 : 252);
        console.log(`  [${sym.padEnd(6)}] N=${st.n} (${st.perDay}/d) | WR=${st.wr}% | NET=${st.netR>=0?'+':''}${st.netR}R | PF=${st.pf} | MaxDD=${st.maxDdR}R`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  const all5 = SYMBOLS.flatMap(s => bySym[s]), ind4 = ['NAS100','SP500','DJ30','GER40'].flatMap(s => bySym[s]);
  const s5 = summarize(all5, 252*5), s4 = summarize(ind4, 252*4);
  console.log(`  ALL5 : N=${s5.n} (${s5.perDay}/a/d, ${(s5.n/252).toFixed(1)}/d) WR=${s5.wr}% NET=${s5.netR>=0?'+':''}${s5.netR}R PF=${s5.pf} MaxDD=${s5.maxDdR}R`);
  console.log(`  IND4 : N=${s4.n} (${s4.perDay}/a/d, ${(s4.n/252).toFixed(1)}/d) WR=${s4.wr}% NET=${s4.netR>=0?'+':''}${s4.netR}R PF=${s4.pf} MaxDD=${s4.maxDdR}R`);
  for (const id of STRATS_6) {
    const m5 = summarize(all5.filter(t => t.modelId === id), 252*5);
    const m4 = summarize(ind4.filter(t => t.modelId === id), 252*4);
    console.log(`    ${id.padEnd(26)} | ALL5: N=${m5.n} WR=${m5.wr}% NET=${m5.netR>=0?'+':''}${m5.netR}R PF=${m5.pf} | IND4: N=${m4.n} WR=${m4.wr}% NET=${m4.netR>=0?'+':''}${m4.netR}R PF=${m4.pf}`);
  }
  return bySym;
}

if (process.env.S3_W === '1') runWorker();
else {
  const resA = await runVariant('VARIANT A (Unrestricted 6-Model Concurrent)', 6, false);
  const resB = await runVariant('VARIANT B (Orb+M15Ema + Max 2 Concurrent/Sym)', 2, true);
  fs.writeFileSync('C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/step3_portfolio_2024.json', JSON.stringify({ resA, resB }, null, 2));
}
