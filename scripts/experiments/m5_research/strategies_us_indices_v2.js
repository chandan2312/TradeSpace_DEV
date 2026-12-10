/**
 * Equity Index v2 (NAS100, SP500, DJ30) — Bidirectional All-Regime Suite
 *
 * Strictly experimental research module (AGENTS.md Rule 1.8 & Rule 1.7).
 * Built strictly from <= 2024-12-31 structural discovery without 2025-2026 inspection:
 *  - Dynamic Europe/Athens (EET/EEST) trading day aggregation from causal M15 bars (pdh/pdl/pdc/DE20/DE50/DAtr10/NR4)
 *  - Symmetric BUY + SELL signal logic (zero long-only fragility)
 *  - Wide ATR stop floors (>= 0.45x-0.65x D1 ATR10) eliminating exactF wick slippage & spread dominance
 *  - Supports both Prop Partial Ladder [1.2, 2.0, 3.0] and Pure Bracket [1.8] exit modes per strategy
 */

import { getEetTime, getEetDayOfWeek, getTradingDayKey } from "../../../lib/time.js";
import { grindThenDisplacement } from "../../../lib/bias/reversals.js";
import { avgRange } from "../../../lib/patterns/core.js";
import { UsIndexV1State, evaluateUsIndexV1 } from "./strategies_us_indices_v1.js";

export const US_INDEX_V2_CANDIDATE_IDS = [
  "ix_h1_sqz_bo_h4",       // H1 BB Squeeze <p25 + H4 EMA20/50 trend + H1 Don10 displacement BO
  "ix_ny_am_rev_h1",       // 16:00-18:00 EET open H1 fade after 3 consecutive same-side H1 candles
  "ix_h1_pb_rth_mtf",      // 15:00-20:00 EET open H1 3-bar PB strictly aligned D1 + H4 + H1
  "ix_h1_mr_hl10_flat",    // Non-trending D1, 09:00-20:00 EET H1 10-bar Donchian false-break reclaim
  "ix_h4_engulf_trend",    // H4 engulfing pullback continuation aligned D1 + H4
  "ix_h1_d1_nr4_bo",       // D1 NR4 inside-day breakout at 15:00-20:00 EET aligned D1
  "ix_1800_3bar_pb_045",   // M15 18:00-21:30 EET 3-bar PB aligned D1 + H1 with widened >= 0.45*DA stop
  "ix_1500_3bar_pb_045",   // M15 15:00-21:30 EET 3-bar PB strictly aligned D1 + H4 + H1 (>= 0.45*DA stop)
  "ix_h1_grind_disp",      // H1 grind-then-displacement reversal (from lib/bias/reversals)
  "ix_1700_struct_rev",    // Existing proven M15/H1 QML/Playbook structural reversal (via v1 evaluator)
  "ix_h1_rsi2_pb",         // 14:00-21:00 EET H1 RSI(2)<15/>85 snapback aligned D1 + H4
  "ix_h1_mr_hl10_ny",      // Non-trending D1, 14:00-20:00 EET NY-session H1 10-bar sweep reclaim
];

// Strictly frozen from multi-era (2017-2024) + Digital Twin 1m (2018-2024) IS screening ONLY.
export const US_INDEX_V2_LOCKED_BY_SYM = {
  NAS100: [
    "ix_h1_sqz_bo_h4",
    "ix_ny_am_rev_h1",
    "ix_h1_mr_hl10_flat",
    "ix_1800_3bar_pb_045",
    "ix_1700_struct_rev",
  ],
  SP500: [
    "ix_ny_am_rev_h1",
    "ix_h1_pb_rth_mtf",
  ],
  DJ30: [
    "ix_h1_rsi2_pb",
    "ix_ny_am_rev_h1",
    "ix_h1_mr_hl10_ny",
  ],
};

export const US_INDEX_V2_PARTIALS_BY_SYM = {
  NAS100: {
    ix_h1_sqz_bo_h4: [1.2, 2.0, 3.0],
    ix_ny_am_rev_h1: [1.8],
    ix_h1_mr_hl10_flat: [1.2, 2.0, 3.0],
    ix_1800_3bar_pb_045: [1.8],
    ix_1700_struct_rev: [1.2, 2.0, 3.0],
  },
  SP500: {
    ix_ny_am_rev_h1: [1.2, 2.0, 3.0],
    ix_h1_pb_rth_mtf: [1.8],
  },
  DJ30: {
    ix_h1_rsi2_pb: [1.8],
    ix_ny_am_rev_h1: [1.2, 2.0, 3.0],
    ix_h1_mr_hl10_ny: [1.2, 2.0, 3.0],
  },
};

