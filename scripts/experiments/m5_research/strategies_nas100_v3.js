/**
 * strategies_nas100_v3.js
 *
 * Orthogonal Secret-Sauce NAS100 Strategy Suite (V3)
 * Discovered & verified strictly on 2012-2024 In-Sample (< 2025-01-01).
 * Zero 2025-2026 OOS leakage.
 *
 * Strictly obeys AGENTS.md:
 *  - Rule 1.7 Unified Timezone Protocol: UTC epoch timestamps; EET via lib/time.js; NY via IANA America/New_York
 *  - Rule 1.8 Golden Engine Execution: pure natural SL / 2.2R TP brackets compatible with live engine.js
 */

import { getEetTime } from '../../../lib/time.js';

export const NAS100_V3_MODEL_SPECS = {
  nas_v3_lead_spx_pb: {
    id: 'nas_v3_lead_spx_pb',
    name: 'NAS V3 Cross-Index Tech Leadership Pullback',
    horizon: 'v3_lead',
    timeframe: 'H1',
    family: 'CrossIndexTechLeadership',
    riskWeight: 1.0,
    targetRR: 2.2,
  },
  nas_v3_ibs25_rec: {
    id: 'nas_v3_ibs25_rec',
    name: 'NAS V3 EOD De-Risking Oversold IBS Reclaim',
    horizon: 'v3_ibs',
    timeframe: 'H1',
    family: 'EodInventoryReclaim',
    riskWeight: 1.0,
    targetRR: 2.2,
  },
  nas_v3_vcp_bbw20: {
    id: 'nas_v3_vcp_bbw20',
    name: 'NAS V3 Volatility Squeeze Breakout',
    horizon: 'v3_vcp',
    timeframe: 'H1',
    family: 'VolatilityContractionBreakout',
    riskWeight: 1.0,
    targetRR: 2.2,
  },
  nas_v3_etf_14ny: {
    id: 'nas_v3_etf_14ny',
    name: 'NAS V3 Leveraged-ETF Power-Hour Rebalance',
    horizon: 'v3_etf',
    timeframe: 'H1',
    family: 'LeveragedEtfRebalanceFlow',
    riskWeight: 1.0,
    targetRR: 2.2,
  },
};

// Pruned & Locked strictly on 2012-2024 IS (< 2025-01-01):
// nas_v3_vcp_bbw20 was pruned pre-OOS after falling to exactF PF=1.11 / +2.8R@-0.08R without a 48h time-stop.
export const LOCKED_NAS100_V3_IDS = Object.freeze([
  'nas_v3_lead_spx_pb',
  'nas_v3_ibs25_rec',
  'nas_v3_etf_14ny',
]);

// Cached NY date/time formatter (DST-safe IANA America/New_York)
const nyFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function getNyTime(sec) {
  const parts = nyFmt.formatToParts(new Date(sec * 1000));
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const h = Number(map.hour);
  const m = Number(map.minute);
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    h,
    m,
    totalMinutes: h * 60 + m,
  };
}

// Causal smoothing helpers matching Pandas ewm(adjust=False)
export function emaArray(vals, period) {
  const n = vals.length;
  const out = new Float64Array(n);
  if (!n) return out;
  const alpha = 2.0 / (period + 1);
  out[0] = vals[0];
  for (let i = 1; i < n; i++) {
    out[i] = alpha * vals[i] + (1 - alpha) * out[i - 1];
  }
  return out;
}

export function atrArray(bars, period = 10) {
  const n = bars.length;
  const out = new Float64Array(n);
  if (!n) return out;
  const alpha = 1.0 / period;
  out[0] = Math.max(0, bars[0].high - bars[0].low);
  for (let i = 1; i < n; i++) {
    const pc = bars[i - 1].close;
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - pc),
      Math.abs(bars[i].low - pc)
    );
    out[i] = alpha * tr + (1 - alpha) * out[i - 1];
  }
  return out;
}

/**
 * Precompute fast causal indicator arrays on a symbol's resampled H1 / D1 / M15 arrays.
 * Because these arrays depend only on prior bars i' <= i, slicing to [0..idx] gives zero lookahead.
 */
