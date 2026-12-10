import { avgRange } from '../../../lib/patterns/core.js';
import { liquidityMap, detectQML } from '../../../lib/bias/liquidity.js';
import { detectSetup } from '../../../lib/bias/playbook.js';
import { sweepWickCandle, grindThenDisplacement } from '../../../lib/bias/reversals.js';
import { detectTrendlineLiquidity } from '../../../lib/bias/buildup.js';
import { analyzeHTFLiquidity } from '../../../lib/bias/htfLiquidity.js';
import { analyzeStructure } from '../../../lib/bias/structure.js';
import { getCurrentTimeSlot } from '../../../lib/autonomous/timeslots.js';
import { DEFAULT_AUTONOMOUS_CONFIG } from '../../../lib/autonomous/store.js';
import { getEetDayOfWeek, getEetTime } from '../../../lib/time.js';

export const STRUCTURAL_DETECTOR_IDS = [
  'struct_playbook_a',
  'struct_playbook_b',
  'struct_qml',
  'struct_sweep_wick_a',
  'struct_grind_disp',
  'struct_tl_sweep',
  'struct_htf_sweep_mss',
];

function rnd(v, d) { return Number(Number(v).toFixed(d)); }

function buildStructuralGeom({ dir, entry, rawSl, atrRef, spread, targetRR, digits, minMult = 1.15, maxMult = 3.8 }) {
  const minRisk = Math.max(atrRef * minMult, spread * 7.5);
  const maxRisk = Math.max(minRisk * 1.2, atrRef * maxMult);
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

function makeSetup({ symbol, dir, modelId, tf = 'M15', currentPrice, geom, usePartials = false, digits, cooldown = 90, evidence = {}, now }) {
  const staged = {
    entry: geom.entry,
    sl: geom.sl,
    tp: geom.tp,
    targetRR: geom.targetRR,
    tf,
    modelId,
    orderType: 'market',
    pendingExpiryMinutes: 5,
    closeAtEetMinutes: 1365,
    cooldownMinutes: cooldown,
    lossCooldownMinutes: cooldown,
    skipPropTargetResolver: true,
    skipLegacyPreEntry: true,
    skipRevalidation: true,
    skipMicroBarWickCheck: true,
    skipMitigatedFriction: true,
    expiresAt: null,
    evidence,
  };

  if (usePartials) {
    const tp1 = rnd(geom.entry + dir * geom.dist * 1.5, digits);
    const tp2 = rnd(geom.entry + dir * geom.dist * 2.5, digits);
    const tp3 = rnd(geom.entry + dir * geom.dist * 4.0, digits);
    staged.pureBracket = false;
    staged.usePartialExits = true;
    staged.tp = tp3;
    staged.targetRR = 4.0;
    staged.targets = [
      { id: 'tp1', price: tp1, fraction: 0.40, rr: 1.5, kind: 'partial_tp1' },
      { id: 'tp2', price: tp2, fraction: 0.30, rr: 2.5, kind: 'partial_tp2' },
      { id: 'runner', price: tp3, fraction: 0.30, rr: 4.0, kind: 'target' },
    ];
    staged.evidence = { ...evidence, usePartialExits: true };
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
    opportunityScore: 80,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId.slice(7, 12).toUpperCase() },
    stagedLevel: staged,
  };
}

export class StructuralDetectorState {
  constructor(sym, digits = 2, spread = 1.0) {
    this.symbol = sym;
    this.digits = digits;
    this.spread = spread;
    this.lastM15Idx = -1;
    this.lastH4Idx = -1;
    this.cachedHtfLiq = null;
    this.seenKeys = new Set();
  }
}