export const US_INDEX_V2_LOCKED_IDS = [
  ...new Set(Object.values(US_INDEX_V2_LOCKED_BY_SYM).flat()),
];

const emaAlpha = (n) => 2 / (n + 1);
const bodyPct = (b) => {
  const rng = b.high - b.low;
  return rng > 0 ? Math.abs(b.close - b.open) / rng : 0;
};

export function makeSetupV2({
  sym,
  modelId,
  tf = "H1",
  dir,
  entry,
  sl,
  now,
  digits = 2,
  spread = 1.0,
  reason = "",
  partials = [1.2, 2.0, 3.0],
  frac = [0.4, 0.3, 0.3],
}) {
  const round = (v) => Number(Number(v).toFixed(digits));
  const riskDist = Math.abs(entry - sl);
  if (!(riskDist > 0) || riskDist <= spread * 4) return null;

  const isBracket = partials.length === 1;
  const finalRR = partials[partials.length - 1];
  const tpFinal = round(entry + dir * riskDist * finalRR);
  const slR = round(sl);
  const entryR = round(entry);

  const targets = isBracket
    ? [{ id: "tp1", price: tpFinal, fraction: 1.0, rr: finalRR, kind: "target" }]
    : [
        { id: "tp1", price: round(entry + dir * riskDist * partials[0]), fraction: frac[0], rr: partials[0], kind: "partial_tp1" },
        { id: "tp2", price: round(entry + dir * riskDist * partials[1]), fraction: frac[1], rr: partials[1], kind: "partial_tp2" },
        { id: "runner", price: tpFinal, fraction: frac[2], rr: finalRR, kind: "target" },
      ];

  const stagedLevel = {
    entry: entryR,
    sl: slR,
    tp: tpFinal,
    targetRR: finalRR,
    tf,
    modelId,
    reason,
    orderType: "market",
    pendingExpiryMinutes: 5,
    closeAtEetMinutes: 0,
    cooldownMinutes: 5,
    lossCooldownMinutes: 5,
    skipPropTargetResolver: true,
    skipLegacyPreEntry: true,
    skipRevalidation: true,
    skipMicroBarWickCheck: true,
    skipMitigatedFriction: true,
    expiresAt: null,
    evidence: { usePartialExits: !isBracket },
    pureBracket: isBracket,
    usePartialExits: !isBracket,
    targets,
  };

  return {
    symbol: sym,
    tradeableSymbol: sym,
    permitted: true,
    dir,
    dirLabel: dir === 1 ? "BUY" : "SELL",
    currentPrice: entryR,
    opportunityScore: 85,
    scenario: {
      id: "day",
      label: "Day",
      horizonCode: 2,
    },
    entryModel: {
      id: modelId,
      name: modelId,
      badge: modelId,
    },
    stagedLevel,
  };
}

export class UsIndexV2State {
  constructor(sym, digits = 2, spread = 1.0) {
    this.sym = sym;
    this.digits = digits;
    this.spread = spread;

    // Incremental EET Daily tracker built from M15 bars
    this.m15Processed = -1;
    this.curDay = null;
    this.d1Days = []; // { dt, h, l, c, o, tr, de20, de50, atr10, isNr4 }
    this.dTrBuf = [];
    this.dRngBuf = [];

    // Incremental M15 EMAs
    this.m15E20 = null;
    this.m15E50 = null;
    this.m15Data = []; // { e20, e50 }

    // Incremental H1 trackers
    this.h1Processed = -1;
    this.h1E20 = null;
    this.h1E50 = null;
    this.h1RsiAvgG = 0;
    this.h1RsiAvgL = 0;
    this.h1PrevC = null;
    this.h1TrBuf = [];
    this.h1CloseBuf = [];
    this.h1BbwBuf = [];
    this.h1Data = []; // { e20, e50, atr14, bbW, bbSqz, rsi2 }

    // Incremental H4 trackers
    this.h4Processed = -1;
    this.h4E20 = null;
    this.h4E50 = null;
    this.h4Data = []; // { e20, e50 }

    // Per-strategy firing / cooldown trackers
    this.lastProcessedH1 = -1;
    this.lastProcessedH4 = -1;
    this.lastProcessedM15 = -1;
    this.dayFired = new Map(); // dayKey -> Set(tag)
    this.cooldownBarIdx = new Map(); // tag -> barIdx

    // Lazy delegate for ix_1700_struct_rev benchmark
    this.v1State = null;
  }

  _canFireDay(dayKey, tag) {
    const s = this.dayFired.get(dayKey);
    return !s || !s.has(tag);
  }

