// lib/autonomous/portfolioModels.js
//
// Live Production Stateless Evaluator & Registry for the Multi-Asset Portfolio:
//   - XAUUSD v2 (5 models): xau_h1_3bar_pb, xau_h4_don10_bo, xau_comex_1545_wide, xau_d1_rsi2_long, xau_h1_don10_bull_br22
//   - BTCUSD v1 (4 models, asymmetric BUY-only on H1 squeeze & 17:00 NY cont; disabled by default):
//       btc_struct_grind_disp, btc_d1_nr4_bo_wkdy, btc_h1_sqz_bo_d1, btc_1700_ny_cont_d1
//   - NAS100 Bidirectional (2 models; disabled by default): ix_1800_3bar_pb_mtf, ix_1700_struct_rev
//
// Strict invariants:
//   1. Causal closed bars ONLY (barOpen + tfSec <= nowSec). Never reads forming candles.
//   2. Strictly Europe/Athens (EET/EEST) session/day math via lib/time.js.
//   3. Zero mutable in-memory reliance: bar/day/spacing deduplication inspects persisted recentTrades.
//   4. Execution defaults preserve validated 3-tier ladder [1.5R (40%), 2.5R (30%), 4.0R (30%)] or pure bracket (e.g. 2.2R) & market entries.

import { avgRange } from "../patterns/core.js";
import { liquidityMap } from "../bias/liquidity.js";
import { detectSetup } from "../bias/playbook.js";
import { grindThenDisplacement } from "../bias/reversals.js";
import { getEetDayOfWeek, getEetTime, getTradingDayKey } from "../time.js";
import { getCurrentTimeSlot } from "./timeslots.js";
import { canonOf } from "./symbols.js";
import {
  MODERN_ADAPTIVE_V2_DEFINITIONS,
  MODERN_ADAPTIVE_V2_SYMBOLS,
  evalModernAdaptiveV2ForSymbol,
} from "./modernAdaptiveV2.js";

export const RECOMMENDED_PORTFOLIO_UNIVERSE = ["XAUUSD", "SP500", "DJ30", "NAS100", "BTCUSD"];

export const PORTFOLIO_MODEL_DEFINITIONS = {
  xau_h1_3bar_pb: {
    id: "xau_h1_3bar_pb",
    code: "XG1",
    name: "XAU H1 3-Bar Pullback",
    shortName: "XAU H1 PB",
    badge: "XG1 · XAU H1 PB",
    asset: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    timeframe: "H1",
    holdMode: "Multi-day",
    directionMode: "Bidirectional",
    minRR: 1.5,
    targetRR: 4.0,
    partialTargets: [1.5, 2.5, 4.0],
    priority: 1,
    defaultEnabled: true,
    portfolioGroup: "xau_v2",
    description: "D1+H4 trend aligned H1 3-bar pullback reclaim during 08:00-19:00 EET (0.65-1.25x D1 ATR SL).",
  },
  xau_h4_don10_bo: {
    id: "xau_h4_don10_bo",
    code: "XG2",
    name: "XAU H4 Donchian-10 Breakout",
    shortName: "XAU H4 Don10",
    badge: "XG2 · XAU DON10",
    asset: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    timeframe: "H1",
    holdMode: "Multi-day",
    directionMode: "Bidirectional",
    minRR: 1.5,
    targetRR: 4.0,
    partialTargets: [1.5, 2.5, 4.0],
    priority: 2,
    defaultEnabled: true,
    portfolioGroup: "xau_v2",
    description: "H1 displacement close outside prior 10 closed H4 bars in strict D1 EMA20/EMA50 trend.",
  },
  xau_comex_1545_wide: {
    id: "xau_comex_1545_wide",
    code: "XG3",
    name: "XAU COMEX 15:45 Continuation",
    shortName: "XAU COMEX 15:45",
    badge: "XG3 · COMEX",
    asset: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    timeframe: "M15",
    holdMode: "Multi-day",
    directionMode: "Bidirectional",
    minRR: 1.5,
    targetRR: 4.0,
    partialTargets: [1.5, 2.5, 4.0],
    priority: 3,
    defaultEnabled: true,
    portfolioGroup: "xau_v2",
    description: "COMEX open 15:45 EET M15 strong body displacement aligned with D1 trend (0.65x D1 ATR SL).",
  },
  xau_d1_rsi2_long: {
    id: "xau_d1_rsi2_long",
    code: "XG4",
    name: "XAU D1 RSI(2) Pullback Long",
    shortName: "XAU D1 RSI2",
    badge: "XG4 · XAU RSI2",
    asset: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    timeframe: "H1",
    holdMode: "Multi-day",
    directionMode: "Long Only",
    minRR: 1.5,
    targetRR: 4.0,
    partialTargets: [1.5, 2.5, 4.0],
    priority: 4,
    defaultEnabled: true,
    portfolioGroup: "xau_v2",
    description: "09:00 EET H1 close long entry when daily close > D1 EMA50 and D1 RSI(2) < 15.",
  },
  xau_h1_don10_bull_br22: {
    id: "xau_h1_don10_bull_br22",
    code: "XG5",
    name: "XAU H1 Donchian-10 Breakout (2.2R)",
    shortName: "XAU H1 Don10 BR",
    badge: "XG5 · XAU DON10 BR",
    asset: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    timeframe: "H1",
    holdMode: "Multi-day",
    directionMode: "Long Only",
    minRR: 2.2,
    targetRR: 2.2,
    partialTargets: [2.2],
    pureBracket: true,
    priority: 5,
    defaultEnabled: true,
    portfolioGroup: "xau_v2",
    description: "09:00-20:00 EET fresh H1 close above prior 10-bar high in D1 EMA20>EMA50 bull regime (0.65x D1 ATR SL · Pure 2.2R Bracket).",
  },
  btc_struct_grind_disp: {
    id: "btc_struct_grind_disp",
    code: "BT1",
    name: "BTC Grind -> Displacement",
    shortName: "BTC Grind-Disp",
    badge: "BT1 · BTC GRIND",
    asset: "BTCUSD",
    canonicalSymbol: "BTCUSD",
    timeframe: "M15",
    holdMode: "Intraday (22:45 EET)",
    directionMode: "Bidirectional",
    minRR: 1.5,
    targetRR: 4.0,
    partialTargets: [1.5, 2.5, 4.0],
    priority: 5,
    defaultEnabled: false,
    portfolioGroup: "btc_v1",
    description: "Structural compression grind breakout displacement inside active killzones on M15 (22:45 EET EOD exit).",
  },
  btc_d1_nr4_bo_wkdy: {
    id: "btc_d1_nr4_bo_wkdy",
    code: "BT2",
    name: "BTC D1 NR4 PDH/PDL Breakout",
    shortName: "BTC D1 NR4",
    badge: "BT2 · BTC NR4",
    asset: "BTCUSD",
    canonicalSymbol: "BTCUSD",
    timeframe: "M15",
    holdMode: "Multi-day",
    directionMode: "Bidirectional",
    minRR: 1.5,
    targetRR: 4.0,
    partialTargets: [1.5, 2.5, 4.0],
    priority: 6,
    defaultEnabled: false,
    portfolioGroup: "btc_v1",
    description: "Narrowest 4-day daily range expansion breaking PDH/PDL on M15 displacement in D1 trend.",
  },
  btc_h1_sqz_bo_d1: {
    id: "btc_h1_sqz_bo_d1",
    code: "BT3",
    name: "BTC H1 BB Squeeze Breakout (Long)",
    shortName: "BTC H1 Sqz",
    badge: "BT3 · BTC SQZ",
    asset: "BTCUSD",
    canonicalSymbol: "BTCUSD",
    timeframe: "H1",
    holdMode: "Multi-day",
    directionMode: "Long Only",
    minRR: 1.5,
    targetRR: 4.0,
    partialTargets: [1.5, 2.5, 4.0],
    priority: 7,
    defaultEnabled: false,
    portfolioGroup: "btc_v1",
    description: "Bottom-quartile 120-bar H1 Bollinger bandwidth squeeze upside breakout in D1 uptrend.",
  },
  btc_1700_ny_cont_d1: {
    id: "btc_1700_ny_cont_d1",
    code: "BT4",
    name: "BTC 17:00 NY Open Cont (Long)",
    shortName: "BTC 17:00 NY",
    badge: "BT4 · BTC 17:00",
    asset: "BTCUSD",
    canonicalSymbol: "BTCUSD",
    timeframe: "M15",
    holdMode: "Multi-day",
    directionMode: "Long Only",
    minRR: 1.5,
    targetRR: 4.0,
    partialTargets: [1.5, 2.5, 4.0],
    priority: 8,
    defaultEnabled: false,
    portfolioGroup: "btc_v1",
    description: "17:00 EET NY cash open M15 bullish displacement aligned with D1 uptrend (long-only asymmetric edge).",
  },
  ix_1800_3bar_pb_mtf: {
    id: "ix_1800_3bar_pb_mtf",
    code: "IX1",
    name: "NAS100 18:00-21:30 3-Bar Pullback",
    shortName: "NAS 18:00 PB",
    badge: "IX1 · NAS 18:00",
    asset: "NAS100",
    canonicalSymbol: "NAS100",
    timeframe: "M15",
    holdMode: "Multi-day",
    directionMode: "Bidirectional",
    minRR: 1.5,
    targetRR: 4.0,
    partialTargets: [1.5, 2.5, 4.0],
    priority: 9,
    defaultEnabled: false,
    portfolioGroup: "nas100_v1",
    description: "D1+H1 aligned M15 3-bar pullback reclaim during NY prime RTH window (18:00-21:30 EET).",
  },
  ix_1700_struct_rev: {
    id: "ix_1700_struct_rev",
    code: "IX2",
    name: "NAS100 17:00 Structural Sweep MSS",
    shortName: "NAS 17:00 MSS",
    badge: "IX2 · NAS 17:00",
    asset: "NAS100",
    canonicalSymbol: "NAS100",
    timeframe: "M15",
    holdMode: "Intraday (22:45 EET)",
    directionMode: "Bidirectional",
    minRR: 1.5,
    targetRR: 4.0,
    partialTargets: [1.5, 2.5, 4.0],
    priority: 10,
    defaultEnabled: false,
    portfolioGroup: "nas100_v1",
    description: "Grade-A liquidity sweep + M15 MSS reversal during 17:00-18:00 EET NY equity opening rotation (22:45 EET EOD exit).",
  },
  ...MODERN_ADAPTIVE_V2_DEFINITIONS,
};

