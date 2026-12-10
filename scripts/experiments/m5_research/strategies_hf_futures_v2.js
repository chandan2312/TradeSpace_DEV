import { getEetDayOfWeek, getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const HF_V2_XAU_IDS = [
  'xau_d1_rsi2_long',
  'xau_h1_don10_bull_br22',
  'xau_h1_don10_bull_part',
  'xau_h1_ema20_pb_bull_p',
  'xau_h1_wk_low_swp_long',
  'xau_h1_pdhl_2bar_acc_br2',
];

export const HF_V2_BTC_IDS = [
  'btc_h1_3bar_pb_bull_p',
  'btc_h1_don10_bull_22',
  'btc_h1_rsi18_rec_bull',
  'btc_h4_don10_bo_wkdy',
];

export const HF_V2_IX_IDS = [
  'ix_h1_don10_bull_part',
  'ix_h1_ema20_pb_bull_p',
  'ix_m15_3bar_pb_rth_bull_p',
  'ix_m30_ema20_pb_d1up_p',
  'ix_m30_ema20_pb_d1up_18',
  'ix_m30_3bar_pb_d1up_18',
];

// Permanently frozen strictly AFTER V2 IS screening, 1m verification, & risk-parity DD optimization (<2025), BEFORE Step 6 Blind OOS!
export const LOCKED_V2_XAU_IDS = [
  'xau_d1_rsi2_long',
  'xau_h1_don10_bull_br22',
  'xau_h1_wk_low_swp_long',
];
export const LOCKED_V2_BTC_IDS = [
  'btc_h1_3bar_pb_bull_p',
  'btc_h4_don10_bo_wkdy',
];
export const LOCKED_V2_IX_IDS = [
  'ix_m30_3bar_pb_d1up_18',
];
export const LOCKED_RISK_WEIGHTS = Object.freeze({
  xau_d1_rsi2_long: 1.0,
  xau_h1_don10_bull_br22: 1.0,
  xau_h1_wk_low_swp_long: 1.0,
  btc_h1_3bar_pb_bull_p: 1.0,
  btc_h4_don10_bo_wkdy: 1.0,
  ix_m30_3bar_pb_d1up_18: 0.35,
});

function rnd(v, d = 2) {
  return Number(Number(v).toFixed(d));
}

function bodyPct(b) {
  const r = b.high - b.low;
  return r > 0 ? Math.abs(b.close - b.open) / r : 0;
}

function calcEmaSeries(bars, span) {
  const k = 2 / (span + 1);
  let e = null;
  const out = new Array(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const c = bars[i].close;
    e = e == null ? c : (c * k + e * (1 - k));
    out[i] = e;
  }
  return out;
}

function calcRsi2Series(closes) {
  const out = new Array(closes.length).fill(NaN);
  if (closes.length < 3) return out;
  let avgG = 0, avgL = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = 0.5 * (d > 0 ? d : 0) + 0.5 * avgG;
    avgL = 0.5 * (d < 0 ? -d : 0) + 0.5 * avgL;
    out[i] = avgL < 1e-12 ? 100 : (100 - 100 / (1 + avgG / avgL));
  }
  return out;
}

