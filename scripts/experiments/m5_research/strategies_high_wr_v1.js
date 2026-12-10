/**
 * strategies_high_wr_v1.js
 *
 * Orthogonal High-Winrate (72-90% WR) Negative-RR & Partial-BE Prop-Firm Suite (V1)
 * Discovered & verified strictly on 2012-2024 In-Sample (< 2025-01-01).
 * Zero 2025-2026 OOS leakage.
 *
 * Strictly obeys AGENTS.md:
 *  - Rule 1.7 Unified Timezone Protocol: UTC epoch instants; EET via lib/time.js; NY via IANA America/New_York
 *  - Rule 1.8 Golden Engine Execution: pure natural & custom-partial brackets compatible with experimental_engine.js
 */

import { getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const HIGH_WR_V1_MODEL_SPECS = {
  hw_spx_h1_rsi2_p65: {
    id: 'hw_spx_h1_rsi2_p65',
    symbol: 'SP500',
    digits: 2,
    name: 'HW V1 SPX500 H1 RSI2 Panic Bounce (Pure +0.65R)',
    horizon: 'hw_spx_rsi2_p',
    timeframe: 'H1',
    family: 'EquityIntradayPanicSnapback',
    mode: 'PURE',
    slMult: 2.0,
    targetRR: 0.65,
    riskWeight: 1.0,
  },
  hw_spx_h1_rsi2_h75: {
    id: 'hw_spx_h1_rsi2_h75',
    symbol: 'SP500',
    digits: 2,
    name: 'HW V1 SPX500 H1 RSI2 Panic Bounce (Hyb 75/25)',
    horizon: 'hw_spx_rsi2_h',
    timeframe: 'H1',
    family: 'EquityIntradayPanicSnapback',
    mode: 'HYB',
    slMult: 2.0,
    tp1RR: 0.50,
    frac1: 0.75,
    tp2RR: 1.80,
    frac2: 0.25,
    targetRR: 1.80,
    riskWeight: 1.0,
  },
  hw_spx_etf_14ny_h75: {
    id: 'hw_spx_etf_14ny_h75',
    symbol: 'SP500',
    digits: 2,
    name: 'HW V1 SPX500 14:00 NY ETF Cash Harvest (Hyb 75/25)',
    horizon: 'hw_spx_14ny',
    timeframe: 'H1',
    family: 'LeveragedEtfCashHarvest',
    mode: 'HYB',
    slMult: 2.0,
    tp1RR: 0.50,
    frac1: 0.75,
    tp2RR: 1.80,
    frac2: 0.25,
    targetRR: 1.80,
    riskWeight: 1.0,
  },
  hw_spx_etf_15ny_p65: {
    id: 'hw_spx_etf_15ny_p65',
    symbol: 'SP500',
    digits: 2,
    name: 'HW V1 SPX500 15:00 NY Power-Hour Drift (Pure +0.65R)',
    horizon: 'hw_spx_15ny',
    timeframe: 'H1',
    family: 'LeveragedEtfCashHarvest',
    mode: 'PURE',
    slMult: 1.0,
    targetRR: 0.65,
    riskWeight: 1.0,
  },
  hw_dj30_etf_15ny_h80: {
    id: 'hw_dj30_etf_15ny_h80',
    symbol: 'DJ30',
    digits: 1,
    name: 'HW V1 DJ30 15:00 NY Power-Hour Drift (Hyb 80/20)',
    horizon: 'hw_dj30_15ny_h',
    timeframe: 'H1',
    family: 'LeveragedEtfCashHarvest',
    mode: 'HYB',
    slMult: 1.5,
    tp1RR: 0.45,
    frac1: 0.80,
    tp2RR: 2.00,
    frac2: 0.20,
    targetRR: 2.00,
    riskWeight: 1.0,
  },
  hw_dj30_etf_15ny_p55: {
    id: 'hw_dj30_etf_15ny_p55',
    symbol: 'DJ30',
    digits: 1,
    name: 'HW V1 DJ30 15:00 NY Power-Hour Drift (Pure +0.55R)',
    horizon: 'hw_dj30_15ny_p',
    timeframe: 'H1',
    family: 'LeveragedEtfCashHarvest',
    mode: 'PURE',
    slMult: 1.5,
    targetRR: 0.55,
    riskWeight: 1.0,
  },
  hw_nas_d1rsi2_h75: {
    id: 'hw_nas_d1rsi2_h75',
    symbol: 'NAS100',
    digits: 2,
    name: 'HW V1 NAS100 D1 RSI2<15 Secular Reclaim (Hyb 75/25)',
    horizon: 'hw_nas_d1rsi',
    timeframe: 'H1',
    family: 'MacroPullbackLondonReclaim',
    mode: 'HYB',
    slMult: 2.0,
    tp1RR: 0.50,
    frac1: 0.75,
    tp2RR: 1.80,
    frac2: 0.25,
    targetRR: 1.80,
    riskWeight: 1.0,
  },
  hw_btc_etf_15ny_h80: {
    id: 'hw_btc_etf_15ny_h80',
    symbol: 'BTCUSD',
    digits: 2,
    name: 'HW V1 BTCUSD 15:00 NY Cash Drift (Hyb 80/20)',
    horizon: 'hw_btc_15ny',
    timeframe: 'H1',
    family: 'CryptoUsCashFlow',
    mode: 'HYB',
    slMult: 1.5,
    tp1RR: 0.45,
    frac1: 0.80,
    tp2RR: 2.00,
    frac2: 0.20,
    targetRR: 2.00,
    riskWeight: 1.0,
  },
  hw_ger_d1rsi2_h75: {
    id: 'hw_ger_d1rsi2_h75',
    symbol: 'GER40',
    digits: 1,
    name: 'HW V1 GER40 D1 RSI2<15 European Reclaim (Hyb 75/25)',
    horizon: 'hw_ger_d1rsi',
    timeframe: 'H1',
    family: 'EuropeanPullbackReclaim',
    mode: 'HYB',
    slMult: 2.0,
    tp1RR: 0.50,
    frac1: 0.75,
    tp2RR: 1.80,
    frac2: 0.25,
    targetRR: 1.80,
    riskWeight: 1.0,
  },
};

export const ALL_IS_CANDIDATE_IDS = Object.freeze(Object.keys(HIGH_WR_V1_MODEL_SPECS));

// Pruned & locked AFTER strictly 2022-2024 DT IS validation; updated pre-OOS.
export const LOCKED_HIGH_WR_V1_IDS = Object.freeze([
  'hw_spx_h1_rsi2_p65',
  'hw_spx_etf_14ny_h75',
  'hw_spx_etf_15ny_p65',
  'hw_dj30_etf_15ny_h80',
  'hw_nas_d1rsi2_h75',
  'hw_btc_etf_15ny_h80',
]);

// DST-safe IANA America/New_York formatter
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

function getEetDowFromDayKey(dayKey) {
  return new Date(dayKey * 86400000).getUTCDay(); // 0=Sun..6=Sat
}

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

export function rsiArray(vals, period = 2) {
  const n = vals.length;
  const out = new Float64Array(n);
  if (!n) return out;
  out[0] = 100.0;
  if (n === 1) return out;
  const alpha = 1.0 / period;
  const d1 = vals[1] - vals[0];
  let ag = Math.max(0, d1);
  let al = Math.max(0, -d1);
  out[1] = al === 0 ? 100.0 : 100.0 - 100.0 / (1.0 + ag / al);
  for (let i = 2; i < n; i++) {
    const d = vals[i] - vals[i - 1];
    ag = alpha * Math.max(0, d) + (1 - alpha) * ag;
    al = alpha * Math.max(0, -d) + (1 - alpha) * al;
    out[i] = al === 0 ? 100.0 : 100.0 - 100.0 / (1.0 + ag / al);
  }
  return out;
}

/**
 * Precompute Rule-1.7 EET D1 and H1 causal arrays from masterFrames[sym].M15 & .H1
 */
export function precomputeHighWrV1Cache(masterFrames) {
  const cache = new Map();

  for (const sym of Object.keys(masterFrames)) {
    const m = masterFrames[sym];
    if (!m?.M15?.length || !m?.H1?.length) continue;
    const isCrypto = sym === 'BTCUSD';

    // 1. Strictly Rule-1.7 Europe/Athens D1 bars aggregated from M15
    const dMap = new Map();
    for (const b of m.M15) {
      const dayKey = getTradingDayKey(b.t);
      const dow = getEetDowFromDayKey(dayKey);
      if (!isCrypto && (dow === 0 || dow === 6)) continue;
      let cur = dMap.get(dayKey);
      if (!cur) {
        cur = { dayKey, t: b.t, endTs: b.t + 900, open: b.open, high: b.high, low: b.low, close: b.close };
        dMap.set(dayKey, cur);
      } else {
        if (b.high > cur.high) cur.high = b.high;
        if (b.low < cur.low) cur.low = b.low;
        cur.close = b.close;
        cur.endTs = b.t + 900;
      }
    }
    const eetDays = Array.from(dMap.values()).sort((a, b) => a.dayKey - b.dayKey);
    const dCloses = eetDays.map((b) => b.close);
    const dAtr10 = atrArray(eetDays, 10);
    const dE50 = emaArray(dCloses, 50);
    const dE200 = emaArray(dCloses, 200);
    const dRsi2 = rsiArray(dCloses, 2);

    // 2. Causal H1 bars matching weekday filtering
    const h1 = [];
    for (const b of m.H1) {
      const dayKey = getTradingDayKey(b.t);
      const dow = getEetDowFromDayKey(dayKey);
      if (!isCrypto && (dow === 0 || dow === 6)) continue;
      h1.push(b);
    }
    const hCloses = h1.map((b) => b.close);
    const hE20 = emaArray(hCloses, 20);
    const hE50 = emaArray(hCloses, 50);
    const hRsi2 = rsiArray(hCloses, 2);

    // 3. Causal NY RTH Open (09:30 NY first M15 bar per NY dateKey)
    const rthOpenByNyDate = new Map();
    for (const b of m.M15) {
      const dayKey = getTradingDayKey(b.t);
      const dow = getEetDowFromDayKey(dayKey);
      if (!isCrypto && (dow === 0 || dow === 6)) continue;
      const ny = getNyTime(b.t);
      if (ny.totalMinutes >= 570 && ny.totalMinutes < 960 && !rthOpenByNyDate.has(ny.dateKey)) {
        rthOpenByNyDate.set(ny.dateKey, { open: b.open, firstBarTs: b.t });
      }
    }

    cache.set(sym, {
      eetDays,
      dAtr10,
      dE50,
      dE200,
      dRsi2,
      h1,
      hE20,
      hE50,
      hRsi2,
      rthOpenByNyDate,
    });
  }
  return cache;
}

function findLastClosedH1(h1, closeCutoff) {
  let lo = 0, hi = h1.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (h1[mid].t + 3600 <= closeCutoff) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function findPrevClosedEetD1(eetDays, curDayKey) {
  let lo = 0, hi = eetDays.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (eetDays[mid].dayKey < curDayKey) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Custom Replay Scanner wired into experimental_replayDriver.js (`experimentalScanUniverse`).
 */
export function buildHighWrV1ExperimentalScanner({
  enabledModelIds = LOCKED_HIGH_WR_V1_IDS,
  cache = null,
  riskWeights = null,
} = {}) {
  const enabledSet = new Set(enabledModelIds);
  const lastScannedH1Ts = new Map();

  return async function highWrV1ScanUniverse({
    now,
    activeSymbols,
    masterFrames,
  }) {
    const closeCutoff = Math.floor(now / 1000);
    const localCache = cache || precomputeHighWrV1Cache(masterFrames);
    const primeSetups = [];
    let totalScanned = 0;

    for (const sym of activeSymbols) {
      totalScanned++;
      const c = localCache.get(sym);
      if (!c) continue;

      const hIdx = findLastClosedH1(c.h1, closeCutoff);
      if (hIdx < 120) continue;
      const hBar = c.h1[hIdx];

      // Evaluate each closed H1 bar strictly once within 5m of bar close
      const prevScanT = lastScannedH1Ts.get(sym);
      if (prevScanT === hBar.t) continue;
      lastScannedH1Ts.set(sym, hBar.t);

      const h1CloseSec = hBar.t + 3600;
      if (closeCutoff - h1CloseSec > 300) continue;

      const curDayKey = getTradingDayKey(hBar.t);
      const dIdx = findPrevClosedEetD1(c.eetDays, curDayKey);
      if (dIdx < 200) continue;

      const dAtr10 = c.dAtr10[dIdx];
      const dE50 = c.dE50[dIdx];
      const dE200 = c.dE200[dIdx];
      const dRsi2 = c.dRsi2[dIdx];
      if (!(dAtr10 > 0 && dE50 > 0 && dE200 > 0)) continue;

      const hE20 = c.hE20[hIdx];
      const hE50 = c.hE50[hIdx];
      const hRsi2 = c.hRsi2[hIdx];
      const hClose = hBar.close;
      const hOpen = hBar.open;

      const eet = getEetTime(hBar.t);
      const ny = getNyTime(hBar.t);

      const stageCandidate = (modelId, note) => {
        const spec = HIGH_WR_V1_MODEL_SPECS[modelId];
        if (!spec || spec.symbol !== sym || !enabledSet.has(modelId)) return;
        const riskDist = spec.slMult * dAtr10;
        if (!(riskDist > 0)) return;
        const digits = spec.digits ?? 2;
        const roundPx = (px) => Number(px.toFixed(digits));
        const entry = roundPx(hClose);
        const sl = roundPx(entry - riskDist);
        const alloc = Number(riskWeights?.[modelId] ?? spec.riskWeight ?? 1.0);

        let tp, targets, pureBracket, usePartialExits, respectCustomTargets;
        if (spec.mode === 'HYB') {
          const tp1Px = roundPx(entry + spec.tp1RR * riskDist);
          const tp2Px = roundPx(entry + spec.tp2RR * riskDist);
          tp = tp2Px;
          targets = [
            { id: 'tp1', label: `TP1_${spec.tp1RR}R`, price: tp1Px, rr: spec.tp1RR, fraction: spec.frac1 },
            { id: 'tp2', label: `TP2_${spec.tp2RR}R`, price: tp2Px, rr: spec.tp2RR, fraction: spec.frac2 },
          ];
          pureBracket = false;
          usePartialExits = true;
          respectCustomTargets = true;
        } else {
          tp = roundPx(entry + spec.targetRR * riskDist);
          targets = [{ id: 'tp1', label: `TP_${spec.targetRR}R`, price: tp, rr: spec.targetRR, fraction: 1.0 }];
          pureBracket = true;
          usePartialExits = false;
          respectCustomTargets = false;
        }

        const level = {
          modelId,
          modelName: spec.name,
          tf: 'H1',
          dir: 1,
          horizon: spec.horizon,
          entry,
          sl,
          tp,
          targets,
          targetRR: spec.targetRR,
          rr: spec.targetRR,
          orderType: 'market',
          allocationRpt: alloc,
          pureBracket,
          skipPropTargetResolver: true,
          skipRevalidation: true,
          skipLegacyPreEntry: true,
          usePartialExits,
          respectCustomTargets,
          cooldownMinutes: 55,
          lossCooldownMinutes: 55,
          targetSource: `HIGH_WR_V1_${spec.family}`,
          reason: note,
          evidence: {
            portfolioModel: true,
            respectCustomTargets,
            usePartialExits,
            pureBracket,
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
          brain: { regime: 'HIGH_WR', dE50, dE200, dAtr10 },
        });
      };

      const rthInfo = c.rthOpenByNyDate.get(ny.dateKey);
      const rthSoFar = (rthInfo && rthInfo.firstBarTs <= hBar.t + 3600 && rthInfo.open > 0)
        ? (hClose - rthInfo.open) / rthInfo.open
        : null;

      // SP500 MODELS
      if (sym === 'SP500') {
        if (hClose > dE50 && hRsi2 < 10 && hClose > hOpen) {
          stageCandidate('hw_spx_h1_rsi2_p65', `SPX H1 RSI2=${hRsi2.toFixed(1)}<10 >D1E50 SL=2D TP=+0.65R`);
          stageCandidate('hw_spx_h1_rsi2_h75', `SPX H1 RSI2=${hRsi2.toFixed(1)}<10 >D1E50 SL=2D HYB75`);
        }
        if (ny.totalMinutes === 780 && rthSoFar !== null && rthSoFar > 0.0025 && hE20 > hE50 && hClose > dE50) {
          stageCandidate('hw_spx_etf_14ny_h75', `SPX 14NY RTH+${(rthSoFar * 100).toFixed(2)}% >D1E50 HYB75`);
        }
        if (ny.totalMinutes === 840 && rthSoFar !== null && rthSoFar > 0.0025 && hE20 > hE50 && hClose > dE50) {
          stageCandidate('hw_spx_etf_15ny_p65', `SPX 15NY RTH+${(rthSoFar * 100).toFixed(2)}% >D1E50 Pure +0.65R`);
        }
      }

      // DJ30 MODELS
      if (sym === 'DJ30') {
        if (ny.totalMinutes === 840 && rthSoFar !== null && rthSoFar > 0.0035 && hE20 > hE50 && hClose > dE50) {
          stageCandidate('hw_dj30_etf_15ny_h80', `DJ30 15NY RTH+${(rthSoFar * 100).toFixed(2)}% >+0.35% HYB80`);
          stageCandidate('hw_dj30_etf_15ny_p55', `DJ30 15NY RTH+${(rthSoFar * 100).toFixed(2)}% >+0.35% Pure +0.55R`);
        }
      }

      // NAS100 MODEL
      if (sym === 'NAS100') {
        if (hClose > dE200 && dRsi2 < 15 && hClose > hOpen && eet.totalMinutes >= 540 && eet.totalMinutes <= 1020) {
          stageCandidate('hw_nas_d1rsi2_h75', `NAS D1RSI2=${dRsi2.toFixed(1)}<15 >D1E200 London Reclaim HYB75`);
        }
      }

      // BTCUSD MODEL
      if (sym === 'BTCUSD') {
        if (ny.totalMinutes === 840 && rthSoFar !== null && rthSoFar > 0.0025 && hE20 > hE50 && hClose > dE50) {
          stageCandidate('hw_btc_etf_15ny_h80', `BTC 15NY RTH+${(rthSoFar * 100).toFixed(2)}% >+0.25% HYB80`);
        }
      }

      // GER40 MODEL
      if (sym === 'GER40') {
        if (hClose > dE200 && dRsi2 < 15 && hClose > hOpen && eet.totalMinutes >= 540 && eet.totalMinutes <= 1020) {
          stageCandidate('hw_ger_d1rsi2_h75', `GER D1RSI2=${dRsi2.toFixed(1)}<15 >D1E200 EU Reclaim HYB75`);
        }
      }
    }

    return { primeSetups, totalScanned };
  };
}
