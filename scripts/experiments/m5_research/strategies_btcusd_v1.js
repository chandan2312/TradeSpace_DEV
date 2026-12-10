import { avgRange } from '../../../lib/patterns/core.js';
import { liquidityMap, detectQML } from '../../../lib/bias/liquidity.js';
import { detectSetup } from '../../../lib/bias/playbook.js';
import { grindThenDisplacement } from '../../../lib/bias/reversals.js';
import { getCurrentTimeSlot } from '../../../lib/autonomous/timeslots.js';
import { DEFAULT_AUTONOMOUS_CONFIG } from '../../../lib/autonomous/store.js';
import { getEetDayOfWeek, getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const BTCUSD_V1_IDS = [
  'btc_pdh_pdl_sweep_wkdy',
  'btc_d1_nr4_bo_wkdy',
  'btc_h1_sqz_bo_d1',
  'btc_h1_3bar_pb_d1',
  'btc_1700_ny_cont_d1',
  'btc_struct_qml',
  'btc_struct_playbook_a',
  'btc_struct_playbook_b',
  'btc_struct_grind_disp',
];

export const BTCUSD_LOCKED_IDS = [
  'btc_struct_grind_disp',
  'btc_d1_nr4_bo_wkdy',
  'btc_h1_sqz_bo_d1',
  'btc_1700_ny_cont_d1',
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
  if (spread / dist > 0.20) return null;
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

export class BtcusdV1State {
  constructor(sym = 'BTCUSD', digits = 2, spread = 15.0) {
    this.symbol = sym;
    this.digits = digits;
    this.spread = spread;
    this.lastM15Idx = -1;
    this.lastH1Idx = -1;
    this.lastH4Idx = -1;
    this.lastD1Idx = -1;
    this.todM15Tr = new Map();
    this.d1Ctx = null;
    this.h4E20 = null;
    this.h4E50 = null;
    this.curDayKey = null;
    this.firedToday = new Set();
    this.seenKeys = new Set();
  }
}

export function evaluateBtcusdV1({
  sym = 'BTCUSD', master, indices, state, closeCutoff, now, enabledIds = BTCUSD_V1_IDS, usePartials = true, asymLongOnly = false,
}) {
  if (!indices || indices.m15Idx < 160 || indices.h1Idx < 145 || indices.h4Idx < 50 || indices.d1Idx < 50) return [];
  const dow = getEetDayOfWeek(closeCutoff);
  if (dow === 0 || dow === 6) return [];

  const dayKey = getTradingDayKey(closeCutoff);
  if (state.curDayKey !== dayKey) {
    state.curDayKey = dayKey;
    state.firedToday.clear();
  }

  // Causal D1 context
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
    const rngs4 = d1Slice.slice(-4).map(b => b.high - b.low);
    const isNr4 = rngs4.length === 4 && (lastD.high - lastD.low) <= Math.min(...rngs4) + 1e-9;
    state.d1Ctx = { pdh: lastD.high, pdl: lastD.low, pdc: lastD.close, e20, e50, dAtr10, isNr4 };
  }

  // Causal H4 EMAs
  if (indices.h4Idx !== state.lastH4Idx) {
    state.lastH4Idx = indices.h4Idx;
    const h4Slice = master.H4.slice(Math.max(0, indices.h4Idx - 179), indices.h4Idx + 1);
    state.h4E20 = calcEmaSeries(h4Slice, 20).at(-1);
    state.h4E50 = calcEmaSeries(h4Slice, 50).at(-1);
  }

  const dc = state.d1Ctx;
  if (!dc || !(dc.dAtr10 > 0) || !Number.isFinite(state.h4E20) || !Number.isFinite(state.h4E50)) return [];

  const allow = (id) => enabledIds.includes(id);
  const { digits, spread } = state;
  const d1Up = dc.pdc > dc.e20 && dc.e20 > dc.e50;
  const d1Down = dc.pdc < dc.e20 && dc.e20 < dc.e50;
  const setups = [];

  // H1-driven models
  if ((allow('btc_h1_sqz_bo_d1') || allow('btc_h1_3bar_pb_d1')) && indices.h1Idx !== state.lastH1Idx) {
    state.lastH1Idx = indices.h1Idx;
    const j1 = indices.h1Idx;
    if (master.H1[j1].t + 3600 > closeCutoff) throw new Error('Causal H1 breach on BTCUSD');
    const h1Win = master.H1.slice(Math.max(0, j1 - 150), j1 + 1);
    const bar = h1Win.at(-1), p1 = h1Win.at(-2), p2 = h1Win.at(-3);
    const h1Atr = calcAtr14(h1Win);
    if (bar && p1 && p2 && h1Atr > 0) {
      const bp = bodyPct(bar);
      const dispBull = bar.close > bar.open && bp >= 0.50 && (bar.close - bar.open) >= 0.7 * h1Atr;
      const dispBear = bar.close < bar.open && bp >= 0.50 && (bar.open - bar.close) >= 0.7 * h1Atr;

      if (allow('btc_h1_sqz_bo_d1') && h1Win.length >= 145) {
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
            else if (!asymLongOnly && d1Down && bar.close < ll10 && dispBear) dir = -1;
            if (dir !== 0) {
              const r = 0.55 * dc.dAtr10;
              const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.15 * dc.dAtr10, spread, digits });
              if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'btc_h1_sqz_bo_d1', tf: 'H1', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 240 }));
            }
          }
        }
      }

      if (allow('btc_h1_3bar_pb_d1')) {
        const h4Up = bar.close > state.h4E20 && state.h4E20 > state.h4E50;
        const h4Down = bar.close < state.h4E20 && state.h4E20 < state.h4E50;
        const pbBull = d1Up && h4Up && p1.close < p1.open && p2.close < p2.open && bar.close > p1.high && bar.close > bar.open && bp >= 0.50;
        const pbBear = d1Down && h4Down && p1.close > p1.open && p2.close > p2.open && bar.close < p1.low && bar.close < bar.open && bp >= 0.50;
        const dir = pbBull ? 1 : (pbBear ? -1 : 0);
        if (dir !== 0) {
          const r = 0.55 * dc.dAtr10;
          const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.15 * dc.dAtr10, spread, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'btc_h1_3bar_pb_d1', tf: 'H1', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 180 }));
        }
      }
    }
  }

  // M15 loop
  if (indices.m15Idx === state.lastM15Idx) return setups;
  const startM15 = state.lastM15Idx < 0 ? Math.max(1, indices.m15Idx - 2500) : state.lastM15Idx + 1;
  let todAtr15 = 0;
  for (let k = startM15; k <= indices.m15Idx; k++) {
    const b = master.M15[k], pb = master.M15[k - 1];
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pb.close), Math.abs(b.low - pb.close));
    const slot = getEetTime(b.t).totalMinutes;
    const arr = state.todM15Tr.get(slot) || [];
    if (k === indices.m15Idx) {
      const medPct = arr.length >= 10 ? medianArr(arr) : 0.0020;
      todAtr15 = Math.max(b.close * medPct, b.close * 0.0008);
    }
    arr.push(tr / b.close);
    if (arr.length > 60) arr.shift();
    state.todM15Tr.set(slot, arr);
  }
  state.lastM15Idx = indices.m15Idx;

  const j = indices.m15Idx;
  if (master.M15[j].t + 900 > closeCutoff) throw new Error('Causal M15 breach on BTCUSD');
  const m15 = master.M15.slice(Math.max(0, j - 159), j + 1);
  const bar = m15.at(-1), p1 = m15.at(-2);
  if (!bar || !p1) return setups;

  const openHm = getEetTime(bar.t).totalMinutes;
  const closeHm = getEetTime(closeCutoff).totalMinutes;
  const bp = bodyPct(bar);
  const dispBull = bar.close > bar.open && bp >= 0.50 && (bar.close - bar.open) >= 0.7 * todAtr15;
  const dispBear = bar.close < bar.open && bp >= 0.50 && (bar.open - bar.close) >= 0.7 * todAtr15;

  // 1. M15 PDH/PDL Sweep Reclaim (BT1b: 0.45*D1_ATR SL, Mon-Fri)
  if (allow('btc_pdh_pdl_sweep_wkdy') && !state.firedToday.has('pdsweep')) {
    const last5 = m15.slice(-5);
    const wh = Math.max(...last5.map(b => b.high));
    const wl = Math.min(...last5.map(b => b.low));
    let dir = 0, rawSl = 0;
    if (wh > dc.pdh && bar.close < dc.pdh && dispBear) { dir = -1; rawSl = wh; }
    else if (wl < dc.pdl && bar.close > dc.pdl && dispBull) { dir = 1; rawSl = wl; }
    if (dir !== 0) {
      state.firedToday.add('pdsweep');
      const minR = Math.max(0.45 * dc.dAtr10, spread * 7.5);
      const geom = buildGeom({ dir, entry: bar.close, rawSl, minRisk: minR, maxRisk: Math.max(minR * 1.2, 0.85 * dc.dAtr10), spread, digits });
      if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'btc_pdh_pdl_sweep_wkdy', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 }));
    }
  }

  // 2. D1 NR4 PDH/PDL Compression Breakout (BT14: 0.50*D1_ATR SL)
  if (allow('btc_d1_nr4_bo_wkdy') && dc.isNr4 && !state.firedToday.has('nr4')) {
    let dir = 0;
    if (d1Up && bar.close > dc.pdh && p1.close <= dc.pdh && dispBull) dir = 1;
    else if (d1Down && bar.close < dc.pdl && p1.close >= dc.pdl && dispBear) dir = -1;
    if (dir !== 0) {
      state.firedToday.add('nr4');
      const r = 0.50 * dc.dAtr10;
      const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 0.90 * dc.dAtr10, spread, digits });
      if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'btc_d1_nr4_bo_wkdy', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 180 }));
    }
  }

  // 3. 17:00 EET NY Cash Open Continuation
  if (allow('btc_1700_ny_cont_d1') && openHm === 1020 && !state.firedToday.has('ny1700')) {
    let dir = 0;
    if (d1Up && dispBull) dir = 1;
    else if (!asymLongOnly && d1Down && dispBear) dir = -1;
    if (dir !== 0) {
      state.firedToday.add('ny1700');
      const r = 0.45 * dc.dAtr10;
      const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 0.85 * dc.dAtr10, spread, digits });
      if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'btc_1700_ny_cont_d1', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 0, cooldown: 120 }));
    }
  }

  // 4. lib/bias Structural Killzone Models (QML, Playbook A/B, Grind->Disp)
  const needLib = allow('btc_struct_qml') || allow('btc_struct_playbook_a') || allow('btc_struct_playbook_b') || allow('btc_struct_grind_disp');
  if (needLib && closeHm >= 120 && closeHm < 1320) {
    const slot = getCurrentTimeSlot(new Date(closeCutoff * 1000), DEFAULT_AUTONOMOUS_CONFIG, sym);
    if (slot?.isKillzone) {
      const avg = avgRange(m15);
      if (avg > 0) {
        const minR = Math.max(avg * 1.15, spread * 7.5);
        const maxR = Math.max(minR * 1.2, avg * 3.8);
        if (allow('btc_struct_qml')) {
          const qml = detectQML(m15, avg, 90);
          if (qml && !qml.mitigated && qml.age === 0) {
            const rawSl = qml.headPrice - qml.dir * 0.25 * avg;
            const geom = buildGeom({ dir: qml.dir, entry: bar.close, rawSl, minRisk: minR, maxRisk: maxR, spread, digits });
            if (geom) setups.push(makeSetup({ symbol: sym, dir: qml.dir, modelId: 'btc_struct_qml', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, cooldown: 90 }));
          }
        }
        if (allow('btc_struct_playbook_a') || allow('btc_struct_playbook_b')) {
          const liq = liquidityMap(m15, avg);
          const pb = detectSetup(liq.sweeps, m15);
          if (pb && pb.mssAgeMin === 0) {
            const pid = pb.grade === 'A' ? 'btc_struct_playbook_a' : 'btc_struct_playbook_b';
            if (allow(pid)) {
              const sw = liq.sweeps.find(s => s.name === pb.pool && -s.side === pb.dir);
              const sweepBar = sw ? m15[sw.sweptAt] : null;
              const rec = m15.slice(-Math.min(12, pb.sweptAgo + 2));
              const ext = pb.dir === 1 ? Math.min(sweepBar?.low ?? bar.low, ...rec.map(b => b.low)) : Math.max(sweepBar?.high ?? bar.high, ...rec.map(b => b.high));
              const key = `${pid}:${pb.dir}:${pb.pool}:${bar.time}`;
              if (!state.seenKeys.has(key)) {
                const geom = buildGeom({ dir: pb.dir, entry: bar.close, rawSl: ext - pb.dir * 0.25 * avg, minRisk: minR, maxRisk: maxR, spread, digits });
                if (geom) { state.seenKeys.add(key); setups.push(makeSetup({ symbol: sym, dir: pb.dir, modelId: pid, tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, cooldown: 90 })); }
              }
            }
          }
        }
        if (allow('btc_struct_grind_disp')) {
          const gd = grindThenDisplacement(m15, avg);
          if (gd && gd.age === 0) {
            const rawSl = gd.dir === 1 ? Math.min(bar.low, p1.low) - 0.25 * avg : Math.max(bar.high, p1.high) + 0.25 * avg;
            const geom = buildGeom({ dir: gd.dir, entry: bar.close, rawSl, minRisk: minR, maxRisk: maxR, spread, digits });
            if (geom) setups.push(makeSetup({ symbol: sym, dir: gd.dir, modelId: 'btc_struct_grind_disp', tf: 'M15', currentPrice: bar.close, geom, usePartials, digits, closeAtEetMinutes: 1365, cooldown: 90 }));
          }
        }
      }
    }
  }

  return setups;
}