  _markDay(dayKey, tag) {
    let s = this.dayFired.get(dayKey);
    if (!s) {
      s = new Set();
      this.dayFired.set(dayKey, s);
      if (this.dayFired.size > 30) {
        const oldest = this.dayFired.keys().next().value;
        this.dayFired.delete(oldest);
      }
    }
    s.add(tag);
  }

  updateM15(m15Bars, maxIdx) {
    if (!m15Bars || maxIdx < 0) return;
    const k20 = emaAlpha(20);
    const k50 = emaAlpha(50);

    for (let i = this.m15Processed + 1; i <= maxIdx; i++) {
      const b = m15Bars[i];
      if (this.m15E20 == null) {
        this.m15E20 = b.close;
        this.m15E50 = b.close;
      } else {
        this.m15E20 += k20 * (b.close - this.m15E20);
        this.m15E50 += k50 * (b.close - this.m15E50);
      }
      this.m15Data[i] = { e20: this.m15E20, e50: this.m15E50 };

      const dow = getEetDayOfWeek(b.t);
      if (dow === 0 || dow === 6) continue;

      const dt = getTradingDayKey(b.t);
      const hm = getEetTime(b.t).totalMinutes;
      const inRth = hm >= 990 && hm < 1380 ? 1 : 0;

      if (!this.curDay || this.curDay.dt !== dt) {
        if (this.curDay && this.curDay.rthCount >= 16) {
          this._pushFinishedDay(this.curDay);
        }
        this.curDay = { dt, o: b.open, h: b.high, l: b.low, c: b.close, rthCount: inRth };
      } else {
        if (b.high > this.curDay.h) this.curDay.h = b.high;
        if (b.low < this.curDay.l) this.curDay.l = b.low;
        this.curDay.c = b.close;
        this.curDay.rthCount += inRth;
      }
    }
    this.m15Processed = maxIdx;
  }

  _pushFinishedDay(day) {
    const prev = this.d1Days.length ? this.d1Days[this.d1Days.length - 1] : null;
    const k20 = emaAlpha(20);
    const k50 = emaAlpha(50);
    const de20 = prev ? prev.de20 + k20 * (day.c - prev.de20) : day.c;
    const de50 = prev ? prev.de50 + k50 * (day.c - prev.de50) : day.c;
    const rng = day.h - day.l;
    const tr = prev
      ? Math.max(rng, Math.abs(day.h - prev.c), Math.abs(day.l - prev.c))
      : rng;

    this.dTrBuf.push(tr);
    if (this.dTrBuf.length > 10) this.dTrBuf.shift();
    const atr10 = this.dTrBuf.length === 10
      ? this.dTrBuf.reduce((a, v) => a + v, 0) / 10
      : NaN;

    this.dRngBuf.push(rng);
    if (this.dRngBuf.length > 4) this.dRngBuf.shift();
    const isNr4 = this.dRngBuf.length === 4 && rng <= Math.min(...this.dRngBuf) + 1e-9;

    this.d1Days.push({
      dt: day.dt, h: day.h, l: day.l, c: day.c, o: day.o,
      de20, de50, atr10, isNr4,
    });
  }

  getCausalDaily(dayKey) {
    if (!this.d1Days.length) return null;
    const d = this.d1Days[this.d1Days.length - 1];
    // Must belong strictly to an already-finished previous trading day
    if (d.dt >= dayKey) {
      if (this.d1Days.length < 2) return null;
      const prev = this.d1Days[this.d1Days.length - 2];
      return Number.isFinite(prev.atr10) && prev.atr10 > 0 ? prev : null;
    }
    return Number.isFinite(d.atr10) && d.atr10 > 0 ? d : null;
  }

