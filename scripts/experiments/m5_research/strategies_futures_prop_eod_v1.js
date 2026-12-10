/**
 * strategies_futures_prop_eod_v1.js
 *
 * Intraday-Only Futures Prop Extraction Portfolio (`REAL_SAMEDAY_8_BAL`, Strictly Same-Day Flat)
 * Assets: NAS100, SP500, DJ30 (close 16:05 NY / <=23:05 EET), XAUUSD (close 16:45 NY / <=23:45 EET)
 * Every rule, weight, and prop wrapper frozen strictly on < 2025-01-01 IS data before any 2025-2026 OOS run.
 *
 * Strictly obeys AGENTS.md:
 *  - Rule 1.7 Unified Timezone Protocol: UTC timestamps; EET via lib/time.js; NY via IANA America/New_York
 *  - Rule 1.8 Golden Engine Execution: runs inside canonical experimental_engine.js
 */
import { getEetDayOfWeek, getEetOffsetSec, getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const FUTURES_PROP_EOD_V1_SPECS = Object.freeze({
  fp_nas_ext_t:  { symbol: 'NAS100', tf: 'M15', weight: 1.00, mode: 'BR15', targetRR: 1.5, nyCloseMin: 965 },
  fp_nas_ibs_t:  { symbol: 'NAS100', tf: 'M15', weight: 0.90, mode: 'TIME', targetRR: 5.0, nyCloseMin: 965 },
  fp_sp_ext_br12:{ symbol: 'SP500',  tf: 'M15', weight: 0.65, mode: 'BR12', targetRR: 1.2, nyCloseMin: 965 },
  fp_sp_m5_ibs:  { symbol: 'SP500',  tf: 'M5',  weight: 0.55, mode: 'TIME', targetRR: 5.0, nyCloseMin: 965 },
  fp_dj_m5_ext:  { symbol: 'DJ30',   tf: 'M5',  weight: 0.75, mode: 'BR15', targetRR: 1.5, nyCloseMin: 965 },
  fp_xau_ext_t:  { symbol: 'XAUUSD', tf: 'M15', weight: 0.90, mode: 'TIME', targetRR: 5.0, nyCloseMin: 1005 },
  fp_xau_m5_ibs: { symbol: 'XAUUSD', tf: 'M5',  weight: 0.55, mode: 'TIME', targetRR: 5.0, nyCloseMin: 1005 },
  fp_xau_swp_glb:{ symbol: 'XAUUSD', tf: 'M15', weight: 1.00, mode: 'BR12', targetRR: 1.2, nyCloseMin: 1005 },
});

// Pruned strictly pre-OOS after 2017-2024 8yr + 2022-2024 1m DT IS Prop Audit:
// - Dropped fp_sp_m5_ibs (exactF PF=1.01) & fp_xau_m5_ibs (exactF PF=1.01, MaxH=110h), which correlated 0.53 with NAS IBS
//   and reduced 8-year MTM ROI (+4.67x vs +3.62x) and 3-year DT MTM ROI (+11.10x/+12.54x vs +6.98x/+8.91x).
export const LOCKED_FUTURES_PROP_EOD_V1_IDS = Object.freeze([
  'fp_nas_ext_t',
  'fp_nas_ibs_t',
  'fp_sp_ext_br12',
  'fp_dj_m5_ext',
  'fp_xau_ext_t',
  'fp_xau_swp_glb',
]);

const nyFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const nyOffsetCache = new Map();
function getNyOffsetSec(epochSec) {
  const dayIdx = Math.floor(epochSec / 86400);
  const cached = nyOffsetCache.get(dayIdx);
  if (cached !== undefined) return cached;
  const parts = Object.fromEntries(nyFmt.formatToParts(new Date(epochSec * 1000)).map((p) => [p.type, p.value]));
  const localMs = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const off = Math.round((localMs - epochSec * 1000) / 1000);
  if (nyOffsetCache.size > 20000) nyOffsetCache.clear();
  nyOffsetCache.set(dayIdx, off);
  return off;
}

/**
 * Computes EET closeAtEetMinutes corresponding to fixed NY close (16:05 NY for US indices / 16:45 NY for XAUUSD)
 * dynamically so DST mismatch weeks (March/Nov) still close 9-14m BEFORE the broker's daily close halt!
 */
function calcCloseAtEetMin(cts, nyCloseMin) {
  const eetOff = getEetOffsetSec(cts);
  const nyOff = getNyOffsetSec(cts);
  return Math.round(nyCloseMin + (eetOff - nyOff) / 60);
}

function rnd(v, d = 2) {
  return Number(Number(v).toFixed(d));
}

function emaArray(vals, period) {
  const n = vals.length;
  const out = new Float64Array(n);
  if (!n) return out;
  const a = 2.0 / (period + 1.0);
  out[0] = vals[0];
  for (let i = 1; i < n; i++) out[i] = a * vals[i] + (1.0 - a) * out[i - 1];
  return out;
}

function wilderAtrArray(bars, period = 10) {
  const n = bars.length;
  const out = new Float64Array(n);
  if (!n) return out;
  const a = 1.0 / period;
  out[0] = Math.max(0, bars[0].high - bars[0].low);
  for (let i = 1; i < n; i++) {
    const pc = bars[i - 1].close;
    const tr = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc));
    out[i] = a * tr + (1.0 - a) * out[i - 1];
  }
  return out;
}