export const PORTFOLIO_MODEL_IDS = Object.keys(PORTFOLIO_MODEL_DEFINITIONS);

export function isPortfolioModelId(modelId) {
  return Boolean(modelId && PORTFOLIO_MODEL_DEFINITIONS[modelId]);
}

export function getDefaultPortfolioModelsMap() {
  return Object.fromEntries(
    PORTFOLIO_MODEL_IDS.map((id) => [id, PORTFOLIO_MODEL_DEFINITIONS[id]?.defaultEnabled !== false])
  );
}

export function isPortfolioModelEnabled(modelId, cfg = {}) {
  const def = PORTFOLIO_MODEL_DEFINITIONS[modelId];
  if (!def) return false;
  if (cfg?.portfolioModels && modelId in cfg.portfolioModels) {
    return cfg.portfolioModels[modelId] !== false;
  }
  if (cfg?.enabledModels && modelId in cfg.enabledModels) {
    return cfg.enabledModels[modelId] !== false;
  }
  return def.defaultEnabled !== false;
}

function rnd(v, d = 2) {
  return Number(Number(v).toFixed(d));
}

function bodyPct(b) {
  const r = b.high - b.low;
  return r > 0 ? Math.abs(b.close - b.open) / r : 0;
}

function calcEmaSeries(bars, span) {
  const k = 2 / (span + 1);
  let e = null;
  const out = [];
  for (let i = 0; i < bars.length; i++) {
    const c = bars[i].close;
    e = e == null ? c : (c * k + e * (1 - k));
    out.push(e);
  }
  return out;
}

function medianArr(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
}

function calcRsi2Last(closes) {
  if (closes.length < 15) return NaN;
  let avgG = 0;
  let avgL = 0;
  for (let i = Math.max(1, closes.length - 30); i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = 0.5 * (d > 0 ? d : 0) + 0.5 * avgG;
    avgL = 0.5 * (d < 0 ? -d : 0) + 0.5 * avgL;
  }
  if (avgL < 1e-8) return 100;
  return 100 - 100 / (1 + avgG / avgL);
}

function calcAtr14(bars) {
  if (bars.length < 15) return 0;
  let sum = 0;
  for (let i = bars.length - 14; i < bars.length; i++) {
    const b = bars[i];
    const pb = bars[i - 1];
    sum += Math.max(b.high - b.low, Math.abs(b.high - pb.close), Math.abs(b.low - pb.close));
  }
  return sum / 14;
}

