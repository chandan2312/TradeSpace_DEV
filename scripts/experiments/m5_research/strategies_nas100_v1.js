import { avgRange } from '../../../lib/patterns/core.js';
import { liquidityMap } from '../../../lib/bias/liquidity.js';
import { detectSetup } from '../../../lib/bias/playbook.js';
import { analyzeHTFLiquidity } from '../../../lib/bias/htfLiquidity.js';
import { analyzeStructure } from '../../../lib/bias/structure.js';
import { getEetDayOfWeek, getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const NAS100_V1_IDS = [
  'nas_rsi2_open',
  'nas_pdh_accept',
  'nas_vwap_pb_long',
  'nas_nr4_or30_bo',
  'nas_or30_1100_cont',
  'nas_pwr_hour_eod',
  'nas_pwr_hour_ov',
  'nas_bear_shield',
  'nas_1700_struct_rev',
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
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgG = 0.5 * g + 0.5 * avgG;
    avgL = 0.5 * l + 0.5 * avgL;
  }
  if (avgL < 1e-8) return 100;
  return 100 - 100 / (1 + avgG / avgL);
}
function medianArr(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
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
  };
}

function makeSetup({ symbol, dir, modelId, currentPrice, geom, usePartials = true, digits, closeAtEetMinutes = 1365, cooldown = 30, evidence = {}, now }) {
  const staged = {
    entry: geom.entry,
    sl: geom.sl,
    tp: geom.tp,
    targetRR: usePartials ? 4.0 : 2.0,
    tf: 'M15',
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
    evidence: { ...evidence, usePartialExits: usePartials },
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

export class Nas100V1State {
  constructor(sym, digits = 2, spread = 1.8) {
    this.symbol = sym;
    this.digits = digits;
    this.spread = spread;
    this.lastM5Idx = -1;
    this.lastM15Idx = -1;
    this.lastH1Idx = -1;
    this.lastH4Idx = -1;
    this.lastD1Idx = -1;

    // Causal TOD True Range% queues per minute-of-day (max 60 samples)
    this.todM5Tr = new Map();
    this.todM15Tr = new Map();

    // Daily causal context (updated on newly closed D1 bar)
    this.d1Ctx = null;
    this.h1Ctx = null;
    this.cachedHtfLiq = null;

    // Per-trading-day session trackers
    this.curDayKey = null;
    this.rthOpen = NaN;
    this.or15H = NaN; this.or15L = NaN;
    this.or30H = NaN; this.or30L = NaN;
    this.pvCum = 0; this.vCum = 0; this.vwap = NaN; this.prevM5AboveVwap = false;
    this.firedToday = new Set();

    // Causal incremental M15 EMAs
    this.m15Ema20 = null;
    this.m15Ema50 = null;
    this.seenStruct = new Set();
  }
}

export function evaluateNas100V1({
  sym, master, indices, state, closeCutoff, now, enabledIds = NAS100_V1_IDS, usePartials = true,
}) {
  if (!indices || indices.m5Idx < 20 || indices.m15Idx < 60 || indices.h1Idx < 50 || indices.d1Idx < 52) return [];
  const dow = getEetDayOfWeek(closeCutoff);
  if (dow === 0 || dow === 6) return [];

  const eet = getEetTime(closeCutoff);
  const cm = eet.totalMinutes; // 16:30 EET = 990, 17:00 = 1020, 18:00 = 1080, 21:15 = 1275, 22:45 = 1365
  const dayKey = getTradingDayKey(closeCutoff);
  if (state.curDayKey !== dayKey) {
    state.curDayKey = dayKey;
    state.rthOpen = NaN;
    state.or15H = NaN; state.or15L = NaN;
    state.or30H = NaN; state.or30L = NaN;
    state.pvCum = 0; state.vCum = 0; state.vwap = NaN; state.prevM5AboveVwap = false;
    state.firedToday.clear();
  }

  // 1. Update D1 causal context strictly on closed D1 bar close
  if (indices.d1Idx !== state.lastD1Idx) {
    state.lastD1Idx = indices.d1Idx;
    const d1Slice = master.D1.slice(Math.max(0, indices.d1Idx - 60), indices.d1Idx + 1);
    const closes = d1Slice.map(b => b.close);
    const e20 = calcEmaSeries(d1Slice, 20).at(-1);
    const e50 = calcEmaSeries(d1Slice, 50).at(-1);
    const rsi2 = calcRsi2Last(closes);
    let trSum = 0;
    const atrBars = d1Slice.slice(-11);
    for (let k = 1; k < atrBars.length; k++) {
      const b = atrBars[k], pc = atrBars[k - 1].close;
      trSum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    }
    const dAtr10 = atrBars.length > 1 ? trSum / (atrBars.length - 1) : 0;
    const lastD = d1Slice.at(-1);
    const rngs4 = d1Slice.slice(-4).map(b => b.high - b.low);
    const isNr4 = rngs4.length === 4 && (lastD.high - lastD.low) <= Math.min(...rngs4) + 1e-9;
    state.d1Ctx = { pdh: lastD.high, pdl: lastD.low, pdc: lastD.close, e20, e50, rsi2, dAtr10, isNr4 };
  }

  // 2. Update H1 causal EMAs
  if (indices.h1Idx !== state.lastH1Idx) {
    state.lastH1Idx = indices.h1Idx;
    const h1Slice = master.H1.slice(Math.max(0, indices.h1Idx - 70), indices.h1Idx + 1);
    const e20 = calcEmaSeries(h1Slice, 20).at(-1);
    const e50 = calcEmaSeries(h1Slice, 50).at(-1);
    state.h1Ctx = { e20, e50, c: h1Slice.at(-1).close };
  }

  // 3. Update H4 liquidity cache
  if (indices.h4Idx !== state.lastH4Idx && indices.h4Idx >= 12) {
    state.lastH4Idx = indices.h4Idx;
    const h4 = master.H4.slice(Math.max(0, indices.h4Idx - 89), indices.h4Idx + 1);
    const d1 = master.D1.slice(Math.max(0, indices.d1Idx - 44), indices.d1Idx + 1);
    state.cachedHtfLiq = analyzeHTFLiquidity({ H4: h4, D1: d1 });
  }

  const setups = [];
  const allow = (id) => enabledIds.includes(id);
  const dc = state.d1Ctx;
  if (!dc || !(dc.dAtr10 > 0)) return setups;
  const { digits, spread } = state;

  // 4. Advance closed M5 bars strictly causally (for TOD ATR5 + RTH Volume-VWAP)
  const newM5 = indices.m5Idx !== state.lastM5Idx;
  let todAtr5 = 0;
  if (newM5) {
    const startIdx = state.lastM5Idx < 0 ? Math.max(1, indices.m5Idx - 6000) : state.lastM5Idx + 1;
    for (let k = startIdx; k <= indices.m5Idx; k++) {
      const b = master.M5[k], pb = master.M5[k - 1];
      const tr = Math.max(b.high - b.low, Math.abs(b.high - pb.close), Math.abs(b.low - pb.close));
      const bEet = getEetTime(b.t + 300);
      const slot = bEet.totalMinutes;
      const arr = state.todM5Tr.get(slot) || [];
      if (k === indices.m5Idx) {
        const medPct = arr.length >= 10 ? medianArr(arr) : 0.0004;
        todAtr5 = Math.max(b.close * medPct, b.close * 0.00025);
      }
      arr.push(tr / b.close);
      if (arr.length > 60) arr.shift();
      state.todM5Tr.set(slot, arr);
    }
    state.lastM5Idx = indices.m5Idx;

    // Accumulate causal RTH Volume-VWAP starting 16:30 EET (bar open >= 16:30 EET => bar close >= 16:35 EET, cm >= 995 and cm <= 1380)
    const m5Bar = master.M5[indices.m5Idx];
    const m5Prev = master.M5[indices.m5Idx - 1];
    const barOpenMin = getEetTime(m5Bar.t).totalMinutes;
    if (barOpenMin >= 990 && barOpenMin < 1380 && getTradingDayKey(m5Bar.t) === dayKey) {
      const prevVwap = state.vwap;
      state.prevM5AboveVwap = Number.isFinite(prevVwap) && m5Prev.close > prevVwap;
      const typ = (m5Bar.high + m5Bar.low + m5Bar.close) / 3;
      const vol = Math.max(Number(m5Bar.volume || 1), 1e-4);
      state.pvCum += typ * vol;
      state.vCum += vol;
      state.vwap = state.pvCum / state.vCum;

      // Track OR15 & OR30 cleanly from M5 bars too
      if (barOpenMin === 990 && Number.isNaN(state.rthOpen)) state.rthOpen = m5Bar.open;
      if (barOpenMin >= 990 && barOpenMin < 1005) {
        state.or15H = Number.isNaN(state.or15H) ? m5Bar.high : Math.max(state.or15H, m5Bar.high);
        state.or15L = Number.isNaN(state.or15L) ? m5Bar.low : Math.min(state.or15L, m5Bar.low);
      }
      if (barOpenMin >= 990 && barOpenMin < 1020) {
        state.or30H = Number.isNaN(state.or30H) ? m5Bar.high : Math.max(state.or30H, m5Bar.high);
        state.or30L = Number.isNaN(state.or30L) ? m5Bar.low : Math.min(state.or30L, m5Bar.low);
      }

      // MODEL 3: First RTH Volume-VWAP Pullback Long (16:50..19:30 EET => cm in 1010..1170)
      if (allow('nas_vwap_pb_long') && !state.firedToday.has('vwap_pb') && cm >= 1010 && cm <= 1170 && Number.isFinite(state.vwap)) {
        if (state.prevM5AboveVwap && m5Bar.low <= state.vwap + 0.2 * todAtr5 && m5Bar.close > state.vwap && m5Bar.close > m5Bar.open && bodyPct(m5Bar) >= 0.45) {
          const rawSl = Math.min(m5Bar.low, m5Prev.low) - 0.2 * todAtr5;
          const geom = buildGeom({
            dir: 1, entry: m5Bar.close, rawSl,
            minRisk: Math.max(todAtr5 * 2.0, m5Bar.close * 0.0006, spread * 7.5),
            maxRisk: dc.dAtr10 * 0.45, spread, digits,
          });
          if (geom) {
            state.firedToday.add('vwap_pb');
            setups.push(makeSetup({
              symbol: sym, dir: 1, modelId: 'nas_vwap_pb_long', currentPrice: m5Bar.close, geom, usePartials, digits,
              closeAtEetMinutes: 1365, now,
              evidence: { vwap: rnd(state.vwap, 2), aboveD1E50: dc.pdc > dc.e50, aboveD1E10: dc.pdc > dc.e20 },
            }));
          }
        }
      }
    }
  }

  // 5. Evaluate M15 models ONLY when a new M15 bar has closed
  if (indices.m15Idx === state.lastM15Idx) return setups;
  const startM15 = state.lastM15Idx < 0 ? Math.max(1, indices.m15Idx - 2500) : state.lastM15Idx + 1;
  let todAtr15 = 0;
  for (let k = startM15; k <= indices.m15Idx; k++) {
    const b = master.M15[k], pb = master.M15[k - 1];
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pb.close), Math.abs(b.low - pb.close));
    const slot = getEetTime(b.t + 900).totalMinutes;
    const arr = state.todM15Tr.get(slot) || [];
    if (k === indices.m15Idx) {
      const medPct = arr.length >= 10 ? medianArr(arr) : 0.0008;
      todAtr15 = Math.max(b.close * medPct, b.close * 0.0004);
    }
    arr.push(tr / b.close);
    if (arr.length > 60) arr.shift();
    state.todM15Tr.set(slot, arr);

    state.m15Ema20 = state.m15Ema20 == null ? b.close : (b.close * (2 / 21) + state.m15Ema20 * (19 / 21));
    state.m15Ema50 = state.m15Ema50 == null ? b.close : (b.close * (2 / 51) + state.m15Ema50 * (49 / 51));
  }
  state.lastM15Idx = indices.m15Idx;

  const m15 = master.M15.slice(Math.max(0, indices.m15Idx - 159), indices.m15Idx + 1);
  const bar = m15.at(-1), p1 = m15.at(-2), p2 = m15.at(-3);
  const minRisk15 = Math.max(dc.dAtr10 * 0.18, todAtr15 * 1.2, bar.close * 0.0008, spread * 7.5);
  const maxRisk15 = Math.max(minRisk15 * 1.5, dc.dAtr10 * 0.50);

  // MODEL 1: Cash-Open Daily RSI(2) < 20 in D1 > EMA50 Uptrend (16:45 EET = close of 16:30-16:45 opening bar => cm === 1005)
  if (allow('nas_rsi2_open') && cm === 1005 && !state.firedToday.has('rsi2_open')) {
    if (Number.isFinite(dc.rsi2) && dc.rsi2 < 20 && dc.pdc > dc.e50) {
      const rawSl = Number.isFinite(state.or15L) ? Math.min(state.or15L, bar.close - 0.35 * dc.dAtr10) : (bar.close - 0.35 * dc.dAtr10);
      const geom = buildGeom({ dir: 1, entry: bar.close, rawSl, minRisk: minRisk15, maxRisk: maxRisk15, spread, digits });
      if (geom) {
        state.firedToday.add('rsi2_open');
        setups.push(makeSetup({
          symbol: sym, dir: 1, modelId: 'nas_rsi2_open', currentPrice: bar.close, geom, usePartials, digits,
          closeAtEetMinutes: 1365, now, evidence: { dRsi2: rnd(dc.rsi2, 1) },
        }));
      }
    }
  }

  // MODEL 2: PDH 2-Bar Institutional Acceptance Continuation (16:30..20:30 EET => cm 990..1230)
  if (allow('nas_pdh_accept') && !state.firedToday.has('pdh_acc') && cm >= 990 && cm <= 1230) {
    if (bar.close > dc.pdh && p1.close > dc.pdh && bar.close > bar.open && bodyPct(bar) >= 0.50) {
      const rawSl = Math.min(bar.low, p1.low) - 0.2 * todAtr15;
      const geom = buildGeom({ dir: 1, entry: bar.close, rawSl, minRisk: minRisk15, maxRisk: dc.dAtr10 * 0.45, spread, digits });
      if (geom) {
        state.firedToday.add('pdh_acc');
        setups.push(makeSetup({
          symbol: sym, dir: 1, modelId: 'nas_pdh_accept', currentPrice: bar.close, geom, usePartials, digits,
          closeAtEetMinutes: 1365, now, evidence: { pdh: dc.pdh, aboveD1E20: dc.pdc > dc.e20 },
        }));
      }
    }
  }

  // MODEL 4: NR4 Volatility-Coil OR30 Bidirectional Breakout (17:00..19:00 EET => cm 1020..1140)
  if (allow('nas_nr4_or30_bo') && dc.isNr4 && !state.firedToday.has('nr4') && cm >= 1020 && cm <= 1140 && Number.isFinite(state.or30H)) {
    if (dc.pdc > dc.e20 && bar.close > state.or30H && bar.close > bar.open && bodyPct(bar) >= 0.50) {
      const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: Math.min(bar.low, state.or30L), minRisk: minRisk15, maxRisk: maxRisk15, spread, digits });
      if (geom) {
        state.firedToday.add('nr4');
        setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'nas_nr4_or30_bo', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, now, evidence: { or30H: state.or30H } }));
      }
    } else if (dc.pdc < dc.e20 && bar.close < state.or30L && bar.close < bar.open && bodyPct(bar) >= 0.50) {
      const geom = buildGeom({ dir: -1, entry: bar.close, rawSl: Math.max(bar.high, state.or30H), minRisk: minRisk15, maxRisk: maxRisk15, spread, digits });
      if (geom) {
        state.firedToday.add('nr4');
        setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'nas_nr4_or30_bo', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, now, evidence: { or30L: state.or30L } }));
      }
    }
  }

  // MODEL 5: 18:00 EET (11:00 ET) OR30 Bullish Continuation (cm === 1080)
  if (allow('nas_or30_1100_cont') && cm === 1080 && !state.firedToday.has('1100') && Number.isFinite(state.or30H)) {
    if (bar.close > state.or30H && bar.close > state.m15Ema20) {
      const rawSl = Math.min(bar.low, p1.low, p2.low) - 0.2 * todAtr15;
      const geom = buildGeom({ dir: 1, entry: bar.close, rawSl, minRisk: minRisk15, maxRisk: dc.dAtr10 * 0.45, spread, digits });
      if (geom) {
        state.firedToday.add('1100');
        setups.push(makeSetup({
          symbol: sym, dir: 1, modelId: 'nas_or30_1100_cont', currentPrice: bar.close, geom, usePartials, digits,
          closeAtEetMinutes: 1365, now, evidence: { aboveD1E50: dc.pdc > dc.e50 },
        }));
      }
    }
  }

  // MODEL 6a & 6b: 21:15 EET (14:15 ET) Power Hour Trend Continuation (cm === 1290 = close of 21:15-21:30 bar vs 1275 = close of 21:00-21:15 bar; use 1290 = 14:15-14:30 or 1275? Study used ny_tm==1215=14:15 bar close -> 14:30 = 21:30 EET = 1290)
  if ((allow('nas_pwr_hour_eod') || allow('nas_pwr_hour_ov')) && cm === 1290 && Number.isFinite(state.rthOpen)) {
    let dir = 0, rawSl = 0;
    if (bar.close > state.rthOpen && state.m15Ema20 > state.m15Ema50) {
      dir = 1; rawSl = Math.min(bar.low, p1.low, p2.low, m15.at(-4).low) - 0.2 * todAtr15;
    } else if (dc.pdc < dc.e20 && dc.pdc < dc.e50 && bar.close < state.rthOpen && state.m15Ema20 < state.m15Ema50) {
      dir = -1; rawSl = Math.max(bar.high, p1.high, p2.high, m15.at(-4).high) + 0.2 * todAtr15;
    }
    if (dir !== 0) {
      const geom = buildGeom({ dir, entry: bar.close, rawSl, minRisk: minRisk15, maxRisk: dc.dAtr10 * 0.45, spread, digits });
      if (geom) {
        if (allow('nas_pwr_hour_eod') && !state.firedToday.has('ph_eod')) {
          state.firedToday.add('ph_eod');
          setups.push(makeSetup({ symbol: sym, dir, modelId: 'nas_pwr_hour_eod', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, now, evidence: { dir } }));
        }
        if (allow('nas_pwr_hour_ov') && !state.firedToday.has('ph_ov')) {
          state.firedToday.add('ph_ov');
          setups.push(makeSetup({ symbol: sym, dir, modelId: 'nas_pwr_hour_ov', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, now, evidence: { dir } }));
        }
      }
    }
  }

  // MODEL 7: Bear-Regime Structural Short Shield (< D1 EMA20 < D1 EMA50 + H1 Bear 3-bar Pullback Break OR Gap-Up Fail)
  if (allow('nas_bear_shield') && cm >= 1005 && cm <= 1170) {
    // 7a) Full Bear MTF 3-Bar Pullback Break
    const fullBear = dc.pdc < dc.e20 && dc.e20 < dc.e50 && state.h1Ctx && state.h1Ctx.c < state.h1Ctx.e20 && state.h1Ctx.e20 < state.h1Ctx.e50;
    if (fullBear && !state.firedToday.has('bear3') && p1.close > p1.open && p2.close > p2.open && bar.close < p1.low && bar.close < bar.open && bodyPct(bar) >= 0.50) {
      const rawSl = Math.max(bar.high, p1.high, p2.high) + 0.2 * todAtr15;
      const geom = buildGeom({ dir: -1, entry: bar.close, rawSl, minRisk: Math.max(dc.dAtr10 * 0.22, minRisk15), maxRisk: maxRisk15, spread, digits });
      if (geom) {
        state.firedToday.add('bear3');
        setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'nas_bear_shield', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, now, evidence: { sub: 'bear_3bar_pb' } }));
      }
    } else if (!state.firedToday.has('gapfail') && Number.isFinite(state.rthOpen) && Number.isFinite(state.or15L) && cm <= 1050) {
      // 7b) Gap-Up (>0.30*D1_ATR vs pdc) Failing Below OR15 Low
      const gap = (state.rthOpen - dc.pdc) / dc.dAtr10;
      if (gap > 0.30 && bar.close < state.or15L && bar.close < bar.open && bodyPct(bar) >= 0.55) {
        const geom = buildGeom({ dir: -1, entry: bar.close, rawSl: state.or15H, minRisk: minRisk15, maxRisk: maxRisk15, spread, digits });
        if (geom) {
          state.firedToday.add('gapfail');
          setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'nas_bear_shield', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, now, evidence: { sub: 'gap_fail', gap: rnd(gap, 2) } }));
        }
      }
    }
  }

  // MODEL 8: 17:00 EET (10:00 AM NY) lib/bias Structural Reversal (Playbook A + HTF Sweep+MSS)
  if (allow('nas_1700_struct_rev') && !state.firedToday.has('1700rev') && cm >= 1020 && cm < 1080) {
    const avg = avgRange(m15);
    if (avg > 0) {
      let chosen = null;
      const liq = liquidityMap(m15, avg);
      const pb = detectSetup(liq.sweeps, m15);
      if (pb && pb.mssAgeMin === 0 && pb.grade === 'A') {
        const sw = liq.sweeps.find(s => s.name === pb.pool && -s.side === pb.dir);
        const rec = m15.slice(-Math.min(12, pb.sweptAgo + 2));
        const ext = pb.dir === 1 ? Math.min(m15[sw?.sweptAt]?.low ?? bar.low, ...rec.map(b => b.low)) : Math.max(m15[sw?.sweptAt]?.high ?? bar.high, ...rec.map(b => b.high));
        chosen = { dir: pb.dir, rawSl: ext - pb.dir * 0.25 * avg, src: `playbook_a:${pb.pool}` };
      } else if (state.cachedHtfLiq?.sweeps?.length) {
        const sw4 = state.cachedHtfLiq.sweeps.find(s => s.age <= 1);
        if (sw4) {
          const ev = analyzeStructure(m15, avg).lastEvent;
          if (ev && ev.dir === sw4.reversalDir && ev.displaced && ev.age === 0 && m15[ev.i].time >= sw4.time) {
            const rec = m15.slice(-8);
            const ext = ev.dir === 1 ? Math.min(sw4.sweptPrice, ...rec.map(b => b.low)) : Math.max(sw4.sweptPrice, ...rec.map(b => b.high));
            chosen = { dir: ev.dir, rawSl: ext - ev.dir * 0.25 * avg, src: `htf_sweep:${sw4.name}` };
          }
        }
      }
      if (chosen) {
        const key = `${chosen.src}:${bar.time}`;
        if (!state.seenStruct.has(key)) {
          const geom = buildGeom({ dir: chosen.dir, entry: bar.close, rawSl: chosen.rawSl, minRisk: Math.max(avg * 1.15, spread * 7.5), maxRisk: avg * 3.8, spread, digits });
          if (geom) {
            state.seenStruct.add(key);
            state.firedToday.add('1700rev');
            setups.push(makeSetup({
              symbol: sym, dir: chosen.dir, modelId: 'nas_1700_struct_rev', currentPrice: bar.close, geom, usePartials, digits,
              closeAtEetMinutes: 1365, now, evidence: { src: chosen.src },
            }));
          }
        }
      }
    }
  }

  return setups;
}
