// lib/autonomous/modernAdaptiveV2.js
//
// Live Production Stateless Evaluator for `MODERN_ADAPTIVE_V2` (`MV1..MV7`, 2024–2026 WFA Verified):
//   - MV1 `mod_sp_beta_fol_dj`  (SP500,  09:45-12:00 NY): 60m RTH 20d OLS residual vs DJ30 breakout (BE070_B10)
//   - MV2 `mod_sp_beta_mr_dj`   (SP500,  11:30-15:30 NY): 30m RTH 20d OLS residual vs DJ30 mean-rev (BE070_B10)
//   - MV3 `mod_sp_narrow_or`    (SP500,  10:00-14:30 NY): Narrow OR30 (<=0.78x med20) + ER30>=0.35 breakout (BR10)
//   - MV4 `mod_dj_lag_sp`       (DJ30,   11:30-15:30 NY): 120m RTH 20d OLS spread DJ30 catch-up (BE070_B10)
//   - MV5 `mod_dj_zgap_fade`    (DJ30,   09:40-10:25 NY): 20d Z-Gap fade + 3m ChOCH (BE070_B10)
//   - MV6 `mod_nas_moc_ztwap`   (NAS100, 14:00-15:35 NY): 20d ToD Z-TWAP reversion + 3m ChOCH (BR10)
//   - MV7 `mod_xau_tod_pmfix`   (XAUUSD, 15:00-16:00 LON): Post-LBMA PM-Fix 20d ToD 45m vel + ER30 + 3m ChOCH (BR10)
//
// Strictly follows AGENTS.md Rule 1.7 (UTC epochs + Europe/Athens EET + DST-safe NY/London)
// & Rule 1.8 (zero duplicate simulation code, causal closed bars only).

import { getEetDayOfWeek, getEetOffsetSec, getTradingDayKey } from "../time.js";

export const MODERN_ADAPTIVE_V2_DEFINITIONS = {
  mod_sp_beta_fol_dj: {
    id: "mod_sp_beta_fol_dj",
    code: "MV1",
    name: "SP500 Morning Beta-Spread Breakout",
    shortName: "SP Beta Fol",
    badge: "MV1 · SP BETA FOL",
    asset: "SP500",
    canonicalSymbol: "SP500",
    timeframe: "M5",
    holdMode: "Intraday (16:05 NY)",
    directionMode: "Bidirectional",
    minRR: 1.0,
    targetRR: 1.0,
    partialTargets: [1.0],
    pureBracket: false,
    beTriggerR: 0.70,
    enableHalfRiskCushion: false,
    priority: 11,
    defaultEnabled: true,
    portfolioGroup: "modern_adaptive_v2",
    description: "SP500 09:45-12:00 NY causal 20d RTH OLS spread vs DJ30 (|z|>=2.5 widening + M5 dir, 0.26*ATR10 SL, 0.70R BE, 1.0R TP).",
  },
  mod_sp_beta_mr_dj: {
    id: "mod_sp_beta_mr_dj",
    code: "MV2",
    name: "SP500 Afternoon Beta-Spread Mean-Rev",
    shortName: "SP Beta MR",
    badge: "MV2 · SP BETA MR",
    asset: "SP500",
    canonicalSymbol: "SP500",
    timeframe: "M5",
    holdMode: "Intraday (16:05 NY)",
    directionMode: "Bidirectional",
    minRR: 1.0,
    targetRR: 1.0,
    partialTargets: [1.0],
    pureBracket: false,
    beTriggerR: 0.70,
    enableHalfRiskCushion: false,
    priority: 12,
    defaultEnabled: true,
    portfolioGroup: "modern_adaptive_v2",
    description: "SP500 11:30-15:30 NY 30m 20d RTH OLS spread vs DJ30 snapback (|z|>=1.8 + M5 rev, 0.28*ATR10 SL, 0.70R BE, 1.0R TP).",
  },
  mod_sp_narrow_or: {
    id: "mod_sp_narrow_or",
    code: "MV3",
    name: "SP500 Compressed OR30 Breakout",
    shortName: "SP Narrow OR",
    badge: "MV3 · SP NOR",
    asset: "SP500",
    canonicalSymbol: "SP500",
    timeframe: "M5",
    holdMode: "Intraday (16:05 NY)",
    directionMode: "Bidirectional",
    minRR: 1.0,
    targetRR: 1.0,
    partialTargets: [1.0],
    pureBracket: true,
    priority: 13,
    defaultEnabled: true,
    portfolioGroup: "modern_adaptive_v2",
    description: "SP500 10:00-14:30 NY tight OR30 (<=0.78x 20d med) + ER30>=0.35 15m reclaim break (0.28*ATR10 SL, 1.0R Bracket).",
  },
  mod_dj_lag_sp: {
    id: "mod_dj_lag_sp",
    code: "MV4",
    name: "DJ30 Afternoon Catch-Up on SP500",
    shortName: "DJ Lag SP",
    badge: "MV4 · DJ LAG SP",
    asset: "DJ30",
    canonicalSymbol: "DJ30",
    timeframe: "M5",
    holdMode: "Intraday (16:05 NY)",
    directionMode: "Bidirectional",
    minRR: 1.0,
    targetRR: 1.0,
    partialTargets: [1.0],
    pureBracket: false,
    beTriggerR: 0.70,
    enableHalfRiskCushion: false,
    priority: 14,
    defaultEnabled: true,
    portfolioGroup: "modern_adaptive_v2",
    description: "DJ30 11:30-15:30 NY 120m 20d RTH OLS residual catch-up when SP500 leads (|z|>=2.3, 0.28*ATR10 SL, 0.70R BE, 1.0R TP).",
  },
  mod_dj_zgap_fade: {
    id: "mod_dj_zgap_fade",
    code: "MV5",
    name: "DJ30 Causal 20d Z-Gap Fade",
    shortName: "DJ Z-Gap",
    badge: "MV5 · DJ ZGAP",
    asset: "DJ30",
    canonicalSymbol: "DJ30",
    timeframe: "M5",
    holdMode: "Intraday (16:05 NY)",
    directionMode: "Bidirectional",
    minRR: 1.0,
    targetRR: 1.0,
    partialTargets: [1.0],
    pureBracket: false,
    beTriggerR: 0.70,
    enableHalfRiskCushion: false,
    priority: 15,
    defaultEnabled: true,
    portfolioGroup: "modern_adaptive_v2",
    description: "DJ30 09:40-10:25 NY stretched 20d opening gap (|z|>=1.5) fade on 3m ChOCH (0.24*ATR10 SL, 0.70R BE, 1.0R TP).",
  },
  mod_nas_moc_ztwap: {
    id: "mod_nas_moc_ztwap",
    code: "MV6",
    name: "NAS100 Late-Day 20d ToD Z-TWAP Rev",
    shortName: "NAS Z-TWAP",
    badge: "MV6 · NAS ZTWAP",
    asset: "NAS100",
    canonicalSymbol: "NAS100",
    timeframe: "M5",
    holdMode: "Intraday (16:05 NY)",
    directionMode: "Bidirectional",
    minRR: 1.0,
    targetRR: 1.0,
    partialTargets: [1.0],
    pureBracket: true,
    priority: 16,
    defaultEnabled: true,
    portfolioGroup: "modern_adaptive_v2",
    description: "NAS100 14:00-15:35 NY stretched 20d same-clock RTH TWAP reversion + 3m ChOCH (0.26*ATR10 SL, 1.0R Bracket).",
  },
  mod_xau_tod_pmfix: {
    id: "mod_xau_tod_pmfix",
    code: "MV7",
    name: "XAUUSD Post-PM-Fix 20d ToD Mom",
    shortName: "XAU PM-Fix",
    badge: "MV7 · XAU PMFIX",
    asset: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    timeframe: "M5",
    holdMode: "Intraday (16:45 NY)",
    directionMode: "Bidirectional",
    minRR: 1.0,
    targetRR: 1.0,
    partialTargets: [1.0],
    pureBracket: true,
    priority: 17,
    defaultEnabled: true,
    portfolioGroup: "modern_adaptive_v2",
    description: "XAUUSD 15:00-16:00 London post-PM-fix 45m move normalized by 20d same-clock vol + ER30>=0.34 + 3m ChOCH (0.28*ATR10 SL, 1.0R Bracket).",
  },
};

