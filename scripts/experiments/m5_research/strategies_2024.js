import { getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const STRATEGY_IDS = [
  'orb_break_retest',
  'twap_trend_pullback',
  'liquidity_sweep_reclaim',
  'volatility_squeeze_breakout',
  'twap_band_reversion',
  'm5_fvg_displacement_pullback',
];

function computeAdxStep(state, bar, prevBar, period = 14) {
  if (!prevBar) return state;
  const upMove = bar.high - prevBar.high;
  const dnMove = prevBar.low - bar.low;
  const plusDm = (upMove > dnMove && upMove > 0) ? upMove : 0;
  const minusDm = (dnMove > upMove && dnMove > 0) ? dnMove : 0;
  const tr = Math.max(bar.high - bar.low, Math.abs(bar.high - prevBar.close), Math.abs(bar.low - prevBar.close));

  state.count++;
  if (state.count <= period) {
    state.trSum += tr;
    state.pDmSum += plusDm;
    state.mDmSum += minusDm;
    if (state.count === period) {
      state.atr = state.trSum / period;
      const pDi = state.atr > 0 ? 100 * (state.pDmSum / state.trSum) : 0;
      const mDi = state.atr > 0 ? 100 * (state.mDmSum / state.trSum) : 0;
      const dx = (pDi + mDi) > 0 ? 100 * Math.abs(pDi - mDi) / (pDi + mDi) : 0;
      state.dxSum += dx;
      state.dxCount = 1;
      state.adx = dx;
    }
    return state;
  }
  const alpha = 1 / period;
  state.trSmooth = state.trSmooth == null ? state.trSum : (state.trSmooth - state.trSmooth * alpha + tr);
  state.pDmSmooth = state.pDmSmooth == null ? state.pDmSum : (state.pDmSmooth - state.pDmSmooth * alpha + plusDm);
  state.mDmSmooth = state.mDmSmooth == null ? state.mDmSum : (state.mDmSmooth - state.mDmSmooth * alpha + minusDm);
  state.atr = state.trSmooth / period;
  const pDi = state.trSmooth > 0 ? 100 * (state.pDmSmooth / state.trSmooth) : 0;
  const mDi = state.trSmooth > 0 ? 100 * (state.mDmSmooth / state.trSmooth) : 0;
  const dx = (pDi + mDi) > 0 ? 100 * Math.abs(pDi - mDi) / (pDi + mDi) : 0;
  if (state.dxCount < period) {
    state.dxSum += dx;
    state.dxCount++;
    state.adx = state.dxSum / state.dxCount;
  } else {
    state.adx = ((state.adx * (period - 1)) + dx) / period;
  }
  return state;
}

function updateEma(prev, val, period) {
  const k = 2 / (period + 1);
  return prev == null ? val : (val * k + prev * (1 - k));
}

export class CausalSymbolState {
  constructor(symbol, digits = 2, spread = 1.0) {
    this.symbol = symbol;
    this.digits = digits;
    this.spread = spread;

    this.m5Ptr = -1;
    this.m15Ptr = -1;
    this.h1Ptr = -1;

    this.m5Ema9 = null;
    this.m5Ema20 = null;
    this.m5Ema50 = null;
    this.m5Atr14 = null;
    this.m5TrRing = [];
    this.m5CloseRing = [];
    this.sqzRunLen = 0;
    this.prevSqzActive = false;

    this.m15Ema20 = null;
    this.m15Ema50 = null;
    this.m15Ema20Hist = [];
    this.m15AdxState = { count: 0, trSum: 0, pDmSum: 0, mDmSum: 0, atr: 0, adx: 20, dxSum: 0, dxCount: 0, trSmooth: null, pDmSmooth: null, mDmSmooth: null };

    this.h1Ema20 = null;
    this.h1Ema50 = null;
    this.h1Atr14 = null;

    this.curDayKey = null;
    this.curDayHigh = -Infinity;
    this.curDayLow = Infinity;
    this.prevDayHigh = null;
    this.prevDayLow = null;

    this.sumTp = 0;
    this.sumTpSq = 0;
    this.twapN = 0;
    this.twap = null;
    this.sessionStd = 0;

    this.asiaHigh = null;
    this.asiaLow = null;
    this.londonHigh = null;
    this.londonLow = null;

    // OR windows keyed per day: { high, low, bars, finalized, firedLong, firedShort }
    this.orWindows = {
      london: { startMin: 600, endMin: 630, high: -Infinity, low: Infinity, count: 0, firedBuy: false, firedSell: false },
      ny:     { startMin: 990, endMin: 1020, high: -Infinity, low: Infinity, count: 0, firedBuy: false, firedSell: false },
    };

    // Causal confirmed 5-bar swings (confirmed at pivot + 2)
    this.swingHighs = [];
    this.swingLows = [];
    this.consumedPools = new Set();
  }

  advance(master, indices, closeCutoff) {
    // Advance H1 strictly causally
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

    // Advance M15 strictly causally
    const m15Bars = master.M15 || [];
    while (this.m15Ptr < indices.m15Idx && this.m15Ptr + 1 < m15Bars.length) {
      const i = ++this.m15Ptr;
      const b = m15Bars[i];
      if (b.t + 900 > closeCutoff) throw new Error('Causal M15 breach');
      this.m15Ema20 = updateEma(this.m15Ema20, b.close, 20);
      this.m15Ema50 = updateEma(this.m15Ema50, b.close, 50);
      this.m15Ema20Hist.push(this.m15Ema20);
      if (this.m15Ema20Hist.length > 10) this.m15Ema20Hist.shift();
      computeAdxStep(this.m15AdxState, b, i > 0 ? m15Bars[i - 1] : null, 14);
    }

    // Advance M5 strictly causally up to indices.m5Idx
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

    const tr = prev
      ? Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close))
      : (b.high - b.low);
    this.m5TrRing.push(tr);
    if (this.m5TrRing.length > 14) this.m5TrRing.shift();
    if (i > 0) {
      this.m5Atr14 = this.m5Atr14 == null
        ? (this.m5TrRing.reduce((a, v) => a + v, 0) / this.m5TrRing.length)
        : ((this.m5Atr14 * 13 + tr) / 14);
    }

    this.m5CloseRing.push(b.close);
    if (this.m5CloseRing.length > 20) this.m5CloseRing.shift();

    // Update Squeeze state on M5
    this.prevSqzActive = this.sqzRunLen >= 5;
    if (this.m5CloseRing.length === 20 && this.m5Atr14 > 0) {
      const sma = this.m5CloseRing.reduce((a, v) => a + v, 0) / 20;
      let vSum = 0;
      for (const c of this.m5CloseRing) vSum += (c - sma) * (c - sma);
      const sd = Math.sqrt(vSum / 20);
      this.bbUpper = sma + 2.0 * sd;
      this.bbLower = sma - 2.0 * sd;
      const kcHalf = 1.5 * this.m5Atr14;
      const inSqz = (2.0 * sd) < kcHalf;
      if (inSqz) this.sqzRunLen++;
      else this.sqzRunLen = 0;
    }

    // EET trading day transitions & sessions
    const dayKey = getTradingDayKey(b.t);
    const eet = getEetTime(b.t); // bar OPEN time in EET
    const openMin = eet.totalMinutes;

    if (this.curDayKey !== dayKey) {
      if (this.curDayKey !== null && Number.isFinite(this.curDayHigh) && Number.isFinite(this.curDayLow)) {
        this.prevDayHigh = this.curDayHigh;
        this.prevDayLow = this.curDayLow;
      }
      this.curDayKey = dayKey;
      this.curDayHigh = b.high;
      this.curDayLow = b.low;
      this.sumTp = 0;
      this.sumTpSq = 0;
      this.twapN = 0;
      this.twap = null;
      this.sessionStd = 0;
      this.asiaHigh = null;
      this.asiaLow = null;
      this.londonHigh = null;
      this.londonLow = null;
      this.orWindows.london = { startMin: 600, endMin: 630, high: -Infinity, low: Infinity, count: 0, firedBuy: false, firedSell: false };
      this.orWindows.ny     = { startMin: 990, endMin: 1020, high: -Infinity, low: Infinity, count: 0, firedBuy: false, firedSell: false };
      this.consumedPools.clear();
    } else {
      if (b.high > this.curDayHigh) this.curDayHigh = b.high;
      if (b.low < this.curDayLow) this.curDayLow = b.low;
    }

    // Session Equal-Weight TWAP starting after Dead Zone (02:00 EET = 120m)
    if (openMin >= 120) {
      const tp = (b.high + b.low + b.close) / 3;
      this.sumTp += tp;
      this.sumTpSq += tp * tp;
      this.twapN++;
      this.twap = this.sumTp / this.twapN;
      const varTp = Math.max(0, (this.sumTpSq / this.twapN) - (this.twap * this.twap));
      this.sessionStd = Math.sqrt(varTp);
    }

    // Asia range 02:00 - 08:00 EET (120 <= openMin < 480)
    if (openMin >= 120 && openMin < 480) {
      this.asiaHigh = this.asiaHigh == null ? b.high : Math.max(this.asiaHigh, b.high);
      this.asiaLow = this.asiaLow == null ? b.low : Math.min(this.asiaLow, b.low);
    }
    // London range 08:00 - 13:00 EET (480 <= openMin < 780)
    if (openMin >= 480 && openMin < 780) {
      this.londonHigh = this.londonHigh == null ? b.high : Math.max(this.londonHigh, b.high);
      this.londonLow = this.londonLow == null ? b.low : Math.min(this.londonLow, b.low);
    }

    // Opening Ranges
    for (const w of Object.values(this.orWindows)) {
      if (openMin >= w.startMin && openMin < w.endMin) {
        w.high = Math.max(w.high, b.high);
        w.low = Math.min(w.low, b.low);
        w.count++;
      }
    }

    // Causal confirmed 5-bar fractal pivot at i - 2
    if (i >= 4) {
      const pIdx = i - 2;
      const p = bars[pIdx];
      if (
        p.high > bars[pIdx - 1].high && p.high > bars[pIdx - 2].high &&
        p.high >= bars[pIdx + 1].high && p.high > bars[pIdx + 2].high
      ) {
        this.swingHighs.push({ price: p.high, t: p.t, idx: pIdx });
        if (this.swingHighs.length > 8) this.swingHighs.shift();
      }
      if (
        p.low < bars[pIdx - 1].low && p.low < bars[pIdx - 2].low &&
        p.low <= bars[pIdx + 1].low && p.low < bars[pIdx + 2].low
      ) {
        this.swingLows.push({ price: p.low, t: p.t, idx: pIdx });
        if (this.swingLows.length > 8) this.swingLows.shift();
      }
      // Invalidate swept old swing pools strictly causally
      this.swingHighs = this.swingHighs.filter(s => s.idx === pIdx || b.high <= s.price);
      this.swingLows = this.swingLows.filter(s => s.idx === pIdx || b.low >= s.price);
    }
  }
}

