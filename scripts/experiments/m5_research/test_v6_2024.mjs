import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { CausalV3State } from './strategies_v3_2024.js';
import { getEetTime, getTradingDayKey } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40', 'BTCUSD', 'XAUUSD'];
const V6_IDS = [
  'm15_adx_pullback_limit',
  'm15_sweep_fvg_reclaim',
  'rsi3_flush_limit',
  'orb_fvg_pullback',
];
const NATIVE_CASH = { NAS100: [900, 1290], SP500: [900, 1290], DJ30: [900, 1290], GER40: [540, 1080], XAUUSD: [510, 1260], BTCUSD: [360, 1320] };
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';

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

class ExtendedCausalState extends CausalV3State {
  constructor(sym, digits, spread) {
    super(sym, digits, spread);
    this.recentHighSweepBarIdx = -999; this.recentHighSweepLvl = 0; this.recentHighSweepExtreme = 0;
    this.recentLowSweepBarIdx = -999;  this.recentLowSweepLvl = 0;  this.recentLowSweepExtreme = 0;
    this.orLdn = { high: -Infinity, low: Infinity, count: 0 };
    this.orNy  = { high: -Infinity, low: Infinity, count: 0 };
    this.extDay = null;
  }
  advanceExt(master, indices, closeCutoff) {
    const prevM15 = this.m15Ptr;
    const prevM5 = this.m5Ptr;
    this.advance(master, indices, closeCutoff);
    // Update M15 sweep memory & M5 OR bounds causally
    const m15Bars = master.M15 || [];
    for (let j = Math.max(2, prevM15 + 1); j <= this.m15Ptr; j++) {
      const b = m15Bars[j], prev = m15Bars[j - 1];
      const atr = this.m15AdxState.atr || 0;
      if (!(atr > 0)) continue;
      const cMin = getEetTime(b.t + 900).totalMinutes;
      const highs = [], lows = [];
      if (this.prevDayHigh != null) highs.push(this.prevDayHigh);
      if (this.prevDayLow != null) lows.push(this.prevDayLow);
      if (cMin >= 485 && this.asiaHigh != null) highs.push(this.asiaHigh);
      if (cMin >= 485 && this.asiaLow != null) lows.push(this.asiaLow);
      for (const s of this.m15SwingHighs) if (j - s.idx >= 3 && j - s.idx <= 64) highs.push(s.price);
      for (const s of this.m15SwingLows) if (j - s.idx >= 3 && j - s.idx <= 64) lows.push(s.price);
      for (const lvl of highs) {
        const wk = Math.max(b.high, prev.high);
        if (wk > lvl + 0.15 * atr && wk < lvl + 2.0 * atr && b.close < lvl) {
          this.recentHighSweepBarIdx = j; this.recentHighSweepLvl = lvl; this.recentHighSweepExtreme = wk; break;
        }
      }
      for (const lvl of lows) {
        const wk = Math.min(b.low, prev.low);
        if (wk < lvl - 0.15 * atr && wk > lvl - 2.0 * atr && b.close > lvl) {
          this.recentLowSweepBarIdx = j; this.recentLowSweepLvl = lvl; this.recentLowSweepExtreme = wk; break;
        }
      }
    }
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

function evalV6({ sym, master, indices, state, closeCutoff, now, id }) {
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
  const m15Slope = state.m15Ema20Hist.length >= 5 ? (state.m15Ema20 - state.m15Ema20Hist[state.m15Ema20Hist.length - 5]) / m15Atr : 0;

  // 1. M15 ADX PULLBACK LIMIT (with fixed confirmFill!)
  if (id === 'm15_adx_pullback_limit' && state.newM15 && cMin >= w0 && cMin <= w1 && state.m15AdxState.adx >= 22) {
    const r = m15b.high - m15b.low;
    if (r > 0 && state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && m15Slope > 0.15) {
      if ((m15b.low <= state.m15Ema20 + 0.2 * m15Atr || m15p.low <= state.m15Ema20 + 0.15 * m15Atr) && m15b.close > m15b.open && m15b.close > state.m15Ema20 && m15b.close > m15p.close) {
        const geom = buildGeom({ dir: 1, entry: m15b.close - 0.35 * r, rawSl: Math.min(m15b.low, m15p.low) - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) return [makeSetup({ symbol: sym, dir: 1, modelId: id, tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 45, cooldown: 60, now })];
      }
    } else if (r > 0 && state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && m15Slope < -0.15) {
      if ((m15b.high >= state.m15Ema20 - 0.2 * m15Atr || m15p.high >= state.m15Ema20 - 0.15 * m15Atr) && m15b.close < m15b.open && m15b.close < state.m15Ema20 && m15b.close < m15p.close) {
        const geom = buildGeom({ dir: -1, entry: m15b.close + 0.35 * r, rawSl: Math.max(m15b.high, m15p.high) + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) return [makeSetup({ symbol: sym, dir: -1, modelId: id, tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 45, cooldown: 60, now })];
      }
    }
  }

  // 2. M15 SWEEP + FVG RECLAIM (Non-trend / Reversal FVG anchored by recent M15 sweep of PDH/PDL/Asia/Swing!)
  if (id === 'm15_sweep_fvg_reclaim' && state.newM15 && cMin >= 480 && cMin <= w1) {
    const midR = m15p.high - m15p.low, midB = Math.abs(m15p.close - m15p.open);
    if (midR >= 0.9 * m15Atr && midB >= 0.45 * midR) {
      const bullGap = m15b.low - m15p2.high;
      if (bullGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close > m15p.open && (j - state.recentLowSweepBarIdx) >= 0 && (j - state.recentLowSweepBarIdx) <= 4) {
        const geom = buildGeom({ dir: 1, entry: m15b.low - 0.25 * bullGap, rawSl: Math.min(state.recentLowSweepExtreme, m15p2.low, m15p.low) - 0.15 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) return [makeSetup({ symbol: sym, dir: 1, modelId: id, tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 90, cooldown: 75, now })];
      }
      const bearGap = m15p2.low - m15b.high;
      if (bearGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close < m15p.open && (j - state.recentHighSweepBarIdx) >= 0 && (j - state.recentHighSweepBarIdx) <= 4) {
        const geom = buildGeom({ dir: -1, entry: m15b.high + 0.25 * bearGap, rawSl: Math.max(state.recentHighSweepExtreme, m15p2.high, m15p.high) + 0.15 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) return [makeSetup({ symbol: sym, dir: -1, modelId: id, tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 90, cooldown: 75, now })];
      }
    }
  }

  // 3. RSI(3) FLUSH + SHALLOW LIMIT RETEST
  if (id === 'rsi3_flush_limit' && cMin >= w0 && cMin <= w1 && state.m5RsiN >= 5 && state.m15AdxState.adx >= 18) {
    const r = b.high - b.low;
    if (r > 0 && state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && b.close > state.h1Ema50) {
      if (state.prevM5Rsi3 <= 16 && b.close > b.open && b.close > prev.high && (b.close - b.low) >= 0.55 * r) {
        const geom = buildGeom({ dir: 1, entry: b.close - 0.25 * r, rawSl: Math.min(b.low, prev.low, prev2.low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom) return [makeSetup({ symbol: sym, dir: 1, modelId: id, tf: 'M5', currentPrice: b.close, geom, orderType: 'limit', expiryMin: 25, cooldown: 45, now })];
      }
    } else if (r > 0 && state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && b.close < state.h1Ema50) {
      if (state.prevM5Rsi3 >= 84 && b.close < b.open && b.close < prev.low && (b.high - b.close) >= 0.55 * r) {
        const geom = buildGeom({ dir: -1, entry: b.close + 0.25 * r, rawSl: Math.max(b.high, prev.high, prev2.high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom) return [makeSetup({ symbol: sym, dir: -1, modelId: id, tf: 'M5', currentPrice: b.close, geom, orderType: 'limit', expiryMin: 25, cooldown: 45, now })];
      }
    }
  }

  // 4. ORB BREAKOUT WITH FVG PULLBACK (Replaces raw ORB chase: requires M5 FVG leaving OR edge!)
  if (id === 'orb_fvg_pullback') {
    const win = (sym === 'GER40')
      ? (cMin > 630 && cMin <= 780 && state.orLdn.count >= 4 ? state.orLdn : null)
      : (cMin > 1020 && cMin <= 1170 && state.orNy.count >= 4 ? state.orNy : null);
    if (win) {
      const midR = prev.high - prev.low, midB = Math.abs(prev.close - prev.open);
      if (midR >= 0.8 * m5Atr && midB >= 0.5 * midR) {
        const bullGap = b.low - prev2.high;
        if (bullGap >= Math.max(0.25 * m5Atr, spread * 1.5) && prev.close > prev.open && b.low >= win.high - 0.5 * m5Atr && b.close > win.high) {
          const geom = buildGeom({ dir: 1, entry: b.low - 0.2 * bullGap, rawSl: Math.min(prev2.low, prev.low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
          if (geom) return [makeSetup({ symbol: sym, dir: 1, modelId: id, tf: 'M5', currentPrice: b.close, geom, orderType: 'limit', expiryMin: 45, cooldown: 60, now })];
        }
        const bearGap = prev2.low - b.high;
        if (bearGap >= Math.max(0.25 * m5Atr, spread * 1.5) && prev.close < prev.open && b.high <= win.low + 0.5 * m5Atr && b.close < win.low) {
          const geom = buildGeom({ dir: -1, entry: b.high + 0.2 * bearGap, rawSl: Math.max(prev2.high, prev.high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
          if (geom) return [makeSetup({ symbol: sym, dir: -1, modelId: id, tf: 'M5', currentPrice: b.close, geom, orderType: 'limit', expiryMin: 45, cooldown: 60, now })];
        }
      }
    }
  }
  return [];
}

function summarize(trades) {
  let gw=0, gl=0, w=0, l=0, cum=0, peak=0, dd=0;
  for (const t of [...trades].sort((a,b)=>new Date(a.closedAt)-new Date(b.closedAt))) {
    const r = Number(t.realizedR||0) - 0.04;
    cum += r; if (cum>peak) peak=cum; if (peak-cum>dd) dd=peak-cum;
    if (r>0.15) { w++; gw+=r; } else if (r<-0.15) { l++; gl+=Math.abs(r); } else { if (r>=0) gw+=r; else gl+=Math.abs(r); }
  }
  const n = trades.length, net = +(gw-gl).toFixed(2), pf = gl>0?+(gw/gl).toFixed(2):99, wr = (w+l)>0?+(w*100/(w+l)).toFixed(1):0;
  return { n, wr, netR: net, pf, dd: +dd.toFixed(1) };
}

async function runWorker() {
  const sym = process.env.V6_SYM;
  const pre = preloadSymbolData([sym], 2024);
  const out = {};
  for (const id of V6_IDS) {
    const state = new ExtendedCausalState(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
    const r = await runDigitalTwinReplay({
      symbols: [sym], startDate: START_DATE, endDate: END_DATE, preloadedData: pre,
      configOverrides: {
        quietReplay: true, scanStepSec: 300, singleTradePerModelPerSymbol: true, singleTradePerSymbol: true,
        exactRestingFills: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true, usePropPartialExits: false,
        enforceSymbolSessions: false, maxDailyLossPct: 100, vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
        enabledModels: { [id]: true },
        experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
          const cc = Math.floor(Math.floor(now/1000)/300)*300;
          const setups = [];
          for (const s of activeSymbols) {
            const idx = getCausalIndices(s, cc);
            state.advanceExt(masterFrames[s], idx, cc);
            setups.push(...evalV6({ sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now, id }));
          }
          return { ok: true, primeSetups: setups, totalScanned: 1, rankedPairs: [] };
        },
      },
    });
    const closed = (r.rawDocs || []).filter(d => d.realizedR != null).map(d => ({ symbol: d.symbol, modelId: d.modelId, dir: d.dir, realizedR: d.realizedR, closedAt: d.closedAt }));
    out[id] = { closed, summary: summarize(closed) };
  }
  process.send({ sym, out });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const res = {};
  let idx = 0;
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= SYMBOLS.length) return resolve();
      const sym = SYMBOLS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, V6_W: '1', V6_SYM: sym }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${sym} ${code}`));
        res[sym] = msg.out;
        console.log(`[${sym.padEnd(6)}]`, V6_IDS.map(id => `${id.slice(0,9)}:${msg.out[id].summary.n}(${msg.out[id].summary.netR>=0?'+':''}${msg.out[id].summary.netR}R,pf${msg.out[id].summary.pf})`).join(' | '));
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  console.log('\n=== V6 AGGREGATE (IND4 vs ALL5_exXAU vs ALL6) ===');
  for (const id of V6_IDS) {
    const s6 = summarize(SYMBOLS.flatMap(s => res[s][id].closed));
    const s5 = summarize(['NAS100','SP500','DJ30','GER40','BTCUSD'].flatMap(s => res[s][id].closed));
    const s4 = summarize(['NAS100','SP500','DJ30','GER40'].flatMap(s => res[s][id].closed));
    console.log(`${id.padEnd(24)} | ALL5(exXAU): N=${s5.n} WR=${s5.wr}% NET=${s5.netR>=0?'+':''}${s5.netR}R PF=${s5.pf} | IND4: N=${s4.n} WR=${s4.wr}% NET=${s4.netR>=0?'+':''}${s4.netR}R PF=${s4.pf} | ALL6: N=${s6.n} NET=${s6.netR>=0?'+':''}${s6.netR}R`);
  }
}
if (process.env.V6_W === '1') runWorker();
else runCoord();
