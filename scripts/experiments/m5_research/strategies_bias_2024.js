import { getEetTime, getEetDayOfWeek, getTradingDayKey } from '../../../lib/time.js';

export const BIAS_STRATEGY_IDS = [
  'bias_playbook_mss_fvg',
  'bias_htf_fvg_pullback',
  'bias_brain_ready_trigger',
  'bias_pullback_discount_reclaim',
  'bias_htf_poi_reaction',
  'bias_orb_fvg_aligned',
];

const NATIVE_CASH = {
  NAS100: [900, 1290],  // 15:00 - 21:30 EET
  SP500:  [900, 1290],
  DJ30:   [900, 1290],
  GER40:  [540, 1080],  // 09:00 - 18:00 EET
  XAUUSD: [510, 1260],  // 08:30 - 21:00 EET
  BTCUSD: [480, 1320],  // 08:00 - 22:00 EET (Weekdays only!)
};

function updateEma(prev, val, period) {
  const k = 2 / (period + 1);
  return prev == null ? val : (val * k + prev * (1 - k));
}

/**
 * Computes TradeSpace's native 0..100 Bias Opportunity Score for a candidate direction.
 */
export function computeBiasOpportunityScore(b, dir) {
  if (!b) return 0;
  let score = 0;

  // 1. HTF Pillar alignment (or Playbook reversal override) [0..25]
  const htfRaw = (b.pillars?.htf || 0) * dir;
  const playbookMatch = b.setup?.dir === dir;
  score += playbookMatch ? Math.max(20, Math.min(25, htfRaw * 0.4)) : Math.max(0, Math.min(25, htfRaw * 0.42));

  // 2. Ensemble Bias Score alignment [0..20]
  score += Math.max(0, Math.min(20, (b.score || 0) * dir * 0.35));

  // 3. Brain Conviction [0..20]
  score += Math.max(0, Math.min(20, (b.conv || 0) * 0.20));

  // 4. Ensemble Confidence & Weight Stability [0..15]
  score += Math.max(0, Math.min(8, (b.conf || 0) * 0.09)) + Math.max(0, Math.min(7, (b.stab || 0) * 0.07));

  // 5. Institutional Location, DOL, POI, Killzone [0..20]
  const idealZone = dir === 1 ? 'DISCOUNT' : 'PREMIUM';
  if (b.m15Zone === idealZone) score += 6;
  else if (b.m15Zone === 'EQUILIBRIUM') score += 3;
  if (b.dolDir === dir && b.dolPx) score += 5;
  if ((b.htfFvgRes || []).some(g => g.dir === dir) || (b.pois || []).some(z => z.dir === dir)) score += 5;
  if (b.kz) score += 4;

  // Penalties
  if (b.act === 'STAND_ASIDE') score -= 12;
  if (b.isFreight || b.retGrade === 'F') score -= 10;
  const h4ExtremeAgainst = (dir === 1 && b.h4Zone === 'PREMIUM' && (b.h4Cov || 0) >= 85)
    || (dir === -1 && b.h4Zone === 'DISCOUNT' && (b.h4Cov || 0) <= 15);
  if (h4ExtremeAgainst) score -= 10;
  if (b.macroDir && b.macroDir !== dir && !playbookMatch) score -= 12;

  return Math.max(0, Math.min(100, Math.round(score)));
}

export class CausalBiasFeatureState {
  constructor(sym, digits = 2, spread = 1.0, biasCache = {}) {
    this.symbol = sym;
    this.digits = digits;
    this.spread = spread;
    this.biasCache = biasCache;
    this.m5Ptr = -1;
    this.m15Ptr = -1;
    this.newM15 = false;

    this.m5Ema9 = null;
    this.m5Atr14 = null;
    this.m5TrRing = [];
    this.m15Atr14 = null;
    this.m15TrRing = [];

    this.curDayKey = null;
    this.orLdn = { high: -Infinity, low: Infinity, count: 0 };
    this.orNy  = { high: -Infinity, low: Infinity, count: 0 };

    this.latestBias = null;
    this.usedPlaybookKeys = new Set();
  }