function rnd(v, digits) {
  return Number(Number(v).toFixed(digits));
}

function buildGeometry({ dir, entry, rawSl, atr, spread, targetRR, digits, minAtrMult = 1.6, maxAtrMult = 3.5, minSpreadMult = 6.0 }) {
  const minRisk = Math.max(atr * minAtrMult, spread * minSpreadMult);
  const maxRisk = Math.max(minRisk * 1.15, atr * maxAtrMult);
  let rawDist = dir === 1 ? (entry - rawSl) : (rawSl - entry);
  if (!(rawDist > 0)) rawDist = minRisk;
  const dist = Math.min(maxRisk, Math.max(minRisk, rawDist));
  if (spread / dist > 0.22) return null;
  const sl = rnd(entry - dir * dist, digits);
  const tp = rnd(entry + dir * dist * targetRR, digits);
  return { entry: rnd(entry, digits), sl, tp, dist, targetRR };
}

function formatSetup({
  symbol, dir, modelId, modelName, badge, currentPrice, geom, orderType = 'market',
  pendingExpiryMin = 45, closeAtEetMinutes = 1365, cooldownMinutes = 30, lossCooldownMinutes = 30,
  now, evidence = {},
}) {
  return {
    symbol,
    tradeableSymbol: symbol,
    permitted: true,
    dir,
    dirLabel: dir === 1 ? 'BUY' : 'SELL',
    currentPrice,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name: modelName, badge },
    stagedLevel: {
      entry: geom.entry,
      sl: geom.sl,
      tp: geom.tp,
      targetRR: geom.targetRR,
      tf: 'M5',
      modelId,
      modelName,
      modelBadge: badge,
      orderType,
      pendingExpiryMinutes: pendingMinClamp(pendingExpiryMin),
      closeAtEetMinutes,
      cooldownMinutes,
      lossCooldownMinutes,
      pureBracket: true,
      skipPropTargetResolver: true,
      skipLegacyPreEntry: true,
      skipRevalidation: true,
      skipMicroBarWickCheck: true,
      skipMitigatedFriction: true,
      expiresAt: orderType === 'market' ? null : new Date(now + pendingExpiryMin * 60_000),
      evidence,
    },
  };
}

