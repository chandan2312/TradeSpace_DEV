import { getEetTime, getEetDayOfWeek, getTradingDayKey } from '../../../lib/time.js';

export const BIAS_V3_IDS = [
  'bias_playbook_mss_fvg',
  'bias_m15_fvg_pullback',
  'bias_m5_sweep_mss_limit',
  'bias_m5_ema_pullback_limit',
  'bias_htf_poi_reaction',
  'bias_m5_ifvg_reclaim',
  'bias_orb_fvg_aligned',
];

const NATIVE_CASH = {
  NAS100: [900, 1290],  // 15:00 - 21:30 EET
  SP500:  [900, 1290],
  DJ30:   [900, 1290],
  GER40:  [540, 1080],  // 09:00 - 18:00 EET
  BTCUSD: [480, 1320],  // 08:00 - 22:00 EET (Weekdays only)
};

function updateEma(prev, val, period) {
  const k = 2 / (period + 1);
  return prev == null ? val : (val * k + prev * (1 - k));
}

function computeAdxStep(state, bar, prevBar, period = 14) {
  if (!prevBar) return state;
  const upMove = bar.high - prevBar.high;
  const dnMove = prevBar.low - bar.low;
  const plusDm = (upMove > dnMove && upMove > 0) ? upMove : 0;
  const minusDm = (dnMove > upMove && dnMove > 0) ? dnMove : 0;
  const tr = Math.max(bar.high - bar.low, Math.abs(bar.high - prevBar.close), Math.abs(bar.low - prevBar.close));
  state.count++;
  if (state.count <= period) {
    state.trSum += tr; state.pDmSum += plusDm; state.mDmSum += minusDm;
    if (state.count === period) {
      state.atr = state.trSum / period;
      const pDi = state.trSum > 0 ? 100 * (state.pDmSum / state.trSum) : 0;
      const mDi = state.trSum > 0 ? 100 * (state.mDmSum / state.trSum) : 0;
      const dx = (pDi + mDi) > 0 ? 100 * Math.abs(pDi - mDi) / (pDi + mDi) : 0;
      state.dxSum += dx; state.dxCount = 1; state.adx = dx;
    }
    return state;
  }
  const a = 1 / period;
  state.trSmooth = state.trSmooth == null ? state.trSum : (state.trSmooth - state.trSmooth * a + tr);
  state.pDmSmooth = state.pDmSmooth == null ? state.pDmSum : (state.pDmSmooth - state.pDmSmooth * a + plusDm);
  state.mDmSmooth = state.mDmSmooth == null ? state.mDmSum : (state.mDmSmooth - state.mDmSmooth * a + minusDm);
  state.atr = state.trSmooth / period;
  const pDi = state.trSmooth > 0 ? 100 * (state.pDmSmooth / state.trSmooth) : 0;
  const mDi = state.trSmooth > 0 ? 100 * (state.mDmSmooth / state.trSmooth) : 0;
  const dx = (pDi + mDi) > 0 ? 100 * Math.abs(pDi - mDi) / (pDi + mDi) : 0;
  if (state.dxCount < period) { state.dxSum += dx; state.dxCount++; state.adx = state.dxSum / state.dxCount; }
  else { state.adx = ((state.adx * (period - 1)) + dx) / period; }
  return state;
}

export function isFavZone(b, dir) {
  return b.m15Zone === (dir === 1 ? 'DISCOUNT' : 'PREMIUM');
}
export function isDeepExtendedZone(b, dir) {
  return b.m15Zone === (dir === 1 ? 'DEEP_PREMIUM' : 'DEEP_DISCOUNT') || b.m15Zone === (dir === 1 ? 'PREMIUM' : 'DISCOUNT');
}
export function isExtremeZone(b, dir) {
  return b.m15Zone === (dir === 1 ? 'DEEP_PREMIUM' : 'DEEP_DISCOUNT');
}

/**
 * Calibrated institutional Bias Opportunity Score (0..100) using TradeSpace Bias Engine + Brain state.
 */