export const MODERN_ADAPTIVE_V2_IDS = Object.freeze(Object.keys(MODERN_ADAPTIVE_V2_DEFINITIONS));
export const MODERN_ADAPTIVE_V2_SYMBOLS = Object.freeze(["SP500", "DJ30", "NAS100", "XAUUSD"]);

function makeFmt(tz) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

const nyFmt = makeFmt("America/New_York");
const lonFmt = makeFmt("Europe/London");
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

function getGoodFridayKey(y) {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mo = Math.floor((h + l - 7 * m + 114) / 31);
  const da = ((h + l - 7 * m + 114) % 31) + 1;
  const gf = new Date(Date.UTC(y, mo - 1, da - 2));
  return `${gf.getUTCFullYear()}-${String(gf.getUTCMonth() + 1).padStart(2, "0")}-${String(gf.getUTCDate()).padStart(2, "0")}`;
}

export function isUsEarlyOrHolidayDate(y, mNum, dNum, dow) {
  const ds = `${y}-${String(mNum).padStart(2, "0")}-${String(dNum).padStart(2, "0")}`;
  if (ds === getGoodFridayKey(y)) return true;
  if (mNum === 1 && dNum === 1) return true;
  if (mNum === 1 && dow === 1 && dNum >= 15 && dNum <= 21) return true;
  if (mNum === 2 && dow === 1 && dNum >= 15 && dNum <= 21) return true;
  if (mNum === 5 && dow === 1 && dNum >= 25) return true;
  if (mNum === 6 && ((dNum === 19 && dow >= 1 && dow <= 5) || (dNum === 18 && dow === 5) || (dNum === 20 && dow === 1))) return true;
  if (mNum === 7 && ((dNum === 4 && dow >= 1 && dow <= 5) || (dNum === 3 && dow >= 1 && dow <= 5) || (dNum === 5 && dow === 1))) return true;
  if (mNum === 9 && dow === 1 && dNum <= 7) return true;
  if (mNum === 11 && dow === 4 && dNum >= 22 && dNum <= 28) return true;
  if (mNum === 11 && dow === 5 && dNum >= 23 && dNum <= 29) return true;
  if (mNum === 12 && ((dNum === 24 || dNum === 25) && dow >= 1 && dow <= 5)) return true;
  return false;
}

export function getNyHmAndDate(epochSec) {
  const local = new Date((epochSec + getZoneOffsetSec(epochSec, nyFmt, nyOffCache)) * 1000);
  const y = local.getUTCFullYear();
  const mNum = local.getUTCMonth() + 1;
  const dNum = local.getUTCDate();
  const dow = local.getUTCDay();
  const nyDate = `${y}-${String(mNum).padStart(2, "0")}-${String(dNum).padStart(2, "0")}`;
  const hm = local.getUTCHours() * 60 + local.getUTCMinutes();
  return { nyHm: hm, nyDate, isEarlyClose: isUsEarlyOrHolidayDate(y, mNum, dNum, dow) };
}

