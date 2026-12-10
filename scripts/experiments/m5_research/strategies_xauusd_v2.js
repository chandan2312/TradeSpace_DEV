import { getEetDayOfWeek, getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const XAUUSD_V2_IDS = [
  'xau_h1_3bar_pb',
  'xau_h4_don10_bo',
  'xau_h1_sqz_bo',
  'xau_h1_pdl_sweep_long',
  'xau_comex_1545_wide',
  'xau_d1_rsi2_long',
];

export const XAUUSD_LOCKED_IDS = [
  'xau_h1_3bar_pb',
  'xau_h4_don10_bo',
  'xau_comex_1545_wide',
  'xau_d1_rsi2_long',
];

function rnd(v, d = 2) { return Number(Number(v).toFixed(d)); }
function bodyPct(b) { const r = b.high - b.low; return r > 0 ? Math.abs(b.close - b.open) / r : 0; }
function calcEmaSeries(bars, span) {
  const k = 2 / (span + 1);
  let e = null;
  const out = [];
  for (let i = 0; i < bars.length; i++) {
    const c = bars[i].close;
    e = e == null ? c : (c * k + e * (1 - k));
    out.push(e);
  }
  return out;
}
function calcRsi2Last(closes) {
  if (closes.length < 15) return NaN;
  let avgG = 0, avgL = 0;
  for (let i = Math.max(1, closes.length - 30); i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = 0.5 * (d > 0 ? d : 0) + 0.5 * avgG;
    avgL = 0.5 * (d < 0 ? -d : 0) + 0.5 * avgL;
  }
  if (avgL < 1e-8) return 100;
  return 100 - 100 / (1 + avgG / avgL);
}
function calcAtr14(bars) {
  if (bars.length < 15) return 0;
  let sum = 0;
  for (let i = bars.length - 14; i < bars.length; i++) {
    const b = bars[i], pb = bars[i - 1];
    sum += Math.max(b.high - b.low, Math.abs(b.high - pb.close), Math.abs(b.low - pb.close));
  }
  return sum / 14;
}
function bbWidthAt(bars, endIdx, period = 20) {
  if (endIdx < period - 1) return NaN;
  let s = 0;
  for (let i = endIdx - period + 1; i <= endIdx; i++) s += bars[i].close;
  const m = s / period;
  if (!(m > 0)) return NaN;
  let v = 0;
  for (let i = endIdx - period + 1; i <= endIdx; i++) { const d = bars[i].close - m; v += d * d; }
  const sd = Math.sqrt(v / period);
  return (4 * sd) / m;
}

function buildGeom({ dir, entry, rawSl, minRisk, maxRisk, spread, digits }) {
  let dist = dir === 1 ? (entry - rawSl) : (rawSl - entry);
  if (!(dist > 0)) dist = minRisk;
  dist = Math.min(maxRisk, Math.max(minRisk, dist));
  if (spread / dist > 0.16) return null;
  return {
    entry: rnd(entry, digits),
    sl: rnd(entry - dir * dist, digits),
    tp: rnd(entry + dir * dist * 4.0, digits),
    dist,
  };
}

function makeSetup({ symbol, dir, modelId, tf = 'H1', currentPrice, geom, usePartials = true, digits, closeAtEetMinutes = 0, cooldown = 180 }) {
  const staged = {
    entry: geom.entry,
    sl: geom.sl,
    tp: geom.tp,
    targetRR: usePartials ? 4.0 : 2.0,
    tf,
    modelId,
    orderType: 'market',
    pendingExpiryMinutes: 5,
    closeAtEetMinutes,
    cooldownMinutes: cooldown,
    lossCooldownMinutes: cooldown,
    skipPropTargetResolver: true,
    skipLegacyPreEntry: true,
    skipRevalidation: true,
    skipMicroBarWickCheck: true,
    skipMitigatedFriction: true,
    expiresAt: null,
    evidence: { usePartialExits: usePartials },
  };
  if (usePartials) {
    const tp1 = rnd(geom.entry + dir * geom.dist * 1.5, digits);
    const tp2 = rnd(geom.entry + dir * geom.dist * 2.5, digits);
    const tp3 = rnd(geom.entry + dir * geom.dist * 4.0, digits);
    staged.pureBracket = false;
    staged.usePartialExits = true;
    staged.tp = tp3;
    staged.targets = [
      { id: 'tp1', price: tp1, fraction: 0.40, rr: 1.5, kind: 'partial_tp1' },
      { id: 'tp2', price: tp2, fraction: 0.30, rr: 2.5, kind: 'partial_tp2' },
      { id: 'runner', price: tp3, fraction: 0.30, rr: 4.0, kind: 'target' },
    ];
  } else {
    staged.pureBracket = true;
  }
  return {
    symbol,
    tradeableSymbol: symbol,
    permitted: true,
    dir,
    dirLabel: dir === 1 ? 'BUY' : 'SELL',
    currentPrice,
    opportunityScore: 85,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId },
    stagedLevel: staged,
  };
}