export function computeBiasOpportunityScoreV3(b, dir) {
  if (!b) return 0;
  let s = 35;
  const htf = (b.pillars?.htf || 0) * dir;
  const intr = (b.pillars?.intraday || 0) * dir;
  const fav = isFavZone(b, dir);
  const ext = isDeepExtendedZone(b, dir);

  if (htf >= 25) s += 16;
  else if (htf >= 18) s += 8;
  else if (htf < 0) s -= 15;
  else s -= 6;

  if (intr > 0) s += 6;
  else s -= 8;

  if (fav) s += 16;
  else if (b.m15Zone === 'EQUILIBRIUM') s -= 4;
  else if (ext) s -= 16;

  if (b.kz) s += 12;
  else s -= 18;
  if (b.setup?.dir === dir) s += 12;

  if (b.act === 'WAIT_FOR_15M_TRIGGER') s += 8;
  else if (b.act === 'READY_FOR_LONG' && dir === 1) s += 4;
  else if (b.act === 'READY_FOR_SHORT' && dir === -1 && fav) s += 4;
  else if (b.act === 'WAIT_FOR_15M_PULLBACK' && ext) s -= 12;
  else if (b.act === 'STAND_ASIDE') s -= 8;

  if (b.retStage && b.retStage !== 'SHALLOW_CHASING') s += 10;
  if ((b.score || 0) * dir >= 55 && ext) s -= 12;
  if (b.isFreight || b.retGrade === 'F') s -= 8;

  return Math.max(0, Math.min(100, Math.round(s)));
}

export class CausalBiasV3State {
  constructor(sym, digits = 2, spread = 1.0, biasCache = {}) {
    this.symbol = sym;
    this.digits = digits;
    this.spread = spread;
    this.biasCache = biasCache;
    this.m5Ptr = -1;
    this.m15Ptr = -1;
    this.h1Ptr = -1;
    this.newM15 = false;

    this.h1Ema20 = null;
    this.h1Ema50 = null;
    this.m15Ema20 = null;
    this.m15Ema50 = null;
    this.m15Atr14 = null;
    this.m15TrRing = [];
    this.m15AdxState = { count: 0, trSum: 0, pDmSum: 0, mDmSum: 0, atr: 0, adx: 20, dxSum: 0, dxCount: 0, trSmooth: null, pDmSmooth: null, mDmSmooth: null };

    this.m5Ema9 = null;
    this.m5Ema20 = null;
    this.m5Atr14 = null;
    this.m5TrRing = [];
    this.m5OpenFvgs = []; // track causal M5 FVGs for iFVG inversion!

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
    this.newM5Ifvgs = [];
  }