export function getLonHm(epochSec) {
  const local = new Date((epochSec + getZoneOffsetSec(epochSec, lonFmt, lonOffCache)) * 1000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

export function calcCloseAtEetMin(cts, nyCloseMin) {
  const eetOff = getEetOffsetSec(cts);
  const nyOff = getZoneOffsetSec(cts, nyFmt, nyOffCache);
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
    const tr = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc));
    out[i] = a * tr + (1.0 - a) * out[i - 1];
  }
  return out;
}

function normalizeClosedD1(rawD1, nowSec) {
  if (!Array.isArray(rawD1) || !rawD1.length) return [];
  const out = [];
  for (const b of rawD1) {
    const t = Number(b?.t ?? b?.time);
    const closeTime = Number.isFinite(Number(b?.closeTime))
      ? Number(b.closeTime)
      : Number.isFinite(Number(b?.endSec))
      ? Number(b.endSec)
      : t + 86400;
    if (!Number.isFinite(t) || (nowSec > 0 && closeTime > nowSec + 1)) continue;
    const open = Number(b.open ?? b.o);
    const high = Number(b.high ?? b.h);
    const low = Number(b.low ?? b.l);
    const close = Number(b.close ?? b.c);
    if (![open, high, low, close].every((x) => Number.isFinite(x) && x > 0)) continue;
    out.push({ t, endSec: closeTime, open, high, low, close });
  }
  return out.sort((a, b) => a.t - b.t);
}

class CausalPairWindow {
  constructor(capacity = 1560, minPeriods = 300) {
    this.cap = capacity;
    this.minP = minPeriods;
    this.aBuf = new Float64Array(capacity);
    this.bBuf = new Float64Array(capacity);
    this.epsBuf = new Float64Array(capacity);
    this.n = 0;
    this.idx = 0;
    this.sumA = 0;
    this.sumB = 0;
    this.sumBB = 0;
    this.sumAB = 0;
    this.sumE = 0;
    this.sumEE = 0;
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
      z = (eps - muE) / Math.max(sdE, 1e-9);
      this._push(ra, rb, eps);
    } else if (Number.isFinite(ra) && Number.isFinite(rb)) {
      this._push(ra, rb, ra - rb);
    }
    return z;
  }
  _push(a, b, e) {
    if (this.n === this.cap) {
      const oa = this.aBuf[this.idx];
      const ob = this.bBuf[this.idx];
      const oe = this.epsBuf[this.idx];
      this.sumA -= oa;
      this.sumB -= ob;
      this.sumBB -= ob * ob;
      this.sumAB -= oa * ob;
      this.sumE -= oe;
      this.sumEE -= oe * oe;
    } else {
      this.n++;
    }
    this.aBuf[this.idx] = a;
    this.bBuf[this.idx] = b;
    this.epsBuf[this.idx] = e;
    this.sumA += a;
    this.sumB += b;
    this.sumBB += b * b;
    this.sumAB += a * b;
    this.sumE += e;
    this.sumEE += e * e;
    this.idx = (this.idx + 1) % this.cap;
  }
}

function makeModernSetup({
  symbol,
  dir,
  modelId,
  closePrice,
  dist,
  spread,
  digits,
  currentPrice,
  closeAtEetMinutes,
  cooldownMin,
  signalBarTime,
  signalDayKey,
  biasContext = {},
}) {
  const def = MODERN_ADAPTIVE_V2_DEFINITIONS[modelId];
  if (!def || !(dist > 0) || spread / dist > 0.25) return null;
  const entry = rnd(dir === 1 ? closePrice + spread : closePrice, digits);
  const sl = rnd(entry - dir * dist, digits);
  const targetRR = Number(def.targetRR || 1.0);
  const tp = rnd(entry + dir * dist * targetRR, digits);
  const isPureBracket = Boolean(def.pureBracket);
  const targets = [
    {
      id: "tp1",
      price: tp,
      fraction: 1.0,
      rr: targetRR,
      kind: "target",
      name: `${def.shortName} (+${targetRR.toFixed(1)}R)`,
    },
  ];
  const staged = {
    entry,
    sl,
    tp,
    targetRR,
    tf: "M5",
    modelId,
    entryOrderType: "market",
    orderType: "market",
    pendingExpiryMinutes: 5,
    closeAtEetMinutes,
    allowWeekendHold: false,
    cooldownMinutes: cooldownMin,
    lossCooldownMinutes: cooldownMin,
    pureBracket: isPureBracket,
    beTriggerR: isPureBracket ? 999 : Number(def.beTriggerR ?? 0.70),
    enableHalfRiskCushion: false,
    usePartialExits: false,
    respectCustomTargets: false,
    skipPropTargetResolver: true,
    skipLegacyPreEntry: true,
    skipRevalidation: true,
    skipMicroBarWickCheck: false,
    skipMitigatedFriction: true,
    confluenceScore: 85,
    zoneScore: 85,
    targets,
    fullTp: tp,
    fullRR: targetRR,
    signalBarTime,
    signalDayKey,
    expiresAt: null,
    evidence: {
      modelId,
      modelName: def.name,
      modelBadge: def.badge,
      pureBracket: isPureBracket,
      beTriggerR: isPureBracket ? 999 : Number(def.beTriggerR ?? 0.70),
      enableHalfRiskCushion: false,
      usePartialExits: false,
      respectCustomTargets: false,
      signalBarTime,
      signalDayKey,
      ...biasContext,
    },
  };
  return {
    symbol,
    tradeableSymbol: symbol,
    canonicalSymbol: symbol,
    permitted: true,
    dir,
    dirLabel: dir === 1 ? "BUY" : "SELL",
    currentPrice: rnd(currentPrice || closePrice, digits),
    opportunityScore: 85,
    rawScore: 85,
    status: "PRIME_QUALIFIED",
    statusReason: `${def.name} qualified @ ${rnd(closePrice, digits)}`,
    scenario: {
      id: "day",
      label: def.name,
      horizonCode: 2,
      mode: "modern_adaptive_v2",
      rationale: def.description,
    },
    entryModel: {
      id: modelId,
      code: def.code,
      name: def.name,
      badge: def.badge,
      short: def.shortName,
    },
    stagedLevel: staged,
    vetoes: [],
  };
}

