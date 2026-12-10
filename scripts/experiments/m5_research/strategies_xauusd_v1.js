import { avgRange } from '../../../lib/patterns/core.js';
import { grindThenDisplacement } from '../../../lib/bias/reversals.js';
import { getCurrentTimeSlot } from '../../../lib/autonomous/timeslots.js';
import { DEFAULT_AUTONOMOUS_CONFIG } from '../../../lib/autonomous/store.js';
import { getEetDayOfWeek, getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const XAUUSD_V1_IDS = [
  'xau_lon_3bar_pb_mtf',
  'xau_lon_3bar_pb_intra',
  'xau_lon_wide_3bar_pb',
  'xau_comex_1545_mom_d1',
  'xau_comex_1545_intra',
  'xau_us_1800_long_pb',
  'xau_struct_grind_disp',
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
function medianArr(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
}

function buildGeom({ dir, entry, rawSl, minRisk, maxRisk, spread, digits, targetRR = 4.0 }) {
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

function makeSetup({ symbol, dir, modelId, currentPrice, geom, usePartials = true, digits, closeAtEetMinutes = 0, cooldown = 120, evidence = {} }) {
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

export class XauusdV1State {
  constructor(sym = 'XAUUSD', digits = 2, spread = 0.25) {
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
    this.firedToday = new Set();
    this.lastBarFired = new Map();
  }
}

export function evaluateXauusdV1({
  sym = 'XAUUSD', master, indices, state, closeCutoff, now, enabledIds = XAUUSD_V1_IDS, usePartials = true,
}) {
  if (!indices || indices.m15Idx < 60 || indices.h1Idx < 50 || indices.d1Idx < 50) return [];
  const dow = getEetDayOfWeek(closeCutoff);
  if (dow === 0 || dow === 6) return [];

  const dayKey = getTradingDayKey(closeCutoff);
  if (state.curDayKey !== dayKey) {
    state.curDayKey = dayKey;
    state.firedToday.clear();
  }

  // Strictly causal D1 Trend & ATR10
  if (indices.d1Idx !== state.lastD1Idx) {
    state.lastD1Idx = indices.d1Idx;
    const d1Slice = master.D1.slice(Math.max(0, indices.d1Idx - 179), indices.d1Idx + 1);
    const e20 = calcEmaSeries(d1Slice, 20).at(-1);
    const e50 = calcEmaSeries(d1Slice, 50).at(-1);
    let trSum = 0;
    const atrBars = d1Slice.slice(-11);
    for (let k = 1; k < atrBars.length; k++) {
      const b = atrBars[k], pc = atrBars[k - 1].close;
      trSum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    }
    const dAtr10 = atrBars.length > 1 ? trSum / (atrBars.length - 1) : 0;
    const lastD = d1Slice.at(-1);
    state.d1Ctx = { pdh: lastD.high, pdl: lastD.low, pdc: lastD.close, e20, e50, dAtr10 };
  }

  // Strictly causal H1 EMA20 & EMA50
  if (indices.h1Idx !== state.lastH1Idx) {
    state.lastH1Idx = indices.h1Idx;
    const h1Slice = master.H1.slice(Math.max(0, indices.h1Idx - 179), indices.h1Idx + 1);
    state.h1E20 = calcEmaSeries(h1Slice, 20).at(-1);
    state.h1E50 = calcEmaSeries(h1Slice, 50).at(-1);
  }

  if (indices.m15Idx === state.lastM15Idx) return [];
  const startM15 = state.lastM15Idx < 0 ? Math.max(1, indices.m15Idx - 2500) : state.lastM15Idx + 1;
  let todAtr15 = 0;
  for (let k = startM15; k <= indices.m15Idx; k++) {
    const b = master.M15[k], pb = master.M15[k - 1];
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pb.close), Math.abs(b.low - pb.close));
    const slot = getEetTime(b.t).totalMinutes;
    const arr = state.todM15Tr.get(slot) || [];
    if (k === indices.m15Idx) {
      const medPct = arr.length >= 10 ? medianArr(arr) : 0.0007;
      todAtr15 = Math.max(b.close * medPct, b.close * 0.0003);
    }
    arr.push(tr / b.close);
    if (arr.length > 60) arr.shift();
    state.todM15Tr.set(slot, arr);
  }
  state.lastM15Idx = indices.m15Idx;

  const dc = state.d1Ctx;
  if (!dc || !(dc.dAtr10 > 0) || !Number.isFinite(state.h1E20) || !Number.isFinite(state.h1E50)) return [];

  const m15All = master.M15;
  const j = indices.m15Idx;
  if (m15All[j].t + 900 > closeCutoff) throw new Error('Causal M15 breach on XAUUSD');

  const m15 = m15All.slice(Math.max(0, j - 159), j + 1);
  const bar = m15.at(-1), p1 = m15.at(-2), p2 = m15.at(-3);
  if (!bar || !p1 || !p2) return [];

  const openHm = getEetTime(bar.t).totalMinutes;
  const closeHm = getEetTime(closeCutoff).totalMinutes;
  const allow = (id) => enabledIds.includes(id);
  const { digits, spread } = state;
  const setups = [];

  const d1Up = dc.pdc > dc.e20 && dc.e20 > dc.e50;
  const d1Down = dc.pdc < dc.e20 && dc.e20 < dc.e50;
  const h1Up = bar.close > state.h1E20 && state.h1E20 > state.h1E50;
  const h1Down = bar.close < state.h1E20 && state.h1E20 < state.h1E50;

  const minRisk = Math.max(dc.dAtr10 * 0.35, todAtr15 * 1.3, bar.close * 0.0006, spread * 7.5);
  const maxRisk = Math.max(minRisk * 1.2, dc.dAtr10 * 0.75);

  const bp = bodyPct(bar);
  const pbBull = p1.close < p1.open && p2.close < p2.open && bar.close > p1.high && bar.close > bar.open && bp >= 0.50;
  const pbBear = p1.close > p1.open && p2.close > p2.open && bar.close < p1.low && bar.close < bar.open && bp >= 0.50;

  const canCooldown = (key, bars = 8) => (j - (state.lastBarFired.get(key) ?? -999)) >= bars;

  // 1. London 09:00-13:00 EET 3-Bar MTF Pullback (24H vs Intraday 22:45 flat)
  if ((allow('xau_lon_3bar_pb_mtf') || allow('xau_lon_3bar_pb_intra')) && openHm >= 540 && openHm <= 780 && (d1Up || d1Down)) {
    const dir = (d1Up && h1Up && pbBull) ? 1 : ((d1Down && h1Down && pbBear) ? -1 : 0);
    if (dir !== 0) {
      const rawSl = dir === 1 ? Math.min(bar.low, p1.low, p2.low) : Math.max(bar.high, p1.high, p2.high);
      const geom = buildGeom({ dir, entry: bar.close, rawSl, minRisk, maxRisk, spread, digits });
      if (geom) {
        if (allow('xau_lon_3bar_pb_mtf') && canCooldown('lon3_24', 8)) {
          state.lastBarFired.set('lon3_24', j);
          setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_lon_3bar_pb_mtf', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 }));
        }
        if (allow('xau_lon_3bar_pb_intra') && canCooldown('lon3_in', 8)) {
          state.lastBarFired.set('lon3_in', j);
          setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_lon_3bar_pb_intra', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, cooldown: 120 }));
        }
      }
    }
  }

  // 2. London Wide 08:00-13:30 EET 3-Bar MTF Pullback (24H)
  if (allow('xau_lon_wide_3bar_pb') && openHm >= 480 && openHm <= 810 && canCooldown('lon3_w', 8)) {
    const dir = (d1Up && h1Up && pbBull) ? 1 : ((d1Down && h1Down && pbBear) ? -1 : 0);
    if (dir !== 0) {
      const rawSl = dir === 1 ? Math.min(bar.low, p1.low, p2.low) : Math.max(bar.high, p1.high, p2.high);
      const geom = buildGeom({ dir, entry: bar.close, rawSl, minRisk, maxRisk, spread, digits });
      if (geom) {
        state.lastBarFired.set('lon3_w', j);
        setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_lon_wide_3bar_pb', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 }));
      }
    }
  }

  // 3. COMEX 15:45-16:00 EET Displacement Continuation (bar OPEN = 15:45 EET = 945m)
  if ((allow('xau_comex_1545_mom_d1') || allow('xau_comex_1545_intra')) && openHm === 945 && !state.firedToday.has('comex1545')) {
    const dispBull = bar.close > bar.open && bp >= 0.52 && (bar.close - bar.open) >= 0.8 * todAtr15;
    const dispBear = bar.close < bar.open && bp >= 0.52 && (bar.open - bar.close) >= 0.8 * todAtr15;
    const dir = (d1Up && dispBull) ? 1 : ((d1Down && dispBear) ? -1 : 0);
    if (dir !== 0) {
      const rawSl = dir === 1 ? bar.low : bar.high;
      const geom = buildGeom({ dir, entry: bar.close, rawSl, minRisk, maxRisk, spread, digits });
      if (geom) {
        state.firedToday.add('comex1545');
        if (allow('xau_comex_1545_mom_d1')) {
          setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_comex_1545_mom_d1', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 }));
        }
        if (allow('xau_comex_1545_intra')) {
          setups.push(makeSetup({ symbol: sym, dir, modelId: 'xau_comex_1545_intra', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, cooldown: 120 }));
        }
      }
    }
  }

  // 4. US Afternoon 18:00-21:30 EET Long-Only Pullback (24H swing-hold)
  if (allow('xau_us_1800_long_pb') && openHm >= 1080 && openHm <= 1290 && canCooldown('us1800_l', 8)) {
    if (d1Up && h1Up && pbBull) {
      const rawSl = Math.min(bar.low, p1.low, p2.low);
      const geom = buildGeom({ dir: 1, entry: bar.close, rawSl, minRisk, maxRisk, spread, digits });
      if (geom) {
        state.lastBarFired.set('us1800_l', j);
        setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'xau_us_1800_long_pb', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 }));
      }
    }
  }

  // 5. lib/bias Killzone Grind -> Displacement Expansion
  if (allow('xau_struct_grind_disp') && closeHm >= 120 && closeHm < 1320) {
    const slot = getCurrentTimeSlot(new Date(closeCutoff * 1000), DEFAULT_AUTONOMOUS_CONFIG, sym);
    if (slot?.isKillzone) {
      const avg = avgRange(m15);
      if (avg > 0) {
        const gd = grindThenDisplacement(m15, avg);
        if (gd && gd.age === 0 && canCooldown('grind_kz', 6)) {
          const rawSl = gd.dir === 1 ? Math.min(bar.low, p1.low) - 0.25 * avg : Math.max(bar.high, p1.high) + 0.25 * avg;
          const geom = buildGeom({ dir: gd.dir, entry: bar.close, rawSl, minRisk: Math.max(avg * 1.15, spread * 7.5), maxRisk: avg * 3.8, spread, digits });
          if (geom) {
            state.lastBarFired.set('grind_kz', j);
            setups.push(makeSetup({ symbol: sym, dir: gd.dir, modelId: 'xau_struct_grind_disp', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, cooldown: 90, evidence: { ratio: gd.ratio } }));
          }
        }
      }
    }
  }

  return setups;
}