/**
 * Aggregates intraday bars into EET trading-day D1 bars (Mon-Fri only via lib/time.js).
 */
export function buildEetDailyBars(subBars) {
  const days = [];
  let cur = null;
  for (const b of subBars) {
    const dow = getEetDayOfWeek(b.t);
    if (dow === 0 || dow === 6) continue;
    const dk = getTradingDayKey(b.t);
    if (!cur || cur.dayKey !== dk) {
      if (cur) days.push(cur);
      cur = { dayKey: dk, t: b.t, open: b.open, high: b.high, low: b.low, close: b.close };
    } else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
    }
  }
  if (cur) days.push(cur);
  return days;
}

function makeIntradaySetup({ symbol, dir, modelId, tf, closePrice, dist, targetRR, spread, digits, closeAtEetMinutes }) {
  if (!(dist > 0) || spread / dist > 0.25) return null;
  const entry = rnd(dir === 1 ? (closePrice + spread) : closePrice, digits);
  const sl = rnd(entry - dir * dist, digits);
  const tp = rnd(entry + dir * dist * targetRR, digits);
  return {
    symbol,
    tradeableSymbol: symbol,
    permitted: true,
    dir,
    dirLabel: dir === 1 ? 'BUY' : 'SELL',
    currentPrice: rnd(closePrice, digits),
    opportunityScore: 85,
    scenario: { id: modelId, label: modelId, horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId },
    stagedLevel: {
      entry,
      sl,
      tp,
      targetRR,
      tf,
      modelId,
      horizon: modelId,
      orderType: 'market',
      pendingExpiryMinutes: 15,
      closeAtEetMinutes,
      cooldownMinutes: 120,
      lossCooldownMinutes: 120,
      pureBracket: true,
      usePartialExits: false,
      respectCustomTargets: false,
      skipPropTargetResolver: true,
      skipLegacyPreEntry: true,
      skipRevalidation: true,
      skipMicroBarWickCheck: false,
      skipMitigatedFriction: true,
      expiresAt: null,
      evidence: { usePartialExits: false },
    },
  };
}

/**
 * Strictly causal precomputation of all 8 intraday setups keyed by closed bar cutoff timestamp.
 */
