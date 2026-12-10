import { getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const STRATEGY_V2_IDS = [
  'ny_twap_trend_pullback',
  'london_sweep_reclaim',
  'orb_false_break_fade',
  'm15_donchian_pullback',
  'ny_twap_reversion',
  'm15_squeeze_breakout',
];

function updateEma(prev, val, period) {
  const k = 2 / (period + 1);
  return prev == null ? val : (val * k + prev * (1 - k));
}

function computeAdxStep(state, bar, prevBar, period = 14) {
  if (!prevBar) return state;
  const upMove = bar.high - prevBar.high;
  const dnMove = prevBar.low - bar.low;
  const plusDm = (upMove > dnMove && upMove > 0) ? upMove : 0;
  const minusDm = (dnMove > upMove && dnMove > 0) ? dnMove : 0;
  const tr = Math.max(bar.high - bar.low, Math.abs(bar.high - prevBar.close), Math.abs(bar.low - prevBar.close));
  state.count++;
  if (state.count <= period) {
    state.trSum += tr; state.pDmSum += plusDm; state.mDmSum += minusDm;
    if (state.count === period) {
      state.atr = state.trSum / period;
      const pDi = state.trSum > 0 ? 100 * (state.pDmSum / state.trSum) : 0;
      const mDi = state.trSum > 0 ? 100 * (state.mDmSum / state.trSum) : 0;
      const dx = (pDi + mDi) > 0 ? 100 * Math.abs(pDi - mDi) / (pDi + mDi) : 0;
      state.dxSum += dx; state.dxCount = 1; state.adx = dx;
    }
    return state;
  }
  const a = 1 / period;
  state.trSmooth = state.trSmooth == null ? state.trSum : (state.trSmooth - state.trSmooth * a + tr);
  state.pDmSmooth = state.pDmSmooth == null ? state.pDmSum : (state.pDmSmooth - state.pDmSmooth * a + plusDm);
  state.mDmSmooth = state.mDmSmooth == null ? state.mDmSum : (state.mDmSmooth - state.mDmSmooth * a + minusDm);
  state.atr = state.trSmooth / period;
  const pDi = state.trSmooth > 0 ? 100 * (state.pDmSmooth / state.trSmooth) : 0;
  const mDi = state.trSmooth > 0 ? 100 * (state.mDmSmooth / state.trSmooth) : 0;
  const dx = (pDi + mDi) > 0 ? 100 * Math.abs(pDi - mDi) / (pDi + mDi) : 0;
  if (state.dxCount < period) { state.dxSum += dx; state.dxCount++; state.adx = state.dxSum / state.dxCount; }
  else { state.adx = ((state.adx * (period - 1)) + dx) / period; }
  return state;
}

export class CausalV2State {
  constructor(symbol, digits = 2, spread = 1.0) {
    this.symbol = symbol;
    this.digits = digits;
    this.spread = spread;
    this.m5Ptr = -1; this.m15Ptr = -1; this.h1Ptr = -1;
    this.newM15 = false;

    this.m5Ema9 = null; this.m5Ema20 = null; this.m5Ema50 = null;
    this.m5Atr14 = null; this.m5TrRing = [];

    this.m15Ema20 = null; this.m15Ema50 = null; this.m15Ema20Hist = [];
    this.m15CloseRing = []; this.m15SqzLen = 0; this.m15PrevSqz = false;
    this.m15BbUp = null; this.m15BbLo = null;
    this.m15AdxState = { count: 0, trSum: 0, pDmSum: 0, mDmSum: 0, atr: 0, adx: 20, dxSum: 0, dxCount: 0, trSmooth: null, pDmSmooth: null, mDmSmooth: null };

    this.h1Ema20 = null; this.h1Ema50 = null; this.h1Atr14 = null;

    this.curDayKey = null;
    this.curDayHigh = -Infinity; this.curDayLow = Infinity;
    this.prevDayHigh = null; this.prevDayLow = null;

    this.sumTp = 0; this.sumTpSq = 0; this.twapN = 0; this.twap = null; this.sessionStd = 0;
    this.asiaHigh = null; this.asiaLow = null;

    this.orWindows = {
      london: { startMin: 600, endMin: 630, high: -Infinity, low: Infinity, count: 0, brokeHigh: false, brokeLow: false, fadedBuy: false, fadedSell: false },
      ny:     { startMin: 990, endMin: 1020, high: -Infinity, low: Infinity, count: 0, brokeHigh: false, brokeLow: false, fadedBuy: false, fadedSell: false },
    };

    this.swingHighs = []; this.swingLows = [];
    this.consumedPools = new Set();
  }

  advance(master, indices, closeCutoff) {
    this.newM15 = false;
    const h1Bars = master.H1 || [];
    while (this.h1Ptr < indices.h1Idx && this.h1Ptr + 1 < h1Bars.length) {
      const i = ++this.h1Ptr;
      const b = h1Bars[i];
      if (b.t + 3600 > closeCutoff) throw new Error('Causal H1 breach');
      this.h1Ema20 = updateEma(this.h1Ema20, b.close, 20);
      this.h1Ema50 = updateEma(this.h1Ema50, b.close, 50);
      if (i > 0) {
        const p = h1Bars[i - 1];
        const tr = Math.max(b.high - b.low, Math.abs(b.high - p.close), Math.abs(b.low - p.close));
        this.h1Atr14 = this.h1Atr14 == null ? tr : (this.h1Atr14 * 13 + tr) / 14;
      }
    }

    const m15Bars = master.M15 || [];
    while (this.m15Ptr < indices.m15Idx && this.m15Ptr + 1 < m15Bars.length) {
      this.newM15 = true;
      const i = ++this.m15Ptr;
      const b = m15Bars[i];
      if (b.t + 900 > closeCutoff) throw new Error('Causal M15 breach');
      this.m15Ema20 = updateEma(this.m15Ema20, b.close, 20);
      this.m15Ema50 = updateEma(this.m15Ema50, b.close, 50);
      this.m15Ema20Hist.push(this.m15Ema20);
      if (this.m15Ema20Hist.length > 10) this.m15Ema20Hist.shift();
      computeAdxStep(this.m15AdxState, b, i > 0 ? m15Bars[i - 1] : null, 14);

      this.m15CloseRing.push(b.close);
      if (this.m15CloseRing.length > 20) this.m15CloseRing.shift();
      this.m15PrevSqz = this.m15SqzLen >= 4;
      if (this.m15CloseRing.length === 20 && this.m15AdxState.atr > 0) {
        const sma = this.m15CloseRing.reduce((a, v) => a + v, 0) / 20;
        let vSum = 0;
        for (const c of this.m15CloseRing) vSum += (c - sma) * (c - sma);
        const sd = Math.sqrt(vSum / 20);
        this.m15BbUp = sma + 2.0 * sd;
        this.m15BbLo = sma - 2.0 * sd;
        if (2.0 * sd < 1.5 * this.m15AdxState.atr) this.m15SqzLen++;
        else this.m15SqzLen = 0;
      }
    }

    const m5Bars = master.M5 || [];
    while (this.m5Ptr < indices.m5Idx && this.m5Ptr + 1 < m5Bars.length) {
      const i = ++this.m5Ptr;
      const b = m5Bars[i];
      if (b.t + 300 > closeCutoff) throw new Error('Causal M5 breach');
      this._stepM5(m5Bars, i);
    }
  }

  _stepM5(bars, i) {
    const b = bars[i];
    const prev = i > 0 ? bars[i - 1] : null;
    this.m5Ema9 = updateEma(this.m5Ema9, b.close, 9);
    this.m5Ema20 = updateEma(this.m5Ema20, b.close, 20);
    this.m5Ema50 = updateEma(this.m5Ema50, b.close, 50);

    const tr = prev ? Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close)) : (b.high - b.low);
    this.m5TrRing.push(tr);
    if (this.m5TrRing.length > 14) this.m5TrRing.shift();
    if (i > 0) this.m5Atr14 = this.m5Atr14 == null ? tr : ((this.m5Atr14 * 13 + tr) / 14);

    const dayKey = getTradingDayKey(b.t);
    const openMin = getEetTime(b.t).totalMinutes;
    if (this.curDayKey !== dayKey) {
      if (this.curDayKey !== null && Number.isFinite(this.curDayHigh)) {
        this.prevDayHigh = this.curDayHigh;
        this.prevDayLow = this.curDayLow;
      }
      this.curDayKey = dayKey;
      this.curDayHigh = b.high; this.curDayLow = b.low;
      this.sumTp = 0; this.sumTpSq = 0; this.twapN = 0; this.twap = null; this.sessionStd = 0;
      this.asiaHigh = null; this.asiaLow = null;
      this.orWindows.london = { startMin: 600, endMin: 630, high: -Infinity, low: Infinity, count: 0, brokeHigh: false, brokeLow: false, fadedBuy: false, fadedSell: false };
      this.orWindows.ny     = { startMin: 990, endMin: 1020, high: -Infinity, low: Infinity, count: 0, brokeHigh: false, brokeLow: false, fadedBuy: false, fadedSell: false };
      this.consumedPools.clear();
    } else {
      if (b.high > this.curDayHigh) this.curDayHigh = b.high;
      if (b.low < this.curDayLow) this.curDayLow = b.low;
    }

    if (openMin >= 120) {
      const tp = (b.high + b.low + b.close) / 3;
      this.sumTp += tp; this.sumTpSq += tp * tp; this.twapN++;
      this.twap = this.sumTp / this.twapN;
      this.sessionStd = Math.sqrt(Math.max(0, (this.sumTpSq / this.twapN) - (this.twap * this.twap)));
    }
    if (openMin >= 120 && openMin < 480) {
      this.asiaHigh = this.asiaHigh == null ? b.high : Math.max(this.asiaHigh, b.high);
      this.asiaLow = this.asiaLow == null ? b.low : Math.min(this.asiaLow, b.low);
    }
    for (const w of Object.values(this.orWindows)) {
      if (openMin >= w.startMin && openMin < w.endMin) {
        w.high = Math.max(w.high, b.high);
        w.low = Math.min(w.low, b.low);
        w.count++;
      } else if (openMin >= w.endMin && openMin < w.endMin + 90 && w.count >= 4) {
        if (b.high > w.high) w.brokeHigh = true;
        if (b.low < w.low) w.brokeLow = true;
      }
    }

    if (i >= 4) {
      const pIdx = i - 2;
      const p = bars[pIdx];
      if (p.high > bars[pIdx - 1].high && p.high > bars[pIdx - 2].high && p.high >= bars[pIdx + 1].high && p.high > bars[pIdx + 2].high) {
        this.swingHighs.push({ price: p.high, t: p.t, idx: pIdx });
        if (this.swingHighs.length > 8) this.swingHighs.shift();
      }
      if (p.low < bars[pIdx - 1].low && p.low < bars[pIdx - 2].low && p.low <= bars[pIdx + 1].low && p.low < bars[pIdx + 2].low) {
        this.swingLows.push({ price: p.low, t: p.t, idx: pIdx });
        if (this.swingLows.length > 8) this.swingLows.shift();
      }
      this.swingHighs = this.swingHighs.filter(s => s.idx === pIdx || b.high <= s.price);
      this.swingLows = this.swingLows.filter(s => s.idx === pIdx || b.low >= s.price);
    }
  }
}

