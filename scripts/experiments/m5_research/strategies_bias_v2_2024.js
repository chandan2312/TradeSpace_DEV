import { getEetTime, getEetDayOfWeek, getTradingDayKey } from '../../../lib/time.js';

export const BIAS_V2_IDS = [
  'bias_playbook_mss_fvg',
  'bias_m15_fvg_pullback',
  'bias_m5_fvg_pullback',
  'bias_poi_discount_limit',
  'bias_m5_sweep_mss_limit',
  'bias_orb_fvg_aligned',
  'bias_m5_ema_pullback_limit',
];

const NATIVE_CASH = {
  NAS100: [900, 1290],  // 15:00 - 21:30 EET
  SP500:  [900, 1290],
  DJ30:   [900, 1290],
  GER40:  [540, 1080],  // 09:00 - 18:00 EET
  BTCUSD: [480, 1320],  // 08:00 - 22:00 EET (Weekdays only!)
};

function updateEma(prev, val, period) {
  const k = 2 / (period + 1);
  return prev == null ? val : (val * k + prev * (1 - k));
}

/**
 * Calibrated institutional Bias Opportunity Score (0..100) derived strictly
 * from TradeSpace's native Bias Engine + Market Brain state.
 * Rewards: HTF directional alignment, Intraday confirmation (non-pullback drift),
 * Value Zone (Discount for Buy / Premium for Sell), Active Killzone, Playbook Sweep+MSS.
 * Penalizes: Outside-KZ chop, Weak/Neutral HTF (< 20), Extended chases, Shallow chasing.
 */
export function computeBiasOpportunityScoreV2(b, dir) {
  if (!b) return 0;
  let s = 35;
  const htf = (b.pillars?.htf || 0) * dir;
  const intr = (b.pillars?.intraday || 0) * dir;
  const favZone = b.m15Zone === (dir === 1 ? 'DISCOUNT' : 'PREMIUM');
  const extZone = b.m15Zone === (dir === 1 ? 'PREMIUM' : 'DISCOUNT');

  // 1. HTF Institutional Backbone
  if (htf >= 25) s += 16;
  else if (htf >= 18) s += 8;
  else if (htf < 0) s -= 15;
  else s -= 6; // weak ambiguous 0..17

  // 2. Intraday Structure Confirmation
  if (intr > 0) s += 6;
  else s -= 8;

  // 3. Value Location vs Chasing Exhaustion
  if (favZone) s += 16;
  else if (b.m15Zone === 'EQUILIBRIUM') s -= 4;
  else if (extZone) s -= 16;

  // 4. Institutional Timing & Playbook
  if (b.kz) s += 12;
  else s -= 18;
  if (b.setup?.dir === dir) s += 12;

  if (b.act === 'WAIT_FOR_15M_TRIGGER') s += 8;
  else if (b.act === 'READY_FOR_LONG' && dir === 1) s += 4;
  else if (b.act === 'READY_FOR_SHORT' && dir === -1 && favZone) s += 4;
  else if (b.act === 'WAIT_FOR_15M_PULLBACK' && extZone) s -= 12;
  else if (b.act === 'STAND_ASIDE') s -= 8;

  // 5. Retracement Discipline & Overextension Guard
  if (b.retStage && b.retStage !== 'SHALLOW_CHASING') s += 8;
  if ((b.score || 0) * dir >= 55 && extZone) s -= 12;
  if (b.isFreight || b.retGrade === 'F') s -= 8;

  return Math.max(0, Math.min(100, Math.round(s)));
}

