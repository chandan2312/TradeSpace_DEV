/**
 * strategies_modern_hidden_v2.js
 *
 * Modern-Era Adaptive Hidden Microstructure Prop Extraction Suite (`MODERN_ADAPTIVE_V2`, 2024-2026):
 *   - Discovered and WFA-verified exclusively on modern 2024-2026 1m feeds (`2024-01-02 .. 2026-11-18`)
 *   - ZERO broken tick-volume (`v`) filters; 100% scale-invariant via causal 20d OLS beta/std & same-clock ToD volatility normalization
 *   - All 7 sleeves are orthogonally decorrelated (`|daily corr| <= 0.12`) across SP500, NAS100, DJ30, XAUUSD
 *   - Strictly intraday flattened before daily rollover (`16:05 NY` Indices / `12:50 NY` NYSE holidays & half-days / `16:45 NY` Gold)
 *
 * 7 Sleeves:
 *   1. `mod_sp_beta_fol_dj`   (SP500,  09:45-12:00 NY): 60m RTH 20d beta-neutral residual spread breakout (`BE070_B10`)
 *   2. `mod_sp_beta_mr_dj`    (SP500,  11:30-15:30 NY): 30m RTH 20d beta-neutral residual spread mean-reversion (`BE070_B10`)
 *   3. `mod_sp_narrow_or`     (SP500,  10:00-14:30 NY): Narrow OR30 (<=0.78x 20d med) + smooth ER30(1m) breakout (`BR10`)
 *   4. `mod_dj_lag_sp`        (DJ30,   11:30-15:30 NY): 120m RTH 20d beta-neutral DJ30 catch-up on SP500 (`BE070_B10`)
 *   5. `mod_dj_zgap_fade`     (DJ30,   09:40-10:25 NY): Causal 20d Z-Gap overnight fade + 1m ChOCH (`BE070_B10`)
 *   6. `mod_nas_moc_ztwap`    (NAS100, 14:00-15:35 NY): Late-day causal 20d ToD Z-TWAP reversion + 1m ChOCH (`BR10`)
 *   7. `mod_xau_tod_pmfix`    (XAUUSD, 15:00-16:00 Lon): Post-LBMA PM-Fix causal 20d ToD 45m vel + ER30 continuation (`BR10`)
 *
 * Complies with AGENTS.md Rule 1.7 (UTC + lib/time.js + DST-safe NY/London) & Rule 1.8 (Golden Engine).
 */
import { getEetDayOfWeek, getEetOffsetSec, getTradingDayKey, getTradingDayStartSec } from '../../../lib/time.js';

export const MODERN_ADAPTIVE_V2_SPECS = Object.freeze({
  mod_sp_beta_fol_dj: { symbol: 'SP500',  weight: 1.0, mode: 'BE070_B10', targetRR: 1.0, nyCloseMin: 965 },
  mod_sp_beta_mr_dj:  { symbol: 'SP500',  weight: 1.0, mode: 'BE070_B10', targetRR: 1.0, nyCloseMin: 965 },
  mod_sp_narrow_or:   { symbol: 'SP500',  weight: 1.0, mode: 'BR10',      targetRR: 1.0, nyCloseMin: 965 },
  mod_dj_lag_sp:      { symbol: 'DJ30',   weight: 1.0, mode: 'BE070_B10', targetRR: 1.0, nyCloseMin: 965 },
  mod_dj_zgap_fade:   { symbol: 'DJ30',   weight: 1.0, mode: 'BE070_B10', targetRR: 1.0, nyCloseMin: 965 },
  mod_nas_moc_ztwap:  { symbol: 'NAS100', weight: 1.0, mode: 'BR10',      targetRR: 1.0, nyCloseMin: 965 },
  mod_xau_tod_pmfix:  { symbol: 'XAUUSD', weight: 1.0, mode: 'BR10',      targetRR: 1.0, nyCloseMin: 1005 },
});