function pendingMinClamp(m) {
  return Math.max(15, Math.min(180, Number(m || 45)));
}

/**
 * Evaluates a single requested strategy (or list of strategies) on strictly causal M5/M15/H1 state.
 */
export function evaluateStrategiesForSymbol({
  sym,
  master,
  indices,
  state,
  closeCutoff,
  now,
  enabledStrategyIds,
}) {
  if (!indices || indices.m5Idx < 40 || indices.m15Idx < 25 || indices.h1Idx < 25) return [];
  const m5Bars = master.M5;
  const i = indices.m5Idx;
  const b = m5Bars[i];
  const prev = m5Bars[i - 1];
  const prev2 = m5Bars[i - 2];

  const atr = state.m5Atr14 || 0;
  const m15Atr = state.m15AdxState.atr || 0;
  if (!(atr > 0) || !(m15Atr > 0) || !(state.twap > 0)) return [];

  const eetClose = getEetTime(closeCutoff); // current bar CLOSE time in EET
  const cMin = eetClose.totalMinutes;
  if (cMin < 120 || cMin >= 1350) return []; // Skip Dead Zone & pre-rollover entry window

  const { digits, spread } = state;
  const barRange = b.high - b.low;
  const barBody = Math.abs(b.close - b.open);
  const m15Slope = state.m15Ema20Hist.length >= 5
    ? (state.m15Ema20 - state.m15Ema20Hist[state.m15Ema20Hist.length - 5]) / m15Atr
    : 0;

  const setups = [];
  const allow = (id) => enabledStrategyIds.includes(id);

  // =========================================================================
  // 1. ORB BREAKOUT / RETEST (10:00-10:30 London OR, 16:30-17:00 NY Cash OR)
  // =========================================================================
  if (allow('orb_break_retest') && barRange > 0) {
    for (const [winName, w] of Object.entries(state.orWindows)) {
      if (w.count < 4 || !Number.isFinite(w.high) || !Number.isFinite(w.low)) continue;
      // Trade during the 2h post-OR expansion window
      if (cMin <= w.endMin || cMin > w.endMin + 120) continue;
      const orWidth = w.high - w.low;
      if (orWidth < 0.75 * m15Atr || orWidth > 3.5 * m15Atr) continue;

      const orMid = (w.high + w.low) * 0.5;
      if (!w.firedBuy && b.close > w.high && prev.close <= w.high && b.close > b.open && barBody >= 0.45 * barRange && barRange >= 0.70 * atr) {
        const entryPx = b.close - w.high > 1.2 * atr ? w.high + 0.15 * atr : b.close;
        const orderType = entryPx < b.close - 0.1 * atr ? 'limit' : 'market';
        const geom = buildGeometry({ dir: 1, entry: entryPx, rawSl: Math.max(orMid, b.low - 0.25 * atr), atr, spread, targetRR: 2.0, digits, minAtrMult: 1.5, maxAtrMult: 3.2 });
        if (geom) {
          w.firedBuy = true;
          setups.push(formatSetup({ symbol: sym, dir: 1, modelId: 'orb_break_retest', modelName: 'ORB Break & Retest', badge: 'ORB', currentPrice: b.close, geom, orderType, pendingExpiryMin: 40, cooldownMinutes: 30, now, evidence: { winName, orWidth } }));
          break;
        }
      } else if (!w.firedSell && b.close < w.low && prev.close >= w.low && b.close < b.open && barBody >= 0.45 * barRange && barRange >= 0.70 * atr) {
        const entryPx = w.low - b.close > 1.2 * atr ? w.low - 0.15 * atr : b.close;
        const orderType = entryPx > b.close + 0.1 * atr ? 'limit' : 'market';
        const geom = buildGeometry({ dir: -1, entry: entryPx, rawSl: Math.min(orMid, b.high + 0.25 * atr), atr, spread, targetRR: 2.0, digits, minAtrMult: 1.5, maxAtrMult: 3.2 });
        if (geom) {
          w.firedSell = true;
          setups.push(formatSetup({ symbol: sym, dir: -1, modelId: 'orb_break_retest', modelName: 'ORB Break & Retest', badge: 'ORB', currentPrice: b.close, geom, orderType, pendingExpiryMin: 40, cooldownMinutes: 30, now, evidence: { winName, orWidth } }));
          break;
        }
      }
    }
  }

  // =========================================================================
  // 2. SESSION TWAP + EMA TREND PULLBACK (09:00 - 21:00 EET)
  // =========================================================================
  if (allow('twap_trend_pullback') && cMin >= 540 && cMin <= 1260 && barRange > 0) {
    const z = state.sessionStd > 0 ? (b.close - state.twap) / state.sessionStd : 0;
    const h1Bull = state.h1Ema20 > state.h1Ema50;
    const h1Bear = state.h1Ema20 < state.h1Ema50;
    const m15Bull = state.m15Ema20 > state.m15Ema50 && m15Slope > 0.12;
    const m15Bear = state.m15Ema20 < state.m15Ema50 && m15Slope < -0.12;

    if (h1Bull && m15Bull && state.m5Ema20 > state.m5Ema50 && b.close > state.twap && z < 2.1) {
      const pullZone = Math.max(state.m5Ema20, state.twap);
      const dipped = b.low <= pullZone + 0.20 * atr || prev.low <= pullZone + 0.15 * atr;
      const trigger = b.close > b.open && b.close > state.m5Ema9 && b.close > prev.close && (b.close - b.low) >= 0.60 * barRange;
      if (dipped && trigger) {
        const swingLow = Math.min(b.low, prev.low, prev2.low) - 0.25 * atr;
        const geom = buildGeometry({ dir: 1, entry: b.close, rawSl: swingLow, atr, spread, targetRR: 2.0, digits, minAtrMult: 1.7, maxAtrMult: 3.2 });
        if (geom) {
          setups.push(formatSetup({ symbol: sym, dir: 1, modelId: 'twap_trend_pullback', modelName: 'TWAP EMA Trend Pullback', badge: 'TTP', currentPrice: b.close, geom, orderType: 'market', cooldownMinutes: 35, now, evidence: { z, m15Slope } }));
        }
      }
    } else if (h1Bear && m15Bear && state.m5Ema20 < state.m5Ema50 && b.close < state.twap && z > -2.1) {
      const pullZone = Math.min(state.m5Ema20, state.twap);
      const spiked = b.high >= pullZone - 0.20 * atr || prev.high >= pullZone - 0.15 * atr;
      const trigger = b.close < b.open && b.close < state.m5Ema9 && b.close < prev.close && (b.high - b.close) >= 0.60 * barRange;
      if (spiked && trigger) {
        const swingHigh = Math.max(b.high, prev.high, prev2.high) + 0.25 * atr;
        const geom = buildGeometry({ dir: -1, entry: b.close, rawSl: swingHigh, atr, spread, targetRR: 2.0, digits, minAtrMult: 1.7, maxAtrMult: 3.2 });
        if (geom) {
          setups.push(formatSetup({ symbol: sym, dir: -1, modelId: 'twap_trend_pullback', modelName: 'TWAP EMA Trend Pullback', badge: 'TTP', currentPrice: b.close, geom, orderType: 'market', cooldownMinutes: 35, now, evidence: { z, m15Slope } }));
        }
      }
    }
  }

  // =========================================================================
  // 3. LIQUIDITY SWEEP RECLAIM (Session Highs/Lows + PDH/PDL + Causal Swings)
  // =========================================================================
  if (allow('liquidity_sweep_reclaim') && cMin >= 480 && cMin <= 1260 && barRange > 0) {
    const highPools = [];
    const lowPools = [];
    if (state.prevDayHigh != null) highPools.push({ id: `PDH`, price: state.prevDayHigh });
    if (state.prevDayLow != null) lowPools.push({ id: `PDL`, price: state.prevDayLow });
    if (cMin >= 485 && state.asiaHigh != null) highPools.push({ id: `AH`, price: state.asiaHigh });
    if (cMin >= 485 && state.asiaLow != null) lowPools.push({ id: `AL`, price: state.asiaLow });
    if (cMin >= 785 && state.londonHigh != null) highPools.push({ id: `LH`, price: state.londonHigh });
    if (cMin >= 785 && state.londonLow != null) lowPools.push({ id: `LL`, price: state.londonLow });
    for (const s of state.swingHighs) {
      if (i - s.idx >= 6 && i - s.idx <= 96) highPools.push({ id: `SH_${s.t}`, price: s.price });
    }
    for (const s of state.swingLows) {
      if (i - s.idx >= 6 && i - s.idx <= 96) lowPools.push({ id: `SL_${s.t}`, price: s.price });
    }

    const minSweep = Math.max(0.20 * atr, spread * 1.5);
    const bearCloseStrong = b.close < b.open && (b.high - b.close) >= 0.60 * barRange;
    const bullCloseStrong = b.close > b.open && (b.close - b.low) >= 0.60 * barRange;

    let firedSweep = false;
    if (bearCloseStrong) {
      for (const pool of highPools) {
        if (state.consumedPools.has(pool.id)) continue;
        const wickHigh = Math.max(b.high, prev.high);
        const pen = wickHigh - pool.price;
        if (pen >= minSweep && pen <= 1.8 * atr && b.close < pool.price - 0.05 * atr && prev.close <= pool.price + 0.5 * atr) {
          const geom = buildGeometry({ dir: -1, entry: b.close, rawSl: wickHigh + 0.25 * atr, atr, spread, targetRR: 2.0, digits, minAtrMult: 1.7, maxAtrMult: 3.2 });
          if (geom) {
            state.consumedPools.add(pool.id);
            setups.push(formatSetup({ symbol: sym, dir: -1, modelId: 'liquidity_sweep_reclaim', modelName: 'Liquidity Sweep Reclaim', badge: 'LSR', currentPrice: b.close, geom, orderType: 'market', cooldownMinutes: 30, now, evidence: { pool: pool.id } }));
            firedSweep = true;
            break;
          }
        }
      }
    }
    if (!firedSweep && bullCloseStrong) {
      for (const pool of lowPools) {
        if (state.consumedPools.has(pool.id)) continue;
        const wickLow = Math.min(b.low, prev.low);
        const pen = pool.price - wickLow;
        if (pen >= minSweep && pen <= 1.8 * atr && b.close > pool.price + 0.05 * atr && prev.close >= pool.price - 0.5 * atr) {
          const geom = buildGeometry({ dir: 1, entry: b.close, rawSl: wickLow - 0.25 * atr, atr, spread, targetRR: 2.0, digits, minAtrMult: 1.7, maxAtrMult: 3.2 });
          if (geom) {
            state.consumedPools.add(pool.id);
            setups.push(formatSetup({ symbol: sym, dir: 1, modelId: 'liquidity_sweep_reclaim', modelName: 'Liquidity Sweep Reclaim', badge: 'LSR', currentPrice: b.close, geom, orderType: 'market', cooldownMinutes: 30, now, evidence: { pool: pool.id } }));
            break;
          }
        }
      }
    }
  }

  // =========================================================================
  // 4. VOLATILITY SQUEEZE BREAKOUT (BB inside KC compression -> M5 release)
  // =========================================================================
  if (allow('volatility_squeeze_breakout') && cMin >= 510 && cMin <= 1230 && state.prevSqzActive && state.bbUpper && barRange >= 1.2 * atr && barRange <= 3.5 * atr) {
    if (b.close > state.bbUpper && b.close > state.m15Ema20 && b.close > b.open && barBody >= 0.50 * barRange) {
      const boxLow = Math.min(b.low, prev.low, prev2.low, m5Bars[i - 3].low, state.m5Ema20);
      const geom = buildGeometry({ dir: 1, entry: b.close, rawSl: boxLow - 0.15 * atr, atr, spread, targetRR: 2.2, digits, minAtrMult: 1.8, maxAtrMult: 3.2 });
      if (geom) {
        setups.push(formatSetup({ symbol: sym, dir: 1, modelId: 'volatility_squeeze_breakout', modelName: 'Volatility Squeeze Breakout', badge: 'SQZ', currentPrice: b.close, geom, orderType: 'market', cooldownMinutes: 45, now }));
      }
    } else if (b.close < state.bbLower && b.close < state.m15Ema20 && b.close < b.open && barBody >= 0.50 * barRange) {
      const boxHigh = Math.max(b.high, prev.high, prev2.high, m5Bars[i - 3].high, state.m5Ema20);
      const geom = buildGeometry({ dir: -1, entry: b.close, rawSl: boxHigh + 0.15 * atr, atr, spread, targetRR: 2.2, digits, minAtrMult: 1.8, maxAtrMult: 3.2 });
      if (geom) {
        setups.push(formatSetup({ symbol: sym, dir: -1, modelId: 'volatility_squeeze_breakout', modelName: 'Volatility Squeeze Breakout', badge: 'SQZ', currentPrice: b.close, geom, orderType: 'market', cooldownMinutes: 45, now }));
      }
    }
  }

  // =========================================================================
  // 5. SESSION TWAP BAND MEAN REVERSION (Non-Trend Regime |z| >= 1.9)
  // =========================================================================
  if (allow('twap_band_reversion') && cMin >= 570 && cMin <= 1230 && state.twapN >= 24 && state.sessionStd > 0 && state.m15AdxState.adx < 32 && barRange > 0) {
    const z = (b.close - state.twap) / state.sessionStd;
    const distFromTwap = Math.abs(b.close - state.twap);
    const minDist = Math.max(2.0 * atr, 8 * spread);
    if (distFromTwap >= minDist) {
      if (z <= -1.9 && z >= -3.8 && b.close > b.open && (b.close - b.low) >= 0.55 * barRange && b.close > prev.close) {
        const slAnchor = Math.min(b.low, prev.low) - 0.30 * atr;
        const geom = buildGeometry({ dir: 1, entry: b.close, rawSl: slAnchor, atr, spread, targetRR: 1.8, digits, minAtrMult: 1.7, maxAtrMult: 3.0 });
        if (geom && (state.twap - b.close) >= 1.2 * geom.dist) {
          setups.push(formatSetup({ symbol: sym, dir: 1, modelId: 'twap_band_reversion', modelName: 'TWAP Band Reversion', badge: 'TBR', currentPrice: b.close, geom, orderType: 'market', cooldownMinutes: 45, now, evidence: { z, adx: state.m15AdxState.adx } }));
        }
      } else if (z >= 1.9 && z <= 3.8 && b.close < b.open && (b.high - b.close) >= 0.55 * barRange && b.close < prev.close) {
        const slAnchor = Math.max(b.high, prev.high) + 0.30 * atr;
        const geom = buildGeometry({ dir: -1, entry: b.close, rawSl: slAnchor, atr, spread, targetRR: 1.8, digits, minAtrMult: 1.7, maxAtrMult: 3.0 });
        if (geom && (b.close - state.twap) >= 1.2 * geom.dist) {
          setups.push(formatSetup({ symbol: sym, dir: -1, modelId: 'twap_band_reversion', modelName: 'TWAP Band Reversion', badge: 'TBR', currentPrice: b.close, geom, orderType: 'market', cooldownMinutes: 45, now, evidence: { z, adx: state.m15AdxState.adx } }));
        }
      }
    }
  }

  // =========================================================================
  // 6. M5 DISPLACEMENT FVG PULLBACK (Virgin FVG aligned with M15 EMA + TWAP)
  // =========================================================================
  if (allow('m5_fvg_displacement_pullback') && cMin >= 540 && cMin <= 1230) {
    const midRange = prev.high - prev.low;
    const midBody = Math.abs(prev.close - prev.open);
    if (midRange >= 1.1 * atr && midBody >= 0.55 * midRange) {
      // Bullish FVG: prev2.high < b.low
      const bullGap = b.low - prev2.high;
      if (bullGap >= Math.max(0.25 * atr, spread * 1.2) && prev.close > prev.open && state.m15Ema20 > state.m15Ema50 && b.close > state.twap) {
        const entryPx = b.low - 0.20 * bullGap; // limit near proximal edge
        const slAnchor = Math.min(prev2.low, prev.low) - 0.15 * atr;
        const geom = buildGeometry({ dir: 1, entry: entryPx, rawSl: slAnchor, atr, spread, targetRR: 2.0, digits, minAtrMult: 1.6, maxAtrMult: 3.0 });
        if (geom) {
          setups.push(formatSetup({ symbol: sym, dir: 1, modelId: 'm5_fvg_displacement_pullback', modelName: 'M5 Displacement FVG', badge: 'FVG', currentPrice: b.close, geom, orderType: 'limit', pendingExpiryMin: 45, cooldownMinutes: 30, now, evidence: { bullGap } }));
        }
      }
      // Bearish FVG: b.high < prev2.low
      const bearGap = prev2.low - b.high;
      if (bearGap >= Math.max(0.25 * atr, spread * 1.2) && prev.close < prev.open && state.m15Ema20 < state.m15Ema50 && b.close < state.twap) {
        const entryPx = b.high + 0.20 * bearGap;
        const slAnchor = Math.max(prev2.high, prev.high) + 0.15 * atr;
        const geom = buildGeometry({ dir: -1, entry: entryPx, rawSl: slAnchor, atr, spread, targetRR: 2.0, digits, minAtrMult: 1.6, maxAtrMult: 3.0 });
        if (geom) {
          setups.push(formatSetup({ symbol: sym, dir: -1, modelId: 'm5_fvg_displacement_pullback', modelName: 'M5 Displacement FVG', badge: 'FVG', currentPrice: b.close, geom, orderType: 'limit', pendingExpiryMin: 45, cooldownMinutes: 30, now, evidence: { bearGap } }));
        }
      }
    }
  }

  return setups;
}