export class CausalBiasV2State {
  constructor(sym, digits = 2, spread = 1.0, biasCache = {}) {
    this.symbol = sym;
    this.digits = digits;
    this.spread = spread;
    this.biasCache = biasCache;
    this.m5Ptr = -1;
    this.m15Ptr = -1;
    this.newM15 = false;

    this.m5Ema9 = null;
    this.m5Ema20 = null;
    this.m5Atr14 = null;
    this.m5TrRing = [];
    this.m15Atr14 = null;
    this.m15TrRing = [];

    this.curDayKey = null;
    this.orLdn = { high: -Infinity, low: Infinity, count: 0 };
    this.orNy  = { high: -Infinity, low: Infinity, count: 0 };
    this.prevDayHigh = null;
    this.prevDayLow = null;
    this.curDayHigh = -Infinity;
    this.curDayLow = Infinity;
    this.asiaHigh = null;
    this.asiaLow = null;

    this.m5SwingHighs = [];
    this.m5SwingLows = [];
    this.consumedPools = new Set();
    this.usedPlaybookKeys = new Set();
    this.latestBias = null;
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
      this.m5Ema20 = updateEma(this.m5Ema20, b.close, 20);
      const tr = prev ? Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close)) : (b.high - b.low);
      this.m5TrRing.push(tr);
      if (this.m5TrRing.length > 14) this.m5TrRing.shift();
      this.m5Atr14 = this.m5TrRing.reduce((a, v) => a + v, 0) / this.m5TrRing.length;

      const dk = getTradingDayKey(b.t);
      if (dk !== this.curDayKey) {
        if (this.curDayKey !== null && Number.isFinite(this.curDayHigh)) {
          this.prevDayHigh = this.curDayHigh;
          this.prevDayLow = this.curDayLow;
        }
        this.curDayKey = dk;
        this.curDayHigh = b.high;
        this.curDayLow = b.low;
        this.asiaHigh = null;
        this.asiaLow = null;
        this.orLdn = { high: -Infinity, low: Infinity, count: 0 };
        this.orNy  = { high: -Infinity, low: Infinity, count: 0 };
        this.consumedPools.clear();
        this.usedPlaybookKeys.clear();
      } else {
        if (b.high > this.curDayHigh) this.curDayHigh = b.high;
        if (b.low < this.curDayLow) this.curDayLow = b.low;
      }

      const om = getEetTime(b.t).totalMinutes;
      if (om >= 120 && om < 480) {
        this.asiaHigh = this.asiaHigh == null ? b.high : Math.max(this.asiaHigh, b.high);
        this.asiaLow = this.asiaLow == null ? b.low : Math.min(this.asiaLow, b.low);
      }
      if (om >= 600 && om < 630) { this.orLdn.high = Math.max(this.orLdn.high, b.high); this.orLdn.low = Math.min(this.orLdn.low, b.low); this.orLdn.count++; }
      if (om >= 990 && om < 1020) { this.orNy.high = Math.max(this.orNy.high, b.high); this.orNy.low = Math.min(this.orNy.low, b.low); this.orNy.count++; }

      // Confirmed 2/2 causal M5 swings
      if (i >= 4) {
        const pIdx = i - 2, p = m5Bars[pIdx];
        if (p.high > m5Bars[pIdx - 1].high && p.high > m5Bars[pIdx - 2].high && p.high >= m5Bars[pIdx + 1].high && p.high > m5Bars[pIdx + 2].high) {
          this.m5SwingHighs.push({ price: p.high, t: p.t, idx: pIdx });
          if (this.m5SwingHighs.length > 8) this.m5SwingHighs.shift();
        }
        if (p.low < m5Bars[pIdx - 1].low && p.low < m5Bars[pIdx - 2].low && p.low <= m5Bars[pIdx + 1].low && p.low < m5Bars[pIdx + 2].low) {
          this.m5SwingLows.push({ price: p.low, t: p.t, idx: pIdx });
          if (this.m5SwingLows.length > 8) this.m5SwingLows.shift();
        }
        this.m5SwingHighs = this.m5SwingHighs.filter(s => s.idx === pIdx || b.close <= s.price);
        this.m5SwingLows  = this.m5SwingLows.filter(s => s.idx === pIdx || b.close >= s.price);
      }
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

function makeSetup({ symbol, dir, modelId, tf, currentPrice, geom, oppScore, bias, orderType = 'limit', expiryMin = 60, cooldown = 45, now }) {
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
      evidence: { biasScore: bias.score, oppScore, htfPillar: bias.pillars?.htf, intPillar: bias.pillars?.intraday, act: bias.act, m15Zone: bias.m15Zone, kz: bias.kz },
    },
  };
}

function isExtendedZone(bias, dir) {
  return bias.m15Zone === (dir === 1 ? 'PREMIUM' : 'DISCOUNT');
}
function isFavZone(bias, dir) {
  return bias.m15Zone === (dir === 1 ? 'DISCOUNT' : 'PREMIUM');
}