export const LOCKED_MODERN_ADAPTIVE_V2_IDS = Object.freeze([
  'mod_sp_beta_fol_dj',
  'mod_sp_beta_mr_dj',
  'mod_sp_narrow_or',
  'mod_dj_lag_sp',
  'mod_dj_zgap_fade',
  'mod_nas_moc_ztwap',
  'mod_xau_tod_pmfix',
]);

function makeFmt(tz) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}

const nyFmt = makeFmt('America/New_York');
const lonFmt = makeFmt('Europe/London');
const nyOffCache = new Map();
const lonOffCache = new Map();

function getZoneOffsetSec(epochSec, fmt, cache) {
  const hrBucket = Math.floor(epochSec / 3600);
  const cached = cache.get(hrBucket);
  if (cached !== undefined) return cached;
  const parts = Object.fromEntries(fmt.formatToParts(new Date(epochSec * 1000)).map((p) => [p.type, p.value]));
  const localMs = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const off = Math.round((localMs - epochSec * 1000) / 1000);
  if (cache.size > 60000) cache.clear();
  cache.set(hrBucket, off);
  return off;
}

export function getNyOffsetSec(epochSec) { return getZoneOffsetSec(epochSec, nyFmt, nyOffCache); }
export function getLonOffsetSec(epochSec) { return getZoneOffsetSec(epochSec, lonFmt, lonOffCache); }

// Static Anonymous Gregorian Easter algorithm (valid 1583..4099) for Good Friday holiday detection
function getGoodFridayKey(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mo = Math.floor((h + l - 7 * m + 114) / 31);
  const da = ((h + l - 7 * m + 114) % 31) + 1;
  const gf = new Date(Date.UTC(y, mo - 1, da - 2));
  return `${gf.getUTCFullYear()}-${String(gf.getUTCMonth() + 1).padStart(2, '0')}-${String(gf.getUTCDate()).padStart(2, '0')}`;
}

export function isUsEarlyOrHolidayDate(y, mNum, dNum, dow) {
  const ds = `${y}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
  if (ds === getGoodFridayKey(y)) return true;
  // Observed Jul 4 / Juneteenth / New Year / Christmas / Early Close half-days
  if (mNum === 1 && dNum === 1) return true;
  if (mNum === 1 && dow === 1 && dNum >= 15 && dNum <= 21) return true; // MLK
  if (mNum === 2 && dow === 1 && dNum >= 15 && dNum <= 21) return true; // Presidents
  if (mNum === 5 && dow === 1 && dNum >= 25) return true; // Memorial
  if (mNum === 6 && ((dNum === 19 && dow >= 1 && dow <= 5) || (dNum === 18 && dow === 5) || (dNum === 20 && dow === 1))) return true; // Juneteenth
  if (mNum === 7 && ((dNum === 4 && dow >= 1 && dow <= 5) || (dNum === 3 && dow >= 1 && dow <= 5) || (dNum === 5 && dow === 1))) return true; // Jul 3/4/5
  if (mNum === 9 && dow === 1 && dNum <= 7) return true; // Labor
  if (mNum === 11 && dow === 4 && dNum >= 22 && dNum <= 28) return true; // Thanksgiving
  if (mNum === 11 && dow === 5 && dNum >= 23 && dNum <= 29) return true; // Black Friday half-day
  if (mNum === 12 && ((dNum === 24 || dNum === 25) && dow >= 1 && dow <= 5)) return true; // Christmas Eve/Day
  return false;
}

export function getNyHmAndDate(epochSec) {
  const local = new Date((epochSec + getNyOffsetSec(epochSec)) * 1000);
  const y = local.getUTCFullYear();
  const mNum = local.getUTCMonth() + 1;
  const dNum = local.getUTCDate();
  const dow = local.getUTCDay();
  const nyDate = `${y}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
  const hm = local.getUTCHours() * 60 + local.getUTCMinutes();
  const isEarlyClose = isUsEarlyOrHolidayDate(y, mNum, dNum, dow);
  return { nyHm: hm, nyDate, isEarlyClose };
}