export function evaluateStructuralDetectors({
  sym, master, indices, state, closeCutoff, now, enabledIds, targetRR = 2.0, usePartials = false,
}) {
  if (!indices || indices.m15Idx < 40 || indices.h4Idx < 12) return [];
  if (indices.m15Idx === state.lastM15Idx) return []; // Only evaluate on fresh closed M15 candle!
  state.lastM15Idx = indices.m15Idx;

  // Weekend guard (e.g. BTCUSD Sat/Sun thin chop)
  const dow = getEetDayOfWeek(closeCutoff);
  if (dow === 0 || dow === 6) return [];

  // Pre-rollover quiet guard: avoid opening within 45 mins of EET rollover (22:45..02:00 EET)
  const cMin = getEetTime(closeCutoff).totalMinutes;
  if (cMin < 120 || cMin >= 1320) return [];

  const slot = getCurrentTimeSlot(new Date(closeCutoff * 1000), DEFAULT_AUTONOMOUS_CONFIG, sym);
  if (!slot?.isKillzone) return [];

  const m15All = master.M15;
  const j = indices.m15Idx;
  if (m15All[j].t + 900 > closeCutoff) throw new Error('Causal M15 breach');

  const m15 = m15All.slice(Math.max(0, j - 159), j + 1);
  const lastBar = m15[m15.length - 1];
  const avg = avgRange(m15);
  if (!(avg > 0)) return [];

  // Compute HTF liquidity strictly on closed H4/D1 bars (refresh only when new H4 bar closes)
  if (indices.h4Idx !== state.lastH4Idx) {
    state.lastH4Idx = indices.h4Idx;
    const h4 = (master.H4 || []).slice(Math.max(0, indices.h4Idx - 89), indices.h4Idx + 1);
    const d1 = indices.d1Idx >= 2 ? (master.D1 || []).slice(Math.max(0, indices.d1Idx - 44), indices.d1Idx + 1) : [];
    state.cachedHtfLiq = analyzeHTFLiquidity({ H4: h4, D1: d1 });
  }

  const allow = (id) => enabledIds.includes(id);
  const { digits, spread } = state;
  const setups = [];

  // Shared liquidity map & playbook check (1 pass)
  const needPlaybook = allow('struct_playbook_a') || allow('struct_playbook_b');
  if (needPlaybook) {
    const liq = liquidityMap(m15, avg);
    const pb = detectSetup(liq.sweeps, m15);
    if (pb && pb.mssAgeMin === 0) {
      const id = pb.grade === 'A' ? 'struct_playbook_a' : 'struct_playbook_b';
      if (allow(id)) {
        const sw = liq.sweeps.find(s => s.name === pb.pool && -s.side === pb.dir);
        const sweepBar = sw ? m15[sw.sweptAt] : null;
        const recent = m15.slice(-Math.min(12, pb.sweptAgo + 2));
        const swingExtreme = pb.dir === 1
          ? Math.min(sweepBar?.low ?? lastBar.low, ...recent.map(b => b.low))
          : Math.max(sweepBar?.high ?? lastBar.high, ...recent.map(b => b.high));
        const rawSl = swingExtreme - pb.dir * 0.25 * avg;
        const key = `${id}:${pb.dir}:${pb.pool}:${m15[m15.length - 1].time}`;
        if (!state.seenKeys.has(key)) {
          const geom = buildStructuralGeom({ dir: pb.dir, entry: lastBar.close, rawSl, atrRef: avg, spread, targetRR, digits });
          if (geom) {
            state.seenKeys.add(key);
            setups.push(makeSetup({
              symbol: sym, dir: pb.dir, modelId: id, currentPrice: lastBar.close, geom,
              usePartials, digits, now, evidence: { pool: pb.pool, grade: pb.grade, sweptAgo: pb.sweptAgo },
            }));
          }
        }
      }
    }
  }

  // 3. QML Sweep -> Neck Break
  if (allow('struct_qml')) {
    const qml = detectQML(m15, avg, 90);
    if (qml && !qml.mitigated && qml.age === 0) {
      const rawSl = qml.headPrice - qml.dir * 0.25 * avg;
      const geom = buildStructuralGeom({ dir: qml.dir, entry: lastBar.close, rawSl, atrRef: avg, spread, targetRR, digits });
      if (geom) {
        setups.push(makeSetup({
          symbol: sym, dir: qml.dir, modelId: 'struct_qml', currentPrice: lastBar.close, geom,
          usePartials, digits, now, evidence: { head: qml.headPrice, neck: qml.neckPrice },
        }));
      }
    }
  }

  // 4. Grade-A Intact-Swing Sweep Rejection Candle
  if (allow('struct_sweep_wick_a')) {
    const sw = sweepWickCandle(m15, avg, 2);
    if (sw && sw.age === 0 && sw.grade === 'A') {
      const rawSl = sw.extreme - sw.dir * 0.25 * avg;
      const geom = buildStructuralGeom({ dir: sw.dir, entry: lastBar.close, rawSl, atrRef: avg, spread, targetRR, digits });
      if (geom) {
        setups.push(makeSetup({
          symbol: sym, dir: sw.dir, modelId: 'struct_sweep_wick_a', currentPrice: lastBar.close, geom,
          usePartials, digits, now, evidence: { wickRatio: sw.wickRatio, extreme: sw.extreme },
        }));
      }
    }
  }

  // 5. Grind -> Displacement Expansion
  if (allow('struct_grind_disp')) {
    const gd = grindThenDisplacement(m15, avg);
    if (gd && gd.age === 0) {
      const pBar = m15[m15.length - 2];
      const rawSl = gd.dir === 1
        ? Math.min(lastBar.low, pBar.low) - 0.25 * avg
        : Math.max(lastBar.high, pBar.high) + 0.25 * avg;
      const geom = buildStructuralGeom({ dir: gd.dir, entry: lastBar.close, rawSl, atrRef: avg, spread, targetRR, digits });
      if (geom) {
        setups.push(makeSetup({
          symbol: sym, dir: gd.dir, modelId: 'struct_grind_disp', currentPrice: lastBar.close, geom,
          usePartials, digits, now, evidence: { ratio: gd.ratio },
        }));
      }
    }
  }

  // 6. Trendline Liquidity Buildup Sweep
  if (allow('struct_tl_sweep')) {
    const tl = detectTrendlineLiquidity(m15, avg, 100);
    const fresh = (tl?.sweeps || []).find(s => s.age === 0);
    if (fresh) {
      const dir = -fresh.side;
      const rawSl = dir === 1 ? lastBar.low - 0.25 * avg : lastBar.high + 0.25 * avg;
      const geom = buildStructuralGeom({ dir, entry: lastBar.close, rawSl, atrRef: avg, spread, targetRR, digits });
      if (geom) {
        setups.push(makeSetup({
          symbol: sym, dir, modelId: 'struct_tl_sweep', currentPrice: lastBar.close, geom,
          usePartials, digits, now, evidence: { touches: fresh.touches, note: fresh.note },
        }));
      }
    }
  }

  // 7. 4H HTF Liquidity Sweep + Fresh M15 Displaced Confirmation
  if (allow('struct_htf_sweep_mss') && state.cachedHtfLiq?.sweeps?.length) {
    const sw4 = state.cachedHtfLiq.sweeps.find(s => s.age <= 1);
    if (sw4) {
      const dir = sw4.reversalDir;
      const st = analyzeStructure(m15, avg);
      const ev = st.lastEvent;
      if (ev && ev.dir === dir && ev.displaced && ev.age === 0 && m15[ev.i].time >= sw4.time) {
        const recent = m15.slice(-8);
        const recentExt = dir === 1 ? Math.min(sw4.sweptPrice, ...recent.map(b => b.low)) : Math.max(sw4.sweptPrice, ...recent.map(b => b.high));
        const rawSl = recentExt - dir * 0.25 * avg;
        const key = `htfsw:${sw4.levelId}:${sw4.time}`;
        if (!state.seenKeys.has(key)) {
          const geom = buildStructuralGeom({ dir, entry: lastBar.close, rawSl, atrRef: avg, spread, targetRR, digits });
          if (geom) {
            state.seenKeys.add(key);
            setups.push(makeSetup({
              symbol: sym, dir, modelId: 'struct_htf_sweep_mss', currentPrice: lastBar.close, geom,
              usePartials, digits, now, evidence: { pool: sw4.name, sweptPrice: sw4.sweptPrice },
            }));
          }
        }
      }
    }
  }

  return setups;
}