export function evaluateBiasV2Strategies({
  sym, master, indices, state, closeCutoff, now, enabledStrategyIds,
  minOppScore = 50, targetRR = 1.8, cooldown = 45,
}) {
  if (!indices || indices.m5Idx < 40 || indices.m15Idx < 25 || !state.latestBias) return [];
  const dow = getEetDayOfWeek(closeCutoff);
  if (dow === 0 || dow === 6) return [];

  const cMin = getEetTime(closeCutoff).totalMinutes;
  const [w0, w1] = NATIVE_CASH[sym] || [540, 1260];
  if (cMin < w0 || cMin > w1) return [];

  const { digits, spread, latestBias: bias } = state;
  // Universal Bias Timing Gate: TradeSpace institutional killzone required for M5/M15 intraday setups
  if (!bias.kz) return [];

  const m5Bars = master.M5, m15Bars = master.M15;
  const i = indices.m5Idx, j = indices.m15Idx;
  const b = m5Bars[i], prev = m5Bars[i - 1], prev2 = m5Bars[i - 2];
  const m15b = m15Bars[j], m15p = m15Bars[j - 1], m15p2 = m15Bars[j - 2];
  const m5Atr = state.m5Atr14 || 0, m15Atr = state.m15Atr14 || 0;
  if (!(m5Atr > 0) || !(m15Atr > 0) || !state.m5Ema20) return [];

  const allow = (id) => enabledStrategyIds.includes(id);
  const setups = [];

  // 1. BIAS PLAYBOOK MSS + FVG LIMIT (Sweep -> Displaced MSS in HTF/Value alignment)
  if (allow('bias_playbook_mss_fvg') && state.newM15 && bias.setup?.dir && bias.setup.sweptAgo <= 6 && bias.setup.mssAgeMin <= 60) {
    const dir = bias.setup.dir;
    const htf = (bias.pillars?.htf || 0) * dir;
    const intr = (bias.pillars?.intraday || 0) * dir;
    const key = `${bias.setup.pool}:${dir}:${j - bias.setup.sweptAgo}`;
    const opp = computeBiasOpportunityScoreV2(bias, dir);
    if ((htf >= 18 || isFavZone(bias, dir)) && intr > 0 && !isExtendedZone(bias, dir) && opp >= minOppScore && !state.usedPlaybookKeys.has(key)) {
      const bullGap = m15b.low - m15p2.high;
      const bearGap = m15p2.low - m15b.high;
      const hasFvg = dir === 1 ? bullGap >= 0.15 * m15Atr : bearGap >= 0.15 * m15Atr;
      const entryPx = hasFvg
        ? (dir === 1 ? m15b.low - 0.25 * bullGap : m15b.high + 0.25 * bearGap)
        : (dir === 1 ? m15b.close - 0.35 * (m15b.high - m15b.low) : m15b.close + 0.35 * (m15b.high - m15b.low));
      const slAnc = dir === 1 ? Math.min(m15b.low, m15p.low, m15p2.low) - 0.2 * m15Atr : Math.max(m15b.high, m15p.high, m15p2.high) + 0.2 * m15Atr;
      const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits });
      if (geom) {
        state.usedPlaybookKeys.add(key);
        setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_playbook_mss_fvg', tf: 'M15', currentPrice: m15b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 75, cooldown, now }));
      }
    }
  }

  // 2. BIAS M15 FVG LIMIT PULLBACK (HTF >= 22 + Intraday aligned + Non-extended)
  if (allow('bias_m15_fvg_pullback') && state.newM15) {
    const midR = m15p.high - m15p.low, midB = Math.abs(m15p.close - m15p.open);
    if (midR >= 0.95 * m15Atr && midB >= 0.48 * midR) {
      for (const dir of [1, -1]) {
        const gap = dir === 1 ? (m15b.low - m15p2.high) : (m15p2.low - m15b.high);
        const dirCandle = dir === 1 ? (m15p.close > m15p.open) : (m15p.close < m15p.open);
        if (gap < Math.max(0.20 * m15Atr, spread * 1.5) || !dirCandle) continue;
        if ((bias.pillars?.htf || 0) * dir < 22 || (bias.pillars?.intraday || 0) * dir <= 0 || isExtendedZone(bias, dir)) continue;
        const opp = computeBiasOpportunityScoreV2(bias, dir);
        if (opp < minOppScore) continue;
        const entryPx = dir === 1 ? (m15b.low - 0.22 * gap) : (m15b.high + 0.22 * gap);
        const slAnc = dir === 1 ? Math.min(m15p2.low, m15p.low) - 0.2 * m15Atr : Math.max(m15p2.high, m15p.high) + 0.2 * m15Atr;
        const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_m15_fvg_pullback', tf: 'M15', currentPrice: m15b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 90, cooldown, now }));
      }
    }
  }

  // 3. BIAS M5 FVG LIMIT PULLBACK (Fast intraday M5 imbalance strictly aligned with M15/H4 Bias)
  if (allow('bias_m5_fvg_pullback')) {
    const midR = prev.high - prev.low, midB = Math.abs(prev.close - prev.open);
    if (midR >= 0.85 * m5Atr && midB >= 0.50 * midR) {
      for (const dir of [1, -1]) {
        const gap = dir === 1 ? (b.low - prev2.high) : (prev2.low - b.high);
        const dirCandle = dir === 1 ? (prev.close > prev.open) : (prev.close < prev.open);
        if (gap < Math.max(0.22 * m5Atr, spread * 1.6) || !dirCandle) continue;
        if ((bias.pillars?.htf || 0) * dir < 25 || (bias.pillars?.intraday || 0) * dir <= 0 || isExtendedZone(bias, dir)) continue;
        const opp = computeBiasOpportunityScoreV2(bias, dir);
        if (opp < minOppScore) continue;
        const entryPx = dir === 1 ? (b.low - 0.25 * gap) : (b.high + 0.25 * gap);
        const slAnc = dir === 1 ? Math.min(prev2.low, prev.low) - 0.2 * m15Atr : Math.max(prev2.high, prev.high) + 0.2 * m15Atr;
        const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_m5_fvg_pullback', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 45, cooldown, now }));
      }
    }
  }

  // 4. BIAS HTF POI DISCOUNT/PREMIUM LIMIT REACTION (4H/1H POI strictly in Discount/Premium!)
  if (allow('bias_poi_discount_limit') && Array.isArray(bias.pois) && bias.pois.length > 0) {
    const m5R = b.high - b.low;
    if (m5R > 0) {
      for (const dir of [1, -1]) {
        const htfOk = (bias.pillars?.htf || 0) * dir >= 20 || bias.setup?.dir === dir;
        if (!htfOk || !isFavZone(bias, dir)) continue;
        const opp = computeBiasOpportunityScoreV2(bias, dir);
        if (opp < minOppScore) continue;
        const matchingPoi = bias.pois.find(z => z.dir === dir && z.top > z.bottom && b.low <= z.top && b.high >= z.bottom);
        if (!matchingPoi) continue;
        const rejOk = dir === 1
          ? (b.close > b.open && (b.close - b.low) >= 0.56 * m5R && b.close > matchingPoi.bottom)
          : (b.close < b.open && (b.high - b.close) >= 0.56 * m5R && b.close < matchingPoi.top);
        if (!rejOk) continue;
        const entryPx = dir === 1 ? (b.close - 0.25 * m5R) : (b.close + 0.25 * m5R);
        const slAnc = dir === 1 ? Math.min(b.low, matchingPoi.bottom) - 0.2 * m15Atr : Math.max(b.high, matchingPoi.top) + 0.2 * m15Atr;
        const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits, minMult: 1.4 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_poi_discount_limit', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 35, cooldown, now }));
      }
    }
  }

  // 5. BIAS M5 LIQUIDITY SWEEP + RECLAIM LIMIT (M5 sweep of Asia/PDH-PDL/M5 swings in HTF+Intraday Bias)
  if (allow('bias_m5_sweep_mss_limit')) {
    const m5R = b.high - b.low;
    if (m5R >= 0.65 * m5Atr) {
      const minSweep = Math.max(0.15 * m5Atr, spread * 2.0);
      for (const dir of [1, -1]) {
        if ((bias.pillars?.htf || 0) * dir < 20 || (bias.pillars?.intraday || 0) * dir <= 0 || isExtendedZone(bias, dir)) continue;
        const opp = computeBiasOpportunityScoreV2(bias, dir);
        if (opp < minOppScore) continue;
        const pools = [];
        if (dir === 1) {
          if (state.prevDayLow != null) pools.push({ id: `PDL:${state.curDayKey}`, price: state.prevDayLow });
          if (cMin >= 485 && state.asiaLow != null) pools.push({ id: `AL:${state.curDayKey}`, price: state.asiaLow });
          for (const s of state.m5SwingLows) if (i - s.idx >= 3 && i - s.idx <= 36) pools.push({ id: `M5L:${s.t}`, price: s.price });
        } else {
          if (state.prevDayHigh != null) pools.push({ id: `PDH:${state.curDayKey}`, price: state.prevDayHigh });
          if (cMin >= 485 && state.asiaHigh != null) pools.push({ id: `AH:${state.curDayKey}`, price: state.asiaHigh });
          for (const s of state.m5SwingHighs) if (i - s.idx >= 3 && i - s.idx <= 36) pools.push({ id: `M5H:${s.t}`, price: s.price });
        }
        const rejCandle = dir === 1
          ? (b.close > b.open && (b.close - b.low) >= 0.55 * m5R && b.close > prev.open)
          : (b.close < b.open && (b.high - b.close) >= 0.55 * m5R && b.close < prev.open);
        if (!rejCandle) continue;
        for (const p of pools) {
          if (state.consumedPools.has(p.id)) continue;
          const wk = dir === 1 ? Math.min(b.low, prev.low) : Math.max(b.high, prev.high);
          const pen = dir === 1 ? (p.price - wk) : (wk - p.price);
          const rec = dir === 1 ? (b.close > p.price + 0.05 * m5Atr) : (b.close < p.price - 0.05 * m5Atr);
          if (pen >= minSweep && pen <= 1.6 * m15Atr && rec) {
            const entryPx = dir === 1 ? (b.close - 0.25 * m5R) : (b.close + 0.25 * m5R);
            const slAnc = dir === 1 ? (wk - 0.25 * m15Atr) : (wk + 0.25 * m15Atr);
            const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits });
            if (geom) {
              state.consumedPools.add(p.id);
              setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_m5_sweep_mss_limit', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 35, cooldown, now }));
              break;
            }
          }
        }
      }
    }
  }

  // 6. BIAS ORB FVG ALIGNED (Opening Range Breakout FVG gated by HTF+Intraday+!Extended)
  if (allow('bias_orb_fvg_aligned')) {
    const win = (sym === 'GER40')
      ? (cMin > 630 && cMin <= 780 && state.orLdn.count >= 4 ? state.orLdn : null)
      : (cMin > 1020 && cMin <= 1170 && state.orNy.count >= 4 ? state.orNy : null);
    if (win) {
      const midR = prev.high - prev.low, midB = Math.abs(prev.close - prev.open);
      if (midR >= 0.8 * m5Atr && midB >= 0.5 * midR) {
        for (const dir of [1, -1]) {
          const gap = dir === 1 ? (b.low - prev2.high) : (prev2.low - b.high);
          const brkOk = dir === 1
            ? (prev.close > prev.open && b.low >= win.high - 0.5 * m5Atr && b.close > win.high)
            : (prev.close < prev.open && b.high <= win.low + 0.5 * m5Atr && b.close < win.low);
          if (gap < Math.max(0.25 * m5Atr, spread * 1.5) || !brkOk) continue;
          if ((bias.pillars?.htf || 0) * dir < 20 || (bias.pillars?.intraday || 0) * dir <= 0 || isExtendedZone(bias, dir)) continue;
          const opp = computeBiasOpportunityScoreV2(bias, dir);
          if (opp < minOppScore) continue;
          const entryPx = dir === 1 ? (b.low - 0.2 * gap) : (b.high + 0.2 * gap);
          const slAnc = dir === 1 ? Math.min(prev2.low, prev.low) - 0.2 * m15Atr : Math.max(prev2.high, prev.high) + 0.2 * m15Atr;
          const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_orb_fvg_aligned', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 45, cooldown, now }));
        }
      }
    }
  }

  // 7. BIAS M5 EMA20 PULLBACK LIMIT (Institutional trend dip into M5 EMA20 when Bias aligned & non-extended)
  if (allow('bias_m5_ema_pullback_limit')) {
    const m5R = b.high - b.low;
    if (m5R >= 0.5 * m5Atr && m5R <= 2.4 * m5Atr) {
      for (const dir of [1, -1]) {
        if ((bias.pillars?.htf || 0) * dir < 25 || (bias.pillars?.intraday || 0) * dir <= 0 || isExtendedZone(bias, dir)) continue;
        const opp = computeBiasOpportunityScoreV2(bias, dir);
        if (opp < Math.max(minOppScore, 60)) continue;
        const touched = dir === 1
          ? ((b.low <= state.m5Ema20 + 0.20 * m5Atr || prev.low <= state.m5Ema20 + 0.10 * m5Atr) && b.close > b.open && b.close > state.m5Ema9 && b.close > prev.close && (b.close - b.low) >= 0.58 * m5R)
          : ((b.high >= state.m5Ema20 - 0.20 * m5Atr || prev.high >= state.m5Ema20 - 0.10 * m5Atr) && b.close < b.open && b.close < state.m5Ema9 && b.close < prev.close && (b.high - b.close) >= 0.58 * m5R);
        if (!touched) continue;
        const entryPx = dir === 1 ? (b.close - 0.30 * m5R) : (b.close + 0.30 * m5R);
        const slAnc = dir === 1 ? Math.min(b.low, prev.low, prev2.low) - 0.2 * m15Atr : Math.max(b.high, prev.high, prev2.high) + 0.2 * m15Atr;
        const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_m5_ema_pullback_limit', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 30, cooldown, now }));
      }
    }
  }

  return setups;
}
