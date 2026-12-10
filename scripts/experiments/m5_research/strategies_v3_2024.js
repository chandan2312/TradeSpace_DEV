import { getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const STRATEGY_V3_IDS = [
  'cash_twap_trend_pullback',
  'rsi3_trend_flush_reclaim',
  'm15_donchian_breakout',
  'm15_major_sweep_reclaim',
  'm15_squeeze_breakout_cash',
  'm15_donchian_pullback_adx',
];

const NATIVE_CASH_WINDOW = {
  NAS100: [900, 1290],  // 15:00 - 21:30 EET (US pre-NY + NY cash + PM)
  SP500:  [900, 1290],
  DJ30:   [900, 1290],
  GER40:  [540, 1080],  // 09:00 - 18:00 EET (Frankfurt + Xetra + US overlap)
  XAUUSD: [510, 1260],  // 08:30 - 21:00 EET (London + NY Metals)
  BTCUSD: [360, 1320],  // 06:00 - 22:00 EET (Active global liquidity)
};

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

export class CausalV3State {
  constructor(symbol, digits = 2, spread = 1.0) {
    this.symbol = symbol;
    this.digits = digits;
    this.spread = spread;
    this.m5Ptr = -1; this.m15Ptr = -1; this.h1Ptr = -1;
    this.newM15 = false;

    this.m5Ema9 = null; this.m5Ema20 = null; this.m5Ema50 = null;
    this.m5Atr14 = null; this.m5TrRing = [];
    // Wilder RSI(3) on M5
    this.m5RsiGain = 0; this.m5RsiLoss = 0; this.m5RsiN = 0; this.m5Rsi3 = 50; this.prevM5Rsi3 = 50;

    this.m15Ema20 = null; this.m15Ema50 = null; this.m15Ema20Hist = [];
    this.m15CloseRing = []; this.m15HighRing = []; this.m15LowRing = [];
    this.m15DonchianHigh20 = null; this.m15DonchianLow20 = null;
    this.m15SqzLen = 0; this.m15PrevSqz = false;
    this.m15BbUp = null; this.m15BbLo = null;
    this.m15AdxState = { count: 0, trSum: 0, pDmSum: 0, mDmSum: 0, atr: 0, adx: 20, dxSum: 0, dxCount: 0, trSmooth: null, pDmSmooth: null, mDmSmooth: null };
    this.m15SwingHighs = []; this.m15SwingLows = [];

    this.h1Ema20 = null; this.h1Ema50 = null; this.h1Atr14 = null;

    this.curDayKey = null;
    this.curDayHigh = -Infinity; this.curDayLow = Infinity;
    this.prevDayHigh = null; this.prevDayLow = null;
    this.sumTp = 0; this.sumTpSq = 0; this.twapN = 0; this.twap = null; this.sessionStd = 0;
    this.asiaHigh = null; this.asiaLow = null;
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

      // Prior 20-bar Donchian high/low (BEFORE adding current bar!)
      if (this.m15HighRing.length === 20) {
        this.m15DonchianHigh20 = Math.max(...this.m15HighRing);
        this.m15DonchianLow20 = Math.min(...this.m15LowRing);
      }
      this.m15HighRing.push(b.high); if (this.m15HighRing.length > 20) this.m15HighRing.shift();
      this.m15LowRing.push(b.low); if (this.m15LowRing.length > 20) this.m15LowRing.shift();

      this.m15CloseRing.push(b.close); if (this.m15CloseRing.length > 20) this.m15CloseRing.shift();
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

      if (i >= 4) {
        const pIdx = i - 2, p = m15Bars[pIdx];
        if (p.high > m15Bars[pIdx - 1].high && p.high > m15Bars[pIdx - 2].high && p.high >= m15Bars[pIdx + 1].high && p.high > m15Bars[pIdx + 2].high) {
          this.m15SwingHighs.push({ price: p.high, t: p.t, idx: pIdx });
          if (this.m15SwingHighs.length > 6) this.m15SwingHighs.shift();
        }
        if (p.low < m15Bars[pIdx - 1].low && p.low < m15Bars[pIdx - 2].low && p.low <= m15Bars[pIdx + 1].low && p.low < m15Bars[pIdx + 2].low) {
          this.m15SwingLows.push({ price: p.low, t: p.t, idx: pIdx });
          if (this.m15SwingLows.length > 6) this.m15SwingLows.shift();
        }
        this.m15SwingHighs = this.m15SwingHighs.filter(s => s.idx === pIdx || b.high <= s.price);
        this.m15SwingLows = this.m15SwingLows.filter(s => s.idx === pIdx || b.low >= s.price);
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
    const b = bars[i], prev = i > 0 ? bars[i - 1] : null;
    this.m5Ema9 = updateEma(this.m5Ema9, b.close, 9);
    this.m5Ema20 = updateEma(this.m5Ema20, b.close, 20);
    this.m5Ema50 = updateEma(this.m5Ema50, b.close, 50);

    const tr = prev ? Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close)) : (b.high - b.low);
    this.m5TrRing.push(tr); if (this.m5TrRing.length > 14) this.m5TrRing.shift();
    if (i > 0) this.m5Atr14 = this.m5Atr14 == null ? tr : ((this.m5Atr14 * 13 + tr) / 14);

    if (prev) {
      const chg = b.close - prev.close;
      const gain = chg > 0 ? chg : 0;
      const loss = chg < 0 ? -chg : 0;
      this.prevM5Rsi3 = this.m5Rsi3;
      this.m5RsiN++;
      if (this.m5RsiN <= 3) {
        this.m5RsiGain += gain / 3;
        this.m5RsiLoss += loss / 3;
      } else {
        this.m5RsiGain = (this.m5RsiGain * 2 + gain) / 3;
        this.m5RsiLoss = (this.m5RsiLoss * 2 + loss) / 3;
      }
      if (this.m5RsiN >= 3) {
        this.m5Rsi3 = this.m5RsiLoss === 0 ? 100 : (100 - 100 / (1 + this.m5RsiGain / this.m5RsiLoss));
      }
    }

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
  }
}