export function precomputeNas100V3Cache(masterFrames) {
  const cache = new Map();

  for (const sym of Object.keys(masterFrames)) {
    const m = masterFrames[sym];
    if (!m?.H1?.length || !m?.D1?.length) continue;

    // 1. D1 closed indicator arrays (at index dIdx, metrics belong strictly to closed D1[dIdx])
    const d1 = m.D1;
    const dCloses = d1.map((b) => b.close);
    const dAtr10 = atrArray(d1, 10);
    const dE20 = emaArray(dCloses, 20);
    const dE50 = emaArray(dCloses, 50);
    const dE200 = emaArray(dCloses, 200);
    const dIbs = new Float64Array(d1.length);
    for (let i = 0; i < d1.length; i++) {
      const rng = d1[i].high - d1[i].low;
      dIbs[i] = rng > 0 ? (d1[i].close - d1[i].low) / rng : 0.5;
    }

    // 2. H1 indicator arrays (strictly causal up to index i)
    const h1 = m.H1;
    const hCloses = h1.map((b) => b.close);
    const hAtr14 = atrArray(h1, 14);
    const hE20 = emaArray(hCloses, 20);
    const hE50 = emaArray(hCloses, 50);

    // 20-bar Bollinger Band Width + 120-bar percentile rank
    const nH = h1.length;
    const bbw = new Float64Array(nH);
    const bbwPct = new Float64Array(nH).fill(NaN);
    const hh24 = new Float64Array(nH).fill(NaN);

    for (let i = 0; i < nH; i++) {
      if (i >= 19) {
        let sum = 0;
        for (let k = i - 19; k <= i; k++) sum += hCloses[k];
        const mean = sum / 20;
        let sq = 0;
        for (let k = i - 19; k <= i; k++) {
          const diff = hCloses[k] - mean;
          sq += diff * diff;
        }
        const sd = Math.sqrt(sq / 19); // Pandas std(ddof=1)
        bbw[i] = mean > 0 ? (4.0 * sd) / mean : 0;
      } else {
        bbw[i] = NaN;
      }
      if (i >= 138 && !Number.isNaN(bbw[i])) {
        let le = 0;
        let eq = 0;
        for (let k = i - 119; k <= i; k++) {
          if (bbw[k] < bbw[i]) le++;
          else if (bbw[k] === bbw[i]) eq++;
        }
        bbwPct[i] = (le + 0.5 * (eq + 1)) / 120.0;
      }
      if (i >= 24) {
        let mx = -Infinity;
        for (let k = i - 24; k <= i - 1; k++) {
          if (h1[k].high > mx) mx = h1[k].high;
        }
        hh24[i] = mx;
      }
    }

    // Fast lookup map for H1 timestamp -> H1 index (for SPX peer causal sync)
    const h1ByTs = new Map();
    for (let i = 0; i < nH; i++) h1ByTs.set(h1[i].t, i);

    // Causal NY RTH Open lookup from M15 bars (strictly 09:30 NY bar open for each nyDate)
    const rthOpenByNyDate = new Map();
    if (m.M15?.length) {
      for (const b of m.M15) {
        const ny = getNyTime(b.t);
        if (ny.totalMinutes >= 570 && ny.totalMinutes < 960 && !rthOpenByNyDate.has(ny.dateKey)) {
          rthOpenByNyDate.set(ny.dateKey, { open: b.open, firstBarTs: b.t });
        }
      }
    }

    cache.set(sym, {
      d1,
      dAtr10,
      dE20,
      dE50,
      dE200,
      dIbs,
      h1,
      hAtr14,
      hE20,
      hE50,
      bbwPct,
      hh24,
      h1ByTs,
      rthOpenByNyDate,
    });
  }
  return cache;
}

/**
 * Custom Replay Scanner wired into experimental_replayDriver.js (`experimentalScanUniverse`).
 * Evaluates all enabled NAS100 V3 models strictly at closed H1 bar boundaries with zero lookahead.
 */