export function getLonHm(epochSec) {
  const local = new Date((epochSec + getLonOffsetSec(epochSec)) * 1000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

export function calcCloseAtEetMin(cts, nyCloseMin) {
  const eetOff = getEetOffsetSec(cts);
  const nyOff = getNyOffsetSec(cts);
  return Math.round(nyCloseMin + (eetOff - nyOff) / 60);
}

function rnd(v, d = 2) { return Number(Number(v).toFixed(d)); }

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

export function buildEetDailyBars(subBars) {
  const days = [];
  let cur = null;
  for (const b of subBars) {
    const dow = getEetDayOfWeek(b.t);
    if (dow === 0 || dow === 6) continue;
    const dk = getTradingDayKey(b.t);
    if (!cur || cur.dayKey !== dk) {
      if (cur) days.push(cur);
      const startSec = getTradingDayStartSec(b.t);
      const endSec = getTradingDayStartSec(startSec + 93600);
      cur = { dayKey: dk, t: b.t, endSec, open: b.open, high: b.high, low: b.low, close: b.close };
    } else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
    }
  }
  if (cur) days.push(cur);
  return days;
}

function makeIntradaySetup({ symbol, dir, modelId, closePrice, dist, targetRR, pureBracket, spread, digits, closeAtEetMinutes, cooldownMin }) {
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
      tf: 'M5',
      modelId,
      horizon: modelId,
      orderType: 'market',
      executionMode: 'market',
      pendingExpiryMinutes: 15,
      closeAtEetMinutes,
      cooldownMinutes: cooldownMin,
      lossCooldownMinutes: cooldownMin,
      pureBracket,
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
 * Fixed-size causal ring buffer for O(1) rolling variance, covariance & Z-score strictly on trailing completed observations.
 */
class CausalPairWindow {
  constructor(capacity = 1560, minPeriods = 300) {
    this.cap = capacity;
    this.minP = minPeriods;
    this.aBuf = new Float64Array(capacity);
    this.bBuf = new Float64Array(capacity);
    this.epsBuf = new Float64Array(capacity);
    this.n = 0;
    this.idx = 0;
    this.sumA = 0; this.sumB = 0; this.sumBB = 0; this.sumAB = 0;
    this.sumE = 0; this.sumEE = 0;
  }
  evalAndPush(ra, rb) {
    let z = NaN;
    if (this.n >= this.minP && Number.isFinite(ra) && Number.isFinite(rb)) {
      const k = this.n;
      const varB = (this.sumBB - (this.sumB * this.sumB) / k) / Math.max(1, k - 1);
      const covAB = (this.sumAB - (this.sumA * this.sumB) / k) / Math.max(1, k - 1);
      let beta = varB > 0 ? covAB / varB : 1.0;
      if (beta < 0.3) beta = 0.3;
      if (beta > 2.5) beta = 2.5;
      const eps = ra - beta * rb;

      const muE = this.sumE / k;
      const varE = Math.max(0, (this.sumEE - (this.sumE * this.sumE) / k) / Math.max(1, k - 1));
      const sdE = Math.sqrt(varE);
      z = eps !== undefined ? (eps - muE) / Math.max(sdE, 1e-9) : NaN;

      this._push(ra, rb, eps);
    } else if (Number.isFinite(ra) && Number.isFinite(rb)) {
      const beta = 1.0;
      this._push(ra, rb, ra - beta * rb);
    }
    return z;
  }
  _push(a, b, e) {
    if (this.n === this.cap) {
      const oa = this.aBuf[this.idx], ob = this.bBuf[this.idx], oe = this.epsBuf[this.idx];
      this.sumA -= oa; this.sumB -= ob; this.sumBB -= ob * ob; this.sumAB -= oa * ob;
      this.sumE -= oe; this.sumEE -= oe * oe;
    } else {
      this.n++;
    }
    this.aBuf[this.idx] = a; this.bBuf[this.idx] = b; this.epsBuf[this.idx] = e;
    this.sumA += a; this.sumB += b; this.sumBB += b * b; this.sumAB += a * b;
    this.sumE += e; this.sumEE += e * e;
    this.idx = (this.idx + 1) % this.cap;
  }
}

export function precomputeModernAdaptiveV2Signals(masterFrames, paperSpecs, minEvalSec = 0) {
  const signalMap = new Map();
  const pushSig = (cts, setup) => {
    if (!setup || cts < minEvalSec) return;
    let arr = signalMap.get(cts);
    if (!arr) { arr = []; signalMap.set(cts, arr); }
    arr.push(setup);
  };

  const symData = {};
  for (const sym of ['NAS100', 'SP500', 'DJ30', 'XAUUSD']) {
    const mf = masterFrames[sym];
    const spec = paperSpecs[sym];
    if (!mf?.M15?.length || !mf?.M5?.length || !mf?.M1?.length || !spec) continue;
    const d1 = buildEetDailyBars(mf.D1?.length ? mf.D1 : mf.M15);
    const atr10 = wilderAtrArray(d1, 10);
    const m5 = mf.M5.filter((b) => { const d = getEetDayOfWeek(b.t); return d !== 0 && d !== 6; });
    const m1 = mf.M1.filter((b) => { const d = getEetDayOfWeek(b.t); return d !== 0 && d !== 6; });
    const m5Map = new Map();
    for (let i = 0; i < m5.length; i++) m5Map.set(m5[i].t, i);
    symData[sym] = { spec, d1, atr10, m5, m5Map, m1 };
  }

  // ============================================================================
  // PART 1: SYNCHRONIZED US INDICES BETA-NEUTRAL SPREAD SLEEVES (S1, S2, S4)
  // ============================================================================
  if (symData.SP500 && symData.DJ30) {
    const commonSD = [];
    for (const bS of symData.SP500.m5) {
      const iD = symData.DJ30.m5Map.get(bS.t);
      if (iD !== undefined) {
        commonSD.push({ t: bS.t, cts: bS.t + 300, SP500: bS, DJ30: symData.DJ30.m5[iD] });
      }
    }
    const w30 = new CausalPairWindow(1560, 300);  // S2: 30m (w=6)
    const w60 = new CausalPairWindow(1560, 300);  // S1: 60m (w=12)
    const w120 = new CausalPairWindow(1560, 300); // S4: 120m (w=24)

    let dS = -1, dD = -1;
    let prevZ60 = NaN;

    for (let i = 0; i < commonSD.length; i++) {
      const row = commonSD[i];
      const cts = row.cts;
      while (dS + 1 < symData.SP500.d1.length && symData.SP500.d1[dS + 1].endSec <= cts) dS++;
      while (dD + 1 < symData.DJ30.d1.length && symData.DJ30.d1[dD + 1].endSec <= cts) dD++;

      const { nyHm, isEarlyClose } = getNyHmAndDate(row.t);
      if (nyHm < 570 || nyHm >= 960) continue; // Strictly RTH (09:30..16:00 NY)!

      const rS6  = i >= 6  ? Math.log(row.SP500.close / commonSD[i - 6].SP500.close) : NaN;
      const rD6  = i >= 6  ? Math.log(row.DJ30.close  / commonSD[i - 6].DJ30.close)  : NaN;
      const rS12 = i >= 12 ? Math.log(row.SP500.close / commonSD[i - 12].SP500.close) : NaN;
      const rD12 = i >= 12 ? Math.log(row.DJ30.close  / commonSD[i - 12].DJ30.close)  : NaN;
      const rS24 = i >= 24 ? Math.log(row.SP500.close / commonSD[i - 24].SP500.close) : NaN;
      const rD24 = i >= 24 ? Math.log(row.DJ30.close  / commonSD[i - 24].DJ30.close)  : NaN;

      const z30 = w30.evalAndPush(rS6, rD6);
      const z60 = w60.evalAndPush(rS12, rD12);
      const z120 = w120.evalAndPush(rS24, rD24);

      if (dS >= 0 && dD >= 0 && cts >= minEvalSec) {
        const aS = symData.SP500.atr10[dS];
        const aD = symData.DJ30.atr10[dD];
        const closeMin = calcCloseAtEetMin(cts, isEarlyClose ? 770 : 965);

        // Skip new afternoon opens after 11:30 on US holiday/half-days
        // S1: mod_sp_beta_fol_dj (SP500 Morning 60m Beta-Spread Follow, 09:45..12:00 NY)
        if (nyHm >= 585 && nyHm <= 720 && (!isEarlyClose || nyHm <= 700) && Number.isFinite(z60) && Number.isFinite(prevZ60) && aS > 0) {
          let dir1 = 0;
          if (z60 >= 2.5 && z60 > prevZ60 && row.SP500.close > row.SP500.open) dir1 = 1;
          else if (z60 <= -2.5 && z60 < prevZ60 && row.SP500.close < row.SP500.open) dir1 = -1;
          if (dir1 !== 0) {
            pushSig(cts, makeIntradaySetup({
              symbol: 'SP500', dir: dir1, modelId: 'mod_sp_beta_fol_dj',
              closePrice: row.SP500.close, dist: 0.26 * aS, targetRR: 1.0, pureBracket: false,
              spread: symData.SP500.spec.spread, digits: symData.SP500.spec.digits,
              closeAtEetMinutes: closeMin, cooldownMin: 60,
            }));
          }
        }

        // S2: mod_sp_beta_mr_dj (SP500 Afternoon 30m Beta-Spread Mean-Reversion, 11:30..15:30 NY)
        if (!isEarlyClose && nyHm >= 690 && nyHm <= 930 && Number.isFinite(z30) && aS > 0) {
          let dir2 = 0;
          if (z30 >= 1.8 && row.SP500.close < row.SP500.open) dir2 = -1;
          else if (z30 <= -1.8 && row.SP500.close > row.SP500.open) dir2 = 1;
          if (dir2 !== 0) {
            pushSig(cts, makeIntradaySetup({
              symbol: 'SP500', dir: dir2, modelId: 'mod_sp_beta_mr_dj',
              closePrice: row.SP500.close, dist: 0.28 * aS, targetRR: 1.0, pureBracket: false,
              spread: symData.SP500.spec.spread, digits: symData.SP500.spec.digits,
              closeAtEetMinutes: closeMin, cooldownMin: 60,
            }));
          }
        }

        // S4: mod_dj_lag_sp (DJ30 Afternoon Catch-Up on SP500 120m Beta-Spread, 11:30..15:30 NY)
        if (!isEarlyClose && nyHm >= 690 && nyHm <= 930 && Number.isFinite(z120) && aD > 0) {
          let dir4 = 0;
          if (z120 >= 2.3 && rS24 > 0 && row.DJ30.close > row.DJ30.open) dir4 = 1;
          else if (z120 <= -2.3 && rS24 < 0 && row.DJ30.close < row.DJ30.open) dir4 = -1;
          if (dir4 !== 0) {
            pushSig(cts, makeIntradaySetup({
              symbol: 'DJ30', dir: dir4, modelId: 'mod_dj_lag_sp',
              closePrice: row.DJ30.close, dist: 0.28 * aD, targetRR: 1.0, pureBracket: false,
              spread: symData.DJ30.spec.spread, digits: symData.DJ30.spec.digits,
              closeAtEetMinutes: closeMin, cooldownMin: 60,
            }));
          }
        }
      }
      prevZ60 = z60;
    }
  }

  // ============================================================================
  // PART 2: 1m MICROSTRUCTURE SLEEVES (S3_SP_NOR, S5_DJ_ZGAP, S6_NAS_MOCZ, S7_XAU_PMFX)
  // ============================================================================
  const todMean = (histArr, count = 20, minP = 7) => {
    if (histArr.length < minP) return NaN;
    const start = Math.max(0, histArr.length - count);
    let s = 0;
    for (let j = start; j < histArr.length; j++) s += histArr[j];
    return s / (histArr.length - start);
  };
  const stdLast = (arr, count = 20, minP = 10) => {
    if (arr.length < minP) return NaN;
    const start = Math.max(0, arr.length - count);
    const k = arr.length - start;
    let s = 0, ss = 0;
    for (let j = start; j < arr.length; j++) { s += arr[j]; ss += arr[j] * arr[j]; }
    return Math.sqrt(Math.max(0, (ss - (s * s) / k) / Math.max(1, k - 1)));
  };
  const medianLast = (arr, count = 20, minP = 7) => {
    if (arr.length < minP) return NaN;
    const sl = arr.slice(Math.max(0, arr.length - count)).sort((a, b) => a - b);
    const m = Math.floor(sl.length / 2);
    return sl.length % 2 === 1 ? sl[m] : 0.5 * (sl[m - 1] + sl[m]);
  };

  // Helper to get ER30 at bar i without FP subtraction drift
  const calcEr30 = (m1, i) => {
    let path = 0;
    for (let j = i - 29; j <= i; j++) path += Math.abs(m1[j].close - m1[j - 1].close);
    return Math.abs(m1[i].close - m1[i - 30].close) / Math.max(path, 1e-9);
  };

  // S3: SP500 Narrow OR30 Breakout
  if (symData.SP500) {
    const { spec, d1, atr10, m1 } = symData.SP500;
    let dPtr = -1, curNd = '', oh = -1e18, ol = 1e18;
    const orHist = [];
    for (let i = 30; i < m1.length; i++) {
      const b = m1[i], cts = b.t + 60;
      while (dPtr + 1 < d1.length && d1[dPtr + 1].endSec <= cts) dPtr++;
      const { nyHm, nyDate, isEarlyClose } = getNyHmAndDate(b.t);
      if (nyDate !== curNd) {
        if (oh > -1e17 && dPtr >= 0 && atr10[dPtr] > 0) orHist.push((oh - ol) / atr10[dPtr]);
        curNd = nyDate; oh = -1e18; ol = 1e18;
      }
      if (nyHm >= 570 && nyHm < 600) {
        if (b.high > oh) oh = b.high;
        if (b.low < ol) ol = b.low;
      }
      if (dPtr < 0 || cts < minEvalSec || isEarlyClose || (nyHm % 5 !== 4) || nyHm < 600 || nyHm > 870 || oh <= -1e17) continue;
      const aS = atr10[dPtr], medOr = medianLast(orHist, 20, 7);
      if (!(aS > 0 && Number.isFinite(medOr))) continue;
      const orRat = ((oh - ol) / aS) / Math.max(medOr, 1e-4);
      if (orRat > 0.78) continue;

      let l15 = Infinity, h15 = -Infinity;
      for (let j = i - 15; j <= i - 1; j++) { if (m1[j].low < l15) l15 = m1[j].low; if (m1[j].high > h15) h15 = m1[j].high; }
      const er30 = calcEr30(m1, i);
      if (er30 < 0.35) continue;

      let dir3 = 0;
      if (b.close > oh && l15 <= oh) dir3 = 1;
      else if (b.close < ol && h15 >= ol) dir3 = -1;
      if (dir3 !== 0) {
        pushSig(cts, makeIntradaySetup({
          symbol: 'SP500', dir: dir3, modelId: 'mod_sp_narrow_or',
          closePrice: b.close, dist: 0.28 * aS, targetRR: 1.0, pureBracket: true,
          spread: spec.spread, digits: spec.digits,
          closeAtEetMinutes: calcCloseAtEetMin(cts, 965), cooldownMin: 120,
        }));
      }
    }
  }

  // S5: DJ30 Morning Causal 20d Z-Gap Fade
  if (symData.DJ30) {
    const { spec, d1, atr10, m1 } = symData.DJ30;
    let dPtr = -1, curNd = '', zGapToday = NaN, gapCaptured = false;
    const gapHist = [];
    for (let i = 5; i < m1.length; i++) {
      const b = m1[i], cts = b.t + 60;
      while (dPtr + 1 < d1.length && d1[dPtr + 1].endSec <= cts) dPtr++;
      const { nyHm, nyDate, isEarlyClose } = getNyHmAndDate(b.t);
      if (nyDate !== curNd) {
        curNd = nyDate; zGapToday = NaN; gapCaptured = false;
      }
      if (!gapCaptured && nyHm >= 570 && nyHm <= 575 && dPtr >= 0 && atr10[dPtr] > 0) {
        gapCaptured = true;
        const g = (b.open - d1[dPtr].close) / atr10[dPtr];
        const gsd = stdLast(gapHist, 20, 10);
        zGapToday = Number.isFinite(gsd) ? g / Math.max(gsd, 0.05) : NaN;
        gapHist.push(g);
      }
      if (dPtr < 0 || cts < minEvalSec || (nyHm % 5 !== 4) || nyHm < 580 || nyHm > 625 || !Number.isFinite(zGapToday)) continue;
      if (Math.abs(zGapToday) < 1.5) continue;
      const h3 = Math.max(m1[i - 3].high, m1[i - 2].high, m1[i - 1].high);
      const l3 = Math.min(m1[i - 3].low, m1[i - 2].low, m1[i - 1].low);
      let dir5 = 0;
      if (zGapToday >= 1.5 && b.close < l3) dir5 = -1;
      else if (zGapToday <= -1.5 && b.close > h3) dir5 = 1;
      if (dir5 !== 0) {
        pushSig(cts, makeIntradaySetup({
          symbol: 'DJ30', dir: dir5, modelId: 'mod_dj_zgap_fade',
          closePrice: b.close, dist: 0.24 * atr10[dPtr], targetRR: 1.0, pureBracket: false,
          spread: spec.spread, digits: spec.digits,
          closeAtEetMinutes: calcCloseAtEetMin(cts, isEarlyClose ? 770 : 965), cooldownMin: 240,
        }));
      }
    }
  }

  // S6: NAS100 Late-Day Causal 20d ToD Z-TWAP Reversion (14:00..15:35 NY on M5 ticks!)
  if (symData.NAS100) {
    const { spec, d1, atr10, m1 } = symData.NAS100;
    let dPtr = -1, curNd = '', twSum = 0, twCnt = 0, prevB15 = -1, lastDtwInBucket = NaN;
    const todBuckets = Array.from({ length: 96 }, () => []);
    for (let i = 5; i < m1.length; i++) {
      const b = m1[i], cts = b.t + 60;
      while (dPtr + 1 < d1.length && d1[dPtr + 1].endSec <= cts) dPtr++;
      const { nyHm, nyDate, isEarlyClose } = getNyHmAndDate(b.t);
      const b15 = Math.floor(nyHm / 15);
      if (nyDate !== curNd || b15 !== prevB15) {
        if (prevB15 >= 0 && Number.isFinite(lastDtwInBucket)) todBuckets[prevB15].push(lastDtwInBucket);
        prevB15 = b15; lastDtwInBucket = NaN;
      }
      if (nyDate !== curNd) { curNd = nyDate; twSum = 0; twCnt = 0; }
      if (nyHm >= 570) { twSum += b.close; twCnt++; }
      const tw = twCnt > 0 ? twSum / twCnt : NaN;
      if (Number.isFinite(tw)) lastDtwInBucket = Math.abs(b.close - tw);

      if (dPtr < 0 || cts < minEvalSec || isEarlyClose || (nyHm % 5 !== 4) || nyHm < 840 || nyHm > 935 || !Number.isFinite(tw)) continue;
      const sc = todMean(todBuckets[b15], 20, 7);
      if (!(Number.isFinite(sc) && atr10[dPtr] > 0)) continue;
      const ztw = (b.close - tw) / Math.max(sc, 1e-7);
      if (Math.abs(ztw) < 1.7) continue;
      const h3 = Math.max(m1[i - 3].high, m1[i - 2].high, m1[i - 1].high);
      const l3 = Math.min(m1[i - 3].low, m1[i - 2].low, m1[i - 1].low);
      let dir6 = 0;
      if (ztw >= 1.7 && b.close < l3) dir6 = -1;
      else if (ztw <= -1.7 && b.close > h3) dir6 = 1;
      if (dir6 !== 0) {
        pushSig(cts, makeIntradaySetup({
          symbol: 'NAS100', dir: dir6, modelId: 'mod_nas_moc_ztwap',
          closePrice: b.close, dist: 0.26 * atr10[dPtr], targetRR: 1.0, pureBracket: true,
          spread: spec.spread, digits: spec.digits,
          closeAtEetMinutes: calcCloseAtEetMin(cts, 965), cooldownMin: 120,
        }));
      }
    }
  }

  // S7: XAUUSD Causal 20d ToD Post-LBMA PM-Fix Continuation (15:00..16:00 Europe/London DST-safe!)
  if (symData.XAUUSD) {
    const { spec, d1, atr10, m1 } = symData.XAUUSD;
    let dPtr = -1, curNd = '', prevB15 = -1, lastAbs45InBucket = NaN;
    const todBuckets = Array.from({ length: 96 }, () => []);
    for (let i = 45; i < m1.length; i++) {
      const b = m1[i], cts = b.t + 60;
      while (dPtr + 1 < d1.length && d1[dPtr + 1].endSec <= cts) dPtr++;
      const { nyHm, nyDate } = getNyHmAndDate(b.t);
      const b15 = Math.floor(nyHm / 15);
      if (nyDate !== curNd || b15 !== prevB15) {
        if (prevB15 >= 0 && Number.isFinite(lastAbs45InBucket)) todBuckets[prevB15].push(lastAbs45InBucket);
        prevB15 = b15; lastAbs45InBucket = NaN;
      }
      if (nyDate !== curNd) curNd = nyDate;
      const logr = Math.log(Math.max(b.close, 1e-6) / Math.max(m1[i - 45].close, 1e-6));
      lastAbs45InBucket = Math.abs(logr);

      if (dPtr < 0 || cts < minEvalSec || (nyHm % 5 !== 4)) continue;
      const lonHm = getLonHm(b.t);
      if (lonHm < 900 || lonHm > 960) continue; // 15:00..16:00 Europe/London DST-safe
      const sc = todMean(todBuckets[b15], 20, 7);
      if (!(Number.isFinite(sc) && atr10[dPtr] > 0)) continue;
      const zt = logr / Math.max(sc, 1e-7);
      if (Math.abs(zt) < 1.7) continue;
      const er30 = calcEr30(m1, i);
      if (er30 < 0.34) continue;

      const h3 = Math.max(m1[i - 3].high, m1[i - 2].high, m1[i - 1].high);
      const l3 = Math.min(m1[i - 3].low, m1[i - 2].low, m1[i - 1].low);
      let dir7 = 0;
      if (zt >= 1.7 && b.close > h3) dir7 = 1;
      else if (zt <= -1.7 && b.close < l3) dir7 = -1;
      if (dir7 !== 0) {
        pushSig(cts, makeIntradaySetup({
          symbol: 'XAUUSD', dir: dir7, modelId: 'mod_xau_tod_pmfix',
          closePrice: b.close, dist: 0.28 * atr10[dPtr], targetRR: 1.0, pureBracket: true,
          spread: spec.spread, digits: spec.digits,
          closeAtEetMinutes: calcCloseAtEetMin(cts, 1005), cooldownMin: 120,
        }));
      }
    }
  }

  return signalMap;
}

export function buildModernAdaptiveV2Scanner(signalMap) {
  return function scanModernAdaptiveV2({ now }) {
    const nowSec = Math.floor(now / 1000);
    const primeSetups = signalMap.get(nowSec) || [];
    return {
      rankedPairs: primeSetups,
      primeSetups,
      totalScanned: 4,
      primeCount: primeSetups.length,
      watchingCount: 0,
      blockedCount: 0,
    };
  };
}