function todMean(histArr, count = 20, minP = 7) {
  if (histArr.length < minP) return NaN;
  const start = Math.max(0, histArr.length - count);
  let s = 0;
  for (let j = start; j < histArr.length; j++) s += histArr[j];
  return s / (histArr.length - start);
}

function stdLast(arr, count = 20, minP = 10) {
  if (arr.length < minP) return NaN;
  const start = Math.max(0, arr.length - count);
  const k = arr.length - start;
  let s = 0;
  let ss = 0;
  for (let j = start; j < arr.length; j++) {
    s += arr[j];
    ss += arr[j] * arr[j];
  }
  return Math.sqrt(Math.max(0, (ss - (s * s) / k) / Math.max(1, k - 1)));
}

function medianLast(arr, count = 20, minP = 7) {
  if (arr.length < minP) return NaN;
  const sl = arr.slice(Math.max(0, arr.length - count)).sort((a, b) => a - b);
  const m = Math.floor(sl.length / 2);
  return sl.length % 2 === 1 ? sl[m] : 0.5 * (sl[m - 1] + sl[m]);
}

function calcEr30(m1, i) {
  let path = 0;
  for (let j = i - 29; j <= i; j++) path += Math.abs(m1[j].close - m1[j - 1].close);
  return Math.abs(m1[i].close - m1[i - 30].close) / Math.max(path, 1e-9);
}

function canFireBar(recentIdx, modelId, barT, cooldownMin, enforceRecency, nowSec, cts) {
  if (enforceRecency && (nowSec - cts < 0 || nowSec - cts >= 300)) return false;
  if (recentIdx.hasBar(modelId, barT)) return false;
  const last = recentIdx.lastBarTime(modelId);
  if (last > 0 && barT - last < cooldownMin * 60) return false;
  return true;
}