function rnd(v, d) { return Number(Number(v).toFixed(d)); }

function buildGeometry({ dir, entry, rawSl, atrRef, spread, targetRR, digits, minMult = 1.15, maxMult = 2.6, minSpreadMult = 6.5 }) {
  const minRisk = Math.max(atrRef * minMult, spread * minSpreadMult);
  const maxRisk = Math.max(minRisk * 1.15, atrRef * maxMult);
  let rawDist = dir === 1 ? (entry - rawSl) : (rawSl - entry);
  if (!(rawDist > 0)) rawDist = minRisk;
  const dist = Math.min(maxRisk, Math.max(minRisk, rawDist));
  if (spread / dist > 0.18) return null; // strict cost ceiling <= 18% spread/SL!
  return {
    entry: rnd(entry, digits),
    sl: rnd(entry - dir * dist, digits),
    tp: rnd(entry + dir * dist * targetRR, digits),
    dist,
    targetRR,
  };
}

function makeSetup({ symbol, dir, modelId, name, badge, tf = 'M5', currentPrice, geom, cooldownMinutes = 40, closeAtEetMinutes = 1365 }) {
  return {
    symbol, tradeableSymbol: symbol, permitted: true, dir, dirLabel: dir === 1 ? 'BUY' : 'SELL', currentPrice,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name, badge },
    stagedLevel: {
      entry: geom.entry, sl: geom.sl, tp: geom.tp, targetRR: geom.targetRR, tf,
      modelId, modelName: name, modelBadge: badge, orderType: 'market',
      pendingExpiryMinutes: 20, closeAtEetMinutes, cooldownMinutes, lossCooldownMinutes: cooldownMinutes,
      pureBracket: true, skipPropTargetResolver: true, skipLegacyPreEntry: true, skipRevalidation: true,
      skipMicroBarWickCheck: true, skipMitigatedFriction: true,
    },
  };
}