  updateH1(h1Bars, maxIdx) {
    if (!h1Bars || maxIdx < 0) return;
    const k20 = emaAlpha(20);
    const k50 = emaAlpha(50);

    for (let i = this.h1Processed + 1; i <= maxIdx; i++) {
      const b = h1Bars[i];
      const dow = getEetDayOfWeek(b.t);
      if (dow === 0 || dow === 6) {
        this.h1Data[i] = i > 0 ? this.h1Data[i - 1] : null;
        continue;
      }
      const prevC = i > 0 ? h1Bars[i - 1].close : b.open;
      if (this.h1E20 == null) {
        this.h1E20 = b.close;
        this.h1E50 = b.close;
      } else {
        this.h1E20 += k20 * (b.close - this.h1E20);
        this.h1E50 += k50 * (b.close - this.h1E50);
      }

      const tr = Math.max(b.high - b.low, Math.abs(b.high - prevC), Math.abs(b.low - prevC));
      this.h1TrBuf.push(tr);
      if (this.h1TrBuf.length > 14) this.h1TrBuf.shift();
      const atr14 = this.h1TrBuf.length === 14
        ? this.h1TrBuf.reduce((a, v) => a + v, 0) / 14
        : NaN;

      this.h1CloseBuf.push(b.close);
      if (this.h1CloseBuf.length > 20) this.h1CloseBuf.shift();
      let bbW = NaN;
      if (this.h1CloseBuf.length === 20) {
        const mean = this.h1CloseBuf.reduce((a, v) => a + v, 0) / 20;
        let sq = 0;
        for (const v of this.h1CloseBuf) sq += (v - mean) ** 2;
        const sd = Math.sqrt(sq / 19);
        if (mean > 0) bbW = (4 * sd) / mean;
      }

      // Check prior bar BB squeeze strictly before updating bbW buffer
      let bbSqz = false;
      const prevBar = i > 0 ? this.h1Data[i - 1] : null;
      if (prevBar && Number.isFinite(prevBar.bbW) && this.h1BbwBuf.length >= 120) {
        const sorted = [...this.h1BbwBuf].sort((a, v) => a - v);
        // Pandas quantile(0.25) linear interpolation on length 120: idx = 0.25 * 119 = 29.75
        const qIdx = 0.25 * (sorted.length - 1);
        const lo = Math.floor(qIdx);
        const hi = Math.ceil(qIdx);
        const q25 = sorted[lo] + (qIdx - lo) * (sorted[hi] - sorted[lo]);
        bbSqz = prevBar.bbW < q25;
      }

      if (Number.isFinite(bbW)) {
        this.h1BbwBuf.push(bbW);
        if (this.h1BbwBuf.length > 120) this.h1BbwBuf.shift();
      }

      const dRsi = this.h1PrevC != null ? b.close - this.h1PrevC : 0;
      this.h1PrevC = b.close;
      this.h1RsiAvgG = 0.5 * Math.max(0, dRsi) + 0.5 * this.h1RsiAvgG;
      this.h1RsiAvgL = 0.5 * Math.max(0, -dRsi) + 0.5 * this.h1RsiAvgL;
      const rsi2 = 100 - 100 / (1 + this.h1RsiAvgG / Math.max(this.h1RsiAvgL, 1e-8));

      this.h1Data[i] = { e20: this.h1E20, e50: this.h1E50, atr14, bbW, bbSqz, rsi2 };
    }
    this.h1Processed = maxIdx;
  }

  updateH4(h4Bars, maxIdx) {
    if (!h4Bars || maxIdx < 0) return;
    const k20 = emaAlpha(20);
    const k50 = emaAlpha(50);

    for (let i = this.h4Processed + 1; i <= maxIdx; i++) {
      const b = h4Bars[i];
      const dow = getEetDayOfWeek(b.t);
      if (dow === 0 || dow === 6) {
        this.h4Data[i] = i > 0 ? this.h4Data[i - 1] : null;
        continue;
      }
      if (this.h4E20 == null) {
        this.h4E20 = b.close;
        this.h4E50 = b.close;
      } else {
        this.h4E20 += k20 * (b.close - this.h4E20);
        this.h4E50 += k50 * (b.close - this.h4E50);
      }
      this.h4Data[i] = { e20: this.h4E20, e50: this.h4E50 };
    }
    this.h4Processed = maxIdx;
  }
}