function calcD1Atr10Smoothed(d1Bars) {
  if (d1Bars.length < 11) return 0;
  let sum = 0;
  const initLen = Math.min(10, d1Bars.length);
  for (let i = 1; i < initLen; i++) {
    const b = d1Bars[i];
    const pc = d1Bars[i - 1].close;
    sum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  let atr = initLen > 1 ? sum / (initLen - 1) : (d1Bars[0].high - d1Bars[0].low);
  for (let i = initLen; i < d1Bars.length; i++) {
    const b = d1Bars[i];
    const pc = d1Bars[i - 1].close;
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    atr = atr * 0.9 + tr * 0.1;
  }
  return atr;
}

function bbWidthAt(bars, endIdx, period = 20) {
  if (endIdx < period - 1) return NaN;
  let s = 0;
  for (let i = endIdx - period + 1; i <= endIdx; i++) s += bars[i].close;
  const m = s / period;
  if (!(m > 0)) return NaN;
  let v = 0;
  for (let i = endIdx - period + 1; i <= endIdx; i++) {
    const d = bars[i].close - m;
    v += d * d;
  }
  return (4 * Math.sqrt(v / period)) / m;
}

function normalizeClosedSeries(rawBars, tfSec, nowSec) {
  if (!Array.isArray(rawBars) || rawBars.length === 0) return [];
  const lastRaw = rawBars[rawBars.length - 1];
  if (
    lastRaw?.closed === true &&
    lastRaw?.timestampSemantics === "UTC_INSTANT" &&
    Number.isFinite(lastRaw.t) &&
    lastRaw.t > 0
  ) {
    let end = rawBars.length;
    if (nowSec > 0) {
      while (end > 0) {
        const b = rawBars[end - 1];
        const cs = Number.isFinite(Number(b?.closeTime)) ? Number(b.closeTime) : (Number(b.t) + tfSec);
        if (cs <= nowSec + 1) break;
        end--;
      }
    }
    return end === rawBars.length ? rawBars : rawBars.slice(0, end);
  }
  const dedup = new Map();
  for (const raw of rawBars) {
    const t = Number(raw?.t ?? raw?.time);
    const open = Number(raw?.open ?? raw?.o);
    const high = Number(raw?.high ?? raw?.h);
    const low = Number(raw?.low ?? raw?.l);
    const close = Number(raw?.close ?? raw?.c);
    if (!Number.isFinite(t) || ![open, high, low, close].every((n) => Number.isFinite(n) && n > 0)) continue;
    const closeSec = Number.isFinite(Number(raw?.closeTime)) ? Number(raw.closeTime) : (t + tfSec);
    // Strict causal gate: never leak forming candles whose closeTime is in the future
    if (nowSec > 0 && closeSec > nowSec + 1) continue;
    dedup.set(t, { t, time: t, closeTime: closeSec, open, high, low, close, v: Number(raw?.v ?? raw?.tick_volume ?? 0) });
  }
  return [...dedup.values()].sort((a, b) => a.t - b.t);
}

function buildGeom({ dir, entry, rawSl, minRisk, maxRisk, spread, maxSpreadRatio, digits, targetRR = 4.0 }) {
  let dist = dir === 1 ? (entry - rawSl) : (rawSl - entry);
  if (!(dist > 0)) dist = minRisk;
  dist = Math.min(maxRisk, Math.max(minRisk, dist));
  if (!(dist > 0) || (spread / dist > maxSpreadRatio)) return null;
  return {
    entry: rnd(entry, digits),
    sl: rnd(entry - dir * dist, digits),
    tp: rnd(entry + dir * dist * targetRR, digits),
    dist,
    targetRR,
  };
}

function computeD1Context(d1Bars) {
  if (!Array.isArray(d1Bars) || d1Bars.length < 51) return null;
  const d1Slice = d1Bars.slice(-180);
  const e20 = calcEmaSeries(d1Slice, 20).at(-1);
  const e50 = calcEmaSeries(d1Slice, 50).at(-1);
  const rsi2 = calcRsi2Last(d1Slice.map((b) => b.close));
  const atrBars = d1Slice.slice(-11);
  let trSum = 0;
  for (let k = 1; k < atrBars.length; k++) {
    const b = atrBars[k];
    const pc = atrBars[k - 1].close;
    trSum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  const dAtr10 = atrBars.length > 1 ? trSum / (atrBars.length - 1) : 0;
  const dAtr10Smoothed = calcD1Atr10Smoothed(d1Bars.slice(-220));
  const lastD = d1Slice.at(-1);
  const rngs4 = d1Slice.slice(-4).map((b) => b.high - b.low);
  const isNr4 = rngs4.length === 4 && (lastD.high - lastD.low) <= Math.min(...rngs4) + 1e-9;
  if (!(dAtr10 > 0) || !Number.isFinite(e20) || !Number.isFinite(e50)) return null;
  return {
    pdh: lastD.high,
    pdl: lastD.low,
    pdc: lastD.close,
    e20,
    e50,
    rsi2,
    dAtr10,
    dAtr10Smoothed: dAtr10Smoothed > 0 ? dAtr10Smoothed : dAtr10,
    isNr4,
    up: lastD.close > e20 && e20 > e50,
    down: lastD.close < e20 && e20 < e50,
  };
}

function buildRecentIndex(recentTrades = [], canonSym) {
  const byModelBar = new Set();
  const byModelDay = new Set();
  const lastBarByModel = new Map();

  for (const t of recentTrades || []) {
    if (canonOf(t.symbol || t.canonicalSymbol) !== canonSym) continue;
    const mId = t.modelId || t.entryModel?.id;
    if (!mId) continue;
    const barTime = Number(t.levelDetails?.signalBarTime || t.evidence?.signalBarTime || 0);
    if (barTime > 0) {
      byModelBar.add(`${mId}:${barTime}`);
      const prev = lastBarByModel.get(mId) || 0;
      if (barTime > prev) lastBarByModel.set(mId, barTime);
    }
    const dayKey = t.levelDetails?.signalDayKey || t.evidence?.signalDayKey || (
      barTime > 0
        ? getTradingDayKey(barTime)
        : (t.createdAt ? getTradingDayKey(Math.floor(new Date(t.createdAt).getTime() / 1000)) : null)
    );
    if (dayKey) byModelDay.add(`${mId}:${dayKey}`);
  }
  return {
    hasBar: (mId, t) => byModelBar.has(`${mId}:${t}`),
    hasDay: (mId, dk) => Boolean(dk && byModelDay.has(`${mId}:${dk}`)),
    lastBarTime: (mId) => lastBarByModel.get(mId) ?? -1,
  };
}

function makePortfolioSetup({
  symbol,
  dir,
  modelId,
  tf,
  currentPrice,
  geom,
  digits,
  closeAtEetMinutes = 0,
  cooldown = 120,
  usePartials,
  targetRR,
  pureBracket,
  signalBarTime,
  signalDayKey,
  biasContext = {},
}) {
  const def = PORTFOLIO_MODEL_DEFINITIONS[modelId] || {};
  const isPureBracket = Boolean(pureBracket ?? def.pureBracket);
  const usePartialExits = !isPureBracket && (usePartials ?? true);
  const resolvedRR = Number(targetRR || geom.targetRR || def.targetRR || 4.0);
  const tp1 = rnd(geom.entry + dir * geom.dist * 1.5, digits);
  const tp2 = rnd(geom.entry + dir * geom.dist * 2.5, digits);
  const tpFinal = (!usePartialExits && Number.isFinite(geom.tp) && Number(geom.targetRR) === resolvedRR)
    ? geom.tp
    : rnd(geom.entry + dir * geom.dist * resolvedRR, digits);
  const allowWeekendHold = closeAtEetMinutes === 0;
  const metaName = def.name || modelId;
  const metaBadge = def.badge || modelId;

  const customTargets = usePartialExits
    ? [
        { id: "tp1", price: tp1, fraction: 0.40, rr: 1.5, kind: "partial_tp1", name: "Portfolio TP1 (+1.5R · 40%)" },
        { id: "tp2", price: tp2, fraction: 0.30, rr: 2.5, kind: "partial_tp2", name: "Portfolio TP2 (+2.5R · 30%)" },
        { id: "runner", price: tpFinal, fraction: 0.30, rr: resolvedRR, kind: "target", name: `Portfolio Runner (+${resolvedRR.toFixed(1)}R · 30%)` },
      ]
    : [
        { id: "tp1", price: tpFinal, fraction: 1.0, rr: resolvedRR, kind: "target", name: `Portfolio Bracket (+${resolvedRR.toFixed(1)}R · 100%)` },
      ];

  const staged = {
    entry: geom.entry,
    sl: geom.sl,
    tp: tpFinal,
    targetRR: resolvedRR,
    tf,
    modelId,
    entryOrderType: "market",
    orderType: "market",
    pendingExpiryMinutes: 5,
    closeAtEetMinutes,
    allowWeekendHold,
    cooldownMinutes: cooldown,
    lossCooldownMinutes: cooldown,
    respectCustomTargets: true,
    skipPropTargetResolver: true,
    skipLegacyPreEntry: true,
    skipRevalidation: true,
    skipMicroBarWickCheck: true,
    skipMitigatedFriction: true,
    signalBarTime,
    signalDayKey,
    expiresAt: null,
    pureBracket: isPureBracket,
    usePartialExits,
    targets: customTargets,
    evidence: {
      portfolioModel: true,
      portfolioGroup: def.portfolioGroup || "portfolio",
      usePartialExits,
      pureBracket: isPureBracket,
      signalBarTime,
      signalDayKey,
      ...biasContext,
    },
  };

  return {
    symbol,
    canonicalSymbol: symbol,
    tradeableSymbol: symbol,
    permitted: true,
    dir,
    dirLabel: dir === 1 ? "BUY" : "SELL",
    currentPrice,
    opportunityScore: 88,
    rawScore: 88,
    scenario: { id: "day", label: "Day", badge: tf, horizonCode: 2, tf },
    entryModel: { id: modelId, name: metaName, badge: metaBadge, type: def.portfolioGroup || "portfolio" },
    stagedLevel: staged,
    vetoes: [],
    status: "PRIME_QUALIFIED",
    statusReason: isPureBracket
      ? `${metaName} (${tf}) qualified · Pure Bracket @ ${resolvedRR}R.`
      : `${metaName} (${tf}) qualified for instant market execution.`,
  };
}

function buildModelStatus({ modelId, activeDir = 0, inWindow = false, windowLabel = "", conditionNote = "", enabled = true }) {
  const def = PORTFOLIO_MODEL_DEFINITIONS[modelId] || {};
  const state = !enabled
    ? "DISABLED"
    : activeDir !== 0
    ? "TRIGGERED"
    : inWindow
    ? "ACTIVE_WINDOW"
    : "STANDBY";
  return {
    id: modelId,
    code: def.code || modelId,
    name: def.name || modelId,
    shortName: def.shortName || def.name || modelId,
    badge: def.badge || modelId,
    tf: def.timeframe || "M15",
    holdMode: def.holdMode || "Multi-day",
    directionMode: def.directionMode || "Bidirectional",
    state,
    dir: activeDir,
    windowLabel,
    conditionNote,
  };
}

export function getPortfolioAssetModelStatuses(sym, cfg = {}, state = "STANDBY", note = "") {
  return Object.values(PORTFOLIO_MODEL_DEFINITIONS)
    .filter((d) => d.canonicalSymbol === sym || d.asset === sym)
    .map((d) => {
      const enabled = isPortfolioModelEnabled(d.id, cfg);
      return {
        id: d.id,
        code: d.code,
        name: d.name,
        shortName: d.shortName,
        badge: d.badge,
        tf: d.timeframe,
        holdMode: d.holdMode,
        directionMode: d.directionMode,
        state: enabled ? state : "DISABLED",
        dir: 0,
        windowLabel: d.timeframe,
        conditionNote: note || d.description,
      };
    });
}

function evalXauusdPortfolio({ sym, master, nowSec, dayKey, digits, spread, currentPrice, recentIdx, cfg, enforceRecency }) {
  const setups = [];
  const d1Ctx = computeD1Context(master.D1);
  if (!d1Ctx || master.H4.length < 51 || master.H1.length < 10) {
    return {
      setups,
      context: {
        ready: false,
        reason: "Warming up D1/H4/H1 closed history",
        modelStatuses: getPortfolioAssetModelStatuses(sym, cfg, "STANDBY", "Warming up D1/H4/H1 history"),
      },
    };
  }
  const h4Slice = master.H4.slice(-180);
  const h4E20 = calcEmaSeries(h4Slice, 20).at(-1);
  const h4E50 = calcEmaSeries(h4Slice, 50).at(-1);
  const prev10H4 = h4Slice.slice(-11, -1);
  const hh10H4 = Math.max(...prev10H4.map((b) => b.high));
  const ll10H4 = Math.min(...prev10H4.map((b) => b.low));

  const allow = (id) => isPortfolioModelEnabled(id, cfg);
  const h1All = master.H1;
  const h1Bar = h1All.at(-1);
  const h1Fresh = !enforceRecency || (h1Bar && (nowSec - (h1Bar.t + 3600)) <= 1500);
  const nowHm = getEetTime(nowSec).totalMinutes;
  const h4UpCtx = h4Slice.at(-1) ? (h4Slice.at(-1).close > h4E20 && h4E20 > h4E50) : false;
  const h4DownCtx = h4Slice.at(-1) ? (h4Slice.at(-1).close < h4E20 && h4E20 < h4E50) : false;
  const prev10H1 = h1All.slice(-11, -1);
  const hh10H1Ctx = prev10H1.length ? Math.max(...prev10H1.map((b) => b.high)) : null;
  const dirs = { xau_h1_3bar_pb: 0, xau_h4_don10_bo: 0, xau_comex_1545_wide: 0, xau_d1_rsi2_long: 0, xau_h1_don10_bull_br22: 0 };

  if (h1Bar && h1Fresh && h1All.length >= 20) {
    const h1Win = h1All.slice(-151);
    const bar = h1Win.at(-1), p1 = h1Win.at(-2), p2 = h1Win.at(-3);
    const h1Atr = calcAtr14(h1Win);
    if (bar && p1 && p2 && h1Atr > 0) {
      const openHm = getEetTime(bar.t).totalMinutes;
      const bp = bodyPct(bar);
      const dispBull = bar.close > bar.open && bp >= 0.50 && (bar.close - bar.open) >= 0.7 * h1Atr;
      const dispBear = bar.close < bar.open && bp >= 0.50 && (bar.open - bar.close) >= 0.7 * h1Atr;
      const h4Up = bar.close > h4E20 && h4E20 > h4E50;
      const h4Down = bar.close < h4E20 && h4E20 < h4E50;
      const h1Day = getTradingDayKey(bar.t);
      let hh10Cur = -Infinity;
      let hh10Prev = -Infinity;
      if (h1Win.length >= 13) {
        for (let k = h1Win.length - 11; k <= h1Win.length - 2; k++) {
          if (h1Win[k].high > hh10Cur) hh10Cur = h1Win[k].high;
        }
        for (let k = h1Win.length - 12; k <= h1Win.length - 3; k++) {
          if (h1Win[k].high > hh10Prev) hh10Prev = h1Win[k].high;
        }
      }

      // 1. xau_h1_3bar_pb
      if (allow("xau_h1_3bar_pb") && openHm >= 480 && openHm <= 1140 && !recentIdx.hasBar("xau_h1_3bar_pb", bar.t)) {
        const pbBull = d1Ctx.up && h4Up && p1.close < p1.open && p2.close < p2.open && bar.close > p1.high && bar.close > bar.open && bp >= 0.50;
        const pbBear = d1Ctx.down && h4Down && p1.close > p1.open && p2.close > p2.open && bar.close < p1.low && bar.close < bar.open && bp >= 0.50;
        const dir = pbBull ? 1 : (pbBear ? -1 : 0);
        if (dir !== 0) {
          const rawSl = dir === 1 ? Math.min(bar.low, p1.low, p2.low) : Math.max(bar.high, p1.high, p2.high);
          const minR = Math.max(0.65 * d1Ctx.dAtr10, spread * 7.5);
          const geom = buildGeom({ dir, entry: bar.close, rawSl, minRisk: minR, maxRisk: Math.max(minR * 1.3, 1.25 * d1Ctx.dAtr10), spread, maxSpreadRatio: 0.16, digits });
          if (geom) {
            dirs.xau_h1_3bar_pb = dir;
            setups.push(makePortfolioSetup({ symbol: sym, dir, modelId: "xau_h1_3bar_pb", tf: "H1", currentPrice, geom, digits, closeAtEetMinutes: 0, cooldown: 120, signalBarTime: bar.t, signalDayKey: h1Day }));
          }
        }
      }

      // 2. xau_h4_don10_bo
      if (allow("xau_h4_don10_bo") && !recentIdx.hasBar("xau_h4_don10_bo", bar.t)) {
        let dir = 0;
        if (d1Ctx.up && bar.close > hh10H4 && p1.close <= hh10H4 && dispBull) dir = 1;
        else if (d1Ctx.down && bar.close < ll10H4 && p1.close >= ll10H4 && dispBear) dir = -1;
        if (dir !== 0) {
          const r = 0.90 * d1Ctx.dAtr10;
          const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 1.5 * d1Ctx.dAtr10, spread, maxSpreadRatio: 0.16, digits });
          if (geom) {
            dirs.xau_h4_don10_bo = dir;
            setups.push(makePortfolioSetup({ symbol: sym, dir, modelId: "xau_h4_don10_bo", tf: "H1", currentPrice, geom, digits, closeAtEetMinutes: 0, cooldown: 240, signalBarTime: bar.t, signalDayKey: h1Day }));
          }
        }
      }

      // 4. xau_d1_rsi2_long
      if (allow("xau_d1_rsi2_long") && openHm === 540 && d1Ctx.pdc > d1Ctx.e50 && Number.isFinite(d1Ctx.rsi2) && d1Ctx.rsi2 < 15 && !recentIdx.hasDay("xau_d1_rsi2_long", h1Day) && !recentIdx.hasBar("xau_d1_rsi2_long", bar.t)) {
        const r = 0.85 * d1Ctx.dAtr10;
        const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: bar.close - r, minRisk: r, maxRisk: 1.4 * d1Ctx.dAtr10, spread, maxSpreadRatio: 0.16, digits });
        if (geom) {
          dirs.xau_d1_rsi2_long = 1;
          setups.push(makePortfolioSetup({ symbol: sym, dir: 1, modelId: "xau_d1_rsi2_long", tf: "H1", currentPrice, geom, digits, closeAtEetMinutes: 0, cooldown: 240, signalBarTime: bar.t, signalDayKey: h1Day }));
        }
      }

      // 5. xau_h1_don10_bull_br22 (09:00-20:00 EET fresh H1 Donchian-10 breakout · Pure 2.2R Bracket)
      if (
        allow("xau_h1_don10_bull_br22") &&
        openHm >= 540 &&
        openHm <= 1200 &&
        hh10Cur > -Infinity &&
        d1Ctx.e20 > d1Ctx.e50 &&
        bar.close > d1Ctx.e50 &&
        bar.close > hh10Cur &&
        p1.close <= hh10Prev &&
        !recentIdx.hasBar("xau_h1_don10_bull_br22", bar.t)
      ) {
        const minR = Math.max(16 * spread, 0.65 * d1Ctx.dAtr10Smoothed);
        const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: bar.close - minR, minRisk: minR, maxRisk: minR, spread, maxSpreadRatio: 0.125, digits, targetRR: 2.2 });
        if (geom) {
          dirs.xau_h1_don10_bull_br22 = 1;
          setups.push(makePortfolioSetup({
            symbol: sym,
            dir: 1,
            modelId: "xau_h1_don10_bull_br22",
            tf: "H1",
            currentPrice,
            geom,
            digits,
            closeAtEetMinutes: 0,
            cooldown: 120,
            usePartials: false,
            targetRR: 2.2,
            pureBracket: true,
            signalBarTime: bar.t,
            signalDayKey: h1Day,
          }));
        }
      }
    }
  }

  // 3. xau_comex_1545_wide (M15 openHm === 945)
  const m15Bar = master.M15.at(-1);
  const m15Fresh = !enforceRecency || (m15Bar && (nowSec - (m15Bar.t + 900)) <= 600);
  if (allow("xau_comex_1545_wide") && m15Bar && m15Fresh) {
    const openHm = getEetTime(m15Bar.t).totalMinutes;
    const m15Day = getTradingDayKey(m15Bar.t);
    if (openHm === 945 && !recentIdx.hasDay("xau_comex_1545_wide", m15Day) && !recentIdx.hasBar("xau_comex_1545_wide", m15Bar.t) && bodyPct(m15Bar) >= 0.52) {
      let dir = 0;
      if (d1Ctx.up && m15Bar.close > m15Bar.open) dir = 1;
      else if (d1Ctx.down && m15Bar.close < m15Bar.open) dir = -1;
      if (dir !== 0) {
        const r = 0.65 * d1Ctx.dAtr10;
        const geom = buildGeom({ dir, entry: m15Bar.close, rawSl: m15Bar.close - dir * r, minRisk: r, maxRisk: 1.2 * d1Ctx.dAtr10, spread, maxSpreadRatio: 0.16, digits });
        if (geom) {
          dirs.xau_comex_1545_wide = dir;
          setups.push(makePortfolioSetup({ symbol: sym, dir, modelId: "xau_comex_1545_wide", tf: "M15", currentPrice, geom, digits, closeAtEetMinutes: 0, cooldown: 120, signalBarTime: m15Bar.t, signalDayKey: m15Day }));
        }
      }
    }
  }

  const d1TrendLabel = d1Ctx.up ? "D1 Bullish" : d1Ctx.down ? "D1 Bearish" : "D1 Neutral";
  const rsiTxt = Number.isFinite(d1Ctx.rsi2) ? `RSI(2)=${d1Ctx.rsi2.toFixed(1)}` : "RSI(2)=--";
  const modelStatuses = [
    buildModelStatus({
      modelId: "xau_h1_3bar_pb",
      enabled: allow("xau_h1_3bar_pb"),
      activeDir: dirs.xau_h1_3bar_pb,
      inWindow: nowHm >= 480 && nowHm <= 1200 && ((d1Ctx.up && h4UpCtx) || (d1Ctx.down && h4DownCtx)),
      windowLabel: "08:00-19:00 EET",
      conditionNote: `${d1TrendLabel} · H4 ${(h4UpCtx || h4DownCtx) ? "Aligned" : "Mixed"}`,
    }),
    buildModelStatus({
      modelId: "xau_h4_don10_bo",
      enabled: allow("xau_h4_don10_bo"),
      activeDir: dirs.xau_h4_don10_bo,
      inWindow: d1Ctx.up || d1Ctx.down,
      windowLabel: "24h H1 Close",
      conditionNote: `Don10 [${rnd(ll10H4, digits)} - ${rnd(hh10H4, digits)}]`,
    }),
    buildModelStatus({
      modelId: "xau_comex_1545_wide",
      enabled: allow("xau_comex_1545_wide"),
      activeDir: dirs.xau_comex_1545_wide,
      inWindow: nowHm >= 930 && nowHm <= 975 && (d1Ctx.up || d1Ctx.down),
      windowLabel: "15:45 EET COMEX",
      conditionNote: `${d1TrendLabel} · 0.65x D1 ATR SL`,
    }),
    buildModelStatus({
      modelId: "xau_d1_rsi2_long",
      enabled: allow("xau_d1_rsi2_long"),
      activeDir: dirs.xau_d1_rsi2_long,
      inWindow: nowHm >= 540 && nowHm <= 600 && d1Ctx.pdc > d1Ctx.e50 && d1Ctx.rsi2 < 15,
      windowLabel: "09:00 EET Long",
      conditionNote: `${rsiTxt} ${d1Ctx.pdc > d1Ctx.e50 ? "> D1 EMA50" : "< D1 EMA50"}`,
    }),
    buildModelStatus({
      modelId: "xau_h1_don10_bull_br22",
      enabled: allow("xau_h1_don10_bull_br22"),
      activeDir: dirs.xau_h1_don10_bull_br22,
      inWindow: nowHm >= 540 && nowHm <= 1200 && d1Ctx.e20 > d1Ctx.e50 && currentPrice > d1Ctx.e50,
      windowLabel: "09:00-20:00 EET Long",
      conditionNote: `${d1Ctx.e20 > d1Ctx.e50 ? "D1 EMA20>50" : "EMA20<50"} · Don10 Hi=${hh10H1Ctx != null ? rnd(hh10H1Ctx, digits) : "--"} (2.2R)`,
    }),
  ];

  return {
    setups,
    context: {
      ready: true,
      d1Up: d1Ctx.up,
      d1Down: d1Ctx.down,
      h4Up: h4UpCtx,
      h4Down: h4DownCtx,
      dAtr10: rnd(d1Ctx.dAtr10, digits),
      d1Rsi2: Number.isFinite(d1Ctx.rsi2) ? rnd(d1Ctx.rsi2, 1) : null,
      hh10H4: rnd(hh10H4, digits),
      ll10H4: rnd(ll10H4, digits),
      modelStatuses,
    },
  };
}

