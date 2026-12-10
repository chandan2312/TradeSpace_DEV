/**
 * strategies_modern_hidden_v1.js
 *
 * Modern-Era Hidden Microstructure Prop Extraction Portfolio (`MODERN_HIDDEN_V1` / `P2_ORTHO_4`):
 *   - Discovered and parameter-locked STRICTLY on 2024-01-02 .. 2025-06-30 IS data (ZERO 2025-07+ data touched)
 *   - Zero broken tick-volume (`v`) usage; strictly causal OHLC + synchronized cross-index & 1m path microstructure
 *   - Strictly intraday flattened before daily rollover (`16:05 NY` US Indices / `16:45 NY` Gold via IANA TZ)
 *
 * 4 Orthogonal Sleeves (daily corr <= 0.15):
 *   1. `mod_sp_fol_dj`   (SP500,  09:30-11:30 NY): SP500 vs DJ30 40m return dispersion breakout (`BR10`)
 *   2. `mod_nas_fol_dj`  (NAS100, 11:30-15:30 NY): NAS100 vs DJ30 from-09:30 open dispersion continuation (`BR10`)
 *   3. `mod_nas_gapfade` (NAS100, 09:40-10:30 NY): NAS100 vs SP500 overnight gap dispersion fade (`BR10`)
 *   4. `mod_xau_pmfix`   (XAUUSD, 15:00-16:30 Lon): Post-LBMA PM-Fix smooth 1m-ER(30) + 45m velocity continuation (`BR08`)
 *
 * Strictly complies with AGENTS.md Rule 1.7 (UTC + lib/time.js + DST-safe NY/London) & Rule 1.8 (Golden Engine).
 */
import { getEetDayOfWeek, getEetOffsetSec, getTradingDayKey, getTradingDayStartSec } from '../../../lib/time.js';

export const MODERN_HIDDEN_V1_SPECS = Object.freeze({
  mod_sp_fol_dj:   { symbol: 'SP500',  weight: 1.0, mode: 'BR10', targetRR: 1.0, nyCloseMin: 965,  cooldownMin: 60 },
  mod_nas_fol_dj:  { symbol: 'NAS100', weight: 1.0, mode: 'BR10', targetRR: 1.0, nyCloseMin: 965,  cooldownMin: 60 },
  mod_nas_gapfade: { symbol: 'NAS100', weight: 1.0, mode: 'BR10', targetRR: 1.0, nyCloseMin: 965,  cooldownMin: 240 },
  mod_xau_pmfix:   { symbol: 'XAUUSD', weight: 1.0, mode: 'BR08', targetRR: 0.8, nyCloseMin: 1005, cooldownMin: 120 },
});

export const LOCKED_MODERN_HIDDEN_V1_IDS = Object.freeze([
  'mod_sp_fol_dj',
  'mod_nas_fol_dj',
  'mod_nas_gapfade',
  'mod_xau_pmfix',
]);

function makeFmt(tz) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

const nyFmt = makeFmt('America/New_York');
const lonFmt = makeFmt('Europe/London');
const nyOffHourCache = new Map();
const lonOffHourCache = new Map();

function getZoneOffsetSec(epochSec, fmt, cache) {
  const hrBucket = Math.floor(epochSec / 3600);
  const cached = cache.get(hrBucket);
  if (cached !== undefined) return cached;
  const parts = Object.fromEntries(fmt.formatToParts(new Date(epochSec * 1000)).map((p) => [p.type, p.value]));
  const localMs = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const off = Math.round((localMs - epochSec * 1000) / 1000);
  if (cache.size > 40000) cache.clear();
  cache.set(hrBucket, off);
  return off;
}

export function getNyOffsetSec(epochSec) {
  return getZoneOffsetSec(epochSec, nyFmt, nyOffHourCache);
}

export function getLonOffsetSec(epochSec) {
  return getZoneOffsetSec(epochSec, lonFmt, lonOffHourCache);
}

