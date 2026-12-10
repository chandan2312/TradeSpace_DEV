import { getEetDayOfWeek, getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const HF_XAU_IDS = [
  'xau_d1_rsi2_long',
  'xau_h1_don10_bull_br22',
  'xau_h1_don10_d1up_br22',
  'xau_m30_don20_d1up_part',
  'xau_48h_low_swp_long',
];

export const HF_BTC_IDS = [
  'btc_h1_3bar_pb_bull',
  'btc_m15_ema20_pb_bull',
  'btc_m15_don40_bull',
  'btc_m15_pdhl_swp_wkdy',
];

export const HF_IX_IDS = [
  'ix_m15_3bar_pb_d1up',
  'ix_h1_don10_bull',
];

// Frozen selections will be populated strictly AFTER Step 5 Digital Twin IS analysis (before Step 6 OOS!).
export let LOCKED_HF_XAU_IDS = [];
export let LOCKED_HF_BTC_IDS = [];
export let LOCKED_HF_IX_IDS = [];

function rnd(v, d = 2) {
  return Number(Number(v).toFixed(d));
}

function calcEmaLastAndPrev(bars, span) {
  const k = 2 / (span + 1);
  let e = null;
  let prev = null;
  for (let i = 0; i < bars.length; i++) {
    prev = e;
    const c = bars[i].close;
    e = e == null ? c : (c * k + e * (1 - k));
  }
  return { last: e, prev };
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

function calcRsi2Last(closes) {
  if (closes.length < 10) return NaN;
  let avgG = 0;
  let avgL = 0;
  const start = Math.max(1, closes.length - 40);
  for (let i = start; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = 0.5 * (d > 0 ? d : 0) + 0.5 * avgG;
    avgL = 0.5 * (d < 0 ? -d : 0) + 0.5 * avgL;
  }
  if (avgL < 1e-12) return 100;
  return 100 - 100 / (1 + avgG / avgL);
}

function calcD1Atr10(d1Bars) {
  if (d1Bars.length < 11) return 0;
  // Seed Wilder ATR10 properly using available history from index 1..end
  let atr = d1Bars[0].high - d1Bars[0].low;
  const initLen = Math.min(10, d1Bars.length);
  let sum = 0;
  for (let i = 1; i < initLen; i++) {
    const b = d1Bars[i], pc = d1Bars[i - 1].close;
    sum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  atr = initLen > 1 ? sum / (initLen - 1) : atr;
  for (let i = initLen; i < d1Bars.length; i++) {
    const b = d1Bars[i], pc = d1Bars[i - 1].close;
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    atr = atr * 0.9 + tr * 0.1;
  }
  return atr;
}

function buildGeom({ dir, entry, minRisk, maxRisk, spread, maxSpreadRatio = 0.125, digits, targetRR = 2.0 }) {
  const dist = Math.min(maxRisk, minRisk);
  if (!(dist > 0) || spread / dist > maxSpreadRatio) return null;
  return {
    entry: rnd(entry, digits),
    sl: rnd(entry - dir * dist, digits),
    tp: rnd(entry + dir * dist * targetRR, digits),
    dist,
    targetRR,
  };
}

function makeSetup({ symbol, dir, modelId, tf, currentPrice, geom, usePartials, runnerRR = 4.0, digits, cooldown = 120 }) {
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
    opportunityScore: 88,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId.slice(0, 6).toUpperCase() },
    stagedLevel: staged,
  };
}

export class HfFuturesState {
  constructor(sym, digits, spread) {
    this.sym = sym;
    this.digits = digits;
    this.spread = spread;
    this.isCrypto = sym === 'BTCUSD';
    this.lastM15Idx = -1;
    this.lastM30Idx = -1;
    this.lastH1Idx = -1;

    // Causal EET Daily bar aggregator (00:00 EET rollover = 5:00 PM NY, Rule 1.7 compliant!)
    this.completedEetDays = []; // array of { dayKey, open, high, low, close }
    this.curDay = null;
    this.d1Ctx = null;

    // Incremental M15 EMA20 & cache
    this.m15Ema20 = null;
    this.prevM15Close = NaN;
    this.m15BarsHist = []; // keeps last 200 closed M15 highs/lows/closes for 48h & Don40

    // H1 indicator cache
    this.h1Ctx = null;
  }

  ingestClosedM15(bar) {
    const k = 2 / 21;
    this.m15Ema20 = this.m15Ema20 == null ? bar.close : (bar.close * k + this.m15Ema20 * (1 - k));
    this.m15BarsHist.push(bar);
    if (this.m15BarsHist.length > 210) this.m15BarsHist.shift();

    const dk = getTradingDayKey(bar.t);
    if (!this.curDay) {
      this.curDay = { dayKey: dk, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
    } else if (dk !== this.curDay.dayKey) {
      // Previous EET trading day just completed!
      this.completedEetDays.push(this.curDay);
      if (this.completedEetDays.length > 220) this.completedEetDays.shift();
      this.curDay = { dayKey: dk, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
      this.recomputeD1Context();
    } else {
      if (bar.high > this.curDay.high) this.curDay.high = bar.high;
      if (bar.low < this.curDay.low) this.curDay.low = bar.low;
      this.curDay.close = bar.close;
    }
  }

  recomputeD1Context() {
    const days = this.completedEetDays;
    if (days.length < 52) {
      this.d1Ctx = null;
      return;
    }
    const e20 = calcEmaLastAndPrev(days, 20).last;
    const e50 = calcEmaLastAndPrev(days, 50).last;
    const rsi2 = calcRsi2Last(days.map(d => d.close));
    const dAtr10 = calcD1Atr10(days);
    const prev = days[days.length - 1];
    this.d1Ctx = {
      pdh: prev.high,
      pdl: prev.low,
      pdc: prev.close,
      e20,
      e50,
      rsi2,
      dAtr10,
      bullRegime: prev.close > e50 && e20 > e50,
      d1Up: prev.close > e50,
    };
  }
}

export function evaluateHfFutures({ sym, master, indices, state, closeCutoff, enabledIds = [] }) {
  if (!indices || indices.m15Idx < 0 || indices.h1Idx < 55) return [];
  const allow = (id) => enabledIds.includes(id);

  // Sync newly closed M15 bars strictly up to indices.m15Idx
  const startM15 = state.lastM15Idx < 0 ? 0 : state.lastM15Idx + 1;
  let newM15Closed = false;
  let m15Bar = null, m15Prev1 = null, m15Prev2 = null;
  for (let i = startM15; i <= indices.m15Idx; i++) {
    const b = master.M15[i];
    if (b.t + 900 > closeCutoff) throw new Error(`Causal M15 breach on ${sym}`);
    state.ingestClosedM15(b);
    newM15Closed = true;
  }
  state.lastM15Idx = indices.m15Idx;

  // Check TradFi weekend / ready D1
  const dow = getEetDayOfWeek(closeCutoff);
  if (!state.isCrypto && (dow === 0 || dow === 6)) return [];
  const dc = state.d1Ctx;
  if (!dc || !(dc.dAtr10 > 0) || state.m15BarsHist.length < 60) return [];

  // Sync closed H1 context cleanly when indices.h1Idx advances
  let newH1Closed = false;
  if (indices.h1Idx !== state.lastH1Idx) {
    state.lastH1Idx = indices.h1Idx;
    const j1 = indices.h1Idx;
    if (master.H1[j1].t + 3600 > closeCutoff) throw new Error(`Causal H1 breach on ${sym}`);
    const h1Win = master.H1.slice(Math.max(0, j1 - 150), j1 + 1);
    const e20Arr = calcEmaSeries(h1Win, 20);
    const e50Arr = calcEmaSeries(h1Win, 50);
    const bar = h1Win[h1Win.length - 1];
    const p1 = h1Win[h1Win.length - 2];
    const p2 = h1Win[h1Win.length - 3];
    // Prior 10 bars before `bar` (indices len-11..len-2) and prior 10 before `p1` (len-12..len-3)
    let hh10Cur = -Infinity, hh10Prev = -Infinity;
    if (h1Win.length >= 13) {
      for (let k = h1Win.length - 11; k <= h1Win.length - 2; k++) {
        if (h1Win[k].high > hh10Cur) hh10Cur = h1Win[k].high;
      }
      for (let k = h1Win.length - 12; k <= h1Win.length - 3; k++) {
        if (h1Win[k].high > hh10Prev) hh10Prev = h1Win[k].high;
      }
    }
    state.h1Ctx = {
      bar, p1, p2,
      e20: e20Arr[e20Arr.length - 1],
      e50: e50Arr[e50Arr.length - 1],
      hh10Cur,
      hh10Prev,
    };
    newH1Closed = true;
  }

  // Sync M30 index cleanly (only when M30 bar freshly closed)
  let newM30Closed = false;
  let m30Bar = null, m30Prev = null, m30Hh20Cur = -Infinity, m30Hh20Prev = -Infinity;
  if (indices.m30Idx != null && indices.m30Idx >= 22 && indices.m30Idx !== state.lastM30Idx) {
    state.lastM30Idx = indices.m30Idx;
    const j30 = indices.m30Idx;
    if (master.M30[j30].t + 1800 > closeCutoff) throw new Error(`Causal M30 breach on ${sym}`);
    m30Bar = master.M30[j30];
    m30Prev = master.M30[j30 - 1];
    for (let k = j30 - 20; k <= j30 - 1; k++) {
      if (master.M30[k].high > m30Hh20Cur) m30Hh20Cur = master.M30[k].high;
    }
    for (let k = j30 - 21; k <= j30 - 2; k++) {
      if (master.M30[k].high > m30Hh20Prev) m30Hh20Prev = master.M30[k].high;
    }
    newM30Closed = true;
  }

  const setups = [];
  const { digits, spread } = state;
  const h1 = state.h1Ctx;
  if (!h1 || !h1.p2) return [];

  m15Bar = state.m15BarsHist[state.m15BarsHist.length - 1];
  m15Prev1 = state.m15BarsHist[state.m15BarsHist.length - 2];
  m15Prev2 = state.m15BarsHist[state.m15BarsHist.length - 3];

  // Note: bullRegime checks current bar close vs prior D1 EMA50 + D1 EMA20 > EMA50 (matches Step 4 1m check cleanly!)
  const curPrice = m15Bar.close;
  const bull15 = (dc.e20 > dc.e50) && (curPrice > dc.e50);
  const d1Up15 = curPrice > dc.e50;
  const eetHm = getEetTime(m15Bar.t).totalMinutes; // M15 bar OPEN minute in EET (585 = 09:45..10:00)

  // ================== XAUUSD MODELS ==================
  if (sym === 'XAUUSD') {
    // 1. Reference XAU_4 (09:00-10:00 EET H1 bar -> close at 10:00 EET = openHm === 540 on H1)
    if (newH1Closed && allow('xau_d1_rsi2_long')) {
      const h1Hm = getEetTime(h1.bar.t).totalMinutes;
      if (h1Hm === 540 && dc.pdc > dc.e50 && Number.isFinite(dc.rsi2) && dc.rsi2 < 15) {
        const minR = Math.max(16 * spread, 0.85 * dc.dAtr10);
        const geom = buildGeom({ dir: 1, entry: h1.bar.close, minRisk: minR, maxRisk: minR, spread, maxSpreadRatio: 0.16, digits, targetRR: 4.0 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_d1_rsi2_long', tf: 'H1', currentPrice: h1.bar.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 240 }));
      }
    }

    // 2. XAU H1 Donchian-10 Bull & D1Up (Lon/NY 09:00..20:00 EET bar openHm)
    if (newH1Closed && (allow('xau_h1_don10_bull_br22') || allow('xau_h1_don10_d1up_br22'))) {
      const h1Hm = getEetTime(h1.bar.t).totalMinutes;
      if (h1Hm >= 540 && h1Hm <= 1200 && h1.hh10Cur > -Infinity && h1.bar.close > h1.hh10Cur && h1.p1.close <= h1.hh10Prev) {
        const minR = Math.max(16 * spread, 0.65 * dc.dAtr10);
        if (allow('xau_h1_don10_bull_br22') && (dc.e20 > dc.e50) && (h1.bar.close > dc.e50)) {
          const geom = buildGeom({ dir: 1, entry: h1.bar.close, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 2.2 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_h1_don10_bull_br22', tf: 'H1', currentPrice: h1.bar.close, geom, usePartials: false, digits, cooldown: 120 }));
        }
        if (allow('xau_h1_don10_d1up_br22') && (h1.bar.close > dc.e50)) {
          const geom = buildGeom({ dir: 1, entry: h1.bar.close, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 2.2 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_h1_don10_d1up_br22', tf: 'H1', currentPrice: h1.bar.close, geom, usePartials: false, digits, cooldown: 120 }));
        }
      }
    }

    // 3. XAU M30 Donchian-20 Partials (09:00..20:00 EET)
    if (newM30Closed && allow('xau_m30_don20_d1up_part')) {
      const m30Hm = getEetTime(m30Bar.t).totalMinutes;
      if (m30Hm >= 540 && m30Hm <= 1200 && m30Bar.close > m30Hh20Cur && m30Prev.close <= m30Hh20Prev && m30Bar.close > dc.e50) {
        const minR = Math.max(16 * spread, 0.60 * dc.dAtr10);
        const geom = buildGeom({ dir: 1, entry: m30Bar.close, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 4.0 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_m30_don20_d1up_part', tf: 'M30', currentPrice: m30Bar.close, geom, usePartials: true, runnerRR: 4.0, digits, cooldown: 120 }));
      }
    }

    // 4. XAU 48h Low Liquidity Sweep Reclaim Long (02:00..22:00 EET M15)
    if (newM15Closed && allow('xau_48h_low_swp_long') && state.m15BarsHist.length >= 193 && eetHm >= 120 && eetHm <= 1320) {
      let ll48 = Infinity;
      const hLen = state.m15BarsHist.length;
      for (let k = hLen - 193; k <= hLen - 2; k++) {
        if (state.m15BarsHist[k].low < ll48) ll48 = state.m15BarsHist[k].low;
      }
      if (m15Bar.low < ll48 && m15Bar.close > ll48 && m15Bar.close > m15Bar.open && d1Up15) {
        const minR = Math.max(16 * spread, 0.65 * dc.dAtr10);
        const geom = buildGeom({ dir: 1, entry: curPrice, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 2.2 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_48h_low_swp_long', tf: 'M15', currentPrice: curPrice, geom, usePartials: false, digits, cooldown: 180 }));
      }
    }
  }

  // ================== BTCUSD MODELS ==================
  if (sym === 'BTCUSD') {
    // 1. BTC H1 3-Bar Bull Pullback (24/7)
    if (newH1Closed && allow('btc_h1_3bar_pb_bull')) {
      const bullH1 = (dc.e20 > dc.e50) && (h1.bar.close > dc.e50) && (h1.e20 > h1.e50);
      if (bullH1 && h1.bar.close > h1.bar.open && h1.p1.close < h1.p1.open && h1.p2.close < h1.p2.open) {
        const minR = Math.max(16 * spread, 0.70 * dc.dAtr10);
        const geom = buildGeom({ dir: 1, entry: h1.bar.close, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 2.5 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'btc_h1_3bar_pb_bull', tf: 'H1', currentPrice: h1.bar.close, geom, usePartials: false, digits, cooldown: 120 }));
      }
    }

    // 2. BTC M15 EMA20 Pullback Bull (24/7)
    if (newM15Closed && allow('btc_m15_ema20_pb_bull')) {
      if (bull15 && h1.bar.close > h1.e20 && h1.e20 > h1.e50 && m15Bar.low <= state.m15Ema20 && curPrice > state.m15Ema20 && curPrice > m15Bar.open) {
        const minR = Math.max(16 * spread, 0.60 * dc.dAtr10);
        const geom = buildGeom({ dir: 1, entry: curPrice, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 2.2 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'btc_m15_ema20_pb_bull', tf: 'M15', currentPrice: curPrice, geom, usePartials: false, digits, cooldown: 90 }));
      }
    }

    // 3. BTC M15 Donchian-40 Breakout Bull (24/7)
    if (newM15Closed && allow('btc_m15_don40_bull') && state.m15BarsHist.length >= 42) {
      const hLen = state.m15BarsHist.length;
      let hh40Cur = -Infinity, hh40Prev = -Infinity;
      for (let k = hLen - 41; k <= hLen - 2; k++) {
        if (state.m15BarsHist[k].high > hh40Cur) hh40Cur = state.m15BarsHist[k].high;
      }
      for (let k = hLen - 42; k <= hLen - 3; k++) {
        if (state.m15BarsHist[k].high > hh40Prev) hh40Prev = state.m15BarsHist[k].high;
      }
      if (bull15 && curPrice > hh40Cur && m15Prev1.close <= hh40Prev) {
        const minR = Math.max(16 * spread, 0.60 * dc.dAtr10);
        const geom = buildGeom({ dir: 1, entry: curPrice, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 2.5 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'btc_m15_don40_bull', tf: 'M15', currentPrice: curPrice, geom, usePartials: false, digits, cooldown: 120 }));
      }
    }

    // 4. BTC M15 PDH/PDL Sweep & Reclaim Fade (Weekday Only, 0.35*D1_ATR SL, Partials [1.5, 2.5, 3.5])
    if (newM15Closed && allow('btc_m15_pdhl_swp_wkdy') && dow >= 1 && dow <= 5) {
      let dir = 0;
      if (m15Bar.low < dc.pdl && curPrice > dc.pdl && curPrice > m15Bar.open) dir = 1;
      else if (m15Bar.high > dc.pdh && curPrice < dc.pdh && curPrice < m15Bar.open) dir = -1;
      if (dir !== 0) {
        const minR = Math.max(8.2 * spread, 0.35 * dc.dAtr10);
        const geom = buildGeom({ dir, entry: curPrice, minRisk: minR, maxRisk: minR, spread, maxSpreadRatio: 0.125, digits, targetRR: 3.5 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'btc_m15_pdhl_swp_wkdy', tf: 'M15', currentPrice: curPrice, geom, usePartials: true, runnerRR: 3.5, digits, cooldown: 90 }));
      }
    }
  }

  // ================== US EQUITY INDICES (NAS100, SP500, DJ30) ==================
  if (sym === 'NAS100' || sym === 'SP500' || sym === 'DJ30') {
    // 1. M15 3-Bar Pullback D1Up (All weekday hours avoiding 23:00-00:59 EET maintenance rollover)
    if (newM15Closed && allow('ix_m15_3bar_pb_d1up') && eetHm >= 60 && eetHm < 1380) {
      if (d1Up15 && h1.bar.close > h1.e20 && curPrice > m15Bar.open && m15Prev1.close < m15Prev1.open && m15Prev2.close < m15Prev2.open && curPrice > m15Prev1.close) {
        const minR = Math.max(14 * spread, 0.45 * dc.dAtr10);
        const geom = buildGeom({ dir: 1, entry: curPrice, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 1.8 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_m15_3bar_pb_d1up', tf: 'M15', currentPrice: curPrice, geom, usePartials: false, digits, cooldown: 90 }));
      }
    }

    // 2. H1 Donchian-10 Bull (09:00..22:00 EET ~ London+NY)
    if (newH1Closed && allow('ix_h1_don10_bull')) {
      const h1Hm = getEetTime(h1.bar.t).totalMinutes;
      if (h1Hm >= 540 && h1Hm <= 1320 && h1.hh10Cur > -Infinity && h1.bar.close > h1.hh10Cur && h1.p1.close <= h1.hh10Prev && (dc.e20 > dc.e50) && (h1.bar.close > dc.e50)) {
        const minR = Math.max(14 * spread, 0.60 * dc.dAtr10);
        const geom = buildGeom({ dir: 1, entry: h1.bar.close, minRisk: minR, maxRisk: minR, spread, digits, targetRR: 2.2 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_h1_don10_bull', tf: 'H1', currentPrice: h1.bar.close, geom, usePartials: false, digits, cooldown: 120 }));
      }
    }
  }

  return setups;
}