export function evalModernAdaptiveV2ForSymbol({
  sym,
  master,
  partnerFrames = {},
  nowSec,
  dayKey,
  digits,
  spread,
  currentPrice,
  recentIdx,
  allow,
  buildModelStatus,
  enforceRecency = true,
}) {
  const setups = [];
  const statuses = [];
  const d1 = normalizeClosedD1(master.D1, nowSec);
  const atr10 = wilderAtrArray(d1, 10);
  const curAtr = atr10.length >= 10 ? atr10[atr10.length - 1] : 0;
  const nyNow = getNyHmAndDate(nowSec);
  const lonNowHm = getLonHm(nowSec);

  const pushStatus = (modelId, activeDir, inWindow, windowLabel, note) => {
    statuses.push(
      buildModelStatus({
        modelId,
        enabled: allow(modelId),
        activeDir,
        inWindow,
        windowLabel,
        conditionNote: note,
      })
    );
  };

  // --------------------------------------------------------------------------
  // CROSS-INDEX SPREAD SLEEVES (MV1, MV2 on SP500; MV4 on DJ30)
  // --------------------------------------------------------------------------
  if (sym === "SP500" || sym === "DJ30") {
    const partnerSym = sym === "SP500" ? "DJ30" : "SP500";
    const spM5 = sym === "SP500" ? master.M5 : partnerFrames.SP500 || [];
    const djM5 = sym === "DJ30" ? master.M5 : partnerFrames.DJ30 || [];
    const filterWk = (arr) =>
      arr.filter((b) => {
        const d = getEetDayOfWeek(b.t);
        return d !== 0 && d !== 6 && b.t + 300 <= nowSec + 1;
      });
    const spBars = filterWk(spM5);
    const djBars = filterWk(djM5);

    let lastRow = null;
    let lastZ30 = NaN;
    let lastZ60 = NaN;
    let prevZ60 = NaN;
    let lastZ120 = NaN;
    let lastRS24 = NaN;
    let commonLen = 0;

    if (spBars.length >= 300 && djBars.length >= 300) {
      const djMap = new Map();
      for (let i = 0; i < djBars.length; i++) djMap.set(djBars[i].t, djBars[i]);
      const common = [];
      for (let i = 0; i < spBars.length; i++) {
        const bS = spBars[i];
        const bD = djMap.get(bS.t);
        if (bD) common.push({ t: bS.t, cts: bS.t + 300, SP500: bS, DJ30: bD });
      }
      commonLen = common.length;
      const w30 = new CausalPairWindow(1560, 300);
      const w60 = new CausalPairWindow(1560, 300);
      const w120 = new CausalPairWindow(1560, 300);

      for (let i = 0; i < common.length; i++) {
        const row = common[i];
        const { nyHm } = getNyHmAndDate(row.t);
        if (nyHm < 570 || nyHm >= 960) continue;
        const rS6 = i >= 6 ? Math.log(row.SP500.close / common[i - 6].SP500.close) : NaN;
        const rD6 = i >= 6 ? Math.log(row.DJ30.close / common[i - 6].DJ30.close) : NaN;
        const rS12 = i >= 12 ? Math.log(row.SP500.close / common[i - 12].SP500.close) : NaN;
        const rD12 = i >= 12 ? Math.log(row.DJ30.close / common[i - 12].DJ30.close) : NaN;
        const rS24 = i >= 24 ? Math.log(row.SP500.close / common[i - 24].SP500.close) : NaN;
        const rD24 = i >= 24 ? Math.log(row.DJ30.close / common[i - 24].DJ30.close) : NaN;

        prevZ60 = lastZ60;
        lastZ30 = w30.evalAndPush(rS6, rD6);
        lastZ60 = w60.evalAndPush(rS12, rD12);
        lastZ120 = w120.evalAndPush(rS24, rD24);
        lastRS24 = rS24;
        lastRow = row;
      }
    }

    const rthReady = commonLen >= 350 && curAtr > 0 && lastRow !== null;

    if (sym === "SP500") {
      let d1 = 0;
      let d2 = 0;
      if (rthReady) {
        const { nyHm, isEarlyClose } = getNyHmAndDate(lastRow.t);
        const cts = lastRow.cts;
        const closeMin = calcCloseAtEetMin(cts, isEarlyClose ? 770 : 965);
        const barDay = getTradingDayKey(cts);

        if (
          allow("mod_sp_beta_fol_dj") &&
          nyHm >= 585 &&
          nyHm <= 720 &&
          (!isEarlyClose || nyHm <= 700) &&
          Number.isFinite(lastZ60) &&
          Number.isFinite(prevZ60) &&
          canFireBar(recentIdx, "mod_sp_beta_fol_dj", lastRow.t, 60, enforceRecency, nowSec, cts)
        ) {
          if (lastZ60 >= 2.5 && lastZ60 > prevZ60 && lastRow.SP500.close > lastRow.SP500.open) d1 = 1;
          else if (lastZ60 <= -2.5 && lastZ60 < prevZ60 && lastRow.SP500.close < lastRow.SP500.open) d1 = -1;
          if (d1 !== 0) {
            const s1 = makeModernSetup({
              symbol: sym,
              dir: d1,
              modelId: "mod_sp_beta_fol_dj",
              closePrice: lastRow.SP500.close,
              dist: 0.26 * curAtr,
              spread,
              digits,
              currentPrice,
              closeAtEetMinutes: closeMin,
              cooldownMin: 60,
              signalBarTime: lastRow.t,
              signalDayKey: barDay,
              biasContext: { z60: rnd(lastZ60, 2), dAtr10: rnd(curAtr, digits) },
            });
            if (s1) setups.push(s1);
          }
        }

        if (
          allow("mod_sp_beta_mr_dj") &&
          !isEarlyClose &&
          nyHm >= 690 &&
          nyHm <= 930 &&
          Number.isFinite(lastZ30) &&
          canFireBar(recentIdx, "mod_sp_beta_mr_dj", lastRow.t, 60, enforceRecency, nowSec, cts)
        ) {
          if (lastZ30 >= 1.8 && lastRow.SP500.close < lastRow.SP500.open) d2 = -1;
          else if (lastZ30 <= -1.8 && lastRow.SP500.close > lastRow.SP500.open) d2 = 1;
          if (d2 !== 0) {
            const s2 = makeModernSetup({
              symbol: sym,
              dir: d2,
              modelId: "mod_sp_beta_mr_dj",
              closePrice: lastRow.SP500.close,
              dist: 0.28 * curAtr,
              spread,
              digits,
              currentPrice,
              closeAtEetMinutes: closeMin,
              cooldownMin: 60,
              signalBarTime: lastRow.t,
              signalDayKey: barDay,
              biasContext: { z30: rnd(lastZ30, 2), dAtr10: rnd(curAtr, digits) },
            });
            if (s2) setups.push(s2);
          }
        }
      }

      pushStatus(
        "mod_sp_beta_fol_dj",
        d1,
        nyNow.nyHm >= 585 && nyNow.nyHm <= 725,
        "09:45-12:00 NY",
        rthReady && Number.isFinite(lastZ60)
          ? `RTH z60=${rnd(lastZ60, 2)} (|z|>=2.5 vs ${partnerSym})`
          : `Warming up RTH SP500/${partnerSym} M5 (${commonLen}/350)`
      );
      pushStatus(
        "mod_sp_beta_mr_dj",
        d2,
        nyNow.nyHm >= 690 && nyNow.nyHm <= 935,
        "11:30-15:30 NY",
        rthReady && Number.isFinite(lastZ30)
          ? `RTH z30=${rnd(lastZ30, 2)} (|z|>=1.8 vs ${partnerSym})`
          : `Warming up RTH SP500/${partnerSym} M5 (${commonLen}/350)`
      );
    }

    if (sym === "DJ30") {
      let d4 = 0;
      if (rthReady) {
        const { nyHm, isEarlyClose } = getNyHmAndDate(lastRow.t);
        const cts = lastRow.cts;
        const closeMin = calcCloseAtEetMin(cts, isEarlyClose ? 770 : 965);
        const barDay = getTradingDayKey(cts);

        if (
          allow("mod_dj_lag_sp") &&
          !isEarlyClose &&
          nyHm >= 690 &&
          nyHm <= 930 &&
          Number.isFinite(lastZ120) &&
          canFireBar(recentIdx, "mod_dj_lag_sp", lastRow.t, 60, enforceRecency, nowSec, cts)
        ) {
          if (lastZ120 >= 2.3 && lastRS24 > 0 && lastRow.DJ30.close > lastRow.DJ30.open) d4 = 1;
          else if (lastZ120 <= -2.3 && lastRS24 < 0 && lastRow.DJ30.close < lastRow.DJ30.open) d4 = -1;
          if (d4 !== 0) {
            const s4 = makeModernSetup({
              symbol: sym,
              dir: d4,
              modelId: "mod_dj_lag_sp",
              closePrice: lastRow.DJ30.close,
              dist: 0.28 * curAtr,
              spread,
              digits,
              currentPrice,
              closeAtEetMinutes: closeMin,
              cooldownMin: 60,
              signalBarTime: lastRow.t,
              signalDayKey: barDay,
              biasContext: { z120: rnd(lastZ120, 2), dAtr10: rnd(curAtr, digits) },
            });
            if (s4) setups.push(s4);
          }
        }
      }

      pushStatus(
        "mod_dj_lag_sp",
        d4,
        nyNow.nyHm >= 690 && nyNow.nyHm <= 935,
        "11:30-15:30 NY",
        rthReady && Number.isFinite(lastZ120)
          ? `RTH z120=${rnd(lastZ120, 2)} (|z|>=2.3 vs SP500)`
          : `Warming up RTH DJ30/SP500 M5 (${commonLen}/350)`
      );
    }
  }

  // --------------------------------------------------------------------------
  // M1 MICROSTRUCTURE SLEEVES (MV3 SP500, MV5 DJ30, MV6 NAS100, MV7 XAUUSD)
  // --------------------------------------------------------------------------
  const m1 = (master.M1 || []).filter((b) => {
    const d = getEetDayOfWeek(b.t);
    return d !== 0 && d !== 6 && b.t + 60 <= nowSec + 1;
  });

  if (sym === "SP500") {
    let d3 = 0;
    let orRatNote = `Warming M1 (${m1.length})`;
    if (d1.length >= 11 && m1.length >= 1500) {
      let dPtr = -1;
      let curNd = "";
      let oh = -1e18;
      let ol = 1e18;
      const orHist = [];
      let cand = null;

      for (let i = 30; i < m1.length; i++) {
        const b = m1[i];
        const cts = b.t + 60;
        while (dPtr + 1 < d1.length && d1[dPtr + 1].endSec <= cts) dPtr++;
        const { nyHm, nyDate, isEarlyClose } = getNyHmAndDate(b.t);
        if (nyDate !== curNd) {
          if (oh > -1e17 && dPtr >= 0 && atr10[dPtr] > 0) orHist.push((oh - ol) / atr10[dPtr]);
          curNd = nyDate;
          oh = -1e18;
          ol = 1e18;
        }
        if (nyHm >= 570 && nyHm < 600) {
          if (b.high > oh) oh = b.high;
          if (b.low < ol) ol = b.low;
        }
        if (i === m1.length - 1 || (enforceRecency && nowSec - cts >= 0 && nowSec - cts < 300) || !enforceRecency) {
          if (dPtr >= 0 && !isEarlyClose && nyHm % 5 === 4 && nyHm >= 600 && nyHm <= 870 && oh > -1e17) {
            const aS = atr10[dPtr];
            const medOr = medianLast(orHist, 20, 7);
            if (aS > 0 && Number.isFinite(medOr)) {
              const orRat = ((oh - ol) / aS) / Math.max(medOr, 1e-4);
              orRatNote = `OR=${rnd(orRat, 2)}x med20 (${orHist.length}d)`;
              if (orRat <= 0.78) {
                let l15 = Infinity;
                let h15 = -Infinity;
                for (let j = i - 15; j <= i - 1; j++) {
                  if (m1[j].low < l15) l15 = m1[j].low;
                  if (m1[j].high > h15) h15 = m1[j].high;
                }
                const er30 = calcEr30(m1, i);
                if (er30 >= 0.35) {
                  let dir3 = 0;
                  if (b.close > oh && l15 <= oh) dir3 = 1;
                  else if (b.close < ol && h15 >= ol) dir3 = -1;
                  if (dir3 !== 0) cand = { b, cts, dir: dir3, aS, orRat, er30 };
                }
              }
            }
          }
        }
      }

      if (
        cand &&
        allow("mod_sp_narrow_or") &&
        canFireBar(recentIdx, "mod_sp_narrow_or", cand.b.t, 120, enforceRecency, nowSec, cand.cts)
      ) {
        d3 = cand.dir;
        const s3 = makeModernSetup({
          symbol: sym,
          dir: d3,
          modelId: "mod_sp_narrow_or",
          closePrice: cand.b.close,
          dist: 0.28 * cand.aS,
          spread,
          digits,
          currentPrice,
          closeAtEetMinutes: calcCloseAtEetMin(cand.cts, 965),
          cooldownMin: 120,
          signalBarTime: cand.b.t,
          signalDayKey: getTradingDayKey(cand.cts),
          biasContext: { orRat: rnd(cand.orRat, 2), er30: rnd(cand.er30, 2) },
        });
        if (s3) setups.push(s3);
      }
      if (orRatNote.startsWith("Warming")) {
        orRatNote = orHist.length >= 7 ? `Standby OR20 (${orHist.length}d)` : `Warming OR (${orHist.length}/7d)`;
      }
    }
    pushStatus("mod_sp_narrow_or", d3, nyNow.nyHm >= 600 && nyNow.nyHm <= 875, "10:00-14:30 NY", orRatNote);
  }

  if (sym === "DJ30") {
    let d5 = 0;
    let gapNote = `Warming M1 (${m1.length})`;
    if (d1.length >= 11 && m1.length >= 1500) {
      let dPtr = -1;
      let curNd = "";
      let zGapToday = NaN;
      let gapCaptured = false;
      const gapHist = [];
      let cand = null;

      for (let i = 5; i < m1.length; i++) {
        const b = m1[i];
        const cts = b.t + 60;
        while (dPtr + 1 < d1.length && d1[dPtr + 1].endSec <= cts) dPtr++;
        const { nyHm, nyDate, isEarlyClose } = getNyHmAndDate(b.t);
        if (nyDate !== curNd) {
          curNd = nyDate;
          zGapToday = NaN;
          gapCaptured = false;
        }
        if (!gapCaptured && nyHm >= 570 && nyHm <= 575 && dPtr >= 0 && atr10[dPtr] > 0) {
          gapCaptured = true;
          const g = (b.open - d1[dPtr].close) / atr10[dPtr];
          const gsd = stdLast(gapHist, 20, 10);
          zGapToday = Number.isFinite(gsd) ? g / Math.max(gsd, 0.05) : NaN;
          gapHist.push(g);
        }
        if (i === m1.length - 1 || (enforceRecency && nowSec - cts >= 0 && nowSec - cts < 300) || !enforceRecency) {
          if (Number.isFinite(zGapToday)) gapNote = `zGap=${rnd(zGapToday, 2)} (${gapHist.length}d)`;
          if (dPtr >= 0 && nyHm % 5 === 4 && nyHm >= 580 && nyHm <= 625 && Number.isFinite(zGapToday) && Math.abs(zGapToday) >= 1.5) {
            const h3 = Math.max(m1[i - 3].high, m1[i - 2].high, m1[i - 1].high);
            const l3 = Math.min(m1[i - 3].low, m1[i - 2].low, m1[i - 1].low);
            let dir5 = 0;
            if (zGapToday >= 1.5 && b.close < l3) dir5 = -1;
            else if (zGapToday <= -1.5 && b.close > h3) dir5 = 1;
            if (dir5 !== 0) cand = { b, cts, dir: dir5, aD: atr10[dPtr], isEarlyClose, zGapToday };
          }
        }
      }

      if (
        cand &&
        allow("mod_dj_zgap_fade") &&
        canFireBar(recentIdx, "mod_dj_zgap_fade", cand.b.t, 240, enforceRecency, nowSec, cand.cts)
      ) {
        d5 = cand.dir;
        const s5 = makeModernSetup({
          symbol: sym,
          dir: d5,
          modelId: "mod_dj_zgap_fade",
          closePrice: cand.b.close,
          dist: 0.24 * cand.aD,
          spread,
          digits,
          currentPrice,
          closeAtEetMinutes: calcCloseAtEetMin(cand.cts, cand.isEarlyClose ? 770 : 965),
          cooldownMin: 240,
          signalBarTime: cand.b.t,
          signalDayKey: getTradingDayKey(cand.cts),
          biasContext: { zGap: rnd(cand.zGapToday, 2) },
        });
        if (s5) setups.push(s5);
      }
      if (gapNote.startsWith("Warming")) {
        gapNote = gapHist.length >= 10 ? `Standby zGap (${gapHist.length}d)` : `Warming Gap (${gapHist.length}/10d)`;
      }
    }
    pushStatus("mod_dj_zgap_fade", d5, nyNow.nyHm >= 580 && nyNow.nyHm <= 630, "09:40-10:25 NY", gapNote);
  }

  if (sym === "NAS100") {
    let d6 = 0;
    let twNote = `Warming M1 (${m1.length})`;
    if (d1.length >= 11 && m1.length >= 1500) {
      let dPtr = -1;
      let curNd = "";
      let twSum = 0;
      let twCnt = 0;
      let prevB15 = -1;
      let lastDtwInBucket = NaN;
      const todBuckets = Array.from({ length: 96 }, () => []);
      let cand = null;

      for (let i = 5; i < m1.length; i++) {
        const b = m1[i];
        const cts = b.t + 60;
        while (dPtr + 1 < d1.length && d1[dPtr + 1].endSec <= cts) dPtr++;
        const { nyHm, nyDate, isEarlyClose } = getNyHmAndDate(b.t);
        const b15 = Math.floor(nyHm / 15);
        if (nyDate !== curNd || b15 !== prevB15) {
          if (prevB15 >= 0 && Number.isFinite(lastDtwInBucket)) todBuckets[prevB15].push(lastDtwInBucket);
          prevB15 = b15;
          lastDtwInBucket = NaN;
        }
        if (nyDate !== curNd) {
          curNd = nyDate;
          twSum = 0;
          twCnt = 0;
        }
        if (nyHm >= 570) {
          twSum += b.close;
          twCnt++;
        }
        const tw = twCnt > 0 ? twSum / twCnt : NaN;
        if (Number.isFinite(tw)) lastDtwInBucket = Math.abs(b.close - tw);

        if (i === m1.length - 1 || (enforceRecency && nowSec - cts >= 0 && nowSec - cts < 300) || !enforceRecency) {
          if (dPtr >= 0 && !isEarlyClose && nyHm % 5 === 4 && nyHm >= 840 && nyHm <= 935 && Number.isFinite(tw)) {
            const sc = todMean(todBuckets[b15], 20, 7);
            if (Number.isFinite(sc) && atr10[dPtr] > 0) {
              const ztw = (b.close - tw) / Math.max(sc, 1e-7);
              twNote = `zTWAP=${rnd(ztw, 2)} (${todBuckets[b15].length}d)`;
              if (Math.abs(ztw) >= 1.7) {
                const h3 = Math.max(m1[i - 3].high, m1[i - 2].high, m1[i - 1].high);
                const l3 = Math.min(m1[i - 3].low, m1[i - 2].low, m1[i - 1].low);
                let dir6 = 0;
                if (ztw >= 1.7 && b.close < l3) dir6 = -1;
                else if (ztw <= -1.7 && b.close > h3) dir6 = 1;
                if (dir6 !== 0) cand = { b, cts, dir: dir6, aN: atr10[dPtr], ztw };
              }
            }
          }
        }
      }

      if (
        cand &&
        allow("mod_nas_moc_ztwap") &&
        canFireBar(recentIdx, "mod_nas_moc_ztwap", cand.b.t, 120, enforceRecency, nowSec, cand.cts)
      ) {
        d6 = cand.dir;
        const s6 = makeModernSetup({
          symbol: sym,
          dir: d6,
          modelId: "mod_nas_moc_ztwap",
          closePrice: cand.b.close,
          dist: 0.26 * cand.aN,
          spread,
          digits,
          currentPrice,
          closeAtEetMinutes: calcCloseAtEetMin(cand.cts, 965),
          cooldownMin: 120,
          signalBarTime: cand.b.t,
          signalDayKey: getTradingDayKey(cand.cts),
          biasContext: { zTwap: rnd(cand.ztw, 2) },
        });
        if (s6) setups.push(s6);
      }
      if (twNote.startsWith("Warming")) {
        twNote = "Standby 20d TWAP (14:00-15:35 NY)";
      }
    }
    pushStatus("mod_nas_moc_ztwap", d6, nyNow.nyHm >= 840 && nyNow.nyHm <= 940, "14:00-15:35 NY", twNote);
  }

  if (sym === "XAUUSD") {
    let d7 = 0;
    let xNote = `Warming M1 (${m1.length})`;
    if (d1.length >= 11 && m1.length >= 1500) {
      let dPtr = -1;
      let curNd = "";
      let prevB15 = -1;
      let lastAbs45 = NaN;
      const todBuckets = Array.from({ length: 96 }, () => []);
      let cand = null;

      for (let i = 45; i < m1.length; i++) {
        const b = m1[i];
        const cts = b.t + 60;
        while (dPtr + 1 < d1.length && d1[dPtr + 1].endSec <= cts) dPtr++;
        const { nyHm, nyDate } = getNyHmAndDate(b.t);
        const b15 = Math.floor(nyHm / 15);
        if (nyDate !== curNd || b15 !== prevB15) {
          if (prevB15 >= 0 && Number.isFinite(lastAbs45)) todBuckets[prevB15].push(lastAbs45);
          prevB15 = b15;
          lastAbs45 = NaN;
        }
        if (nyDate !== curNd) curNd = nyDate;
        const logr = Math.log(Math.max(b.close, 1e-6) / Math.max(m1[i - 45].close, 1e-6));
        lastAbs45 = Math.abs(logr);

        if (i === m1.length - 1 || (enforceRecency && nowSec - cts >= 0 && nowSec - cts < 300) || !enforceRecency) {
          const lonHm = getLonHm(b.t);
          if (dPtr >= 0 && nyHm % 5 === 4 && lonHm >= 900 && lonHm <= 960) {
            const sc = todMean(todBuckets[b15], 20, 7);
            if (Number.isFinite(sc) && atr10[dPtr] > 0) {
              const zt = logr / Math.max(sc, 1e-7);
              const er30 = calcEr30(m1, i);
              xNote = `z45m=${rnd(zt, 2)} ER=${rnd(er30, 2)} (${todBuckets[b15].length}d)`;
              if (Math.abs(zt) >= 1.7 && er30 >= 0.34) {
                const h3 = Math.max(m1[i - 3].high, m1[i - 2].high, m1[i - 1].high);
                const l3 = Math.min(m1[i - 3].low, m1[i - 2].low, m1[i - 1].low);
                let dir7 = 0;
                if (zt >= 1.7 && b.close > h3) dir7 = 1;
                else if (zt <= -1.7 && b.close < l3) dir7 = -1;
                if (dir7 !== 0) cand = { b, cts, dir: dir7, aX: atr10[dPtr], zt, er30 };
              }
            }
          }
        }
      }

      if (
        cand &&
        allow("mod_xau_tod_pmfix") &&
        canFireBar(recentIdx, "mod_xau_tod_pmfix", cand.b.t, 120, enforceRecency, nowSec, cand.cts)
      ) {
        d7 = cand.dir;
        const s7 = makeModernSetup({
          symbol: sym,
          dir: d7,
          modelId: "mod_xau_tod_pmfix",
          closePrice: cand.b.close,
          dist: 0.28 * cand.aX,
          spread,
          digits,
          currentPrice,
          closeAtEetMinutes: calcCloseAtEetMin(cand.cts, 1005),
          cooldownMin: 120,
          signalBarTime: cand.b.t,
          signalDayKey: getTradingDayKey(cand.cts),
          biasContext: { z45m: rnd(cand.zt, 2), er30: rnd(cand.er30, 2) },
        });
        if (s7) setups.push(s7);
      }
      if (xNote.startsWith("Warming")) {
        xNote = "Standby PM-Fix ToD (15:00-16:00 Lon)";
      }
    }
    pushStatus("mod_xau_tod_pmfix", d7, lonNowHm >= 900 && lonNowHm <= 965, "15:00-16:00 Lon", xNote);
  }

  return { setups, modelStatuses: statuses, dAtr10: rnd(curAtr, digits) };
}