function evalBtcusdPortfolio({ sym, master, nowSec, dayKey, digits, spread, currentPrice, recentIdx, cfg, enforceRecency }) {
  const setups = [];
  const d1Ctx = computeD1Context(master.D1);
  if (!d1Ctx || master.H1.length < 145 || master.M15.length < 160) {
    return {
      setups,
      context: {
        ready: false,
        reason: "Warming up BTC D1/H1/M15 history (needs >=145 H1, >=160 M15)",
        modelStatuses: getPortfolioAssetModelStatuses(sym, cfg, "STANDBY", "Warming up BTC D1/H1/M15 history"),
      },
    };
  }
  const allow = (id) => isPortfolioModelEnabled(id, cfg);
  const nowHm = getEetTime(nowSec).totalMinutes;
  const dirs = { btc_h1_sqz_bo_d1: 0, btc_d1_nr4_bo_wkdy: 0, btc_1700_ny_cont_d1: 0, btc_struct_grind_disp: 0 };
  let h1SqueezeActive = false;

  // btc_h1_sqz_bo_d1 (BUY-ONLY asymmetric)
  const h1Bar = master.H1.at(-1);
  const h1Fresh = !enforceRecency || (h1Bar && (nowSec - (h1Bar.t + 3600)) <= 1500);
  if (allow("btc_h1_sqz_bo_d1") && h1Bar && h1Fresh) {
    const h1Win = master.H1.slice(-151);
    const bar = h1Win.at(-1);
    const h1Atr = calcAtr14(h1Win);
    if (bar && h1Atr > 0 && h1Win.length >= 145 && !recentIdx.hasBar("btc_h1_sqz_bo_d1", bar.t)) {
      const wPrev = bbWidthAt(h1Win, h1Win.length - 2, 20);
      const wHist = [];
      for (let q = h1Win.length - 121; q < h1Win.length - 1; q++) {
        const wq = bbWidthAt(h1Win, q, 20);
        if (Number.isFinite(wq)) wHist.push(wq);
      }
      if (Number.isFinite(wPrev) && wHist.length >= 80) {
        wHist.sort((a, b) => a - b);
        if (wPrev < wHist[Math.floor(wHist.length * 0.25)]) {
          h1SqueezeActive = true;
          const hh10 = Math.max(...h1Win.slice(-11, -1).map((b) => b.high));
          const dispBull = bar.close > bar.open && bodyPct(bar) >= 0.50 && (bar.close - bar.open) >= 0.7 * h1Atr;
          if (d1Ctx.up && bar.close > hh10 && dispBull) {
            const r = 0.55 * d1Ctx.dAtr10;
            const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: bar.close - r, minRisk: r, maxRisk: 1.15 * d1Ctx.dAtr10, spread, maxSpreadRatio: 0.20, digits });
            if (geom) {
              dirs.btc_h1_sqz_bo_d1 = 1;
              setups.push(makePortfolioSetup({ symbol: sym, dir: 1, modelId: "btc_h1_sqz_bo_d1", tf: "H1", currentPrice, geom, digits, closeAtEetMinutes: 0, cooldown: 240, signalBarTime: bar.t, signalDayKey: getTradingDayKey(bar.t) }));
            }
          }
        }
      }
    }
  }

  // M15-driven models (computed causally on closed M15 window)
  const m15All = master.M15;
  const m15Latest = m15All.at(-1);
  const m15Fresh = !enforceRecency || (m15Latest && (nowSec - (m15Latest.t + 900)) <= 600);
  if (m15Latest && m15Fresh) {
    const todM15Tr = new Map();
    let todAtr15 = 0;
    const scanStart = Math.max(1, m15All.length - 6000);
    for (let k = scanStart; k < m15All.length; k++) {
      const b = m15All[k], pb = m15All[k - 1];
      const tr = Math.max(b.high - b.low, Math.abs(b.high - pb.close), Math.abs(b.low - pb.close));
      const hm = getEetTime(b.t).totalMinutes;
      const arr = todM15Tr.get(hm) || [];
      if (k === m15All.length - 1) {
        const medPct = arr.length >= 10 ? medianArr(arr) : 0.0020;
        todAtr15 = Math.max(b.close * medPct, b.close * 0.0008);
      }
      arr.push(tr / b.close);
      if (arr.length > 60) arr.shift();
      todM15Tr.set(hm, arr);
    }

    const m15 = m15All.slice(-160);
    const bar = m15.at(-1), p1 = m15.at(-2);
    const openHm = getEetTime(bar.t).totalMinutes;
    const barCloseSec = bar.t + 900;
    const closeHm = getEetTime(barCloseSec).totalMinutes;
    const m15Day = getTradingDayKey(barCloseSec);
    const bp = bodyPct(bar);
    const dispBull = bar.close > bar.open && bp >= 0.50 && (bar.close - bar.open) >= 0.7 * todAtr15;
    const dispBear = bar.close < bar.open && bp >= 0.50 && (bar.open - bar.close) >= 0.7 * todAtr15;

    // btc_d1_nr4_bo_wkdy
    if (allow("btc_d1_nr4_bo_wkdy") && d1Ctx.isNr4 && !recentIdx.hasDay("btc_d1_nr4_bo_wkdy", m15Day) && !recentIdx.hasBar("btc_d1_nr4_bo_wkdy", bar.t)) {
      let dir = 0;
      if (d1Ctx.up && bar.close > d1Ctx.pdh && p1.close <= d1Ctx.pdh && dispBull) dir = 1;
      else if (d1Ctx.down && bar.close < d1Ctx.pdl && p1.close >= d1Ctx.pdl && dispBear) dir = -1;
      if (dir !== 0) {
        const r = 0.50 * d1Ctx.dAtr10;
        const geom = buildGeom({ dir, entry: bar.close, rawSl: bar.close - dir * r, minRisk: r, maxRisk: 0.90 * d1Ctx.dAtr10, spread, maxSpreadRatio: 0.20, digits });
        if (geom) {
          dirs.btc_d1_nr4_bo_wkdy = dir;
          setups.push(makePortfolioSetup({ symbol: sym, dir, modelId: "btc_d1_nr4_bo_wkdy", tf: "M15", currentPrice, geom, digits, closeAtEetMinutes: 0, cooldown: 180, signalBarTime: bar.t, signalDayKey: m15Day }));
        }
      }
    }

    // btc_1700_ny_cont_d1 (BUY-ONLY asymmetric)
    if (allow("btc_1700_ny_cont_d1") && openHm === 1020 && d1Ctx.up && dispBull && !recentIdx.hasDay("btc_1700_ny_cont_d1", m15Day) && !recentIdx.hasBar("btc_1700_ny_cont_d1", bar.t)) {
      const r = 0.45 * d1Ctx.dAtr10;
      const geom = buildGeom({ dir: 1, entry: bar.close, rawSl: bar.close - r, minRisk: r, maxRisk: 0.85 * d1Ctx.dAtr10, spread, maxSpreadRatio: 0.20, digits });
      if (geom) {
        dirs.btc_1700_ny_cont_d1 = 1;
        setups.push(makePortfolioSetup({ symbol: sym, dir: 1, modelId: "btc_1700_ny_cont_d1", tf: "M15", currentPrice, geom, digits, closeAtEetMinutes: 0, cooldown: 120, signalBarTime: bar.t, signalDayKey: m15Day }));
      }
    }

    // btc_struct_grind_disp
    if (allow("btc_struct_grind_disp") && closeHm >= 120 && closeHm < 1320 && !recentIdx.hasBar("btc_struct_grind_disp", bar.t)) {
      const slot = getCurrentTimeSlot(new Date(barCloseSec * 1000), cfg, sym);
      if (slot?.isKillzone) {
        const avg = avgRange(m15);
        if (avg > 0) {
          const minR = Math.max(avg * 1.15, spread * 7.5);
          const maxR = Math.max(minR * 1.2, avg * 3.8);
          const gd = grindThenDisplacement(m15, avg);
          if (gd && gd.age === 0) {
            const rawSl = gd.dir === 1 ? Math.min(bar.low, p1.low) - 0.25 * avg : Math.max(bar.high, p1.high) + 0.25 * avg;
            const geom = buildGeom({ dir: gd.dir, entry: bar.close, rawSl, minRisk: minR, maxRisk: maxR, spread, maxSpreadRatio: 0.20, digits });
            if (geom) {
              dirs.btc_struct_grind_disp = gd.dir;
              setups.push(makePortfolioSetup({ symbol: sym, dir: gd.dir, modelId: "btc_struct_grind_disp", tf: "M15", currentPrice, geom, digits, closeAtEetMinutes: 1365, cooldown: 90, signalBarTime: bar.t, signalDayKey: m15Day }));
            }
          }
        }
      }
    }
  }

  const slotNow = getCurrentTimeSlot(new Date(nowSec * 1000), cfg, sym);
  const d1Label = d1Ctx.up ? "D1 Bullish" : d1Ctx.down ? "D1 Bearish" : "D1 Neutral";
  const modelStatuses = [
    buildModelStatus({
      modelId: "btc_struct_grind_disp",
      enabled: allow("btc_struct_grind_disp"),
      activeDir: dirs.btc_struct_grind_disp,
      inWindow: Boolean(slotNow?.isKillzone) && nowHm >= 120 && nowHm < 1320,
      windowLabel: "Killzones (22:45 EET Exit)",
      conditionNote: slotNow?.isKillzone ? `Active KZ (${slotNow.shortBadge})` : "Awaiting Killzone",
    }),
    buildModelStatus({
      modelId: "btc_d1_nr4_bo_wkdy",
      enabled: allow("btc_d1_nr4_bo_wkdy"),
      activeDir: dirs.btc_d1_nr4_bo_wkdy,
      inWindow: Boolean(d1Ctx.isNr4) && (d1Ctx.up || d1Ctx.down),
      windowLabel: "Mon-Fri NR4 Day",
      conditionNote: `NR4 ${d1Ctx.isNr4 ? "Active ✓" : "Inactive"} · ${d1Label}`,
    }),
    buildModelStatus({
      modelId: "btc_h1_sqz_bo_d1",
      enabled: allow("btc_h1_sqz_bo_d1"),
      activeDir: dirs.btc_h1_sqz_bo_d1,
      inWindow: h1SqueezeActive && d1Ctx.up,
      windowLabel: "24h H1 Long",
      conditionNote: `H1 BB Sqz ${h1SqueezeActive ? "Tight ✓" : "Normal"} · ${d1Ctx.up ? "D1 Up ✓" : "Needs D1 Up"}`,
    }),
    buildModelStatus({
      modelId: "btc_1700_ny_cont_d1",
      enabled: allow("btc_1700_ny_cont_d1"),
      activeDir: dirs.btc_1700_ny_cont_d1,
      inWindow: nowHm >= 1015 && nowHm <= 1050 && d1Ctx.up,
      windowLabel: "17:00 EET Long",
      conditionNote: `${d1Ctx.up ? "D1 Up ✓" : "Needs D1 Up"} · NY Cash Open`,
    }),
  ];

  return {
    setups,
    context: {
      ready: true,
      d1Up: d1Ctx.up,
      d1Down: d1Ctx.down,
      isNr4: d1Ctx.isNr4,
      h1Squeeze: h1SqueezeActive,
      dAtr10: rnd(d1Ctx.dAtr10, digits),
      pdh: rnd(d1Ctx.pdh, digits),
      pdl: rnd(d1Ctx.pdl, digits),
      modelStatuses,
    },
  };
}