export function evaluateStrategiesV2({ sym, master, indices, state, closeCutoff, enabledStrategyIds }) {
  if (!indices || indices.m5Idx < 40 || indices.m15Idx < 25 || indices.h1Idx < 25) return [];
  const m5Bars = master.M5, m15Bars = master.M15;
  const i = indices.m5Idx, j = indices.m15Idx;
  const b = m5Bars[i], prev = m5Bars[i - 1], m15b = m15Bars[j], m15p = m15Bars[j - 1];

  const m5Atr = state.m5Atr14 || 0;
  const m15Atr = state.m15AdxState.atr || 0;
  if (!(m5Atr > 0) || !(m15Atr > 0) || !(state.twap > 0)) return [];

  const cMin = getEetTime(closeCutoff).totalMinutes;
  if (cMin < 120 || cMin >= 1345) return [];

  const { digits, spread } = state;
  const barRange = b.high - b.low;
  const allow = (id) => enabledStrategyIds.includes(id);
  const m15Slope = state.m15Ema20Hist.length >= 5 ? (state.m15Ema20 - state.m15Ema20Hist[state.m15Ema20Hist.length - 5]) / m15Atr : 0;
  const setups = [];

  // 1. NY TWAP + EMA TREND PULLBACK (15:00 - 19:30 EET = 900..1170)
  if (allow('ny_twap_trend_pullback') && cMin >= 900 && cMin <= 1170 && barRange > 0) {
    const z = state.sessionStd > 0 ? (b.close - state.twap) / state.sessionStd : 0;
    if (state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && m15Slope > 0.15 && state.m5Ema20 > state.m5Ema50 && b.close > state.twap && z < 2.0) {
      const pullZone = Math.max(state.m5Ema20, state.twap);
      if ((b.low <= pullZone + 0.25 * m5Atr || prev.low <= pullZone + 0.15 * m5Atr) && b.close > b.open && b.close > state.m5Ema9 && b.close > prev.close && (b.close - b.low) >= 0.58 * barRange) {
        const geom = buildGeometry({ dir: 1, entry: b.close, rawSl: Math.min(b.low, prev.low, m5Bars[i - 2].low) - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ny_twap_trend_pullback', name: 'NY TWAP Trend Pullback', badge: 'NYT', currentPrice: b.close, geom, cooldownMinutes: 40 }));
      }
    } else if (state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && m15Slope < -0.15 && state.m5Ema20 < state.m5Ema50 && b.close < state.twap && z > -2.0) {
      const pullZone = Math.min(state.m5Ema20, state.twap);
      if ((b.high >= pullZone - 0.25 * m5Atr || prev.high >= pullZone - 0.15 * m5Atr) && b.close < b.open && b.close < state.m5Ema9 && b.close < prev.close && (b.high - b.close) >= 0.58 * barRange) {
        const geom = buildGeometry({ dir: -1, entry: b.close, rawSl: Math.max(b.high, prev.high, m5Bars[i - 2].high) + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'ny_twap_trend_pullback', name: 'NY TWAP Trend Pullback', badge: 'NYT', currentPrice: b.close, geom, cooldownMinutes: 40 }));
      }
    }
  }

  // 2. LONDON SESSION SWEEP RECLAIM (08:30 - 13:30 EET = 510..810)
  if (allow('london_sweep_reclaim') && cMin >= 510 && cMin <= 810 && barRange > 0) {
    const highPools = [], lowPools = [];
    if (state.prevDayHigh != null) highPools.push({ id: 'PDH', price: state.prevDayHigh });
    if (state.prevDayLow != null) lowPools.push({ id: 'PDL', price: state.prevDayLow });
    if (state.asiaHigh != null) highPools.push({ id: 'AH', price: state.asiaHigh });
    if (state.asiaLow != null) lowPools.push({ id: 'AL', price: state.asiaLow });
    for (const s of state.swingHighs) if (i - s.idx >= 6 && i - s.idx <= 72) highPools.push({ id: `SH_${s.t}`, price: s.price });
    for (const s of state.swingLows) if (i - s.idx >= 6 && i - s.idx <= 72) lowPools.push({ id: `SL_${s.t}`, price: s.price });

    const minSweep = Math.max(0.25 * m5Atr, spread * 1.8);
    if (b.close < b.open && (b.high - b.close) >= 0.60 * barRange) {
      for (const p of highPools) {
        if (state.consumedPools.has(p.id)) continue;
        const wk = Math.max(b.high, prev.high), pen = wk - p.price;
        if (pen >= minSweep && pen <= 2.0 * m5Atr && b.close < p.price - 0.05 * m5Atr) {
          const geom = buildGeometry({ dir: -1, entry: b.close, rawSl: wk + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 1.8, digits });
          if (geom) { state.consumedPools.add(p.id); setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'london_sweep_reclaim', name: 'London Sweep Reclaim', badge: 'LSR', currentPrice: b.close, geom, cooldownMinutes: 35 })); break; }
        }
      }
    } else if (b.close > b.open && (b.close - b.low) >= 0.60 * barRange) {
      for (const p of lowPools) {
        if (state.consumedPools.has(p.id)) continue;
        const wk = Math.min(b.low, prev.low), pen = p.price - wk;
        if (pen >= minSweep && pen <= 2.0 * m5Atr && b.close > p.price + 0.05 * m5Atr) {
          const geom = buildGeometry({ dir: 1, entry: b.close, rawSl: wk - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 1.8, digits });
          if (geom) { state.consumedPools.add(p.id); setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'london_sweep_reclaim', name: 'London Sweep Reclaim', badge: 'LSR', currentPrice: b.close, geom, cooldownMinutes: 35 })); break; }
        }
      }
    }
  }

  // 3. ORB FALSE BREAKOUT FADE (Fade fakeouts outside 10:00-10:30 or 16:30-17:00 OR that snap back inside)
  if (allow('orb_false_break_fade') && barRange > 0) {
    for (const w of Object.values(state.orWindows)) {
      if (w.count < 4 || !Number.isFinite(w.high) || cMin <= w.endMin || cMin > w.endMin + 120) continue;
      const orW = w.high - w.low;
      if (orW < 0.8 * m15Atr || orW > 4.0 * m15Atr) continue;
      if (!w.fadedSell && w.brokeHigh && Math.max(b.high, prev.high) > w.high + 0.15 * m5Atr && b.close < w.high - 0.05 * m5Atr && b.close < b.open && (b.high - b.close) >= 0.55 * barRange) {
        const geom = buildGeometry({ dir: -1, entry: b.close, rawSl: Math.max(b.high, prev.high) + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 1.8, digits });
        if (geom) { w.fadedSell = true; setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'orb_false_break_fade', name: 'ORB False Break Fade', badge: 'OFD', currentPrice: b.close, geom, cooldownMinutes: 45 })); break; }
      } else if (!w.fadedBuy && w.brokeLow && Math.min(b.low, prev.low) < w.low - 0.15 * m5Atr && b.close > w.low + 0.05 * m5Atr && b.close > b.open && (b.close - b.low) >= 0.55 * barRange) {
        const geom = buildGeometry({ dir: 1, entry: b.close, rawSl: Math.min(b.low, prev.low) - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 1.8, digits });
        if (geom) { w.fadedBuy = true; setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'orb_false_break_fade', name: 'ORB False Break Fade', badge: 'OFD', currentPrice: b.close, geom, cooldownMinutes: 45 })); break; }
      }
    }
  }

  // 4. M15 DONCHIAN / EMA TREND PULLBACK (Runs strictly on M15 bar closes 08:00-21:00 EET)
  if (allow('m15_donchian_pullback') && state.newM15 && cMin >= 480 && cMin <= 1260) {
    const m15Range = m15b.high - m15b.low;
    if (m15Range > 0 && state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && m15Slope > 0.15) {
      if ((m15b.low <= state.m15Ema20 + 0.2 * m15Atr || m15p.low <= state.m15Ema20 + 0.15 * m15Atr) && m15b.close > m15b.open && m15b.close > state.m15Ema20 && m15b.close > m15p.close) {
        const slAnchor = Math.min(m15b.low, m15p.low) - 0.25 * m15Atr;
        const geom = buildGeometry({ dir: 1, entry: m15b.close, rawSl: slAnchor, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.2, maxMult: 2.8 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_donchian_pullback', name: 'M15 Trend Pullback', badge: 'M15T', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 60 }));
      }
    } else if (m15Range > 0 && state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && m15Slope < -0.15) {
      if ((m15b.high >= state.m15Ema20 - 0.2 * m15Atr || m15p.high >= state.m15Ema20 - 0.15 * m15Atr) && m15b.close < m15b.open && m15b.close < state.m15Ema20 && m15b.close < m15p.close) {
        const slAnchor = Math.max(m15b.high, m15p.high) + 0.25 * m15Atr;
        const geom = buildGeometry({ dir: -1, entry: m15b.close, rawSl: slAnchor, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.2, maxMult: 2.8 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_donchian_pullback', name: 'M15 Trend Pullback', badge: 'M15T', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 60 }));
      }
    }
  }

  // 5. NY TWAP BAND MEAN REVERSION (16:00 - 21:30 EET = 960..1290, |z| >= 2.0, ADX < 28)
  if (allow('ny_twap_reversion') && cMin >= 960 && cMin <= 1290 && state.twapN >= 48 && state.sessionStd > 0 && state.m15AdxState.adx < 28 && barRange > 0) {
    const z = (b.close - state.twap) / state.sessionStd;
    if (Math.abs(b.close - state.twap) >= Math.max(1.8 * m15Atr, 8 * spread)) {
      if (z <= -2.0 && z >= -4.0 && b.close > b.open && (b.close - b.low) >= 0.55 * barRange && b.close > prev.close) {
        const geom = buildGeometry({ dir: 1, entry: b.close, rawSl: Math.min(b.low, prev.low) - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 1.8, digits });
        if (geom && (state.twap - b.close) >= 1.1 * geom.dist) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ny_twap_reversion', name: 'NY TWAP Mean Reversion', badge: 'NYR', currentPrice: b.close, geom, cooldownMinutes: 45 }));
      } else if (z >= 2.0 && z <= 4.0 && b.close < b.open && (b.high - b.close) >= 0.55 * barRange && b.close < prev.close) {
        const geom = buildGeometry({ dir: -1, entry: b.close, rawSl: Math.max(b.high, prev.high) + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 1.8, digits });
        if (geom && (b.close - state.twap) >= 1.1 * geom.dist) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'ny_twap_reversion', name: 'NY TWAP Mean Reversion', badge: 'NYR', currentPrice: b.close, geom, cooldownMinutes: 45 }));
      }
    }
  }

  // 6. M15 SQUEEZE EXPANSION BREAKOUT (Runs on M15 bar closes 08:00-21:00 EET)
  if (allow('m15_squeeze_breakout') && state.newM15 && cMin >= 480 && cMin <= 1260 && state.m15PrevSqz && state.m15BbUp) {
    const m15Range = m15b.high - m15b.low;
    const m15Body = Math.abs(m15b.close - m15b.open);
    if (m15Range >= 1.15 * m15Atr && m15Range <= 3.2 * m15Atr && m15Body >= 0.50 * m15Range) {
      if (m15b.close > state.m15BbUp && m15b.close > state.h1Ema20 && m15b.close > m15b.open) {
        const geom = buildGeometry({ dir: 1, entry: m15b.close, rawSl: Math.min(m15b.low, m15p.low, state.m15Ema20) - 0.15 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.2, maxMult: 2.8 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_squeeze_breakout', name: 'M15 Squeeze Breakout', badge: 'SQ15', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 60 }));
      } else if (m15b.close < state.m15BbLo && m15b.close < state.h1Ema20 && m15b.close < m15b.open) {
        const geom = buildGeometry({ dir: -1, entry: m15b.close, rawSl: Math.max(m15b.high, m15p.high, state.m15Ema20) + 0.15 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.2, maxMult: 2.8 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_squeeze_breakout', name: 'M15 Squeeze Breakout', badge: 'SQ15', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 60 }));
      }
    }
  }

  return setups;
}