function rnd(v, d) { return Number(Number(v).toFixed(d)); }

function buildGeometry({ dir, entry, rawSl, atrRef, spread, targetRR, digits, minMult = 1.3, maxMult = 2.8, minSpreadMult = 7.0 }) {
  const minRisk = Math.max(atrRef * minMult, spread * minSpreadMult);
  const maxRisk = Math.max(minRisk * 1.15, atrRef * maxMult);
  let rawDist = dir === 1 ? (entry - rawSl) : (rawSl - entry);
  if (!(rawDist > 0)) rawDist = minRisk;
  const dist = Math.min(maxRisk, Math.max(minRisk, rawDist));
  if (spread / dist > 0.16) return null;
  return {
    entry: rnd(entry, digits),
    sl: rnd(entry - dir * dist, digits),
    tp: rnd(entry + dir * dist * targetRR, digits),
    dist,
    targetRR,
  };
}

function makeSetup({ symbol, dir, modelId, name, badge, tf = 'M5', currentPrice, geom, cooldownMinutes = 45, closeAtEetMinutes = 1365 }) {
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

export function evaluateStrategiesV3({ sym, master, indices, state, closeCutoff, enabledStrategyIds }) {
  if (!indices || indices.m5Idx < 40 || indices.m15Idx < 25 || indices.h1Idx < 25) return [];
  const m5Bars = master.M5, m15Bars = master.M15;
  const i = indices.m5Idx, j = indices.m15Idx;
  const b = m5Bars[i], prev = m5Bars[i - 1], m15b = m15Bars[j], m15p = m15Bars[j - 1];

  const m5Atr = state.m5Atr14 || 0;
  const m15Atr = state.m15AdxState.atr || 0;
  if (!(m5Atr > 0) || !(m15Atr > 0) || !(state.twap > 0)) return [];

  const cMin = getEetTime(closeCutoff).totalMinutes;
  const [winStart, winEnd] = NATIVE_CASH_WINDOW[sym] || [540, 1260];
  if (cMin < winStart || cMin > winEnd) return [];

  const { digits, spread } = state;
  const barRange = b.high - b.low;
  const allow = (id) => enabledStrategyIds.includes(id);
  const m15Slope = state.m15Ema20Hist.length >= 5 ? (state.m15Ema20 - state.m15Ema20Hist[state.m15Ema20Hist.length - 5]) / m15Atr : 0;
  const setups = [];

  // 1. NATIVE CASH TWAP + EMA TREND PULLBACK
  if (allow('cash_twap_trend_pullback') && barRange > 0) {
    const z = state.sessionStd > 0 ? (b.close - state.twap) / state.sessionStd : 0;
    if (state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && m15Slope > 0.15 && state.m5Ema20 > state.m5Ema50 && b.close > state.twap && z < 2.0) {
      const pullZone = Math.max(state.m5Ema20, state.twap);
      if ((b.low <= pullZone + 0.25 * m5Atr || prev.low <= pullZone + 0.15 * m5Atr) && b.close > b.open && b.close > state.m5Ema9 && b.close > prev.close && (b.close - b.low) >= 0.58 * barRange) {
        const geom = buildGeometry({ dir: 1, entry: b.close, rawSl: Math.min(b.low, prev.low, m5Bars[i - 2].low) - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'cash_twap_trend_pullback', name: 'Cash TWAP Trend Pullback', badge: 'CTW', currentPrice: b.close, geom, cooldownMinutes: 45 }));
      }
    } else if (state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && m15Slope < -0.15 && state.m5Ema20 < state.m5Ema50 && b.close < state.twap && z > -2.0) {
      const pullZone = Math.min(state.m5Ema20, state.twap);
      if ((b.high >= pullZone - 0.25 * m5Atr || prev.high >= pullZone - 0.15 * m5Atr) && b.close < b.open && b.close < state.m5Ema9 && b.close < prev.close && (b.high - b.close) >= 0.58 * barRange) {
        const geom = buildGeometry({ dir: -1, entry: b.close, rawSl: Math.max(b.high, prev.high, m5Bars[i - 2].high) + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'cash_twap_trend_pullback', name: 'Cash TWAP Trend Pullback', badge: 'CTW', currentPrice: b.close, geom, cooldownMinutes: 45 }));
      }
    }
  }

  // 2. RSI(3) TREND FLUSH RECLAIM (Connors-style short-term oversold flush in H1/M15 trend)
  if (allow('rsi3_trend_flush_reclaim') && barRange > 0 && state.m5RsiN >= 5) {
    if (state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && b.close > state.h1Ema50) {
      if (state.prevM5Rsi3 <= 18 && b.close > b.open && b.close > prev.high && (b.close - b.low) >= 0.55 * barRange) {
        const geom = buildGeometry({ dir: 1, entry: b.close, rawSl: Math.min(b.low, prev.low, m5Bars[i - 2].low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'rsi3_trend_flush_reclaim', name: 'RSI3 Trend Flush Reclaim', badge: 'R3F', currentPrice: b.close, geom, cooldownMinutes: 45 }));
      }
    } else if (state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && b.close < state.h1Ema50) {
      if (state.prevM5Rsi3 >= 82 && b.close < b.open && b.close < prev.low && (b.high - b.close) >= 0.55 * barRange) {
        const geom = buildGeometry({ dir: -1, entry: b.close, rawSl: Math.max(b.high, prev.high, m5Bars[i - 2].high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'rsi3_trend_flush_reclaim', name: 'RSI3 Trend Flush Reclaim', badge: 'R3F', currentPrice: b.close, geom, cooldownMinutes: 45 }));
      }
    }
  }

  // 3. M15 DONCHIAN 20-BAR BREAKOUT + H1 ALIGNMENT
  if (allow('m15_donchian_breakout') && state.newM15 && state.m15DonchianHigh20 != null && state.m15AdxState.adx >= 20) {
    const r = m15b.high - m15b.low;
    const body = Math.abs(m15b.close - m15b.open);
    if (r >= 0.9 * m15Atr && r <= 2.8 * m15Atr && body >= 0.50 * r) {
      if (m15b.close > state.m15DonchianHigh20 && m15p.close <= state.m15DonchianHigh20 && m15b.close > state.h1Ema20 && state.h1Ema20 > state.h1Ema50) {
        const geom = buildGeometry({ dir: 1, entry: m15b.close, rawSl: Math.min(m15b.low, m15p.low, state.m15Ema20) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_donchian_breakout', name: 'M15 Donchian Breakout', badge: 'DC15', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 75 }));
      } else if (m15b.close < state.m15DonchianLow20 && m15p.close >= state.m15DonchianLow20 && m15b.close < state.h1Ema20 && state.h1Ema20 < state.h1Ema50) {
        const geom = buildGeometry({ dir: -1, entry: m15b.close, rawSl: Math.max(m15b.high, m15p.high, state.m15Ema20) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_donchian_breakout', name: 'M15 Donchian Breakout', badge: 'DC15', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 75 }));
      }
    }
  }

  // 4. M15 MAJOR SWEEP RECLAIM (M15 bar sweeps PDH/PDL, Asia H/L, or M15 swings & reclaims)
  if (allow('m15_major_sweep_reclaim') && state.newM15) {
    const m15r = m15b.high - m15b.low;
    if (m15r > 0) {
      const highPools = [], lowPools = [];
      if (state.prevDayHigh != null) highPools.push({ id: 'PDH', price: state.prevDayHigh });
      if (state.prevDayLow != null) lowPools.push({ id: 'PDL', price: state.prevDayLow });
      if (cMin >= 485 && state.asiaHigh != null) highPools.push({ id: 'AH', price: state.asiaHigh });
      if (cMin >= 485 && state.asiaLow != null) lowPools.push({ id: 'AL', price: state.asiaLow });
      for (const s of state.m15SwingHighs) if (j - s.idx >= 4 && j - s.idx <= 64) highPools.push({ id: `M15H_${s.t}`, price: s.price });
      for (const s of state.m15SwingLows) if (j - s.idx >= 4 && j - s.idx <= 64) lowPools.push({ id: `M15L_${s.t}`, price: s.price });

      const minSweep = Math.max(0.18 * m15Atr, spread * 2.0);
      if (m15b.close < m15b.open && (m15b.high - m15b.close) >= 0.55 * m15r) {
        for (const p of highPools) {
          if (state.consumedPools.has(p.id)) continue;
          const wk = Math.max(m15b.high, m15p.high), pen = wk - p.price;
          if (pen >= minSweep && pen <= 1.8 * m15Atr && m15b.close < p.price - 0.05 * m15Atr) {
            const geom = buildGeometry({ dir: -1, entry: m15b.close, rawSl: wk + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.35 });
            if (geom) { state.consumedPools.add(p.id); setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_major_sweep_reclaim', name: 'M15 Major Sweep Reclaim', badge: 'MSR', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 60 })); break; }
          }
        }
      } else if (m15b.close > m15b.open && (m15b.close - m15b.low) >= 0.55 * m15r) {
        for (const p of lowPools) {
          if (state.consumedPools.has(p.id)) continue;
          const wk = Math.min(m15b.low, m15p.low), pen = p.price - wk;
          if (pen >= minSweep && pen <= 1.8 * m15Atr && m15b.close > p.price + 0.05 * m15Atr) {
            const geom = buildGeometry({ dir: 1, entry: m15b.close, rawSl: wk - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.35 });
            if (geom) { state.consumedPools.add(p.id); setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_major_sweep_reclaim', name: 'M15 Major Sweep Reclaim', badge: 'MSR', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 60 })); break; }
          }
        }
      }
    }
  }

  // 5. M15 SQUEEZE EXPANSION (NATIVE CASH)
  if (allow('m15_squeeze_breakout_cash') && state.newM15 && state.m15PrevSqz && state.m15BbUp) {
    const r = m15b.high - m15b.low, body = Math.abs(m15b.close - m15b.open);
    if (r >= 1.1 * m15Atr && r <= 3.0 * m15Atr && body >= 0.50 * r) {
      if (m15b.close > state.m15BbUp && m15b.close > state.h1Ema20 && m15b.close > m15b.open) {
        const geom = buildGeometry({ dir: 1, entry: m15b.close, rawSl: Math.min(m15b.low, m15p.low, state.m15Ema20) - 0.15 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.35 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_squeeze_breakout_cash', name: 'M15 Squeeze Breakout', badge: 'SQ15', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 60 }));
      } else if (m15b.close < state.m15BbLo && m15b.close < state.h1Ema20 && m15b.close < m15b.open) {
        const geom = buildGeometry({ dir: -1, entry: m15b.close, rawSl: Math.max(m15b.high, m15p.high, state.m15Ema20) + 0.15 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.35 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_squeeze_breakout_cash', name: 'M15 Squeeze Breakout', badge: 'SQ15', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 60 }));
      }
    }
  }

  // 6. M15 DONCHIAN / EMA TREND PULLBACK WITH ADX >= 22 (NATIVE CASH)
  if (allow('m15_donchian_pullback_adx') && state.newM15 && state.m15AdxState.adx >= 22) {
    const r = m15b.high - m15b.low;
    if (r > 0 && state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && m15Slope > 0.15) {
      if ((m15b.low <= state.m15Ema20 + 0.2 * m15Atr || m15p.low <= state.m15Ema20 + 0.15 * m15Atr) && m15b.close > m15b.open && m15b.close > state.m15Ema20 && m15b.close > m15p.close) {
        const geom = buildGeometry({ dir: 1, entry: m15b.close, rawSl: Math.min(m15b.low, m15p.low) - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.35 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_donchian_pullback_adx', name: 'M15 ADX Pullback', badge: 'AP15', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 60 }));
      }
    } else if (r > 0 && state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && m15Slope < -0.15) {
      if ((m15b.high >= state.m15Ema20 - 0.2 * m15Atr || m15p.high >= state.m15Ema20 - 0.15 * m15Atr) && m15b.close < m15b.open && m15b.close < state.m15Ema20 && m15b.close < m15p.close) {
        const geom = buildGeometry({ dir: -1, entry: m15b.close, rawSl: Math.max(m15b.high, m15p.high) + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.35 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_donchian_pullback_adx', name: 'M15 ADX Pullback', badge: 'AP15', tf: 'M15', currentPrice: m15b.close, geom, cooldownMinutes: 60 }));
      }
    }
  }

  return setups;
}