function calcAtr14(bars) {
  if (bars.length < 15) return 0;
  let sum = 0;
  for (let i = bars.length - 14; i < bars.length; i++) {
    const b = bars[i], pc = bars[i - 1].close;
    sum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  return sum / 14;
}

function calcD1Atr10(d1Bars) {
  if (d1Bars.length < 11) return 0;
  let sum = 0;
  const initLen = Math.min(10, d1Bars.length);
  for (let i = 1; i < initLen; i++) {
    const b = d1Bars[i], pc = d1Bars[i - 1].close;
    sum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  let atr = initLen > 1 ? sum / (initLen - 1) : (d1Bars[0].high - d1Bars[0].low);
  for (let i = initLen; i < d1Bars.length; i++) {
    const b = d1Bars[i], pc = d1Bars[i - 1].close;
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    atr = atr * 0.9 + tr * 0.1;
  }
  return atr;
}

function buildGeom({ dir, entry, rawSl, minRisk, maxRisk, spread, maxSpreadRatio = 0.125, digits, targetRR = 2.0 }) {
  let dist = rawSl != null ? (dir === 1 ? (entry - rawSl) : (rawSl - entry)) : minRisk;
  if (!(dist > 0)) dist = minRisk;
  dist = Math.min(maxRisk, Math.max(minRisk, dist));
  if (!(dist > 0) || spread / dist > maxSpreadRatio) return null;
  return {
    entry: rnd(entry, digits),
    sl: rnd(entry - dir * dist, digits),
    tp: rnd(entry + dir * dist * targetRR, digits),
    dist,
    targetRR,
  };
}

function makeSetup({ symbol, dir, modelId, tf, currentPrice, geom, usePartials, runnerRR = 4.0, digits, cooldown = 180 }) {
  const staged = {
    entry: geom.entry,
    sl: geom.sl,
    tp: geom.tp,
    targetRR: usePartials ? runnerRR : geom.targetRR,
    tf,
    modelId,
    orderType: 'market',
    pendingExpiryMinutes: 5,
    closeAtEetMinutes: 0,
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
    const tp3 = rnd(geom.entry + dir * geom.dist * runnerRR, digits);
    staged.pureBracket = false;
    staged.usePartialExits = true;
    staged.tp = tp3;
    staged.targets = [
      { id: 'tp1', price: tp1, fraction: 0.40, rr: 1.5, kind: 'partial_tp1' },
      { id: 'tp2', price: tp2, fraction: 0.30, rr: 2.5, kind: 'partial_tp2' },
      { id: 'runner', price: tp3, fraction: 0.30, rr: runnerRR, kind: 'target' },
    ];
  } else {
    staged.pureBracket = true;
    staged.usePartialExits = false;
  }
  return {
    symbol,
    tradeableSymbol: symbol,
    permitted: true,
    dir,
    dirLabel: dir === 1 ? 'BUY' : 'SELL',
    currentPrice,
    opportunityScore: 90,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId.slice(0, 6).toUpperCase() },
    stagedLevel: staged,
  };
}

export class HfFuturesV2State {
  constructor(sym, digits, spread) {
    this.sym = sym;
    this.digits = digits;
    this.spread = spread;
    this.isCrypto = sym === 'BTCUSD';
    this.lastM15Idx = -1;
    this.lastM30Idx = -1;
    this.lastH1Idx = -1;
    this.lastH4Idx = -1;
    this.curDayKey = null;
    this.completedEetDays = [];
    this.curDay = null;
    this.d1Ctx = null;
    this.m15Hist = [];
    this.firedToday = new Set();
    this.lastH1Fired = new Map();
  }

  ingestClosedM15(bar) {
    this.m15Hist.push(bar);
    if (this.m15Hist.length > 30) this.m15Hist.shift();

    const dk = getTradingDayKey(bar.t);
    if (!this.curDay) {
      this.curDay = { dayKey: dk, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
    } else if (dk !== this.curDay.dayKey) {
      this.completedEetDays.push(this.curDay);
      if (this.completedEetDays.length > 220) this.completedEetDays.shift();
      this.curDay = { dayKey: dk, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
      this.recomputeD1();
    } else {
      if (bar.high > this.curDay.high) this.curDay.high = bar.high;
      if (bar.low < this.curDay.low) this.curDay.low = bar.low;
      this.curDay.close = bar.close;
    }
  }

  recomputeD1() {
    const days = this.completedEetDays;
    if (days.length < 52) {
      this.d1Ctx = null;
      return;
    }
    const e20 = calcEmaSeries(days, 20).at(-1);
    const e50 = calcEmaSeries(days, 50).at(-1);
    const rsi2 = calcRsi2Series(days.map(d => d.close)).at(-1);
    const dAtr10 = calcD1Atr10(days);
    const prev = days.at(-1);
    const prev5 = days.slice(-5);
    const wkL = Math.min(...prev5.map(b => b.low));
    this.d1Ctx = {
      pdh: prev.high, pdl: prev.low, pdc: prev.close,
      e20, e50, rsi2, dAtr10, wkL,
      upMacro: prev.close > e20 && e20 > e50,
      downMacro: prev.close < e20 && e20 < e50,
      bullCross: e20 > e50,
    };
  }
}

export function evaluateHfFuturesV2({ sym, master, indices, state, closeCutoff, enabledIds = [] }) {
  if (!indices || indices.m15Idx < 0 || indices.h1Idx < 55) return [];
  const allow = (id) => enabledIds.includes(id);

  // Sync M15 & EET daily context
  const startM15 = state.lastM15Idx < 0 ? 0 : state.lastM15Idx + 1;
  let newM15Closed = false;
  for (let i = startM15; i <= indices.m15Idx; i++) {
    const b = master.M15[i];
    if (b.t + 900 > closeCutoff) throw new Error(`Causal M15 breach on ${sym}`);
    state.ingestClosedM15(b);
    newM15Closed = true;
  }
  state.lastM15Idx = indices.m15Idx;

  const dow = getEetDayOfWeek(closeCutoff);
  if (!state.isCrypto && (dow === 0 || dow === 6)) return [];
  const dc = state.d1Ctx;
  if (!dc || !(dc.dAtr10 > 0)) return [];

  const dayKey = getTradingDayKey(closeCutoff);
  if (state.curDayKey !== dayKey) {
    state.curDayKey = dayKey;
    state.firedToday.clear();
  }

  const setups = [];
  const { digits, spread } = state;

  // ====== H4 TRIGGERED MODELS (btc_h4_don10_bo_wkdy) ======
  if (indices.h4Idx >= 50 && indices.h4Idx !== state.lastH4Idx) {
    state.lastH4Idx = indices.h4Idx;
    const j4 = indices.h4Idx;
    if (master.H4[j4].t + 14400 > closeCutoff) throw new Error(`Causal H4 breach on ${sym}`);
    if (sym === 'BTCUSD' && allow('btc_h4_don10_bo_wkdy') && dow >= 1 && dow <= 5) {
      const h4Win = master.H4.slice(Math.max(0, j4 - 20), j4 + 1);
      if (h4Win.length >= 12) {
        const bar4 = h4Win.at(-1), p4 = h4Win.at(-2);
        const bp4 = bodyPct(bar4);
        const hh10 = Math.max(...h4Win.slice(-11, -1).map(b => b.high));
        const ll10 = Math.min(...h4Win.slice(-11, -1).map(b => b.low));
        if (bp4 >= 0.48) {
          let dir = 0;
          if (dc.upMacro && bar4.close > hh10 && p4.close <= hh10 && bar4.close > bar4.open) dir = 1;
          else if (dc.downMacro && bar4.close < ll10 && p4.close >= ll10 && bar4.close < bar4.open) dir = -1;
          if (dir !== 0) {
            const r = 0.85 * dc.dAtr10;
            const geom = buildGeom({ dir, entry: bar4.close, minRisk: r, maxRisk: 1.5 * dc.dAtr10, spread, maxSpreadRatio: 0.16, digits });
            if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'btc_h4_don10_bo_wkdy', tf: 'H4', currentPrice: bar4.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 240 }));
          }
        }
      }
    }
  }

  // ====== H1 TRIGGERED MODELS ======
  if (indices.h1Idx !== state.lastH1Idx) {
    state.lastH1Idx = indices.h1Idx;
    const j1 = indices.h1Idx;
    if (master.H1[j1].t + 3600 > closeCutoff) throw new Error(`Causal H1 breach on ${sym}`);
    const h1Win = master.H1.slice(Math.max(0, j1 - 150), j1 + 1);
    const bar = h1Win.at(-1), p1 = h1Win.at(-2), p2 = h1Win.at(-3);
    const h1Atr = calcAtr14(h1Win);
    if (bar && p1 && p2 && h1Atr > 0 && h1Win.length >= 52) {
      const e20 = calcEmaSeries(h1Win, 20).at(-1);
      const e50 = calcEmaSeries(h1Win, 50).at(-1);
      const rsi2Arr = calcRsi2Series(h1Win.map(b => b.close));
      const r2Prev = rsi2Arr.at(-2);
      const openHm = getEetTime(bar.t).totalMinutes;
      const bp = bodyPct(bar);
      const dispBull = bar.close > bar.open && bp >= 0.50 && (bar.close - bar.open) >= 0.65 * h1Atr;
      const bullMacro = dc.bullCross && (bar.close > dc.e50);
      const h1Up = e20 > e50;
      const canH1 = (key, gap) => (j1 - (state.lastH1Fired.get(key) ?? -999)) >= gap;

      let hh10Cur = -Infinity, hh10Prev = -Infinity;
      for (let k = h1Win.length - 11; k <= h1Win.length - 2; k++) {
        if (h1Win[k].high > hh10Cur) hh10Cur = h1Win[k].high;
      }
      for (let k = h1Win.length - 12; k <= h1Win.length - 3; k++) {
        if (h1Win[k].high > hh10Prev) hh10Prev = h1Win[k].high;
      }

      // ---- XAUUSD H1 ----
      if (sym === 'XAUUSD') {
        if (allow('xau_d1_rsi2_long') && openHm === 540 && dc.pdc > dc.e50 && Number.isFinite(dc.rsi2) && dc.rsi2 < 15) {
          const minR = Math.max(16 * spread, 0.85 * dc.dAtr10);
          const geom = buildGeom({ dir: 1, entry: bar.close, minRisk: minR, maxRisk: 1.4 * dc.dAtr10, spread, maxSpreadRatio: 0.16, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_d1_rsi2_long', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 240 }));
        }

        if (allow('xau_h1_don10_bull_br22') && openHm >= 540 && openHm <= 1200 && hh10Cur > -Infinity && bullMacro && bar.close > hh10Cur && p1.close <= hh10Prev) {
          const minR = Math.max(16 * spread, 0.65 * dc.dAtr10);
          const geom = buildGeom({ dir: 1, entry: bar.close, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 2.2 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_h1_don10_bull_br22', tf: 'H1', currentPrice: bar.close, geom, usePartials: false, digits, cooldown: 120 }));
        }

        if (allow('xau_h1_don10_bull_part') && openHm >= 480 && openHm <= 1260 && bar.close > hh10Cur && p1.close <= hh10Prev && bullMacro) {
          const minR = Math.max(16 * spread, 0.65 * dc.dAtr10);
          const geom = buildGeom({ dir: 1, entry: bar.close, minRisk: minR, maxRisk: minR, spread, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_h1_don10_bull_part', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 180 }));
        }

        if (allow('xau_h1_ema20_pb_bull_p') && openHm >= 480 && openHm <= 1260 && bullMacro && h1Up && bar.low <= e20 && bar.close > e20 && bar.close > bar.open) {
          const minR = Math.max(16 * spread, 0.70 * dc.dAtr10);
          const geom = buildGeom({ dir: 1, entry: bar.close, minRisk: minR, maxRisk: minR, spread, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_h1_ema20_pb_bull_p', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 180 }));
        }

        if (allow('xau_h1_wk_low_swp_long') && bar.low < dc.wkL && bar.close > dc.wkL && dispBull && canH1('wklow', 4)) {
          const minR = Math.max(0.65 * dc.dAtr10, spread * 8.0);
          const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: bar.low, minRisk: minR, maxRisk: Math.max(minR * 1.3, 1.3 * dc.dAtr10), spread, maxSpreadRatio: 0.16, digits });
          if (geom) {
            state.lastH1Fired.set('wklow', j1);
            setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_h1_wk_low_swp_long', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 240 }));
          }
        }

        if (allow('xau_h1_pdhl_2bar_acc_br2') && openHm >= 480 && openHm <= 1140 && bp >= 0.48 && !state.firedToday.has('xpd2')) {
          let dir = 0;
          if (dc.upMacro && bar.close > dc.pdh && p1.close > dc.pdh && p2.close <= dc.pdh && bar.close > bar.open) dir = 1;
          else if (dc.downMacro && bar.close < dc.pdl && p1.close < dc.pdl && p2.close >= dc.pdl && bar.close < bar.open) dir = -1;
          if (dir !== 0) {
            state.firedToday.add('xpd2');
            const r = 0.70 * dc.dAtr10;
            const geom = buildGeom({ dir, entry: bar.close, minRisk: r, maxRisk: 1.25 * dc.dAtr10, spread, maxSpreadRatio: 0.16, digits, targetRR: 2.0 });
            if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_h1_pdhl_2bar_acc_br2', tf: 'H1', currentPrice: bar.close, geom, usePartials: false, digits, cooldown: 180 }));
          }
        }
      }

      // ---- BTCUSD H1 ----
      if (sym === 'BTCUSD') {
        if (allow('btc_h1_3bar_pb_bull_p') && bullMacro && h1Up && bar.close > bar.open && p1.close < p1.open && p2.close < p2.open && bar.close > p1.close) {
          const minR = Math.max(16 * spread, 0.70 * dc.dAtr10);
          const geom = buildGeom({ dir: 1, entry: bar.close, minRisk: minR, maxRisk: minR, spread, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'btc_h1_3bar_pb_bull_p', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 180 }));
        }

        if (allow('btc_h1_don10_bull_22') && bullMacro && bar.close > hh10Cur && p1.close <= hh10Prev) {
          const minR = Math.max(16 * spread, 0.65 * dc.dAtr10);
          const geom = buildGeom({ dir: 1, entry: bar.close, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 2.2 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'btc_h1_don10_bull_22', tf: 'H1', currentPrice: bar.close, geom, usePartials: false, digits, cooldown: 180 }));
        }

        if (allow('btc_h1_rsi18_rec_bull') && bullMacro && h1Up && Number.isFinite(r2Prev) && r2Prev < 18 && bar.close > bar.open && bar.close > p1.close) {
          const minR = Math.max(16 * spread, 0.70 * dc.dAtr10);
          const geom = buildGeom({ dir: 1, entry: bar.close, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 2.2 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'btc_h1_rsi18_rec_bull', tf: 'H1', currentPrice: bar.close, geom, usePartials: false, digits, cooldown: 180 }));
        }
      }

      // ---- EQUITY INDICES H1 ----
      if (sym === 'NAS100' || sym === 'SP500' || sym === 'DJ30') {
        if (allow('ix_h1_don10_bull_part') && openHm >= 480 && openHm <= 1260 && bullMacro && bar.close > hh10Cur && p1.close <= hh10Prev) {
          const minR = Math.max(16 * spread, 0.65 * dc.dAtr10);
          const geom = buildGeom({ dir: 1, entry: bar.close, minRisk: minR, maxRisk: minR, spread, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_h1_don10_bull_part', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 180 }));
        }

        if (allow('ix_h1_ema20_pb_bull_p') && openHm >= 480 && openHm <= 1260 && bullMacro && h1Up && bar.low <= e20 && bar.close > e20 && bar.close > bar.open) {
          const minR = Math.max(16 * spread, 0.70 * dc.dAtr10);
          const geom = buildGeom({ dir: 1, entry: bar.close, minRisk: minR, maxRisk: minR, spread, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_h1_ema20_pb_bull_p', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 180 }));
        }
      }
    }
  }

  // ====== EQUITY INDICES US RTH M15 PULLBACK (16:00-22:00 EET ONLY, avoiding rollover gap losses!) ======
  if (newM15Closed && (sym === 'NAS100' || sym === 'SP500' || sym === 'DJ30') && allow('ix_m15_3bar_pb_rth_bull_p') && state.m15Hist.length >= 4) {
    const b0 = state.m15Hist.at(-1), b1 = state.m15Hist.at(-2), b2 = state.m15Hist.at(-3);
    const hm15 = getEetTime(b0.t).totalMinutes;
    const h1Win = master.H1.slice(Math.max(0, indices.h1Idx - 100), indices.h1Idx + 1);
    const h1Bar = h1Win.at(-1);
    const h1E20 = h1Win.length >= 20 ? calcEmaSeries(h1Win, 20).at(-1) : NaN;
    if (hm15 >= 960 && hm15 <= 1320 && dc.bullCross && b0.close > dc.e50 && Number.isFinite(h1E20) && h1Bar.close > h1E20) {
      if (b0.close > b0.open && b1.close < b1.open && b2.close < b2.open && b0.close > b1.close) {
        const minR = Math.max(14 * spread, 0.55 * dc.dAtr10);
        const geom = buildGeom({ dir: 1, entry: b0.close, minRisk: minR, maxRisk: minR, spread, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_m15_3bar_pb_rth_bull_p', tf: 'M15', currentPrice: b0.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 90 }));
      }
    }
  }

  // ====== EQUITY INDICES M30 EMA20 & 3-BAR PULLBACKS (120..1365 EET avoiding rollover) ======
  if ((sym === 'NAS100' || sym === 'SP500' || sym === 'DJ30') && indices.m30Idx >= 55 && indices.m30Idx !== state.lastM30Idx) {
    state.lastM30Idx = indices.m30Idx;
    const j30 = indices.m30Idx;
    if (master.M30[j30].t + 1800 > closeCutoff) throw new Error(`Causal M30 breach on ${sym}`);
    if (allow('ix_m30_ema20_pb_d1up_p') || allow('ix_m30_ema20_pb_d1up_18') || allow('ix_m30_3bar_pb_d1up_18')) {
      const m30Win = master.M30.slice(Math.max(0, j30 - 150), j30 + 1);
      const b0 = m30Win.at(-1), b1 = m30Win.at(-2), b2 = m30Win.at(-3);
      const hm30 = getEetTime(b0.t).totalMinutes;
      const h1Win = master.H1.slice(Math.max(0, indices.h1Idx - 120), indices.h1Idx + 1);
      const h1Bar = h1Win.at(-1);
      const h1E20 = h1Win.length >= 25 ? calcEmaSeries(h1Win, 20).at(-1) : NaN;
      const m30E20 = calcEmaSeries(m30Win, 20).at(-1);
      if (hm30 >= 120 && hm30 < 1365 && b0.close > dc.e50 && Number.isFinite(h1E20) && h1Bar.close > h1E20) {
        if (b0.low <= m30E20 && b0.close > m30E20 && b0.close > b0.open) {
          const minR = Math.max(16 * spread, 0.55 * dc.dAtr10);
          if (allow('ix_m30_ema20_pb_d1up_p')) {
            const geom = buildGeom({ dir: 1, entry: b0.close, minRisk: minR, maxRisk: minR, spread, digits });
            if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_m30_ema20_pb_d1up_p', tf: 'M30', currentPrice: b0.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 120 }));
          }
          if (allow('ix_m30_ema20_pb_d1up_18')) {
            const geom = buildGeom({ dir: 1, entry: b0.close, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 1.8 });
            if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_m30_ema20_pb_d1up_18', tf: 'M30', currentPrice: b0.close, geom, usePartials: false, digits, cooldown: 120 }));
          }
        }
        if (allow('ix_m30_3bar_pb_d1up_18') && b0.close > b0.open && b1.close < b1.open && b2.close < b2.open && b0.close > b1.close) {
          const minR = Math.max(16 * spread, 0.55 * dc.dAtr10);
          const geom = buildGeom({ dir: 1, entry: b0.close, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 1.8 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_m30_3bar_pb_d1up_18', tf: 'M30', currentPrice: b0.close, geom, usePartials: false, digits, cooldown: 120 }));
        }
      }
    }
  }

  return setups;
}