  advance(master, indices, closeCutoff) {
    this.newM15 = false;
    const m15Bars = master.M15 || [];
    while (this.m15Ptr < indices.m15Idx && this.m15Ptr + 1 < m15Bars.length) {
      const j = ++this.m15Ptr;
      const b = m15Bars[j];
      if (b.t + 900 > closeCutoff) throw new Error('Causal M15 breach');
      this.newM15 = true;
      const prev = j > 0 ? m15Bars[j - 1] : null;
      const tr = prev ? Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close)) : (b.high - b.low);
      this.m15TrRing.push(tr);
      if (this.m15TrRing.length > 14) this.m15TrRing.shift();
      this.m15Atr14 = this.m15TrRing.reduce((a, v) => a + v, 0) / this.m15TrRing.length;

      const bc = this.biasCache[b.t];
      if (bc) {
        if (bc.cut > closeCutoff) throw new Error('Causal Bias Cache breach!');
        this.latestBias = bc;
      }
    }

    const m5Bars = master.M5 || [];
    while (this.m5Ptr < indices.m5Idx && this.m5Ptr + 1 < m5Bars.length) {
      const i = ++this.m5Ptr;
      const b = m5Bars[i];
      if (b.t + 300 > closeCutoff) throw new Error('Causal M5 breach');
      const prev = i > 0 ? m5Bars[i - 1] : null;
      this.m5Ema9 = updateEma(this.m5Ema9, b.close, 9);
      const tr = prev ? Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close)) : (b.high - b.low);
      this.m5TrRing.push(tr);
      if (this.m5TrRing.length > 14) this.m5TrRing.shift();
      this.m5Atr14 = this.m5TrRing.reduce((a, v) => a + v, 0) / this.m5TrRing.length;

      const dk = getTradingDayKey(b.t);
      if (dk !== this.curDayKey) {
        this.curDayKey = dk;
        this.orLdn = { high: -Infinity, low: Infinity, count: 0 };
        this.orNy  = { high: -Infinity, low: Infinity, count: 0 };
        this.usedPlaybookKeys.clear();
      }
      const om = getEetTime(b.t).totalMinutes;
      if (om >= 600 && om < 630) { this.orLdn.high = Math.max(this.orLdn.high, b.high); this.orLdn.low = Math.min(this.orLdn.low, b.low); this.orLdn.count++; }
      if (om >= 990 && om < 1020) { this.orNy.high = Math.max(this.orNy.high, b.high); this.orNy.low = Math.min(this.orNy.low, b.low); this.orNy.count++; }
    }
  }
}

function rnd(v, d) { return Number(Number(v).toFixed(d)); }
function buildGeom({ dir, entry, rawSl, atrRef, spread, targetRR, digits, minMult = 1.35, maxMult = 2.8 }) {
  const minRisk = Math.max(atrRef * minMult, spread * 7.0);
  const maxRisk = Math.max(minRisk * 1.15, atrRef * maxMult);
  let rawDist = dir === 1 ? (entry - rawSl) : (rawSl - entry);
  if (!(rawDist > 0)) rawDist = minRisk;
  const dist = Math.min(maxRisk, Math.max(minRisk, rawDist));
  if (spread / dist > 0.16) return null;
  return { entry: rnd(entry, digits), sl: rnd(entry - dir * dist, digits), tp: rnd(entry + dir * dist * targetRR, digits), dist, targetRR };
}

