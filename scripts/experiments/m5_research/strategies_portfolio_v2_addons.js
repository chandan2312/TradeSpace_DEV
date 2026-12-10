import { getEetDayOfWeek, getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const ADDON_XAU_IDS = [
  'xau_h1_wk_low_swp_long',
  'xau_h4_don20_bo_br2',
  'xau_h4_ema20_pb_mtf',
  'xau_h1_pdhl_2bar_acc_br2',
];

export const ADDON_BTC_IDS = [
  'btc_h4_don10_bo_wkdy',
  'btc_h1_3bar_pb_247',
  'btc_h1_d1_rsi2_long_247',
  'btc_h1_nr7_bo_br2',
];

export const ADDON_IX_IDS = [
  'ix_h1_sqz_bo_bidir_br2',
  'ix_h1_sqz_bo_bidir_part',
  'ix_h4_don20_bidir_br2',
  'ix_h4_sqz_bo_bidir_br2',
  'ix_h1_tight_lon_ny_bo_br2',
];

export const LOCKED_ADDON_XAU_IDS = [
  'xau_h1_wk_low_swp_long',
  'xau_h1_pdhl_2bar_acc_br2',
];

export const LOCKED_ADDON_BTC_IDS = [
  'btc_h4_don10_bo_wkdy',
  'btc_h1_d1_rsi2_long_247',
];

export const LOCKED_ADDON_NAS_IDS = [
  'ix_h1_sqz_bo_bidir_part',
  'ix_h1_tight_lon_ny_bo_br2',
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
  const start = bars.length - 14;
  for (let i = start; i < bars.length; i++) {
    const b = bars[i], pc = bars[i - 1].close;
    sum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  return sum / 14;
}

function bbWidthAt(bars, endIdx, len = 20) {
  if (endIdx < len - 1) return NaN;
  let sum = 0;
  for (let i = endIdx - len + 1; i <= endIdx; i++) sum += bars[i].close;
  const mean = sum / len;
  if (!(mean > 0)) return NaN;
  let v = 0;
  for (let i = endIdx - len + 1; i <= endIdx; i++) {
    const d = bars[i].close - mean;
    v += d * d;
  }
  const sd = Math.sqrt(v / Math.max(1, len - 1));
  return (4 * sd) / mean;
}

function buildGeom({ dir, entry, rawSl, minRisk, maxRisk, spread, digits, targetRR = 2.0 }) {
  let dist = dir === 1 ? (entry - rawSl) : (rawSl - entry);
  if (!(dist > 0)) dist = minRisk;
  dist = Math.min(maxRisk, Math.max(minRisk, dist));
  if (spread / dist > 0.16) return null;
  return {
    entry: rnd(entry, digits),
    sl: rnd(entry - dir * dist, digits),
    tp: rnd(entry + dir * dist * targetRR, digits),
    dist,
    targetRR,
  };
}

function makeSetup({ symbol, dir, modelId, tf, currentPrice, geom, usePartials, digits, closeAtEetMinutes = 0, cooldown = 180 }) {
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
    staged.usePartialExits = false;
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
    entryModel: { id: modelId, name: modelId, badge: modelId.slice(0, 6).toUpperCase() },
    stagedLevel: staged,
  };
}

export class AddonPortfolioState {
  constructor(sym, digits, spread) {
    this.sym = sym;
    this.digits = digits;
    this.spread = spread;
    this.lastD1Idx = -1;
    this.lastH4Idx = -1;
    this.lastH1Idx = -1;
    this.lastM15Idx = -1;
    this.d1Ctx = null;
    this.h4Ctx = null;
    this.curDayKey = null;
    this.lonH = -Infinity;
    this.lonL = Infinity;
    this.lonBars = 0;
    this.firedToday = new Set();
    this.lastH4Fired = new Map();
    this.lastH1Fired = new Map();
  }
}

export function evaluatePortfolioV2Addons({ sym, master, indices, state, closeCutoff, enabledIds = [] }) {
  if (!indices || indices.h1Idx < 150 || indices.h4Idx < 50 || indices.d1Idx < 55) return [];
  const isCrypto = sym === 'BTCUSD';
  const dow = getEetDayOfWeek(closeCutoff);
  if (!isCrypto && (dow === 0 || dow === 6)) return [];

  const allow = (id) => enabledIds.includes(id);
  const { digits, spread } = state;
  const dayKey = getTradingDayKey(closeCutoff);
  if (state.curDayKey !== dayKey) {
    state.curDayKey = dayKey;
    state.lonH = -Infinity;
    state.lonL = Infinity;
    state.lonBars = 0;
    state.firedToday.clear();
  }

  // Causal D1 Context (filter out tiny weekend microbars on TradFi assets)
  if (indices.d1Idx !== state.lastD1Idx) {
    state.lastD1Idx = indices.d1Idx;
    const rawD1 = master.D1.slice(Math.max(0, indices.d1Idx - 179), indices.d1Idx + 1);
    const d1Bars = isCrypto ? rawD1 : rawD1.filter(b => {
      const d = getEetDayOfWeek(b.t + 43200);
      return d >= 1 && d <= 5;
    });
    if (d1Bars.length >= 25) {
      const e20 = calcEmaSeries(d1Bars, 20).at(-1);
      const e50 = calcEmaSeries(d1Bars, 50).at(-1);
      const rsi2 = calcRsi2Last(d1Bars.map(b => b.close));
      const atrBars = d1Bars.slice(-11);
      let trSum = 0;
      for (let k = 1; k < atrBars.length; k++) {
        const b = atrBars[k], pc = atrBars[k - 1].close;
        trSum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
      }
      const dAtr10 = atrBars.length > 1 ? trSum / (atrBars.length - 1) : 0;
      const prev5 = d1Bars.slice(-5);
      const wkL = Math.min(...prev5.map(b => b.low));
      const wkH = Math.max(...prev5.map(b => b.high));
      const rngs7 = d1Bars.slice(-7).map(b => b.high - b.low);
      const lastD = d1Bars.at(-1);
      const isNr7 = rngs7.length === 7 && (lastD.high - lastD.low) <= Math.min(...rngs7) + 1e-9;
      state.d1Ctx = { pdh: lastD.high, pdl: lastD.low, pdc: lastD.close, e20, e50, rsi2, dAtr10, wkL, wkH, isNr7 };
    }
  }

  const dc = state.d1Ctx;
  if (!dc || !(dc.dAtr10 > 0)) return [];
  const d1Up = dc.pdc > dc.e20 && dc.e20 > dc.e50;
  const d1Down = dc.pdc < dc.e20 && dc.e20 < dc.e50;

  // Track London session range causally via M15 (for US Index tight London breakout)
  if (indices.m15Idx >= 0 && indices.m15Idx !== state.lastM15Idx && !isCrypto) {
    const startM = state.lastM15Idx < 0 ? Math.max(0, indices.m15Idx - 96) : state.lastM15Idx + 1;
    for (let m = startM; m <= indices.m15Idx; m++) {
      const bm = master.M15[m];
      if (getTradingDayKey(bm.t) !== dayKey) continue;
      const hm = getEetTime(bm.t).totalMinutes;
      if (hm >= 540 && hm < 960) {
        state.lonH = Math.max(state.lonH, bm.high);
        state.lonL = Math.min(state.lonL, bm.low);
        state.lonBars++;
      }
    }
    state.lastM15Idx = indices.m15Idx;
  }

  // Causal H4 Context & H4 Models (evaluated once per closed H4 bar)
  const setups = [];
  if (indices.h4Idx !== state.lastH4Idx) {
    state.lastH4Idx = indices.h4Idx;
    const j4 = indices.h4Idx;
    if (master.H4[j4].t + 14400 > closeCutoff) throw new Error(`Causal H4 breach on ${sym}`);
    const h4Win = master.H4.slice(Math.max(0, j4 - 160), j4 + 1);
    const e20 = calcEmaSeries(h4Win, 20).at(-1);
    const e50 = calcEmaSeries(h4Win, 50).at(-1);
    const prev10 = h4Win.slice(-11, -1);
    const prev20 = h4Win.slice(-21, -1);
    const hh10 = Math.max(...prev10.map(b => b.high));
    const ll10 = Math.min(...prev10.map(b => b.low));
    const hh20 = prev20.length === 20 ? Math.max(...prev20.map(b => b.high)) : hh10;
    const ll20 = prev20.length === 20 ? Math.min(...prev20.map(b => b.low)) : ll10;
    state.h4Ctx = { e20, e50, hh10, ll10, hh20, ll20 };

    const bar4 = h4Win.at(-1), p4 = h4Win.at(-2);
    if (bar4 && p4 && prev20.length === 20) {
      const bp4 = bodyPct(bar4);
      const h4Up = bar4.close > e20 && e20 > e50;
      const h4Down = bar4.close < e20 && e20 < e50;

      // XAU: H4 Donchian-20 Breakout (Pure Bracket 2.0R, 1.0*D1_ATR SL)
      if (allow('xau_h4_don20_bo_br2') && bp4 >= 0.50) {
        let dir = 0;
        if (d1Up && bar4.close > hh20 && p4.close <= hh20 && bar4.close > bar4.open) dir = 1;
        else if (d1Down && bar4.close < ll20 && p4.close >= ll20 && bar4.close < bar4.open) dir = -1;
        if (dir !== 0) {
          const r = 1.0 * dc.dAtr10;
          const geom = buildGeom({ dir, entry: bar4.close, rawSl: bar4.close - dir * r, minRisk: r, maxRisk: 1.6 * dc.dAtr10, spread, digits, targetRR: 2.0 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_h4_don20_bo_br2', tf: 'H4', currentPrice: bar4.close, geom, usePartials: false, digits, cooldown: 240 }));
        }
      }

      // XAU: H4 EMA20 Pullback in D1+H4 Trend (PART)
      if (allow('xau_h4_ema20_pb_mtf') && bp4 >= 0.48) {
        let dir = 0, rawSl = 0;
        if (d1Up && h4Up && bar4.low <= e20 && bar4.close > e20 && bar4.close > bar4.open) { dir = 1; rawSl = bar4.low; }
        else if (d1Down && h4Down && bar4.high >= e20 && bar4.close < e20 && bar4.close < bar4.open) { dir = -1; rawSl = bar4.high; }
        if (dir !== 0) {
          const minR = Math.max(0.75 * dc.dAtr10, spread * 8.0);
          const geom = buildGeom({ dir, entry: bar4.close, rawSl, minRisk: minR, maxRisk: 1.4 * dc.dAtr10, spread, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_h4_ema20_pb_mtf', tf: 'H4', currentPrice: bar4.close, geom, usePartials: true, digits, cooldown: 240 }));
        }
      }

      // BTC: H4 Donchian-10 Breakout Mon-Fri (PART, 0.85*D1_ATR SL)
      if (allow('btc_h4_don10_bo_wkdy') && dow >= 1 && dow <= 5 && bp4 >= 0.48) {
        let dir = 0;
        if (d1Up && bar4.close > hh10 && p4.close <= hh10 && bar4.close > bar4.open) dir = 1;
        else if (d1Down && bar4.close < ll10 && p4.close >= ll10 && bar4.close < bar4.open) dir = -1;
        if (dir !== 0) {
          const r = 0.85 * dc.dAtr10;
          const geom = buildGeom({ dir, entry: bar4.close, rawSl: bar4.close - dir * r, minRisk: r, maxRisk: 1.5 * dc.dAtr10, spread, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'btc_h4_don10_bo_wkdy', tf: 'H4', currentPrice: bar4.close, geom, usePartials: true, digits, cooldown: 240 }));
        }
      }

      // US Indices: H4 Donchian-20 Bidirectional Breakout (Pure Bracket 2.0R)
      if (allow('ix_h4_don20_bidir_br2') && bp4 >= 0.48) {
        let dir = 0;
        if (d1Up && bar4.close > hh20 && p4.close <= hh20 && bar4.close > bar4.open) dir = 1;
        else if (d1Down && bar4.close < ll20 && p4.close >= ll20 && bar4.close < bar4.open) dir = -1;
        if (dir !== 0) {
          const r = 0.90 * dc.dAtr10;
          const geom = buildGeom({ dir, entry: bar4.close, rawSl: bar4.close - dir * r, minRisk: r, maxRisk: 1.5 * dc.dAtr10, spread, digits, targetRR: 2.0 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'ix_h4_don20_bidir_br2', tf: 'H4', currentPrice: bar4.close, geom, usePartials: false, digits, cooldown: 240 }));
        }
      }

      // US Indices: H4 Squeeze Breakout Bidirectional (Pure Bracket 2.0R)
      if (allow('ix_h4_sqz_bo_bidir_br2') && h4Win.length >= 145 && bp4 >= 0.48) {
        const wPrev4 = bbWidthAt(h4Win, h4Win.length - 2, 20);
        const wHist4 = [];
        for (let q = h4Win.length - 121; q < h4Win.length - 1; q++) {
          const wq = bbWidthAt(h4Win, q, 20);
          if (Number.isFinite(wq)) wHist4.push(wq);
        }
        if (Number.isFinite(wPrev4) && wHist4.length >= 80) {
          wHist4.sort((a, b) => a - b);
          if (wPrev4 < wHist4[Math.floor(wHist4.length * 0.25)]) {
            let dir = 0;
            if (d1Up && bar4.close > hh10 && bar4.close > bar4.open) dir = 1;
            else if (d1Down && bar4.close < ll10 && bar4.close < bar4.open) dir = -1;
            if (dir !== 0) {
              const r = 0.80 * dc.dAtr10;
              const geom = buildGeom({ dir, entry: bar4.close, rawSl: bar4.close - dir * r, minRisk: r, maxRisk: 1.4 * dc.dAtr10, spread, digits, targetRR: 2.0 });
              if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'ix_h4_sqz_bo_bidir_br2', tf: 'H4', currentPrice: bar4.close, geom, usePartials: false, digits, cooldown: 240 }));
            }
          }
        }
      }
    }
  }

  // Causal H1 Models
  const hc4 = state.h4Ctx;
  if (!hc4 || indices.h1Idx === state.lastH1Idx) return setups;
  state.lastH1Idx = indices.h1Idx;
  const j1 = indices.h1Idx;
  if (master.H1[j1].t + 3600 > closeCutoff) throw new Error(`Causal H1 breach on ${sym}`);
  const h1Win = master.H1.slice(Math.max(0, j1 - 150), j1 + 1);
  const bar = h1Win.at(-1), p1 = h1Win.at(-2), p2 = h1Win.at(-3);
  const h1Atr = calcAtr14(h1Win);
  if (!bar || !p1 || !p2 || !(h1Atr > 0)) return setups;

  const openHm = getEetTime(bar.t).totalMinutes;
  const bp = bodyPct(bar);
  const dispBull = bar.close > bar.open && bp >= 0.50 && (bar.close - bar.open) >= 0.65 * h1Atr;
  const dispBear = bar.close < bar.open && bp >= 0.50 && (bar.open - bar.close) >= 0.65 * h1Atr;
  const h4Up = bar.close > hc4.e20 && hc4.e20 > hc4.e50;
  const h4Down = bar.close < hc4.e20 && hc4.e20 < hc4.e50;
  const canH1 = (key, gap) => (j1 - (state.lastH1Fired.get(key) ?? -999)) >= gap;

  // XAU: H1 5-Day Weekly Low Sweep & Bullish Reclaim (PART, max(0.65*D1_ATR, sweep))
  if (allow('xau_h1_wk_low_swp_long') && bar.low < dc.wkL && bar.close > dc.wkL && dispBull && canH1('wklow', 4)) {
    const minR = Math.max(0.65 * dc.dAtr10, spread * 8.0);
    const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: bar.low, minRisk: minR, maxRisk: Math.max(minR * 1.3, 1.3 * dc.dAtr10), spread, digits });
    if (geom) {
      state.lastH1Fired.set('wklow', j1);
      setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_h1_wk_low_swp_long', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, digits, cooldown: 240 }));
    }
  }

  // XAU: H1 PDH/PDL 2-Bar Acceptance Continuation (08:00-19:00 EET, Pure Bracket 2.0R)
  if (allow('xau_h1_pdhl_2bar_acc_br2') && openHm >= 480 && openHm <= 1140 && bp >= 0.48 && !state.firedToday.has('xpd2')) {
    let dir = 0;
    if (d1Up && bar.close > dc.pdh && p1.close > dc.pdh && p2.close <= dc.pdh && bar.close > bar.open) dir = 1;
    else if (d1Down && bar.close < dc.pdl && p1.close < dc.pdl && p2.close >= dc.pdl && bar.close < bar.open) dir = -1;
    if (dir !== 0) {
      state.firedToday.add('xpd2');
      const r = 0.70 * dc.dAtr10;
      const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.25 * dc.dAtr10, spread, digits, targetRR: 2.0 });
      if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_h1_pdhl_2bar_acc_br2', tf: 'H1', currentPrice: bar.close, geom, usePartials: false, digits, cooldown: 180 }));
    }
  }

  // BTC: 24/7 H1 3-Bar Pullback in D1+H4 Trend (PART, max(0.60*D1_ATR, 3bar swing))
  if (allow('btc_h1_3bar_pb_247') && bp >= 0.50 && canH1('b3pb', 3)) {
    const pbBull = d1Up && h4Up && p1.close < p1.open && p2.close < p2.open && bar.close > p1.high && bar.close > bar.open;
    const pbBear = d1Down && h4Down && p1.close > p1.open && p2.close > p2.open && bar.close < p1.low && bar.close < bar.open;
    const dir = pbBull ? 1 : (pbBear ? -1 : 0);
    if (dir !== 0) {
      const rawSl = dir === 1 ? Math.min(bar.low, p1.low, p2.low) : Math.max(bar.high, p1.high, p2.high);
      const minR = Math.max(0.60 * dc.dAtr10, spread * 8.0);
      const geom = buildGeom({ dir, entry: bar.close, rawSl, minRisk: minR, maxRisk: Math.max(minR * 1.3, 1.2 * dc.dAtr10), spread, digits });
      if (geom) {
        state.lastH1Fired.set('b3pb', j1);
        setups.push(makeSetup({ symbol: sym, dir, modelId: 'btc_h1_3bar_pb_247', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, digits, cooldown: 180 }));
      }
    }
  }

  // BTC: 24/7 D1 RSI2 < 15 Long Pullback at 01:00 EET (PART, 0.75*D1_ATR SL)
  if (allow('btc_h1_d1_rsi2_long_247') && openHm === 60 && dc.pdc > dc.e50 && Number.isFinite(dc.rsi2) && dc.rsi2 < 15 && !state.firedToday.has('brsi')) {
    state.firedToday.add('brsi');
    const r = 0.75 * dc.dAtr10;
    const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: bar.close - r, minRisk: r, maxRisk: 1.3 * dc.dAtr10, spread, digits });
    if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'btc_h1_d1_rsi2_long_247', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, digits, cooldown: 240 }));
  }

  // BTC: 24/7 D1 NR7 PDH/PDL Breakout (Pure Bracket 2.0R, 0.65*D1_ATR SL)
  if (allow('btc_h1_nr7_bo_br2') && dc.isNr7 && !state.firedToday.has('bnr7')) {
    let dir = 0;
    if (d1Up && bar.close > dc.pdh && p1.close <= dc.pdh && dispBull) dir = 1;
    else if (d1Down && bar.close < dc.pdl && p1.close >= dc.pdl && dispBear) dir = -1;
    if (dir !== 0) {
      state.firedToday.add('bnr7');
      const r = 0.65 * dc.dAtr10;
      const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.2 * dc.dAtr10, spread, digits, targetRR: 2.0 });
      if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'btc_h1_nr7_bo_br2', tf: 'H1', currentPrice: bar.close, geom, usePartials: false, digits, cooldown: 240 }));
    }
  }

  // US Indices: Bidirectional D1-Aligned H1 Squeeze Breakout (test both BR2 & PART)
  if ((allow('ix_h1_sqz_bo_bidir_br2') || allow('ix_h1_sqz_bo_bidir_part')) && h1Win.length >= 145) {
    const wPrev = bbWidthAt(h1Win, h1Win.length - 2, 20);
    const wHist = [];
    for (let q = h1Win.length - 121; q < h1Win.length - 1; q++) {
      const wq = bbWidthAt(h1Win, q, 20);
      if (Number.isFinite(wq)) wHist.push(wq);
    }
    if (Number.isFinite(wPrev) && wHist.length >= 80) {
      wHist.sort((a, b) => a - b);
      if (wPrev < wHist[Math.floor(wHist.length * 0.25)]) {
        const hh10 = Math.max(...h1Win.slice(-11, -1).map(b => b.high));
        const ll10 = Math.min(...h1Win.slice(-11, -1).map(b => b.low));
        let dir = 0;
        if (d1Up && bar.close > hh10 && dispBull) dir = 1;
        else if (d1Down && bar.close < ll10 && dispBear) dir = -1;
        if (dir !== 0) {
          const r = 0.55 * dc.dAtr10;
          if (allow('ix_h1_sqz_bo_bidir_br2') && canH1('sqz_br2', 4)) {
            const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.0 * dc.dAtr10, spread, digits, targetRR: 2.0 });
            if (geom) { state.lastH1Fired.set('sqz_br2', j1); setups.push(makeSetup({ symbol: sym, dir, modelId: 'ix_h1_sqz_bo_bidir_br2', tf: 'H1', currentPrice: bar.close, geom, usePartials: false, digits, cooldown: 240 })); }
          }
          if (allow('ix_h1_sqz_bo_bidir_part') && canH1('sqz_part', 4)) {
            const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.0 * dc.dAtr10, spread, digits });
            if (geom) { state.lastH1Fired.set('sqz_part', j1); setups.push(makeSetup({ symbol: sym, dir, modelId: 'ix_h1_sqz_bo_bidir_part', tf: 'H1', currentPrice: bar.close, geom, usePartials: true, digits, cooldown: 240 })); }
          }
        }
      }
    }
  }

  // US Indices: Bidirectional Tight London Range -> NY Open Breakout (16:00-20:00 EET, BR2)
  if (allow('ix_h1_tight_lon_ny_bo_br2') && openHm >= 960 && openHm <= 1200 && state.lonBars >= 4 && !state.firedToday.has('tlon')) {
    const lr = state.lonH - state.lonL;
    if (lr > 0 && lr <= 0.35 * dc.dAtr10) {
      let dir = 0;
      if (d1Up && bar.close > state.lonH && p1.close <= state.lonH && dispBull) dir = 1;
      else if (d1Down && bar.close < state.lonL && p1.close >= state.lonL && dispBear) dir = -1;
      if (dir !== 0) {
        state.firedToday.add('tlon');
        const r = 0.55 * dc.dAtr10;
        const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.0 * dc.dAtr10, spread, digits, targetRR: 2.0 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'ix_h1_tight_lon_ny_bo_br2', tf: 'H1', currentPrice: bar.close, geom, usePartials: false, digits, cooldown: 180 }));
      }
    }
  }

  return setups;
}