export function precomputeFuturesPropEodV1Signals(masterFrames, paperSpecs, minEvalSec = 0) {
  const signalMap = new Map();
  const pushSig = (cts, setup) => {
    if (!setup || cts < minEvalSec) return;
    let arr = signalMap.get(cts);
    if (!arr) {
      arr = [];
      signalMap.set(cts, arr);
    }
    arr.push(setup);
  };

  for (const sym of ['NAS100', 'SP500', 'DJ30', 'XAUUSD']) {
    const mf = masterFrames[sym];
    const spec = paperSpecs[sym];
    if (!mf?.M15?.length || !spec) continue;
    const { spread, digits } = spec;
    const nyCloseMin = sym === 'XAUUSD' ? 1005 : 965; // 16:45 NY Gold / 16:05 NY US Indices

    const d1 = buildEetDailyBars(mf.D1?.length ? mf.D1 : mf.M15);
    const d1Closes = d1.map((b) => b.close);
    const d1E20 = emaArray(d1Closes, 20);
    const d1E50 = emaArray(d1Closes, 50);
    const d1Atr10 = wilderAtrArray(d1, 10);
    const d1Ibs = d1.map((b) => (b.close - b.low) / Math.max(b.high - b.low, 1e-8));

    // Precompute M15 signals (NAS_EXT, NAS_IBS, SP_EXT, XAU_EXT, XAU_SWP_GLB)
    const m15 = mf.M15;
    let dIdx = -1;
    let curDk15 = null;
    let dayOpen15 = NaN;
    let glbHigh = -Infinity;
    let glbLow = Infinity;
    const fired15 = new Set();

    for (let j = 1; j < m15.length; j++) {
      const b = m15[j];
      const dow = getEetDayOfWeek(b.t);
      if (dow < 1 || dow > 5) continue;
      const dk = getTradingDayKey(b.t);
      if (dk !== curDk15) {
        curDk15 = dk;
        dayOpen15 = b.open;
        glbHigh = -Infinity;
        glbLow = Infinity;
      }
      const hm = getEetTime(b.t).totalMinutes;
      if (hm >= 120 && hm <= 975) {
        if (b.high > glbHigh) glbHigh = b.high;
        if (b.low < glbLow) glbLow = b.low;
      }

      while (dIdx + 1 < d1.length && d1[dIdx + 1].dayKey < dk) dIdx++;
      if (dIdx < 60) continue;
      const da = d1Atr10[dIdx];
      if (!(da > 0) || !Number.isFinite(dayOpen15)) continue;

      const cts = b.t + 900;
      const closeAtEetMinutes = calcCloseAtEetMin(cts, nyCloseMin);
      const { close: c, open: o, high: h, low: l } = b;
      const rng = Math.max(h - l, 1e-8);
      const bp = Math.abs(c - o) / rng;
      const dUp = d1[dIdx].close > d1E20[dIdx] && d1E20[dIdx] > d1E50[dIdx];
      const dDn = d1[dIdx].close < d1E20[dIdx] && d1E20[dIdx] < d1E50[dIdx];
      const dC = d1[dIdx].close;
      const ext = (c - dayOpen15) / da;

      if (bp >= 0.45 && !fired15.has(`ext:${dk}`)) {
        if (sym === 'NAS100' && hm >= 960 && hm <= 1170) {
          if (ext > 0.85 && c > o) {
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: 1, modelId: 'fp_nas_ext_t', tf: 'M15', closePrice: c, dist: 0.35 * da, targetRR: 1.5, spread, digits, closeAtEetMinutes }));
            fired15.add(`ext:${dk}`);
          } else if (ext < -0.85 && c < o) {
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: -1, modelId: 'fp_nas_ext_t', tf: 'M15', closePrice: c, dist: 0.35 * da, targetRR: 1.5, spread, digits, closeAtEetMinutes }));
            fired15.add(`ext:${dk}`);
          }
        } else if (sym === 'SP500' && hm >= 600 && hm <= 1170) {
          if (ext > 0.75 && c > o) {
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: 1, modelId: 'fp_sp_ext_br12', tf: 'M15', closePrice: c, dist: 0.32 * da, targetRR: 1.2, spread, digits, closeAtEetMinutes }));
            fired15.add(`ext:${dk}`);
          } else if (ext < -0.75 && c < o) {
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: -1, modelId: 'fp_sp_ext_br12', tf: 'M15', closePrice: c, dist: 0.32 * da, targetRR: 1.2, spread, digits, closeAtEetMinutes }));
            fired15.add(`ext:${dk}`);
          }
        } else if (sym === 'XAUUSD' && hm >= 960 && hm <= 1170) {
          if (ext > 1.00 && c > o) {
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: 1, modelId: 'fp_xau_ext_t', tf: 'M15', closePrice: c, dist: 0.28 * da, targetRR: 5.0, spread, digits, closeAtEetMinutes }));
            fired15.add(`ext:${dk}`);
          } else if (ext < -1.00 && c < o) {
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: -1, modelId: 'fp_xau_ext_t', tf: 'M15', closePrice: c, dist: 0.28 * da, targetRR: 5.0, spread, digits, closeAtEetMinutes }));
            fired15.add(`ext:${dk}`);
          }
        }
      }

      if (sym === 'NAS100' && hm >= 540 && hm <= 660 && !fired15.has(`ibs:${dk}`)) {
        if (dC > d1E50[dIdx] && d1Ibs[dIdx] < 0.25 && c > o && (c - l) / rng >= 0.55) {
          pushSig(cts, makeIntradaySetup({ symbol: sym, dir: 1, modelId: 'fp_nas_ibs_t', tf: 'M15', closePrice: c, dist: 0.45 * da, targetRR: 5.0, spread, digits, closeAtEetMinutes }));
          fired15.add(`ibs:${dk}`);
        }
      }

      if (sym === 'XAUUSD' && hm >= 990 && hm <= 1140 && !fired15.has(`swp:${dk}`) && bp >= 0.45 && Number.isFinite(glbHigh) && Number.isFinite(glbLow)) {
        if (glbHigh - glbLow >= 0.15 * da) {
          if (h > glbHigh + 0.03 * da && c < glbHigh && c < o && dDn) {
            const dist = Math.max(0.22 * da, Math.min(0.50 * da, h - c + 0.05 * da));
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: -1, modelId: 'fp_xau_swp_glb', tf: 'M15', closePrice: c, dist, targetRR: 1.2, spread, digits, closeAtEetMinutes }));
            fired15.add(`swp:${dk}`);
          } else if (l < glbLow - 0.03 * da && c > glbLow && c > o && dUp) {
            const dist = Math.max(0.22 * da, Math.min(0.50 * da, c - l + 0.05 * da));
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: 1, modelId: 'fp_xau_swp_glb', tf: 'M15', closePrice: c, dist, targetRR: 1.2, spread, digits, closeAtEetMinutes }));
            fired15.add(`swp:${dk}`);
          }
        }
      }
    }

    // Precompute M5 signals (SP500 M5 IBS, XAUUSD M5 IBS, DJ30 M5 Initiative Pullback)
    const m5 = mf.M5;
    if ((sym === 'SP500' || sym === 'XAUUSD' || sym === 'DJ30') && m5?.length) {
      let dIdx5 = -1;
      let curDk5 = null;
      let dayOpen5 = NaN;
      const fired5 = new Set();

      for (let j = 1; j < m5.length; j++) {
        const b = m5[j];
        const p1 = m5[j - 1];
        const dow = getEetDayOfWeek(b.t);
        if (dow < 1 || dow > 5) continue;
        const dk = getTradingDayKey(b.t);
        if (dk !== curDk5) {
          curDk5 = dk;
          dayOpen5 = b.open;
        }
        while (dIdx5 + 1 < d1.length && d1[dIdx5 + 1].dayKey < dk) dIdx5++;
        if (dIdx5 < 60) continue;
        const da = d1Atr10[dIdx5];
        if (!(da > 0) || !Number.isFinite(dayOpen5)) continue;

        const cts = b.t + 300;
        const closeAtEetMinutes = calcCloseAtEetMin(cts, nyCloseMin);
        const hm = getEetTime(b.t).totalMinutes;
        const { close: c, open: o, high: h, low: l } = b;
        const rng = Math.max(h - l, 1e-8);
        const bp = Math.abs(c - o) / rng;

        if ((sym === 'SP500' || sym === 'XAUUSD') && hm >= 540 && hm <= 660 && !fired5.has(`m5ibs:${dk}`)) {
          if (d1[dIdx5].close > d1E50[dIdx5] && d1Ibs[dIdx5] < 0.25 && c > o && (c - l) / rng >= 0.60) {
            const mId = sym === 'SP500' ? 'fp_sp_m5_ibs' : 'fp_xau_m5_ibs';
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: 1, modelId: mId, tf: 'M5', closePrice: c, dist: 0.40 * da, targetRR: 5.0, spread, digits, closeAtEetMinutes }));
            fired5.add(`m5ibs:${dk}`);
          }
        }
        if (sym === 'DJ30' && hm >= 960 && hm <= 1230 && !fired5.has(`m5ext:${dk}`) && bp >= 0.45) {
          const ext = (c - dayOpen5) / da;
          if (ext > 0.75 && p1.close < p1.open && c > p1.high && c > o) {
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: 1, modelId: 'fp_dj_m5_ext', tf: 'M5', closePrice: c, dist: 0.28 * da, targetRR: 1.5, spread, digits, closeAtEetMinutes }));
            fired5.add(`m5ext:${dk}`);
          } else if (ext < -0.75 && p1.close > p1.open && c < p1.low && c < o) {
            pushSig(cts, makeIntradaySetup({ symbol: sym, dir: -1, modelId: 'fp_dj_m5_ext', tf: 'M5', closePrice: c, dist: 0.28 * da, targetRR: 1.5, spread, digits, closeAtEetMinutes }));
            fired5.add(`m5ext:${dk}`);
          }
        }
      }
    }
  }
  return signalMap;
}

export function buildFuturesPropEodV1Scanner(signalMap, enabledIds = LOCKED_FUTURES_PROP_EOD_V1_IDS) {
  const allowed = new Set(enabledIds);
  return ({ now }) => {
    const cc = Math.floor(now / 1000);
    const setups = (signalMap.get(cc) || []).filter((s) => allowed.has(s.entryModel?.id));
    return { ok: true, primeSetups: setups, totalScanned: 4, rankedPairs: [] };
  };
}