export function evaluateUsIndexV2({
  sym,
  master,
  indices,
  state,
  closeCutoff,
  now,
  enabledIds = US_INDEX_V2_CANDIDATE_IDS,
  partialsById = {},
  defaultPartials = [1.2, 2.0, 3.0],
}) {
  if (!master || !indices || !state) return [];
  const enabled = enabledIds instanceof Set ? enabledIds : new Set(enabledIds);
  const setups = [];

  const getP = (id) => partialsById[id] || defaultPartials;
  const pushSetup = (id, tf, dir, entry, sl, reason) => {
    const s = makeSetupV2({
      sym,
      modelId: id,
      tf,
      dir,
      entry,
      sl,
      now,
      digits: state.digits,
      spread: state.spread,
      reason,
      partials: getP(id),
    });
    if (s) setups.push(s);
  };

  const m15Bars = master.M15;
  const h1Bars = master.H1;
  const h4Bars = master.H4;
  const m15Idx = indices.m15Idx ?? indices.M15 ?? -1;
  const h1Idx = indices.h1Idx ?? indices.H1 ?? -1;
  const h4Idx = indices.h4Idx ?? indices.H4 ?? -1;

  state.updateM15(m15Bars, m15Idx);
  state.updateH1(h1Bars, h1Idx);
  state.updateH4(h4Bars, h4Idx);

  // Sync cursors on initial warmup boundary so stale prior-year bars never fire at t=0
  if (state.lastProcessedH1 === -1) {
    state.lastProcessedM15 = m15Idx;
    state.lastProcessedH1 = h1Idx;
    state.lastProcessedH4 = h4Idx;
    if (enabled.has("ix_1700_struct_rev") && !state.v1State) {
      state.v1State = new UsIndexV1State(sym, state.digits, state.spread);
    }
    return [];
  }

  // Delegate structural reversal benchmark cleanly to v1 evaluator if enabled
  if (enabled.has("ix_1700_struct_rev")) {
    if (!state.v1State) state.v1State = new UsIndexV1State(sym, state.digits, state.spread);
    const v1Setups = evaluateUsIndexV1({
      sym,
      master,
      indices,
      state: state.v1State,
      closeCutoff,
      now,
      enabledIds: ["ix_1700_struct_rev"],
      usePartials: getP("ix_1700_struct_rev").length > 1,
    });
    for (const s of v1Setups) {
      const pArr = getP("ix_1700_struct_rev");
      if (pArr.length === 1 && s.stagedLevel) {
        const rr = pArr[0];
        const risk = Math.abs(s.stagedLevel.entry - s.stagedLevel.sl);
        const tp = Number((s.stagedLevel.entry + s.dir * risk * rr).toFixed(state.digits));
        s.stagedLevel.tp = tp;
        s.stagedLevel.targetRR = rr;
        s.stagedLevel.targets = [{ id: "tp1", price: tp, fraction: 1.0, rr, kind: "target" }];
        s.stagedLevel.usePartialExits = false;
        s.stagedLevel.pureBracket = true;
        s.stagedLevel.evidence = { usePartialExits: false };
      }
      setups.push(s);
    }
  }

  const hasH4 = h4Idx >= 55 && state.h4Data[h4Idx];
  const h4Trend = (px) => {
    if (!hasH4) return { u: false, d: false };
    const h4 = state.h4Data[h4Idx];
    return {
      u: px > h4.e20 && h4.e20 > h4.e50,
      d: px < h4.e20 && h4.e20 < h4.e50,
    };
  };

  // ---------------- H4 CLOSED-BAR EVALUATIONS ----------------
  if (h4Idx > state.lastProcessedH4 && h4Idx >= 55) {
    state.lastProcessedH4 = h4Idx;
    const b = h4Bars[h4Idx];
    const b1 = h4Bars[h4Idx - 1];
    const dow = getEetDayOfWeek(b.t);
    const dayKey = getTradingDayKey(b.t);
    const d1 = state.getCausalDaily(dayKey);
    const h4d = state.h4Data[h4Idx];

    if (d1 && dow >= 1 && dow <= 5 && h4d && enabled.has("ix_h4_engulf_trend")) {
      const da = d1.atr10;
      const d1u = d1.c > d1.de20 && d1.de20 > d1.de50;
      const d1d = d1.c < d1.de20 && d1.de20 < d1.de50;
      const h4u = b.close > h4d.e20 && h4d.e20 > h4d.e50;
      const h4dwn = b.close < h4d.e20 && h4d.e20 < h4d.e50;
      const bp = bodyPct(b);

      if (d1u && h4u && b1.close < b1.open && b.close > b1.open && b.close > b.open && bp >= 0.50) {
        const raw = b.close - Math.min(b.low, b1.low);
        const risk = Math.min(1.5 * da, Math.max(0.65 * da, raw, state.spread * 8));
        pushSetup("ix_h4_engulf_trend", "H4", 1, b.close, b.close - risk, "H4 engulfing continuation BUY");
      } else if (d1d && h4dwn && b1.close > b1.open && b.close < b1.open && b.close < b.open && bp >= 0.50) {
        const raw = Math.max(b.high, b1.high) - b.close;
        const risk = Math.min(1.5 * da, Math.max(0.65 * da, raw, state.spread * 8));
        pushSetup("ix_h4_engulf_trend", "H4", -1, b.close, b.close + risk, "H4 engulfing continuation SELL");
      }
    }
  }

  // ---------------- H1 CLOSED-BAR EVALUATIONS ----------------
  if (h1Idx > state.lastProcessedH1 && h1Idx >= 60) {
    state.lastProcessedH1 = h1Idx;
    const b = h1Bars[h1Idx];
    const b1 = h1Bars[h1Idx - 1];
    const b2 = h1Bars[h1Idx - 2];
    const b3 = h1Bars[h1Idx - 3];
    const dow = getEetDayOfWeek(b.t);
    const dayKey = getTradingDayKey(b.t);
    const hm = getEetTime(b.t).totalMinutes;
    const d1 = state.getCausalDaily(dayKey);
    const hd = state.h1Data[h1Idx];

    if (d1 && dow >= 1 && dow <= 5 && hd && Number.isFinite(hd.atr14) && hd.atr14 > 0) {
      const da = d1.atr10;
      const ci = b.close, oi = b.open, hi = b.high, li = b.low;
      const bp = bodyPct(b);
      const d1u = d1.c > d1.de20 && d1.de20 > d1.de50;
      const d1d = d1.c < d1.de20 && d1.de20 < d1.de50;
      const h4 = h4Trend(ci);
      const h1u = ci > hd.e20 && hd.e20 > hd.e50;
      const h1d = ci < hd.e20 && hd.e20 < hd.e50;

      let hh10 = -Infinity, ll10 = Infinity;
      for (let k = h1Idx - 10; k < h1Idx; k++) {
        if (h1Bars[k].high > hh10) hh10 = h1Bars[k].high;
        if (h1Bars[k].low < ll10) ll10 = h1Bars[k].low;
      }

      // 1. H1 Squeeze Breakout (H4 trend aligned)
      if (enabled.has("ix_h1_sqz_bo_h4") && hd.bbSqz) {
        const dispB = ci > oi && bp >= 0.48 && (ci - oi) >= 0.55 * hd.atr14;
        const dispS = ci < oi && bp >= 0.48 && (oi - ci) >= 0.55 * hd.atr14;
        if (h4.u && ci > hh10 && dispB) {
          const risk = Math.max(0.55 * da, state.spread * 8);
          pushSetup("ix_h1_sqz_bo_h4", "H1", 1, ci, ci - risk, "H1 BB Squeeze H4-trend BUY");
        } else if (h4.d && ci < ll10 && dispS) {
          const risk = Math.max(0.55 * da, state.spread * 8);
          pushSetup("ix_h1_sqz_bo_h4", "H1", -1, ci, ci + risk, "H1 BB Squeeze H4-trend SELL");
        }
      }

      // 2. NY AM H1 Stretch Reversal (16:00-18:00 EET open, 1/day)
      if (enabled.has("ix_ny_am_rev_h1") && hm >= 960 && hm <= 1080 && state._canFireDay(dayKey, "NYAM")) {
        const upStretch = b1.close > b1.open && b2.close > b2.open && b3.close > b3.open && ci < b1.open && ci < oi && bp >= 0.50;
        const dnStretch = b1.close < b1.open && b2.close < b2.open && b3.close < b3.open && ci > b1.open && ci > oi && bp >= 0.50;
        if (upStretch) {
          const risk = Math.max(0.55 * da, hi - ci, state.spread * 8);
          pushSetup("ix_ny_am_rev_h1", "H1", -1, ci, ci + risk, "NY AM H1 3-bar up-stretch SELL");
          state._markDay(dayKey, "NYAM");
        } else if (dnStretch) {
          const risk = Math.max(0.55 * da, ci - li, state.spread * 8);
          pushSetup("ix_ny_am_rev_h1", "H1", 1, ci, ci - risk, "NY AM H1 3-bar down-stretch BUY");
          state._markDay(dayKey, "NYAM");
        }
      }

      // 3. H1 Strict 3-Bar Pullback (15:00-20:00 EET open, D1 + H4 + H1 aligned)
      if (enabled.has("ix_h1_pb_rth_mtf") && hm >= 900 && hm <= 1200) {
        const pbB = b1.close < b1.open && b2.close < b2.open && ci > b1.high && ci > oi && bp >= 0.45;
        const pbS = b1.close > b1.open && b2.close > b2.open && ci < b1.low && ci < oi && bp >= 0.45;
        if (d1u && h4.u && h1u && pbB) {
          const raw = ci - Math.min(li, b1.low, b2.low);
          const risk = Math.min(1.0 * da, Math.max(0.55 * da, raw, state.spread * 8));
          pushSetup("ix_h1_pb_rth_mtf", "H1", 1, ci, ci - risk, "RTH H1 strict MTF 3-bar PB BUY");
        } else if (d1d && h4.d && h1d && pbS) {
          const raw = Math.max(hi, b1.high, b2.high) - ci;
          const risk = Math.min(1.0 * da, Math.max(0.55 * da, raw, state.spread * 8));
          pushSetup("ix_h1_pb_rth_mtf", "H1", -1, ci, ci + risk, "RTH H1 strict MTF 3-bar PB SELL");
        }
      }

      // 4. H1 10-bar Donchian False-Break Reclaim (Non-trending D1, 09:00-20:00 EET open)
      const lastMr = state.cooldownBarIdx.get("H1MR") ?? -999;
      if (enabled.has("ix_h1_mr_hl10_flat") && !d1u && !d1d && hm >= 540 && hm <= 1200 && h1Idx - lastMr >= 6) {
        if (li < ll10 && ci > ll10 && ci > oi && bp >= 0.48) {
          const risk = Math.max(0.50 * da, ci - li, state.spread * 8);
          pushSetup("ix_h1_mr_hl10_flat", "H1", 1, ci, ci - risk, "Flat-D1 H1 10-bar LL sweep reclaim BUY");
          state.cooldownBarIdx.set("H1MR", h1Idx);
        } else if (hi > hh10 && ci < hh10 && ci < oi && bp >= 0.48) {
          const risk = Math.max(0.50 * da, hi - ci, state.spread * 8);
          pushSetup("ix_h1_mr_hl10_flat", "H1", -1, ci, ci + risk, "Flat-D1 H1 10-bar HH sweep reclaim SELL");
          state.cooldownBarIdx.set("H1MR", h1Idx);
        }
      }

      // 5. D1 NR4 Breakout on H1 (15:00-20:00 EET open, 1/day)
      if (enabled.has("ix_h1_d1_nr4_bo") && d1.isNr4 && hm >= 900 && hm <= 1200 && state._canFireDay(dayKey, "H1NR4")) {
        if (d1u && ci > d1.h && b1.close <= d1.h && ci > oi && bp >= 0.45) {
          const risk = Math.max(0.55 * da, state.spread * 8);
          pushSetup("ix_h1_d1_nr4_bo", "H1", 1, ci, ci - risk, "D1 NR4 PDH breakout BUY");
          state._markDay(dayKey, "H1NR4");
        } else if (d1d && ci < d1.l && b1.close >= d1.l && ci < oi && bp >= 0.45) {
          const risk = Math.max(0.55 * da, state.spread * 8);
          pushSetup("ix_h1_d1_nr4_bo", "H1", -1, ci, ci + risk, "D1 NR4 PDL breakout SELL");
          state._markDay(dayKey, "H1NR4");
        }
      }

      // 6. H1 Grind-then-Displacement Structural Reversal
      if (enabled.has("ix_h1_grind_disp") && h1Idx >= 120) {
        const win = h1Bars.slice(h1Idx - 120, h1Idx + 1);
        const avg = avgRange(win);
        if (avg > 0) {
          const gd = grindThenDisplacement(win, avg);
          if (gd && gd.age === 0) {
            const rMin = Math.max(avg * 1.4, ci * 0.0035, state.spread * 8);
            const rMax = Math.max(rMin * 1.3, ci * 0.012);
            const risk = Math.min(rMax, rMin);
            pushSetup("ix_h1_grind_disp", "H1", gd.dir, ci, ci - gd.dir * risk, "H1 grind-then-displacement reversal");
          }
        }
      }

      // 7. H1 RSI(2) Pullback aligned D1 + H4 (14:00-21:00 EET open)
      const prevHd = state.h1Data[h1Idx - 1];
      if (enabled.has("ix_h1_rsi2_pb") && prevHd && hm >= 840 && hm <= 1260) {
        if (d1u && h4.u && prevHd.rsi2 < 15 && ci > oi && bp >= 0.45) {
          const risk = Math.max(0.55 * da, ci - Math.min(li, b1.low), state.spread * 8);
          pushSetup("ix_h1_rsi2_pb", "H1", 1, ci, ci - risk, "H1 RSI2<15 D1+H4 pullback BUY");
        } else if (d1d && h4.d && prevHd.rsi2 > 85 && ci < oi && bp >= 0.45) {
          const risk = Math.max(0.55 * da, Math.max(hi, b1.high) - ci, state.spread * 8);
          pushSetup("ix_h1_rsi2_pb", "H1", -1, ci, ci + risk, "H1 RSI2>85 D1+H4 pullback SELL");
        }
      }

      // 8. H1 10-bar Donchian False-Break Reclaim NY session (Non-trending D1, 14:00-20:00 EET open)
      const lastMrNy = state.cooldownBarIdx.get("H1MR_NY") ?? -999;
      if (enabled.has("ix_h1_mr_hl10_ny") && !d1u && !d1d && hm >= 840 && hm <= 1200 && h1Idx - lastMrNy >= 6) {
        if (li < ll10 && ci > ll10 && ci > oi && bp >= 0.50) {
          const risk = Math.max(0.50 * da, ci - li, state.spread * 8);
          pushSetup("ix_h1_mr_hl10_ny", "H1", 1, ci, ci - risk, "NY Flat-D1 H1 10-bar LL sweep reclaim BUY");
          state.cooldownBarIdx.set("H1MR_NY", h1Idx);
        } else if (hi > hh10 && ci < hh10 && ci < oi && bp >= 0.50) {
          const risk = Math.max(0.50 * da, hi - ci, state.spread * 8);
          pushSetup("ix_h1_mr_hl10_ny", "H1", -1, ci, ci + risk, "NY Flat-D1 H1 10-bar HH sweep reclaim SELL");
          state.cooldownBarIdx.set("H1MR_NY", h1Idx);
        }
      }
    }
  }

  // ---------------- M15 CLOSED-BAR EVALUATIONS ----------------
  if (m15Idx > state.lastProcessedM15 && m15Idx >= 60 && h1Idx >= 55) {
    state.lastProcessedM15 = m15Idx;
    const b = m15Bars[m15Idx];
    const b1 = m15Bars[m15Idx - 1];
    const b2 = m15Bars[m15Idx - 2];
    const dow = getEetDayOfWeek(b.t);
    const dayKey = getTradingDayKey(b.t);
    const hm = getEetTime(b.t).totalMinutes;
    const d1 = state.getCausalDaily(dayKey);
    const hd = state.h1Data[h1Idx];

    if (d1 && dow >= 1 && dow <= 5 && hd) {
      const da = d1.atr10;
      const ci = b.close, oi = b.open, hi = b.high, li = b.low;
      const bp = bodyPct(b);
      const d1u = d1.c > d1.de20 && d1.de20 > d1.de50;
      const d1d = d1.c < d1.de20 && d1.de20 < d1.de50;
      const h1u = ci > hd.e20 && hd.e20 > hd.e50;
      const h1d = ci < hd.e20 && hd.e20 < hd.e50;
      const h4 = h4Trend(ci);

      const pbB = b1.close < b1.open && b2.close < b2.open && ci > b1.high && ci > oi && bp >= 0.50;
      const pbS = b1.close > b1.open && b2.close > b2.open && ci < b1.low && ci < oi && bp >= 0.50;

      // M15 18:00-21:30 EET 3-bar PB (widened >= 0.45*DA stop)
      const last18 = state.cooldownBarIdx.get("M15_1800") ?? -999;
      if (enabled.has("ix_1800_3bar_pb_045") && hm >= 1080 && hm <= 1290 && m15Idx - last18 >= 8) {
        if (d1u && h1u && pbB) {
          const raw = ci - Math.min(li, b1.low, b2.low);
          const risk = Math.min(0.85 * da, Math.max(0.45 * da, raw, state.spread * 8));
          pushSetup("ix_1800_3bar_pb_045", "M15", 1, ci, ci - risk, "18:00 M15 MTF 3-bar PB BUY (wide 0.45 DA)");
          state.cooldownBarIdx.set("M15_1800", m15Idx);
        } else if (d1d && h1d && pbS) {
          const raw = Math.max(hi, b1.high, b2.high) - ci;
          const risk = Math.min(0.85 * da, Math.max(0.45 * da, raw, state.spread * 8));
          pushSetup("ix_1800_3bar_pb_045", "M15", -1, ci, ci + risk, "18:00 M15 MTF 3-bar PB SELL (wide 0.45 DA)");
          state.cooldownBarIdx.set("M15_1800", m15Idx);
        }
      }

      // M15 15:00-21:30 EET Strict Triple-MTF (D1+H4+H1) 3-bar PB
      const last15 = state.cooldownBarIdx.get("M15_1500") ?? -999;
      if (enabled.has("ix_1500_3bar_pb_045") && hm >= 900 && hm <= 1290 && m15Idx - last15 >= 8) {
        if (d1u && h4.u && h1u && pbB) {
          const raw = ci - Math.min(li, b1.low, b2.low);
          const risk = Math.min(0.85 * da, Math.max(0.45 * da, raw, state.spread * 8));
          pushSetup("ix_1500_3bar_pb_045", "M15", 1, ci, ci - risk, "15:00 M15 strict D1+H4+H1 PB BUY");
          state.cooldownBarIdx.set("M15_1500", m15Idx);
        } else if (d1d && h4.d && h1d && pbS) {
          const raw = Math.max(hi, b1.high, b2.high) - ci;
          const risk = Math.min(0.85 * da, Math.max(0.45 * da, raw, state.spread * 8));
          pushSetup("ix_1500_3bar_pb_045", "M15", -1, ci, ci + risk, "15:00 M15 strict D1+H4+H1 PB SELL");
          state.cooldownBarIdx.set("M15_1500", m15Idx);
        }
      }
    }
  }

  return setups;
}