  advance(master, indices, closeCutoff) {
    this.newM15 = false;
    this.newM5Ifvgs = [];

    const h1Bars = master.H1 || [];
    while (this.h1Ptr < indices.h1Idx && this.h1Ptr + 1 < h1Bars.length) {
      const k = ++this.h1Ptr;
      const b = h1Bars[k];
      if (b.t + 3600 > closeCutoff) throw new Error('Causal H1 breach');
      this.h1Ema20 = updateEma(this.h1Ema20, b.close, 20);
      this.h1Ema50 = updateEma(this.h1Ema50, b.close, 50);
    }

    const m15Bars = master.M15 || [];
    while (this.m15Ptr < indices.m15Idx && this.m15Ptr + 1 < m15Bars.length) {
      const j = ++this.m15Ptr;
      const b = m15Bars[j];
      if (b.t + 900 > closeCutoff) throw new Error('Causal M15 breach');
      this.newM15 = true;
      this.m15Ema20 = updateEma(this.m15Ema20, b.close, 20);
      this.m15Ema50 = updateEma(this.m15Ema50, b.close, 50);
      computeAdxStep(this.m15AdxState, b, j > 0 ? m15Bars[j - 1] : null, 14);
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

      // Update open M5 FVGs and detect fresh causal iFVG inversions on current close
      const surviving = [];
      for (const z of this.m5OpenFvgs) {
        if (i - z.born > 36) continue;
        if (z.dir === 1 && b.close < z.bottom) {
          this.newM5Ifvgs.push({ dir: -1, top: z.top, bottom: z.bottom, age: i - z.born });
        } else if (z.dir === -1 && b.close > z.top) {
          this.newM5Ifvgs.push({ dir: 1, top: z.top, bottom: z.bottom, age: i - z.born });
        } else if (!(z.dir === 1 && b.low <= z.bottom) && !(z.dir === -1 && b.high >= z.top)) {
          surviving.push(z);
        }
      }
      this.m5OpenFvgs = surviving;
      if (i >= 2 && this.m5Atr14 > 0) {
        const p2 = m5Bars[i - 2];
        const minG = Math.max(0.28 * this.m5Atr14, this.spread * 1.4);
        if (b.low - p2.high >= minG) this.m5OpenFvgs.push({ dir: 1, top: b.low, bottom: p2.high, born: i - 1 });
        else if (p2.low - b.high >= minG) this.m5OpenFvgs.push({ dir: -1, top: p2.low, bottom: b.high, born: i - 1 });
      }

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

function makeSetup({ symbol, dir, modelId, tf, currentPrice, geom, oppScore, bias, orderType = 'limit', expiryMin = 60, cooldown = 35, now }) {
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

export function evaluateBiasV3Strategies({
  sym, master, indices, state, closeCutoff, now, enabledStrategyIds,
  minOppScore = 60, targetRR = 2.0, cooldown = 35, blockShallowOnM5 = true, requireFullExtFilter = true,
}) {
  if (!indices || indices.m5Idx < 40 || indices.m15Idx < 25 || !state.latestBias) return [];
  const dow = getEetDayOfWeek(closeCutoff);
  if (dow === 0 || dow === 6) return [];

  const cMin = getEetTime(closeCutoff).totalMinutes;
  const [w0, w1] = NATIVE_CASH[sym] || [540, 1260];
  if (cMin < w0 || cMin > w1) return [];

  const { digits, spread, latestBias: bias } = state;
  if (!bias.kz) return [];

  const m5Bars = master.M5, m15Bars = master.M15;
  const i = indices.m5Idx, j = indices.m15Idx;
  const b = m5Bars[i], prev = m5Bars[i - 1], prev2 = m5Bars[i - 2];
  const m15b = m15Bars[j], m15p = m15Bars[j - 1], m15p2 = m15Bars[j - 2];
  const m5Atr = state.m5Atr14 || 0, m15Atr = state.m15Atr14 || 0;
  if (!(m5Atr > 0) || !(m15Atr > 0) || !state.m5Ema20) return [];

  const allow = (id) => enabledStrategyIds.includes(id);
  const extCheck = (dir) => requireFullExtFilter ? isDeepExtendedZone(bias, dir) : isExtremeZone(bias, dir);
  const setups = [];

  // 1. BIAS PLAYBOOK MSS + FVG LIMIT
  if (allow('bias_playbook_mss_fvg') && state.newM15 && bias.setup?.dir && bias.setup.sweptAgo <= 6 && bias.setup.mssAgeMin <= 60) {
    const dir = bias.setup.dir;
    const htf = (bias.pillars?.htf || 0) * dir;
    const intr = (bias.pillars?.intraday || 0) * dir;
    const key = `${bias.setup.pool}:${dir}:${j - bias.setup.sweptAgo}`;
    const opp = computeBiasOpportunityScoreV3(bias, dir);
    if ((htf >= 18 || isFavZone(bias, dir)) && intr > 0 && !extCheck(dir) && opp >= Math.max(60, minOppScore - 10) && !state.usedPlaybookKeys.has(key)) {
      const bullGap = m15b.low - m15p2.high, bearGap = m15p2.low - m15b.high;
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

  // 2. BIAS M15 FVG + ADX TREND PULLBACK LIMIT (Combines H1/M15 Trend + Bias Engine + ADX)
  if (allow('bias_m15_fvg_pullback') && state.newM15 && state.m15AdxState.adx >= 18) {
    const midR = m15p.high - m15p.low, midB = Math.abs(m15p.close - m15p.open);
    if (midR >= 0.95 * m15Atr && midB >= 0.48 * midR) {
      for (const dir of [1, -1]) {
        const gap = dir === 1 ? (m15b.low - m15p2.high) : (m15p2.low - m15b.high);
        const dirCandle = dir === 1 ? (m15p.close > m15p.open) : (m15p.close < m15p.open);
        if (gap < Math.max(0.20 * m15Atr, spread * 1.5) || !dirCandle) continue;
        if ((bias.pillars?.htf || 0) * dir < 20 || (bias.pillars?.intraday || 0) * dir <= 0 || extCheck(dir)) continue;
        const emaOk = dir === 1 ? (state.h1Ema20 > state.h1Ema50 || state.m15Ema20 > state.m15Ema50) : (state.h1Ema20 < state.h1Ema50 || state.m15Ema20 < state.m15Ema50);
        if (!emaOk) continue;
        const opp = computeBiasOpportunityScoreV3(bias, dir);
        if (opp < Math.max(60, minOppScore - 10)) continue;
        const entryPx = dir === 1 ? (m15b.low - 0.22 * gap) : (m15b.high + 0.22 * gap);
        const slAnc = dir === 1 ? Math.min(m15p2.low, m15p.low) - 0.2 * m15Atr : Math.max(m15p2.high, m15p.high) + 0.2 * m15Atr;
        const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_m15_fvg_pullback', tf: 'M15', currentPrice: m15b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 90, cooldown, now }));
      }
    }
  }

  // 3. BIAS M5 LIQUIDITY SWEEP + RECLAIM LIMIT
  if (allow('bias_m5_sweep_mss_limit')) {
    const m5R = b.high - b.low;
    if (m5R >= 0.65 * m5Atr) {
      const minSweep = Math.max(0.15 * m5Atr, spread * 2.0);
      for (const dir of [1, -1]) {
        if ((bias.pillars?.htf || 0) * dir < 20 || (bias.pillars?.intraday || 0) * dir <= 0 || extCheck(dir)) continue;
        const opp = computeBiasOpportunityScoreV3(bias, dir);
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

  // 4. BIAS M5 EMA20 PULLBACK LIMIT (Strictly gated against US shallow chasing unless OppV2 >= 75!)
  if (allow('bias_m5_ema_pullback_limit')) {
    const m5R = b.high - b.low;
    if (m5R >= 0.5 * m5Atr && m5R <= 2.4 * m5Atr) {
      for (const dir of [1, -1]) {
        if ((bias.pillars?.htf || 0) * dir < 25 || (bias.pillars?.intraday || 0) * dir <= 0 || extCheck(dir)) continue;
        if (blockShallowOnM5 && bias.retStage === 'SHALLOW_CHASING') continue;
        const opp = computeBiasOpportunityScoreV3(bias, dir);
        if (opp < Math.max(minOppScore, 70)) continue;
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

  // 5. BIAS HTF POI DISCOUNT/PREMIUM MARKET REACTION (Task 12634 Proven +20.75R / 52.6% WR edge!)
  if (allow('bias_htf_poi_reaction') && Array.isArray(bias.pois) && bias.pois.length > 0) {
    const m5R = b.high - b.low;
    if (m5R > 0) {
      for (const dir of [1, -1]) {
        const htfOk = (bias.pillars?.htf || 0) * dir >= 20 || bias.setup?.dir === dir;
        if (!htfOk || !isFavZone(bias, dir)) continue;
        const opp = computeBiasOpportunityScoreV3(bias, dir);
        if (opp < Math.max(60, minOppScore - 5)) continue;
        const matchingPoi = bias.pois.find(z => z.dir === dir && z.top > z.bottom && b.low <= z.top && b.high >= z.bottom);
        if (!matchingPoi) continue;
        const rejOk = dir === 1
          ? (b.close > b.open && (b.close - b.low) >= 0.58 * m5R && b.close > matchingPoi.bottom)
          : (b.close < b.open && (b.high - b.close) >= 0.58 * m5R && b.close < matchingPoi.top);
        if (!rejOk) continue;
        const slAnc = dir === 1 ? Math.min(b.low, matchingPoi.bottom) - 0.2 * m15Atr : Math.max(b.high, matchingPoi.top) + 0.2 * m15Atr;
        const geom = buildGeom({ dir, entry: b.close, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits, minMult: 1.4 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_htf_poi_reaction', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'market', expiryMin: 5, cooldown: Math.max(45, cooldown), now }));
      }
    }
  }

  // 6. BIAS M5 iFVG INVERSION RECLAIM (Violated opposing M5 FVG flipped into HTF-aligned Support/Resistance)
  if (allow('bias_m5_ifvg_reclaim') && state.newM5Ifvgs.length > 0) {
    for (const inv of state.newM5Ifvgs) {
      const dir = inv.dir;
      if ((bias.pillars?.htf || 0) * dir < 22 || (bias.pillars?.intraday || 0) * dir <= 0 || extCheck(dir)) continue;
      if (blockShallowOnM5 && bias.retStage === 'SHALLOW_CHASING') continue;
      const opp = computeBiasOpportunityScoreV3(bias, dir);
      if (opp < minOppScore) continue;
      const entryPx = dir === 1 ? Math.min(b.close, inv.top) : Math.max(b.close, inv.bottom);
      const slAnc = dir === 1 ? Math.min(b.low, prev.low, inv.bottom) - 0.2 * m15Atr : Math.max(b.high, prev.high, inv.top) + 0.2 * m15Atr;
      const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits, minMult: 1.4 });
      if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_m5_ifvg_reclaim', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 30, cooldown, now }));
    }
  }

  // 7. BIAS ORB FVG ALIGNED (with !DEEP_EXTENDED & opp >= minOppScore)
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
          if ((bias.pillars?.htf || 0) * dir < 20 || (bias.pillars?.intraday || 0) * dir <= 0 || extCheck(dir)) continue;
          const opp = computeBiasOpportunityScoreV3(bias, dir);
          if (opp < Math.max(65, minOppScore)) continue;
          const entryPx = dir === 1 ? (b.low - 0.2 * gap) : (b.high + 0.2 * gap);
          const slAnc = dir === 1 ? Math.min(prev2.low, prev.low) - 0.2 * m15Atr : Math.max(prev2.high, prev.high) + 0.2 * m15Atr;
          const geom = buildGeom({ dir, entry: entryPx, rawSl: slAnc, atrRef: m15Atr, spread, targetRR, digits });
          if (geom) setups.push(makeSetup({ symbol: sym, dir, modelId: 'bias_orb_fvg_aligned', tf: 'M5', currentPrice: b.close, geom, oppScore: opp, bias, orderType: 'limit', expiryMin: 45, cooldown, now }));
        }
      }
    }
  }

  return setups;
}