export function buildNas100V3ExperimentalScanner({
  enabledModelIds = LOCKED_NAS100_V3_IDS,
  cache = null,
  digits = 2,
  riskWeights = null,
} = {}) {
  const enabledSet = new Set(enabledModelIds);
  let lastScannedH1Ts = new Map();

  return async function nas100V3ScanUniverse({
    config,
    now,
    activeSymbols,
    masterFrames,
    getCausalIndices,
  }) {
    const closeCutoff = Math.floor(now / 1000);
    const localCache = cache || precomputeNas100V3Cache(masterFrames);
    const primeSetups = [];
    let totalScanned = 0;

    for (const sym of activeSymbols) {
      totalScanned++;
      const ci = getCausalIndices(sym, closeCutoff);
      if (!ci || ci.h1Idx < 140 || ci.d1Idx < 200) continue;

      const c = localCache.get(sym);
      if (!c) continue;

      const hIdx = ci.h1Idx;
      const dIdx = ci.d1Idx; // Strictly latest COMPLETED prior EET D1 bar!
      const hBar = c.h1[hIdx];

      // Evaluate each H1 close only ONCE right when it closes (avoid duplicate scan evaluations)
      const prevScanT = lastScannedH1Ts.get(sym);
      if (prevScanT === hBar.t) continue;
      lastScannedH1Ts.set(sym, hBar.t);

      // Only stage immediately after H1 bar close (within 65 minutes of hBar.t)
      const h1CloseSec = hBar.t + 3600;
      if (closeCutoff - h1CloseSec > 300) continue;

      const dAtr10 = c.dAtr10[dIdx];
      const dE20 = c.dE20[dIdx];
      const dE50 = c.dE50[dIdx];
      const dE200 = c.dE200[dIdx];
      const dIbs = c.dIbs[dIdx];
      if (!(dAtr10 > 0 && dE20 > 0 && dE50 > 0 && dE200 > 0)) continue;

      const hE20 = c.hE20[hIdx];
      const hE50 = c.hE50[hIdx];
      const hAtr14 = c.hAtr14[hIdx];
      const hClose = hBar.close;
      const hOpen = hBar.open;
      const hHigh = hBar.high;
      const hLow = hBar.low;
      const hRng = hHigh - hLow;
      const hClv = hRng > 0 ? (hClose - hLow) / hRng : 0.5;
      const roundPx = (px) => Number(px.toFixed(digits));

      const eet = getEetTime(hBar.t);
      const ny = getNyTime(hBar.t);

      const stageCandidate = (modelId, riskDist, targetRR, note) => {
        const spec = NAS100_V3_MODEL_SPECS[modelId];
        if (!spec || !(riskDist > 0)) return;
        const entry = roundPx(hClose);
        const sl = roundPx(entry - riskDist);
        const tp = roundPx(entry + targetRR * riskDist);
        const alloc = Number(riskWeights?.[modelId] ?? spec.riskWeight ?? 1.0);
        const level = {
          modelId,
          modelName: spec.name,
          tf: 'H1',
          dir: 1,
          horizon: spec.horizon,
          entry,
          sl,
          tp,
          targetRR,
          rr: targetRR,
          orderType: 'market',
          allocationRpt: alloc,
          pureBracket: true,
          skipPropTargetResolver: true,
          skipRevalidation: true,
          skipLegacyPreEntry: true,
          usePartialExits: false,
          cooldownMinutes: 55,
          lossCooldownMinutes: 55,
          targetSource: `NAS100_V3_${spec.family}`,
          reason: note,
          evidence: {
            family: spec.family,
            h1CloseSec,
            dAtr10: Number(dAtr10.toFixed(2)),
          },
        };
        primeSetups.push({
          symbol: sym,
          tradeableSymbol: sym,
          canonicalSymbol: sym,
          dir: 1,
          currentPrice: entry,
          horizon: spec.horizon,
          scenario: { id: spec.horizon, horizonCode: 2 },
          entryModel: { id: modelId, name: spec.name, tf: 'H1', horizon: spec.horizon },
          stagedLevel: level,
          activeTimeSlot: ny.totalMinutes >= 570 && ny.totalMinutes < 960 ? 'ny_rth' : 'overnight',
          opportunityScore: 85,
          brain: { regime: 'BULL', dE50, dE200, dAtr10 },
        });
      };

      // =========================================================================
      // MODEL 1: nas_v3_lead_spx_pb (Cross-Index Tech Leadership H1 Pullback)
      // =========================================================================
      if (
        enabledSet.has('nas_v3_lead_spx_pb') &&
        dE20 > dE50 &&
        hClose > dE50 &&
        hClose > dE200 &&
        hLow <= hE20 &&
        hClose > hE20 &&
        hClose > hOpen
      ) {
        const spxCi = getCausalIndices('SP500', closeCutoff);
        const spxC = localCache.get('SP500');
        if (spxCi && spxCi.h1Idx >= 25 && spxC) {
          // Strict causal timestamp alignment (match exact SPX H1 bar at hBar.t, fallback max 2h)
          let sIdx = spxC.h1ByTs.get(hBar.t);
          if (sIdx == null) {
            const candidateIdx = spxCi.h1Idx;
            if (Math.abs(hBar.t - spxC.h1[candidateIdx].t) <= 7200) sIdx = candidateIdx;
          }
          if (sIdx != null && sIdx >= 24 && hIdx >= 24) {
            const nasRet24 = (hClose - c.h1[hIdx - 24].close) / c.h1[hIdx - 24].close;
            const spxRet24 = (spxC.h1[sIdx].close - spxC.h1[sIdx - 24].close) / spxC.h1[sIdx - 24].close;
            const relSpx24Bps = (nasRet24 - spxRet24) * 10000.0;
            if (relSpx24Bps > 25.0) {
              stageCandidate(
                'nas_v3_lead_spx_pb',
                0.65 * dAtr10,
                2.2,
                `NAS leads SPX 24h by +${relSpx24Bps.toFixed(1)}bps; H1 E20 reclaim above D1 E50 & E200`
              );
            }
          }
        }
      }

      // =========================================================================
      // MODEL 2: nas_v3_ibs25_rec (Institutional EOD De-Risking Morning Reclaim)
      // =========================================================================
      if (
        enabledSet.has('nas_v3_ibs25_rec') &&
        dIbs < 0.25 &&
        hClose > dE50 &&
        hClose > hOpen &&
        hClv > 0.60 &&
        eet.totalMinutes >= 540 &&
        eet.totalMinutes <= 1080
      ) {
        stageCandidate(
          'nas_v3_ibs25_rec',
          0.75 * dAtr10,
          2.2,
          `Prior D1 IBS=${dIbs.toFixed(2)} (<0.25) above D1 E50; H1 bullish reclaim CLV=${hClv.toFixed(2)}`
        );
      }

      // =========================================================================
      // MODEL 3: nas_v3_vcp_bbw20 (Volatility Contraction Squeeze Breakout)
      // =========================================================================
      if (
        enabledSet.has('nas_v3_vcp_bbw20') &&
        hIdx >= 25 &&
        dE20 > dE50 &&
        hClose > dE50 &&
        !Number.isNaN(c.bbwPct[hIdx]) &&
        c.bbwPct[hIdx] < 0.20 &&
        !Number.isNaN(c.hh24[hIdx]) &&
        !Number.isNaN(c.hh24[hIdx - 1]) &&
        hClose > c.hh24[hIdx] &&
        c.h1[hIdx - 1].close <= c.hh24[hIdx - 1]
      ) {
        const vcpRisk = Math.max(2.5 * hAtr14, 0.25 * dAtr10);
        stageCandidate(
          'nas_v3_vcp_bbw20',
          vcpRisk,
          2.2,
          `H1 BBW squeeze pct=${(c.bbwPct[hIdx] * 100).toFixed(1)}% (<20%) + 24h Donchian BO`
        );
      }

      // =========================================================================
      // MODEL 4: nas_v3_etf_14ny (Leveraged-ETF Power-Hour Rebalance Flow)
      // =========================================================================
      if (
        enabledSet.has('nas_v3_etf_14ny') &&
        ny.totalMinutes === 840 && // 14:00-15:00 NY H1 bar, executing strictly at 15:00 NY close!
        hE20 > hE50 &&
        hClose > dE50
      ) {
        const rthInfo = c.rthOpenByNyDate.get(ny.dateKey);
        // Strict causal guard: ensure 09:30 NY open bar belongs strictly to before/equal current H1 bar close!
        if (rthInfo && rthInfo.firstBarTs <= hBar.t + 3600 && rthInfo.open > 0) {
          const rthSoFar = (hClose - rthInfo.open) / rthInfo.open;
          if (rthSoFar > 0.0035) {
            stageCandidate(
              'nas_v3_etf_14ny',
              0.75 * dAtr10,
              2.2,
              `14:00 NY RTH +${(rthSoFar * 100).toFixed(2)}% (>+0.35%); TQQQ/SQQQ close rebalance + H1 E20>E50`
            );
          }
        }
      }
    }

    return { primeSetups, totalScanned };
  };
}