function evalNas100Portfolio({ sym, master, nowSec, dayKey, digits, spread, currentPrice, recentIdx, cfg, enforceRecency }) {
  const setups = [];
  const d1Ctx = computeD1Context(master.D1);
  if (!d1Ctx || master.H1.length < 51 || master.M15.length < 60) {
    return {
      setups,
      context: {
        ready: false,
        reason: "Warming up NAS100 D1/H1/M15 history",
        modelStatuses: getPortfolioAssetModelStatuses(sym, cfg, "STANDBY", "Warming up D1/H1/M15 history"),
      },
    };
  }
  const allow = (id) => isPortfolioModelEnabled(id, cfg);
  const h1Slice = master.H1.slice(-150);
  const h1E20 = calcEmaSeries(h1Slice, 20).at(-1);
  const h1E50 = calcEmaSeries(h1Slice, 50).at(-1);
  const nowHm = getEetTime(nowSec).totalMinutes;
  const h1Last = h1Slice.at(-1);
  const h1UpCtx = Boolean(h1Last && Number.isFinite(h1E20) && Number.isFinite(h1E50) && h1Last.close > h1E20 && h1E20 > h1E50);
  const h1DownCtx = Boolean(h1Last && Number.isFinite(h1E20) && Number.isFinite(h1E50) && h1Last.close < h1E20 && h1E20 < h1E50);
  const dirs = { ix_1800_3bar_pb_mtf: 0, ix_1700_struct_rev: 0 };

  const m15All = master.M15;
  const m15Latest = m15All.at(-1);
  const m15Fresh = !enforceRecency || (m15Latest && (nowSec - (m15Latest.t + 900)) <= 600);
  const buildNasStatuses = () => [
    buildModelStatus({
      modelId: "ix_1800_3bar_pb_mtf",
      enabled: allow("ix_1800_3bar_pb_mtf"),
      activeDir: dirs.ix_1800_3bar_pb_mtf,
      inWindow: nowHm >= 1080 && nowHm <= 1305 && ((d1Ctx.up && h1UpCtx) || (d1Ctx.down && h1DownCtx)),
      windowLabel: "18:00-21:30 EET",
      conditionNote: `D1 ${d1Ctx.up ? "Up" : d1Ctx.down ? "Down" : "Flat"} · H1 ${h1UpCtx ? "Up" : h1DownCtx ? "Down" : "Flat"}`,
    }),
    buildModelStatus({
      modelId: "ix_1700_struct_rev",
      enabled: allow("ix_1700_struct_rev"),
      activeDir: dirs.ix_1700_struct_rev,
      inWindow: nowHm >= 1020 && nowHm < 1095,
      windowLabel: "17:00-18:00 EET (22:45 Exit)",
      conditionNote: "Grade-A Sweep + M15 MSS",
    }),
  ];

  if (!m15Latest || !m15Fresh) {
    return { setups, context: { ready: true, d1Up: d1Ctx.up, d1Down: d1Ctx.down, h1Up: h1UpCtx, h1Down: h1DownCtx, h1E20, h1E50, dAtr10: rnd(d1Ctx.dAtr10, digits), modelStatuses: buildNasStatuses() } };
  }

  const m15 = m15All.slice(-160);
  const bar = m15.at(-1), p1 = m15.at(-2), p2 = m15.at(-3);
  if (!bar || !p1 || !p2) return { setups, context: { ready: false, modelStatuses: buildNasStatuses() } };

  const openHm = getEetTime(bar.t).totalMinutes;
  const barCloseSec = bar.t + 900;
  const closeHm = getEetTime(barCloseSec).totalMinutes;
  const m15Day = getTradingDayKey(barCloseSec);
  const bp = bodyPct(bar);

  // ix_1800_3bar_pb_mtf (18:00-21:30 EET bar OPEN, min 8 M15 bars = 7200s spacing)
  const lastPbBar = recentIdx.lastBarTime("ix_1800_3bar_pb_mtf");
  if (allow("ix_1800_3bar_pb_mtf") && openHm >= 1080 && openHm <= 1290 && !recentIdx.hasBar("ix_1800_3bar_pb_mtf", bar.t) && (lastPbBar < 0 || (bar.t - lastPbBar) >= 7200)) {
    const h1Up = Number.isFinite(h1E20) && Number.isFinite(h1E50) && bar.close > h1E20 && h1E20 > h1E50;
    const h1Down = Number.isFinite(h1E20) && Number.isFinite(h1E50) && bar.close < h1E20 && h1E20 < h1E50;
    const pbBull = d1Ctx.up && h1Up && p1.close < p1.open && p2.close < p2.open && bar.close > p1.high && bar.close > bar.open && bp >= 0.50;
    const pbBear = d1Ctx.down && h1Down && p1.close > p1.open && p2.close > p2.open && bar.close < p1.low && bar.close < bar.open && bp >= 0.50;
    const dir = pbBull ? 1 : (pbBear ? -1 : 0);
    if (dir !== 0) {
      const rawSl = dir === 1 ? Math.min(bar.low, p1.low, p2.low) : Math.max(bar.high, p1.high, p2.high);
      const minR = Math.max(0.32 * d1Ctx.dAtr10, spread * 7.5);
      const geom = buildGeom({ dir, entry: bar.close, rawSl, minRisk: minR, maxRisk: Math.max(minR * 1.2, 0.65 * d1Ctx.dAtr10), spread, maxSpreadRatio: 0.16, digits });
      if (geom) {
        dirs.ix_1800_3bar_pb_mtf = dir;
        setups.push(makePortfolioSetup({ symbol: sym, dir, modelId: "ix_1800_3bar_pb_mtf", tf: "M15", currentPrice, geom, digits, closeAtEetMinutes: 0, cooldown: 120, signalBarTime: bar.t, signalDayKey: m15Day }));
      }
    }
  }

  // ix_1700_struct_rev (17:00-18:00 EET bar CLOSE, Grade-A sweep+MSS, EOD 22:45 EET)
  if (allow("ix_1700_struct_rev") && closeHm >= 1020 && closeHm < 1080 && !recentIdx.hasDay("ix_1700_struct_rev", m15Day) && !recentIdx.hasBar("ix_1700_struct_rev", bar.t)) {
    const avg = avgRange(m15);
    if (avg > 0) {
      const liq = liquidityMap(m15, avg);
      const pb = detectSetup(liq.sweeps, m15);
      if (pb && pb.mssAgeMin === 0 && pb.grade === "A") {
        const sw = liq.sweeps.find((s) => s.name === pb.pool && -s.side === pb.dir);
        const rec = m15.slice(-Math.min(12, pb.sweptAgo + 2));
        const ext = pb.dir === 1
          ? Math.min(m15[sw?.sweptAt]?.low ?? bar.low, ...rec.map((b) => b.low))
          : Math.max(m15[sw?.sweptAt]?.high ?? bar.high, ...rec.map((b) => b.high));
        const minR = Math.max(avg * 1.15, spread * 7.5);
        const geom = buildGeom({ dir: pb.dir, entry: bar.close, rawSl: ext - pb.dir * 0.25 * avg, minRisk: minR, maxRisk: avg * 3.8, spread, maxSpreadRatio: 0.16, digits });
        if (geom) {
          dirs.ix_1700_struct_rev = pb.dir;
          setups.push(makePortfolioSetup({ symbol: sym, dir: pb.dir, modelId: "ix_1700_struct_rev", tf: "M15", currentPrice, geom, digits, closeAtEetMinutes: 1365, cooldown: 90, signalBarTime: bar.t, signalDayKey: m15Day }));
        }
      }
    }
  }

  return {
    setups,
    context: {
      ready: true,
      d1Up: d1Ctx.up,
      d1Down: d1Ctx.down,
      h1Up: h1UpCtx,
      h1Down: h1DownCtx,
      h1E20,
      h1E50,
      dAtr10: rnd(d1Ctx.dAtr10, digits),
      modelStatuses: buildNasStatuses(),
    },
  };
}

