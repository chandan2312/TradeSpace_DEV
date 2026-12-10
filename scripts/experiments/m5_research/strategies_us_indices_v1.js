import { liquidityMap } from '../../../lib/bias/liquidity.js';
import { detectSetup } from '../../../lib/bias/playbook.js';
import { avgRange } from '../../../lib/patterns/core.js';
import { getEetDayOfWeek, getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const US_INDEX_V1_IDS = [
  'ix_pwr_hour_ov',
  'ix_pdh_2bar_accept',
  'ix_1800_3bar_pb_mtf',
  'ix_or30_1800_cont',
  'ix_h1_sqz_bo_long',
  'ix_rsi2_open_long',
  'ix_1700_struct_rev',
];

export const US_INDEX_LOCKED_BY_SYM = {
  NAS100: ['ix_pdh_2bar_accept', 'ix_pwr_hour_ov', 'ix_rsi2_open_long', 'ix_h1_sqz_bo_long', 'ix_1700_struct_rev', 'ix_1800_3bar_pb_mtf'],
  SP500:  ['ix_pdh_2bar_accept', 'ix_pwr_hour_ov', 'ix_h1_sqz_bo_long', 'ix_or30_1800_cont'],
  DJ30:   ['ix_or30_1800_cont', 'ix_pwr_hour_ov'],
};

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
function medianArr(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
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
  return (4 * Math.sqrt(v / period)) / m;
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

function makeSetup({ symbol, dir, modelId, tf = 'M15', currentPrice, geom, usePartials = true, digits, closeAtEetMinutes = 0, cooldown = 90, evidence = {} }) {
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

export class UsIndexV1State {
  constructor(sym, digits = 2, spread = 1.8) {
    this.symbol = sym;
    this.digits = digits;
    this.spread = spread;
    this.lastM15Idx = -1;
    this.lastH1Idx = -1;
    this.lastD1Idx = -1;
    this.todM15Tr = new Map();
    this.d1Ctx = null;
    this.h1E20 = null;
    this.h1E50 = null;
    this.curDayKey = null;
    this.rthOpen = NaN;
    this.or30H = NaN;
    this.or30L = NaN;
    this.m15Ema20 = null;
    this.m15Ema50 = null;
    this.firedToday = new Set();
    this.lastBarFired = new Map();
    this.seenStruct = new Set();
  }
}

export function evaluateUsIndexV1({
  sym, master, indices, state, closeCutoff, now, enabledIds = US_INDEX_V1_IDS, usePartials = true,
}) {
  if (!indices || indices.m15Idx < 60 || indices.h1Idx < 145 || indices.d1Idx < 50) return [];
  const dow = getEetDayOfWeek(closeCutoff);
  if (dow === 0 || dow === 6) return [];

  const dayKey = getTradingDayKey(closeCutoff);
  if (state.curDayKey !== dayKey) {
    state.curDayKey = dayKey;
    state.rthOpen = NaN;
    state.or30H = NaN; state.or30L = NaN;
    state.firedToday.clear();
  }

  // Causal D1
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

  const dc = state.d1Ctx;
  if (!dc || !(dc.dAtr10 > 0)) return [];
  const allow = (id) => enabledIds.includes(id);
  const { digits, spread } = state;
  const d1Up = dc.pdc > dc.e20 && dc.e20 > dc.e50;
  const d1Down = dc.pdc < dc.e20 && dc.e20 < dc.e50;
  const setups = [];

  // Causal H1 (also captures ix_h1_sqz_bo_long)
  if (indices.h1Idx !== state.lastH1Idx) {
    state.lastH1Idx = indices.h1Idx;
    const j1 = indices.h1Idx;
    if (master.H1[j1].t + 3600 > closeCutoff) throw new Error(`Causal H1 breach on ${sym}`);
    const h1Win = master.H1.slice(Math.max(0, j1 - 150), j1 + 1);
    state.h1E20 = calcEmaSeries(h1Win, 20).at(-1);
    state.h1E50 = calcEmaSeries(h1Win, 50).at(-1);

    if (allow('ix_h1_sqz_bo_long') && h1Win.length >= 145) {
      const bar = h1Win.at(-1);
      const h1Atr = calcAtr14(h1Win);
      const wPrev = bbWidthAt(h1Win, h1Win.length - 2, 20);
      const wHist = [];
      for (let q = h1Win.length - 121; q < h1Win.length - 1; q++) {
        const wq = bbWidthAt(h1Win, q, 20);
        if (Number.isFinite(wq)) wHist.push(wq);
      }
      if (Number.isFinite(wPrev) && wHist.length >= 80 && h1Atr > 0) {
        wHist.sort((a, b) => a - b);
        if (wPrev < wHist[Math.floor(wHist.length * 0.25)]) {
          const hh10 = Math.max(...h1Win.slice(-11, -1).map(b => b.high));
          if (d1Up && bar.close > hh10 && bar.close > bar.open && bodyPct(bar) >= 0.50 && (bar.close - bar.open) >= 0.7 * h1Atr) {
            const r = 0.45 * dc.dAtr10;
            const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: bar.close - r, minRisk: r, maxRisk: 0.85 * dc.dAtr10, spread, digits });
            if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_h1_sqz_bo_long', tf: 'H1', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 240 }));
          }
        }
      }
    }
  }

  // Causal M15 loop
  if (indices.m15Idx === state.lastM15Idx) return setups;
  const startM15 = state.lastM15Idx < 0 ? Math.max(1, indices.m15Idx - 2500) : state.lastM15Idx + 1;
  let todAtr15 = 0;
  for (let k = startM15; k <= indices.m15Idx; k++) {
    const b = master.M15[k], pb = master.M15[k - 1];
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pb.close), Math.abs(b.low - pb.close));
    const openHm = getEetTime(b.t).totalMinutes;
    const arr = state.todM15Tr.get(openHm) || [];
    if (k === indices.m15Idx) {
      const medPct = arr.length >= 10 ? medianArr(arr) : 0.0008;
      todAtr15 = Math.max(b.close * medPct, b.close * 0.0003);
    }
    arr.push(tr / b.close);
    if (arr.length > 60) arr.shift();
    state.todM15Tr.set(openHm, arr);
    state.m15Ema20 = state.m15Ema20 == null ? b.close : (b.close * (2 / 21) + state.m15Ema20 * (19 / 21));
    state.m15Ema50 = state.m15Ema50 == null ? b.close : (b.close * (2 / 51) + state.m15Ema50 * (49 / 51));
    // Track RTH Open & OR30 causally strictly on bars belonging to current EET day
    if (getTradingDayKey(b.t) === dayKey) {
      if (openHm === 990) state.rthOpen = b.open;
      if (openHm >= 990 && openHm < 1020) {
        state.or30H = Number.isFinite(state.or30H) ? Math.max(state.or30H, b.high) : b.high;
        state.or30L = Number.isFinite(state.or30L) ? Math.min(state.or30L, b.low) : b.low;
      }
    }
  }
  state.lastM15Idx = indices.m15Idx;

  const j = indices.m15Idx;
  if (master.M15[j].t + 900 > closeCutoff) throw new Error(`Causal M15 breach on ${sym}`);
  const m15 = master.M15.slice(Math.max(0, j - 159), j + 1);
  const bar = m15.at(-1), p1 = m15.at(-2), p2 = m15.at(-3), p3 = m15.at(-4);
  if (!bar || !p1 || !p2 || !p3) return setups;

  const openHm = getEetTime(bar.t).totalMinutes;
  const closeHm = getEetTime(closeCutoff).totalMinutes;
  const bp = bodyPct(bar);
  const minRisk15 = Math.max(dc.dAtr10 * 0.25, todAtr15 * 1.2, bar.close * 0.0008, spread * 7.5);
  const maxRisk15 = Math.max(minRisk15 * 1.3, dc.dAtr10 * 0.60);

  // 1. Power Hour Overnight Continuation (bar OPEN 21:15 = 1275m, close 21:30 = 1290m)
  if (allow('ix_pwr_hour_ov') && openHm === 1275 && !state.firedToday.has('pwr_hr') && Number.isFinite(state.rthOpen)) {
    if (bar.close > state.rthOpen && state.m15Ema20 > state.m15Ema50) {
      const rawSl = Math.min(bar.low, p1.low, p2.low, p3.low) - 0.2 * todAtr15;
      const geom = buildGeom({ dir: 1, entry: bar.close, rawSl, minRisk: minRisk15, maxRisk: dc.dAtr10 * 0.50, spread, digits });
      if (geom) { state.firedToday.add('pwr_hr'); setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_pwr_hour_ov', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 })); }
    }
  }

  // 2. PDH 2-Bar Acceptance (openHm 975..1215)
  if (allow('ix_pdh_2bar_accept') && !state.firedToday.has('pdh2') && openHm >= 975 && openHm <= 1215) {
    if (bar.close > dc.pdh && p1.close > dc.pdh && bar.close > bar.open && bp >= 0.50) {
      const rawSl = Math.min(bar.low, p1.low) - 0.2 * todAtr15;
      const geom = buildGeom({ dir: 1, entry: bar.close, rawSl, minRisk: minRisk15, maxRisk: maxRisk15, spread, digits });
      if (geom) { state.firedToday.add('pdh2'); setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_pdh_2bar_accept', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 })); }
    }
  }

  // 3. RTH 18:00-21:30 EET 3-Bar Pullback Bidirectional (D1+H1 MTF aligned)
  if (allow('ix_1800_3bar_pb_mtf') && openHm >= 1080 && openHm <= 1290 && (j - (state.lastBarFired.get('pb1800') ?? -999)) >= 8) {
    const h1Up = Number.isFinite(state.h1E20) && Number.isFinite(state.h1E50) && bar.close > state.h1E20 && state.h1E20 > state.h1E50;
    const h1Down = Number.isFinite(state.h1E20) && Number.isFinite(state.h1E50) && bar.close < state.h1E20 && state.h1E20 < state.h1E50;
    const pbBull = d1Up && h1Up && p1.close < p1.open && p2.close < p2.open && bar.close > p1.high && bar.close > bar.open && bp >= 0.50;
    const pbBear = d1Down && h1Down && p1.close > p1.open && p2.close > p2.open && bar.close < p1.low && bar.close < bar.open && bp >= 0.50;
    const dir = pbBull ? 1 : (pbBear ? -1 : 0);
    if (dir !== 0) {
      const rawSl = dir === 1 ? Math.min(bar.low, p1.low, p2.low) : Math.max(bar.high, p1.high, p2.high);
      const minR = Math.max(0.32 * dc.dAtr10, spread * 7.5);
      const geom = buildGeom({ dir, entry: bar.close, rawSl, minRisk: minR, maxRisk: Math.max(minR * 1.2, 0.65 * dc.dAtr10), spread, digits });
      if (geom) { state.lastBarFired.set('pb1800', j); setups.push(makeSetup({ symbol: sym, dir, modelId: 'ix_1800_3bar_pb_mtf', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 })); }
    }
  }

  // 4. OR30 18:00 EET Continuation (openHm === 1065 => closes 1080)
  if (allow('ix_or30_1800_cont') && openHm === 1065 && !state.firedToday.has('or30') && Number.isFinite(state.or30H)) {
    if (bar.close > state.or30H && bar.close > state.m15Ema20) {
      const rawSl = Math.min(bar.low, p1.low, p2.low) - 0.2 * todAtr15;
      const geom = buildGeom({ dir: 1, entry: bar.close, rawSl, minRisk: minRisk15, maxRisk: maxRisk15, spread, digits });
      if (geom) { state.firedToday.add('or30'); setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_or30_1800_cont', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 })); }
    }
  }

  // 5. D1 RSI2 < 15 Long Pullback (openHm === 990)
  if (allow('ix_rsi2_open_long') && openHm === 990 && !state.firedToday.has('rsi2') && dc.pdc > dc.e50 && Number.isFinite(dc.rsi2) && dc.rsi2 < 15) {
    const r = 0.45 * dc.dAtr10;
    const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: bar.close - r, minRisk: r, maxRisk: 0.70 * dc.dAtr10, spread, digits });
    if (geom) { state.firedToday.add('rsi2'); setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'ix_rsi2_open_long', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 })); }
  }

  // 6. 17:00 EET Structural Sweep + MSS Reversal (closeHm 1020..1080)
  if (allow('ix_1700_struct_rev') && !state.firedToday.has('1700rev') && closeHm >= 1020 && closeHm < 1080) {
    const avg = avgRange(m15);
    if (avg > 0) {
      const liq = liquidityMap(m15, avg);
      const pb = detectSetup(liq.sweeps, m15);
      if (pb && pb.mssAgeMin === 0 && pb.grade === 'A') {
        const sw = liq.sweeps.find(s => s.name === pb.pool && -s.side === pb.dir);
        const rec = m15.slice(-Math.min(12, pb.sweptAgo + 2));
        const ext = pb.dir === 1 ? Math.min(m15[sw?.sweptAt]?.low ?? bar.low, ...rec.map(b => b.low)) : Math.max(m15[sw?.sweptAt]?.high ?? bar.high, ...rec.map(b => b.high));
        const key = `1700rev:${sym}:${pb.pool}:${bar.time}`;
        if (!state.seenStruct.has(key)) {
          const geom = buildGeom({ dir: pb.dir, entry: bar.close, rawSl: ext - pb.dir * 0.25 * avg, minRisk: Math.max(avg * 1.15, spread * 7.5), maxRisk: avg * 3.8, spread, digits });
          if (geom) { state.seenStruct.add(key); state.firedToday.add('1700rev'); setups.push(makeSetup({ symbol: sym, dir: pb.dir, modelId: 'ix_1700_struct_rev', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, cooldown: 90 })); }
        }
      }
    }
  }

  return setups;
}