export function getNyHmAndDate(epochSec) {
  const local = new Date((epochSec + getNyOffsetSec(epochSec)) * 1000);
  const y = local.getUTCFullYear();
  const mNum = local.getUTCMonth() + 1;
  const dNum = local.getUTCDate();
  const dow = local.getUTCDay(); // 0=Sun .. 5=Fri
  const m = String(mNum).padStart(2, '0');
  const d = String(dNum).padStart(2, '0');
  const hm = local.getUTCHours() * 60 + local.getUTCMinutes();
  // Static NYSE/CME early-close half-days (~13:00 NY): Jul 3 (weekday), Black Friday (Nov Fri 23-29), Dec 24 (weekday)
  const isHalfDay =
    (mNum === 7 && dNum === 3 && dow >= 1 && dow <= 5) ||
    (mNum === 11 && dow === 5 && dNum >= 23 && dNum <= 29) ||
    (mNum === 12 && dNum === 24 && dow >= 1 && dow <= 5);
  return { nyHm: hm, nyDate: `${y}-${m}-${d}`, isHalfDay };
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

function rnd(v, d = 2) {
  return Number(Number(v).toFixed(d));
}

function wilderAtrArray(bars, period = 10) {
  const n = bars.length;
  const out = new Float64Array(n);
  if (!n) return out;
  const a = 1.0 / period;
  out[0] = Math.max(0, bars[0].high - bars[0].low);
  for (let i = 1; i < n; i++) {
    const pc = bars[i - 1].close;
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - pc),
      Math.abs(bars[i].low - pc)
    );
    out[i] = a * tr + (1.0 - a) * out[i - 1];
  }
  return out;
}

/**
 * Aggregates intraday bars into EET trading-day D1 bars (Mon-Fri only via lib/time.js)
 * with exact DST-safe endSec boundary matching Python's EET D1 windowing.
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
      const startSec = getTradingDayStartSec(b.t);
      const endSec = getTradingDayStartSec(startSec + 93600); // next EET midnight (handles 23/24/25h DST days)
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

function makeIntradaySetup({ symbol, dir, modelId, closePrice, dist, targetRR, spread, digits, closeAtEetMinutes, cooldownMin }) {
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
      pureBracket: true,
      usePartialExits: false,
      respectCustomTargets: true,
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
 * Strictly causal signal builder keyed by closed bar cutoff epoch seconds (`cts`).
 * Every step uses strictly causal completed bars (`<= cts`) with zero forward peeking.
 */