export function evaluatePortfolioModelsForSymbol({
  symbol,
  frames = {},
  gathered = {},
  cfg = {},
  now = Date.now(),
  recentTrades = [],
  enforceRecency = true,
} = {}) {
  const sym = canonOf(symbol);
  if (!RECOMMENDED_PORTFOLIO_UNIVERSE.includes(sym)) {
    return { symbol: sym, setups: [], context: null };
  }

  const nowMs = now instanceof Date ? now.getTime() : Number(now || Date.now());
  const nowSec = Math.floor(nowMs / 1000);
  // All 10 recommended models trade Mon-Fri in Europe/Athens (open BTC trades hold across weekend)
  const dow = getEetDayOfWeek(nowSec);
  if (dow === 0 || dow === 6) {
    return {
      symbol: sym,
      setups: [],
      context: {
        ready: true,
        weekendStandby: true,
        modelStatuses: getPortfolioAssetModelStatuses(sym, cfg, "STANDBY", "Weekend Standby (Mon-Fri EET)"),
      },
    };
  }

  const master = {
    D1: normalizeClosedSeries(frames.D1, 86400, nowSec),
    H4: normalizeClosedSeries(frames.H4, 14400, nowSec),
    H1: normalizeClosedSeries(frames.H1, 3600, nowSec),
    M15: normalizeClosedSeries(frames.M15, 900, nowSec),
    M5: normalizeClosedSeries(frames.M5, 300, nowSec),
    M1: normalizeClosedSeries(frames.M1, 60, nowSec),
  };

  const spec = gathered?.spec || {};
  const digits = Number(spec.digits) || (sym === "SP500" || sym === "XAUUSD" || sym === "DJ30" || sym === "NAS100" ? 2 : 2);
  const defaultSpreads = { XAUUSD: 0.25, BTCUSD: 15.0, NAS100: 1.8, SP500: 0.45, DJ30: 2.5 };
  const defaultSpread = defaultSpreads[sym] ?? 1.8;
  const spread = Number(gathered?.spread) > 0
    ? Number(gathered.spread)
    : (Number(gathered?.tick?.ask) > 0 && Number(gathered?.tick?.bid) > 0
      ? Number(gathered.tick.ask) - Number(gathered.tick.bid)
      : defaultSpread);
  const currentPrice = Number(gathered?.currentPrice) > 0
    ? Number(gathered.currentPrice)
    : (master.M1.at(-1)?.close || master.M5.at(-1)?.close || master.M15.at(-1)?.close || master.H1.at(-1)?.close || 0);

  const dayKey = getTradingDayKey(nowSec);
  const recentIdx = buildRecentIndex(recentTrades, sym);
  const allow = (id) => isPortfolioModelEnabled(id, cfg);

  const partnerFrames = {};
  if (MODERN_ADAPTIVE_V2_SYMBOLS.includes(sym)) {
    const rawPartners = gathered?.partnerFrames || {};
    for (const pSym of ["SP500", "DJ30"]) {
      if (pSym !== sym && rawPartners[pSym]?.M5) {
        partnerFrames[pSym] = normalizeClosedSeries(rawPartners[pSym].M5, 300, nowSec);
      }
    }
  }

  let baseRes;
  if (sym === "XAUUSD") {
    baseRes = evalXauusdPortfolio({ sym, master, nowSec, dayKey, digits, spread, currentPrice, recentIdx, cfg, enforceRecency });
  } else if (sym === "BTCUSD") {
    baseRes = evalBtcusdPortfolio({ sym, master, nowSec, dayKey, digits, spread, currentPrice, recentIdx, cfg, enforceRecency });
  } else if (sym === "NAS100") {
    baseRes = evalNas100Portfolio({ sym, master, nowSec, dayKey, digits, spread, currentPrice, recentIdx, cfg, enforceRecency });
  } else {
    baseRes = {
      setups: [],
      context: { ready: true, d1Up: false, d1Down: false, modelStatuses: [] },
    };
  }

  if (MODERN_ADAPTIVE_V2_SYMBOLS.includes(sym)) {
    const modRes = evalModernAdaptiveV2ForSymbol({
      sym,
      master,
      partnerFrames,
      nowSec,
      dayKey,
      digits,
      spread,
      currentPrice,
      recentIdx,
      allow,
      buildModelStatus,
      enforceRecency,
    });
    baseRes = {
      ...baseRes,
      setups: [...(baseRes.setups || []), ...modRes.setups],
      context: {
        ...(baseRes.context || {}),
        ready: baseRes.context?.ready !== false || modRes.setups.length > 0 || modRes.dAtr10 > 0,
        dAtr10: baseRes.context?.dAtr10 || modRes.dAtr10,
        modelStatuses: [...(baseRes.context?.modelStatuses || []), ...modRes.modelStatuses],
      },
    };
  }

  return { symbol: sym, ...baseRes };
}