export class XauusdV2State {
  constructor(sym = 'XAUUSD', digits = 2, spread = 0.25) {
    this.symbol = sym;
    this.digits = digits;
    this.spread = spread;
    this.lastM15Idx = -1;
    this.lastH1Idx = -1;
    this.lastH4Idx = -1;
    this.lastD1Idx = -1;
    this.d1Ctx = null;
    this.h4Ctx = null;
    this.curDayKey = null;
    this.firedToday = new Set();
    this.lastH1Fired = new Map();
  }
}

export function evaluateXauusdV2({
  sym = 'XAUUSD', master, indices, state, closeCutoff, now, enabledIds = XAUUSD_V2_IDS, usePartials = true,
}) {
  if (!indices || indices.m15Idx < 40 || indices.h1Idx < 145 || indices.h4Idx < 50 || indices.d1Idx < 50) return [];
  const dow = getEetDayOfWeek(closeCutoff);
  if (dow === 0 || dow === 6) return [];

  const dayKey = getTradingDayKey(closeCutoff);
  if (state.curDayKey !== dayKey) {
    state.curDayKey = dayKey;
    state.firedToday.clear();
  }

  // Strictly causal D1 context
  if (indices.d1Idx !== state.lastD1Idx) {
    state.lastD1Idx = indices.d1Idx;
    const d1Slice = master.D1.slice(Math.max(0, indices.d1Idx - 179), indices.d1Idx + 1);
    const e20 = calcEmaSeries(d1Slice, 20).at(-1);
    const e50 = calcEmaSeries(d1Slice, 50).at(-1);
    const rsi2 = calcRsi2Last(d1Slice.map(b => b.close));
    let trSum = 0;
    const atrBars = d1Slice.slice(-11);
    for (let k = 1; k < atrBars.length; k++) {
      const b = atrBars[k], pc = atrBars[k - 1].close;
      trSum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    }
    const dAtr10 = atrBars.length > 1 ? trSum / (atrBars.length - 1) : 0;
    const lastD = d1Slice.at(-1);
    state.d1Ctx = { pdh: lastD.high, pdl: lastD.low, pdc: lastD.close, e20, e50, rsi2, dAtr10 };
  }

  // Strictly causal H4 context
  if (indices.h4Idx !== state.lastH4Idx) {
    state.lastH4Idx = indices.h4Idx;
    const h4Slice = master.H4.slice(Math.max(0, indices.h4Idx - 179), indices.h4Idx + 1);
    const e20 = calcEmaSeries(h4Slice, 20).at(-1);
    const e50 = calcEmaSeries(h4Slice, 50).at(-1);
    // Previous 10 completed H4 highs/lows before h4Slice.at(-1) (matches h4.shift(1).rolling(10))
    const prev10 = h4Slice.slice(-11, -1);
    const hh10 = Math.max(...prev10.map(b => b.high));
    const ll10 = Math.min(...prev10.map(b => b.low));
    state.h4Ctx = { e20, e50, hh10, ll10 };
  }

  const dc = state.d1Ctx;
  const hc4 = state.h4Ctx;
  if (!dc || !hc4 || !(dc.dAtr10 > 0)) return [];

  const allow = (id) => enabledIds.includes(id);
  const { digits, spread } = state;
  const d1Up = dc.pdc > dc.e20 && dc.e20 > dc.e50;
  const d1Down = dc.pdc < dc.e20 && dc.e20 < dc.e50;
  const setups = [];

  // H1-driven structural models (evaluated strictly once on closed H1 bar)
  if (indices.h1Idx !== state.lastH1Idx) {
    state.lastH1Idx = indices.h1Idx;
    const j = indices.h1Idx;
    const h1All = master.H1;
    if (h1All[j].t + 3600 > closeCutoff) throw new Error('Causal H1 breach on XAUUSD');

    const h1Win = h1All.slice(Math.max(0, j - 150), j + 1);
    const bar = h1Win.at(-1), p1 = h1Win.at(-2), p2 = h1Win.at(-3), p3 = h1Win.at(-4);
    const h1Atr = calcAtr14(h1Win);
    if (bar && p1 && p2 && p3 && h1Atr > 0) {
      const openHm = getEetTime(bar.t).totalMinutes;
      const bp = bodyPct(bar);
      const dispBull = bar.close > bar.open && bp >= 0.50 && (bar.close - bar.open) >= 0.7 * h1Atr;
      const dispBear = bar.close < bar.open && bp >= 0.50 && (bar.open - bar.close) >= 0.7 * h1Atr;
      const h4Up = bar.close > hc4.e20 && hc4.e20 > hc4.e50;
      const h4Down = bar.close < hc4.e20 && hc4.e20 < hc4.e50;

      // 1. XG3b: H1 3-Bar Pullback during London+NY (08:00-19:00 EET bar OPEN)
      if (allow('xau_h1_3bar_pb') && openHm >= 480 && openHm <= 1140) {
        const pbBull = d1Up && h4Up && p1.close < p1.open && p2.close < p2.open && bar.close > p1.high && bar.close > bar.open && bp >= 0.50;
        const pbBear = d1Down && h4Down && p1.close > p1.open && p2.close > p2.open && bar.close < p1.low && bar.close < bar.open && bp >= 0.50;
        const dir = pbBull ? 1 : (pbBear ? -1 : 0);
        if (dir !== 0) {
          const rawSl = dir === 1 ? Math.min(bar.low, p1.low, p2.low) : Math.max(bar.high, p1.high, p2.high);
          const minR = Math.max(0.65 * dc.dAtr10, spread * 7.5);
          const geom = buildGeom({ dir, entry: bar.close, rawSl, minRisk: minR, maxRisk: Math.max(minR * 1.3, 1.25 * dc.dAtr10), spread, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_h1_3bar_pb', tf: 'H1', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 }));
        }
      }

      // 2. XG2: H4 Donchian 10 Breakout on H1 Close in D1 Trend
      if (allow('xau_h4_don10_bo')) {
        let dir = 0;
        if (d1Up && bar.close > hc4.hh10 && p1.close <= hc4.hh10 && dispBull) dir = 1;
        else if (d1Down && bar.close < hc4.ll10 && p1.close >= hc4.ll10 && dispBear) dir = -1;
        if (dir !== 0) {
          const r = 0.90 * dc.dAtr10;
          const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.5 * dc.dAtr10, spread, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_h4_don10_bo', tf: 'H1', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 240 }));
        }
      }

      // 3. XG8: H1 Bollinger Bandwidth Squeeze Breakout (<25th pct over prior 120 H1 bars)
      if (allow('xau_h1_sqz_bo') && h1Win.length >= 145) {
        const wPrev = bbWidthAt(h1Win, h1Win.length - 2, 20);
        const wHist = [];
        for (let q = h1Win.length - 121; q < h1Win.length - 1; q++) {
          const wq = bbWidthAt(h1Win, q, 20);
          if (Number.isFinite(wq)) wHist.push(wq);
        }
        if (Number.isFinite(wPrev) && wHist.length >= 80) {
          wHist.sort((a, b) => a - b);
          const q25 = wHist[Math.floor(wHist.length * 0.25)];
          if (wPrev < q25) {
            const hh10 = Math.max(...h1Win.slice(-11, -1).map(b => b.high));
            const ll10 = Math.min(...h1Win.slice(-11, -1).map(b => b.low));
            let dir = 0;
            if (d1Up && bar.close > hh10 && dispBull) dir = 1;
            else if (d1Down && bar.close < ll10 && dispBear) dir = -1;
            if (dir !== 0) {
              const r = 0.70 * dc.dAtr10;
              const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.3 * dc.dAtr10, spread, digits });
              if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_h1_sqz_bo', tf: 'H1', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 240 }));
            }
          }
        }
      }

      // 4. XG9: H1 PDL Sweep + Bullish Displacement Reclaim (Long-Only, 08:00-19:00 EET)
      if (allow('xau_h1_pdl_sweep_long') && openHm >= 480 && openHm <= 1140) {
        const wl = Math.min(bar.low, p1.low, p2.low, p3.low);
        if (wl < dc.pdl && bar.close > dc.pdl && dispBull && (j - (state.lastH1Fired.get('pdl_sw') ?? -99)) >= 4) {
          const minR = Math.max(0.55 * dc.dAtr10, spread * 7.5);
          const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: wl, minRisk: minR, maxRisk: Math.max(minR * 1.3, 1.15 * dc.dAtr10), spread, digits });
          if (geom) {
            state.lastH1Fired.set('pdl_sw', j);
            setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_h1_pdl_sweep_long', tf: 'H1', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 240 }));
          }
        }
      }

      // 5. XG10: D1 Uptrend RSI2 < 15 London Open Buy (09:00 EET bar OPEN)
      if (allow('xau_d1_rsi2_long') && openHm === 540 && dc.pdc > dc.e50 && Number.isFinite(dc.rsi2) && dc.rsi2 < 15) {
        const r = 0.85 * dc.dAtr10;
        const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: bar.close - r, minRisk: r, maxRisk: 1.4 * dc.dAtr10, spread, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_d1_rsi2_long', tf: 'H1', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 240 }));
      }
    }
  }

  // M15-driven COMEX 15:45 with 0.65 * D1_ATR wide stop
  if (allow('xau_comex_1545_wide') && indices.m15Idx !== state.lastM15Idx) {
    state.lastM15Idx = indices.m15Idx;
    const bar = master.M15[indices.m15Idx];
    const openHm = getEetTime(bar.t).totalMinutes;
    if (openHm === 945 && !state.firedToday.has('c1545') && bodyPct(bar) >= 0.52) {
      let dir = 0;
      if (d1Up && bar.close > bar.open) dir = 1;
      else if (d1Down && bar.close < bar.open) dir = -1;
      if (dir !== 0) {
        state.firedToday.add('c1545');
        const r = 0.65 * dc.dAtr10;
        const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.2 * dc.dAtr10, spread, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_comex_1545_wide', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 }));
      }
    }
  }

  return setups;
}