function makeSetup({ symbol, dir, modelId, tf, currentPrice, geom, oppScore, bias, orderType = 'limit', expiryMin = 60, cooldown = 60, now }) {
  return {
    symbol, tradeableSymbol: symbol, permitted: true, dir, dirLabel: dir === 1 ? 'BUY' : 'SELL', currentPrice,
    opportunityScore: oppScore,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId.slice(0, 5).toUpperCase() },
    stagedLevel: {
      entry: geom.entry, sl: geom.sl, tp: geom.tp, targetRR: geom.targetRR, tf,
      modelId, confluenceScore: oppScore, netCompositeScore: oppScore,
      orderType, pendingExpiryMinutes: expiryMin, closeAtEetMinutes: 1365,
      cooldownMinutes: cooldown, lossCooldownMinutes: cooldown,
      pureBracket: true, skipPropTargetResolver: true, skipLegacyPreEntry: true, skipRevalidation: true,
      skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      expiresAt: orderType === 'market' ? null : new Date(now + expiryMin * 60_000),
      evidence: { biasScore: bias.score, oppScore, htfPillar: bias.pillars?.htf, conv: bias.conv, act: bias.act, pool: bias.setup?.pool || null },
    },
  };
}

export function evaluateBiasStrategies({ sym, master, indices, state, closeCutoff, now, enabledStrategyIds, minOppScore = 40 }) {
  if (!indices || indices.m5Idx < 30 || indices.m15Idx < 25 || !state.latestBias) return [];
  const dow = getEetDayOfWeek(closeCutoff);
  if (dow === 0 || dow === 6) return []; // Skip weekend BTC thin chop

  const cMin = getEetTime(closeCutoff).totalMinutes;
  const [w0, w1] = NATIVE_CASH[sym] || [540, 1260];
  if (cMin < w0 || cMin > w1) return [];

  const m5Bars = master.M5, m15Bars = master.M15;
  const i = indices.m5Idx, j = indices.m15Idx;
  const b = m5Bars[i], prev = m5Bars[i - 1], prev2 = m5Bars[i - 2];
  const m15b = m15Bars[j], m15p = m15Bars[j - 1], m15p2 = m15Bars[j - 2];
  const m5Atr = state.m5Atr14 || 0, m15Atr = state.m15Atr14 || 0;
  if (!(m5Atr > 0) || !(m15Atr > 0)) return [];

  const { digits, spread, latestBias: bias } = state;
  const allow = (id) => enabledStrategyIds.includes(id);
  const setups = [];

  // 1. BIAS PLAYBOOK MSS + FVG / 50% LIMIT RETRACE (playbook.js sweep -> M15 displaced MSS!)
  if (allow('bias_playbook_mss_fvg') && state.newM15 && bias.setup?.dir && bias.setup.sweptAgo <= 6 && bias.setup.mssAgeMin <= 45) {
    const dir = bias.setup.dir;
    const opp = computeBiasOpportunityScore(bias, dir);
    const key = `${bias.setup.pool}:${dir}:${j - bias.setup.sweptAgo}`;
    if (opp >= minOppScore && bias.conf >= 25 && !state.usedPlaybookKeys.has(key)) {
      const bullGap = m15b.low - m15p2.high;
      const bearGap = m15p2.low - m15b.high;
      const hasFvg = dir === 1 ? bullGap >= 0.15 * m15Atr : bearGap >= 0.15 * m15Atr;
      const entryPx = hasFvg
        ? (dir === 1 ? m15b.low - 0.20 * bullGap : m15b.high + 0.20 * bearGap)
        : (dir === 1 ? m15b.close - 0.35 * (m15b.high - m15b.low) : m15b.close + 0.35 * (m15b.high - m15b.low));
      const slAnchor = dir === 1
        ? Math.min(m15b.low, m15p.low, m15p2.low) - 0.2 * m15Atr
        : Math.max(m15b.high, m15p.high, m15p2.high) + 0.2 * m15Atr;
      const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnchor, atrRef: m15Atr, spread, targetRR: 2.0, digits });
      if (geom) {
        state.usedPlaybookKeys.add(key);
        setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_playbook_mss_fvg', tf: 'M15', currentPrice: m15b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 75, cooldown: 60, now }));
      }
    }
  }

  // 2. BIAS HTF + M15 DISPLACEMENT FVG LIMIT PULLBACK
  if (allow('bias_htf_fvg_pullback') && state.newM15) {
    const midR = m15p.high - m15p.low, midB = Math.abs(m15p.close - m15p.open);
    if (midR >= 0.95 * m15Atr && midB >= 0.48 * midR) {
      const bullGap = m15b.low - m15p2.high;
      if (bullGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close > m15p.open && (bias.pillars?.htf || 0) >= 20 && bias.conv >= 50 && bias.act !== 'STAND_ASIDE') {
        const opp = computeBiasOpportunityScore(bias, 1);
        if (opp >= minOppScore) {
          const geom = buildGeom({ dir: 1, entry: m15b.low - 0.20 * bullGap, rawSl: Math.min(m15p2.low, m15p.low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'bias_htf_fvg_pullback', tf: 'M15', currentPrice: m15b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 90, cooldown: 60, now }));
        }
      }
      const bearGap = m15p2.low - m15b.high;
      if (bearGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close < m15p.open && (bias.pillars?.htf || 0) <= -20 && bias.conv >= 50 && bias.act !== 'STAND_ASIDE') {
        const opp = computeBiasOpportunityScore(bias, -1);
        if (opp >= minOppScore) {
          const geom = buildGeom({ dir: -1, entry: m15b.high + 0.20 * bearGap, rawSl: Math.max(m15p2.high, m15p.high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'bias_htf_fvg_pullback', tf: 'M15', currentPrice: m15b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 90, cooldown: 60, now }));
        }
      }
    }
  }

  // 3. BRAIN READY / TRIGGER + M5 DISPLACEMENT EXECUTION
  if (allow('bias_brain_ready_trigger')) {
    const m5R = b.high - b.low, m5B = Math.abs(b.close - b.open);
    if (m5R >= 0.75 * m5Atr && m5B >= 0.50 * m5R) {
      for (const dir of [1, -1]) {
        const isReady = bias.act === (dir === 1 ? 'READY_FOR_LONG' : 'READY_FOR_SHORT');
        const isWaitTrig = bias.act === 'WAIT_FOR_15M_TRIGGER' && (bias.pillars?.htf || 0) * dir >= 20 && (bias.score || 0) * dir >= 15;
        if (!isReady && !isWaitTrig) continue;
        const opp = computeBiasOpportunityScore(bias, dir);
        if (opp < Math.max(minOppScore, 50) || bias.conv < 60) continue;
        const m5Ok = dir === 1
          ? (b.close > b.open && b.close > prev.high && b.close > state.m5Ema9)
          : (b.close < b.open && b.close < prev.low && b.close < state.m5Ema9);
        if (m5Ok) {
          const slAnc = dir === 1 ? Math.min(b.low, prev.low, prev2.low) - 0.2 * m15Atr : Math.max(b.high, prev.high, prev2.high) + 0.2 * m15Atr;
          const geom = buildGeom({ dir, entry: b.close, rawSl: slAnc, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_brain_ready_trigger', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'market', expiryMin: 5, cooldown: 45, now }));
        }
      }
    }
  }

  // 4. HTF STRONG + PULLBACK / DISCOUNT-PREMIUM VALUE RECLAIM
  if (allow('bias_pullback_discount_reclaim')) {
    const m5R = b.high - b.low;
    if (m5R > 0) {
      for (const dir of [1, -1]) {
        if ((bias.pillars?.htf || 0) * dir < 25 || bias.conv < 55) continue;
        const isPullbackState = bias.act === 'WAIT_FOR_15M_PULLBACK'
          || bias.m15Zone === (dir === 1 ? 'DISCOUNT' : 'PREMIUM')
          || (bias.pillars?.intraday || 0) * dir < 0;
        if (!isPullbackState) continue;
        const opp = computeBiasOpportunityScore(bias, dir);
        if (opp < minOppScore) continue;
        const revOk = dir === 1
          ? (b.close > b.open && (b.close - b.low) >= 0.58 * m5R && b.close > prev.high && prev.close < prev2.close)
          : (b.close < b.open && (b.high - b.close) >= 0.58 * m5R && b.close < prev.low && prev.close > prev2.close);
        if (revOk) {
          const entryPx = b.close - dir * 0.25 * m5R;
          const slAnc = dir === 1 ? Math.min(b.low, prev.low) - 0.2 * m15Atr : Math.max(b.high, prev.high) + 0.2 * m15Atr;
          const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_pullback_discount_reclaim', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 30, cooldown: 45, now }));
        }
      }
    }
  }

  // 5. HTF POI (4H/1H FVG / OB / iFVG) TAP + M5 DISPLACEMENT REACTION
  if (allow('bias_htf_poi_reaction') && Array.isArray(bias.pois) && bias.pois.length > 0) {
    const m5R = b.high - b.low;
    if (m5R > 0) {
      for (const dir of [1, -1]) {
        if ((bias.pillars?.htf || 0) * dir < 15 && (bias.score || 0) * dir < 15) continue;
        const opp = computeBiasOpportunityScore(bias, dir);
        if (opp < minOppScore) continue;
        const matchingPoi = bias.pois.find(z => z.dir === dir && z.top > z.bottom && b.low <= z.top && b.high >= z.bottom);
        if (!matchingPoi) continue;
        const rejOk = dir === 1
          ? (b.close > b.open && (b.close - b.low) >= 0.58 * m5R && b.close > matchingPoi.bottom)
          : (b.close < b.open && (b.high - b.close) >= 0.58 * m5R && b.close < matchingPoi.top);
        if (rejOk) {
          const slAnc = dir === 1 ? Math.min(b.low, matchingPoi.bottom) - 0.2 * m15Atr : Math.max(b.high, matchingPoi.top) + 0.2 * m15Atr;
          const geom = buildGeom({ dir, entry: b.close, rawSl: slAnc, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_htf_poi_reaction', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'market', expiryMin: 5, cooldown: 60, now }));
        }
      }
    }
  }

  // 6. BIAS-SCORED ORB FVG PULLBACK (Opening Range Breakout FVG aligned with non-opposing Bias Engine)
  if (allow('bias_orb_fvg_aligned')) {
    const win = (sym === 'GER40')
      ? (cMin > 630 && cMin <= 780 && state.orLdn.count >= 4 ? state.orLdn : null)
      : (cMin > 1020 && cMin <= 1170 && state.orNy.count >= 4 ? state.orNy : null);
    if (win) {
      const midR = prev.high - prev.low, midB = Math.abs(prev.close - prev.open);
      if (midR >= 0.8 * m5Atr && midB >= 0.5 * midR) {
        const bullGap = b.low - prev2.high;
        if (bullGap >= Math.max(0.25 * m5Atr, spread * 1.5) && prev.close > prev.open && b.low >= win.high - 0.5 * m5Atr && b.close > win.high) {
          const opp = computeBiasOpportunityScore(bias, 1);
          if (bias.act !== 'STAND_ASIDE' && (bias.score || 0) >= -15 && opp >= Math.max(30, minOppScore - 10)) {
            const geom = buildGeom({ dir: 1, entry: b.low - 0.2 * bullGap, rawSl: Math.min(prev2.low, prev.low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
            if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'bias_orb_fvg_aligned', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 45, cooldown: 60, now }));
          }
        }
        const bearGap = prev2.low - b.high;
        if (bearGap >= Math.max(0.25 * m5Atr, spread * 1.5) && prev.close < prev.open && b.high <= win.low + 0.5 * m5Atr && b.close < win.low) {
          const opp = computeBiasOpportunityScore(bias, -1);
          if (bias.act !== 'STAND_ASIDE' && (bias.score || 0) <= 15 && opp >= Math.max(30, minOppScore - 10)) {
            const geom = buildGeom({ dir: -1, entry: b.high + 0.2 * bearGap, rawSl: Math.max(prev2.high, prev.high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
            if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'bias_orb_fvg_aligned', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 45, cooldown: 60, now }));
          }
        }
      }
    }
  }

  return setups;
}