export function precomputeModernHiddenV1Signals(masterFrames, paperSpecs, minEvalSec = 0) {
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

  // Prebuild D1 + ATR(10) per symbol
  const symData = {};
  for (const sym of ['NAS100', 'SP500', 'DJ30', 'XAUUSD']) {
    const mf = masterFrames[sym];
    const spec = paperSpecs[sym];
    if (!mf?.M15?.length || !mf?.M5?.length || !spec) continue;
    const d1 = buildEetDailyBars(mf.D1?.length ? mf.D1 : mf.M15);
    const atr10 = wilderAtrArray(d1, 10);
    const m5Filtered = mf.M5.filter((b) => {
      const dow = getEetDayOfWeek(b.t);
      return dow !== 0 && dow !== 6;
    });
    const m5Map = new Map();
    for (let i = 0; i < m5Filtered.length; i++) {
      m5Map.set(m5Filtered[i].t, i);
    }
    symData[sym] = { spec, d1, atr10, m5: m5Filtered, m5Map, mf };
  }

  // Build synchronized M5 timeline across US Indices (NAS100, SP500, DJ30)
  if (symData.NAS100 && symData.SP500 && symData.DJ30) {
    const common = [];
    for (const bN of symData.NAS100.m5) {
      const iS = symData.SP500.m5Map.get(bN.t);
      const iD = symData.DJ30.m5Map.get(bN.t);
      if (iS !== undefined && iD !== undefined) {
        common.push({
          t: bN.t,
          cts: bN.t + 300,
          NAS100: bN,
          SP500: symData.SP500.m5[iS],
          DJ30: symData.DJ30.m5[iD],
        });
      }
    }

    const dPtr = { NAS100: -1, SP500: -1, DJ30: -1 };
    let curNyDate = '';
    const open0930 = { NAS100: NaN, SP500: NaN, DJ30: NaN };
    let prevDispS1 = NaN;
    let prevDispS3 = NaN;

    for (let i = 0; i < common.length; i++) {
      const row = common[i];
      const cts = row.cts;
      const { nyHm, nyDate, isHalfDay } = getNyHmAndDate(row.t);
      const nyIdxCloseMin = isHalfDay ? 770 : 965; // Flatten 12:50 NY on NYSE early-close half-days, else 16:05 NY

      // Advance causal D1 pointers strictly where D1.endSec <= cts
      for (const s of ['NAS100', 'SP500', 'DJ30']) {
        const d1Arr = symData[s].d1;
        while (dPtr[s] + 1 < d1Arr.length && d1Arr[dPtr[s] + 1].endSec <= cts) {
          dPtr[s]++;
        }
      }

      if (nyDate !== curNyDate) {
        curNyDate = nyDate;
        open0930.NAS100 = NaN;
        open0930.SP500 = NaN;
        open0930.DJ30 = NaN;
        prevDispS3 = NaN;
      }
      if (nyHm === 565) { // 09:25..09:30 M5 bar closed at 09:30 NY
        open0930.NAS100 = row.NAS100.close;
        open0930.SP500 = row.SP500.close;
        open0930.DJ30 = row.DJ30.close;
      }

      const okD1 = dPtr.NAS100 >= 0 && dPtr.SP500 >= 0 && dPtr.DJ30 >= 0;
      if (!okD1) {
        prevDispS1 = NaN;
        prevDispS3 = NaN;
        continue;
      }

      const aN = symData.NAS100.atr10[dPtr.NAS100];
      const aS = symData.SP500.atr10[dPtr.SP500];
      const aD = symData.DJ30.atr10[dPtr.DJ30];
      const pcN = symData.NAS100.d1[dPtr.NAS100].close;
      const pcS = symData.SP500.d1[dPtr.SP500].close;

      // Sleeve 1: mod_sp_fol_dj (SP500 Morning Leader-Follow vs DJ30, w=8 [40m], 09:30..11:30 NY)
      let dispS1 = NaN;
      if (i >= 8 && aS > 0 && aD > 0) {
        const rowPrev = common[i - 8];
        const zS = (row.SP500.close - rowPrev.SP500.close) / aS;
        const zD = (row.DJ30.close - rowPrev.DJ30.close) / aD;
        dispS1 = zS - zD;
        if (
          cts >= minEvalSec &&
          nyHm >= 570 && nyHm <= 690 &&
          Number.isFinite(dispS1) && Number.isFinite(prevDispS1)
        ) {
          let dirS1 = 0;
          if (dispS1 >= 0.16 && zS >= 0.16 && row.SP500.close > row.SP500.open && dispS1 > prevDispS1) dirS1 = 1;
          else if (dispS1 <= -0.16 && zS <= -0.16 && row.SP500.close < row.SP500.open && dispS1 < prevDispS1) dirS1 = -1;
          if (dirS1 !== 0) {
            const spec = symData.SP500.spec;
            pushSig(cts, makeIntradaySetup({
              symbol: 'SP500',
              dir: dirS1,
              modelId: 'mod_sp_fol_dj',
              closePrice: row.SP500.close,
              dist: 0.30 * aS,
              targetRR: 1.0,
              spread: spec.spread,
              digits: spec.digits,
              closeAtEetMinutes: calcCloseAtEetMin(cts, nyIdxCloseMin),
              cooldownMin: 60,
            }));
          }
        }
      }
      prevDispS1 = dispS1;

      // Sleeve 3: mod_nas_fol_dj (NAS100 Afternoon Leader-Follow vs DJ30 from 09:30 open, 11:30..15:30 NY)
      let dispS3 = NaN;
      if (Number.isFinite(open0930.NAS100) && Number.isFinite(open0930.DJ30) && aN > 0 && aD > 0) {
        const zN = (row.NAS100.close - open0930.NAS100) / aN;
        const zD = (row.DJ30.close - open0930.DJ30) / aD;
        dispS3 = zN - zD;
        if (
          cts >= minEvalSec &&
          !isHalfDay &&
          nyHm >= 690 && nyHm <= 930 &&
          Number.isFinite(dispS3) && Number.isFinite(prevDispS3)
        ) {
          let dirS3 = 0;
          if (dispS3 >= 0.25 && zN >= 0.25 && row.NAS100.close > row.NAS100.open && dispS3 > prevDispS3) dirS3 = 1;
          else if (dispS3 <= -0.25 && zN <= -0.25 && row.NAS100.close < row.NAS100.open && dispS3 < prevDispS3) dirS3 = -1;
          if (dirS3 !== 0) {
            const spec = symData.NAS100.spec;
            pushSig(cts, makeIntradaySetup({
              symbol: 'NAS100',
              dir: dirS3,
              modelId: 'mod_nas_fol_dj',
              closePrice: row.NAS100.close,
              dist: 0.32 * aN,
              targetRR: 1.0,
              spread: spec.spread,
              digits: spec.digits,
              closeAtEetMinutes: calcCloseAtEetMin(cts, nyIdxCloseMin),
              cooldownMin: 60,
            }));
          }
        }
      }
      prevDispS3 = dispS3;

      // Sleeve 5: mod_nas_gapfade (NAS100 vs SP500 Opening Overnight Gap Dispersion Fade, 09:40..10:30 NY)
      if (
        cts >= minEvalSec &&
        nyHm >= 580 && nyHm <= 630 &&
        Number.isFinite(open0930.NAS100) && Number.isFinite(open0930.SP500) &&
        aN > 0 && aS > 0 && pcN > 0 && pcS > 0
      ) {
        const gN = (open0930.NAS100 - pcN) / aN;
        const gS = (open0930.SP500 - pcS) / aS;
        const gDisp = gN - gS;
        let dirS5 = 0;
        if (gDisp >= 0.15 && row.NAS100.close < row.NAS100.open) dirS5 = -1;
        else if (gDisp <= -0.15 && row.NAS100.close > row.NAS100.open) dirS5 = 1;
        if (dirS5 !== 0) {
          const spec = symData.NAS100.spec;
          pushSig(cts, makeIntradaySetup({
            symbol: 'NAS100',
            dir: dirS5,
            modelId: 'mod_nas_gapfade',
            closePrice: row.NAS100.close,
            dist: 0.20 * aN,
            targetRR: 1.0,
            spread: spec.spread,
            digits: spec.digits,
            closeAtEetMinutes: calcCloseAtEetMin(cts, nyIdxCloseMin),
            cooldownMin: 240,
          }));
        }
      }
    }
  }

  // Sleeve 6: mod_xau_pmfix (XAUUSD Post-LBMA PM-Fix 1m ER(30) + 45m Velocity Continuation, 15:00..16:30 Europe/London)
  if (symData.XAUUSD && symData.XAUUSD.mf.M1?.length) {
    const { spec, d1, atr10, mf } = symData.XAUUSD;
    const m1 = mf.M1.filter((b) => {
      const dow = getEetDayOfWeek(b.t);
      return dow !== 0 && dow !== 6;
    });
    let dPtr = -1;
    for (let i = 45; i < m1.length; i++) {
      const b = m1[i];
      const cts = b.t + 60;
      while (dPtr + 1 < d1.length && d1[dPtr + 1].endSec <= cts) dPtr++;
      if (dPtr < 0 || cts < minEvalSec) continue;

      // Exact M5 boundary alignment (1m bar opening on minute % 5 === 4 -> closes on 5m mark!)
      const { nyHm } = getNyHmAndDate(b.t);
      if (nyHm % 5 !== 4) continue;

      const lonHm = getLonHm(b.t);
      if (lonHm < 900 || lonHm > 990) continue; // 15:00 .. 16:30 Europe/London (DST-safe)

      const aX = atr10[dPtr];
      if (!(aX > 0)) continue;

      const vel45 = (b.close - m1[i - 45].close) / aX;
      if (Math.abs(vel45) < 0.25) continue;

      let path30 = 0;
      for (let j = i - 29; j <= i; j++) {
        path30 += Math.abs(m1[j].close - m1[j - 1].close);
      }
      const net30 = Math.abs(b.close - m1[i - 30].close);
      const er30 = net30 / Math.max(path30, 1e-9);
      if (er30 < 0.30) continue;

      const h1_3 = Math.max(m1[i - 3].high, m1[i - 2].high, m1[i - 1].high);
      const l1_3 = Math.min(m1[i - 3].low, m1[i - 2].low, m1[i - 1].low);

      let dirS6 = 0;
      if (vel45 >= 0.25 && b.close > h1_3) dirS6 = 1;
      else if (vel45 <= -0.25 && b.close < l1_3) dirS6 = -1;

      if (dirS6 !== 0) {
        pushSig(cts, makeIntradaySetup({
          symbol: 'XAUUSD',
          dir: dirS6,
          modelId: 'mod_xau_pmfix',
          closePrice: b.close,
          dist: 0.26 * aX,
          targetRR: 0.8,
          spread: spec.spread,
          digits: spec.digits,
          closeAtEetMinutes: calcCloseAtEetMin(cts, 1005),
          cooldownMin: 120,
        }));
      }
    }
  }

  return signalMap;
}

export function buildModernHiddenV1Scanner(signalMap) {
  return function scanModernHiddenV1({ now }) {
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
