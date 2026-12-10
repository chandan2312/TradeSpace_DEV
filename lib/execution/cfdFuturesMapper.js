// lib/execution/cfdFuturesMapper.js
// Unified Single-CFD-Feed -> Multi-Market (CFD & Futures) Instrument & Basis Engine.

import { canonOf } from "../autonomous/symbols.js";
import { lookupHourlyOffset } from "./structuralAnchors.js";

export const INSTRUMENT_SPECS = {
  NAS100: {
    canon: "NAS100",
    label: "Nasdaq 100",
    marketClass: "index",
    cfd: { symbol: "NAS100", tickSize: 0.01, dollarPerPointPerLot: 1.0, minLot: 0.1, lotStep: 0.1, maxLot: 100 },
    micro: { symbol: "MNQ", tickSize: 0.25, pointValue: 2.0, tickValue: 0.50, minQty: 1, stepQty: 1, maxQty: 50, ratioToMini: 10 },
    mini: { symbol: "NQ", tickSize: 0.25, pointValue: 20.0, tickValue: 5.00, minQty: 1, stepQty: 1, maxQty: 20 },
  },
  SP500: {
    canon: "SP500",
    label: "S&P 500",
    marketClass: "index",
    cfd: { symbol: "SP500", tickSize: 0.01, dollarPerPointPerLot: 1.0, minLot: 0.1, lotStep: 0.1, maxLot: 100 },
    micro: { symbol: "MES", tickSize: 0.25, pointValue: 5.0, tickValue: 1.25, minQty: 1, stepQty: 1, maxQty: 50, ratioToMini: 10 },
    mini: { symbol: "ES", tickSize: 0.25, pointValue: 50.0, tickValue: 12.50, minQty: 1, stepQty: 1, maxQty: 20 },
  },
  DJ30: {
    canon: "DJ30",
    label: "Dow Jones 30",
    marketClass: "index",
    cfd: { symbol: "DJ30", tickSize: 0.1, dollarPerPointPerLot: 1.0, minLot: 0.1, lotStep: 0.1, maxLot: 100 },
    micro: { symbol: "MYM", tickSize: 1.0, pointValue: 0.5, tickValue: 0.50, minQty: 1, stepQty: 1, maxQty: 50, ratioToMini: 10 },
    mini: { symbol: "YM", tickSize: 1.0, pointValue: 5.0, tickValue: 5.00, minQty: 1, stepQty: 1, maxQty: 20 },
  },
  GER40: {
    canon: "GER40",
    label: "DAX 40",
    marketClass: "index",
    cfd: { symbol: "GER40", tickSize: 0.1, dollarPerPointPerLot: 1.08, minLot: 0.1, lotStep: 0.1, maxLot: 100 },
    micro: { symbol: "FDXS", tickSize: 1.0, pointValue: 1.08, tickValue: 1.08, minQty: 1, stepQty: 1, maxQty: 30, ratioToMini: 25 },
    mini: { symbol: "FDAX", tickSize: 0.5, pointValue: 27.0, tickValue: 13.50, minQty: 1, stepQty: 1, maxQty: 10 },
  },
  XAUUSD: {
    canon: "XAUUSD",
    label: "Gold",
    marketClass: "metal",
    cfd: { symbol: "XAUUSD", tickSize: 0.01, dollarPerPointPerLot: 100.0, minLot: 0.01, lotStep: 0.01, maxLot: 50 },
    micro: { symbol: "MGC", tickSize: 0.10, pointValue: 10.0, tickValue: 1.00, minQty: 1, stepQty: 1, maxQty: 50, ratioToMini: 10 },
    mini: { symbol: "GC", tickSize: 0.10, pointValue: 100.0, tickValue: 10.00, minQty: 1, stepQty: 1, maxQty: 15 },
  },
  USOIL: {
    canon: "USOIL",
    label: "WTI Crude Oil",
    marketClass: "commodity",
    cfd: { symbol: "USOIL", tickSize: 0.01, dollarPerPointPerLot: 100.0, minLot: 0.01, lotStep: 0.01, maxLot: 50 },
    micro: { symbol: "MCL", tickSize: 0.01, pointValue: 100.0, tickValue: 1.00, minQty: 1, stepQty: 1, maxQty: 30, ratioToMini: 10 },
    mini: { symbol: "CL", tickSize: 0.01, pointValue: 1000.0, tickValue: 10.00, minQty: 1, stepQty: 1, maxQty: 10 },
  },
  EURUSD: {
    canon: "EURUSD",
    label: "EUR / USD",
    marketClass: "fx",
    cfd: { symbol: "EURUSD", tickSize: 0.00001, dollarPerPointPerLot: 100000.0, minLot: 0.01, lotStep: 0.01, maxLot: 100 },
    micro: { symbol: "M6E", tickSize: 0.0001, pointValue: 12500.0, tickValue: 1.25, minQty: 1, stepQty: 1, maxQty: 50, ratioToMini: 10 },
    mini: { symbol: "6E", tickSize: 0.00005, pointValue: 125000.0, tickValue: 6.25, minQty: 1, stepQty: 1, maxQty: 20 },
  },
  GBPUSD: {
    canon: "GBPUSD",
    label: "GBP / USD",
    marketClass: "fx",
    cfd: { symbol: "GBPUSD", tickSize: 0.00001, dollarPerPointPerLot: 100000.0, minLot: 0.01, lotStep: 0.01, maxLot: 100 },
    micro: { symbol: "M6B", tickSize: 0.0001, pointValue: 6250.0, tickValue: 0.625, minQty: 1, stepQty: 1, maxQty: 50, ratioToMini: 10 },
    mini: { symbol: "6B", tickSize: 0.0001, pointValue: 62500.0, tickValue: 6.25, minQty: 1, stepQty: 1, maxQty: 20 },
  },
  BTCUSD: {
    canon: "BTCUSD",
    label: "Bitcoin",
    marketClass: "crypto",
    cfd: { symbol: "BTCUSD", tickSize: 0.01, dollarPerPointPerLot: 1.0, minLot: 0.01, lotStep: 0.01, maxLot: 20 },
    micro: { symbol: "MBT", tickSize: 5.0, pointValue: 0.1, tickValue: 0.50, minQty: 1, stepQty: 1, maxQty: 50, ratioToMini: 50 },
    mini: { symbol: "BTC", tickSize: 5.0, pointValue: 5.0, tickValue: 25.00, minQty: 1, stepQty: 1, maxQty: 10 },
  },
};

export function getInstrumentSpec(symbol) {
  const canon = canonOf(symbol || "NAS100").toUpperCase();
  if (INSTRUMENT_SPECS[canon]) return INSTRUMENT_SPECS[canon];
  // Safe FX / generic CFD fallback
  const isJpy = canon.includes("JPY");
  return {
    canon,
    label: canon,
    marketClass: "fx",
    cfd: {
      symbol: canon,
      tickSize: isJpy ? 0.001 : 0.00001,
      dollarPerPointPerLot: isJpy ? 650.0 : 100000.0,
      minLot: 0.01,
      lotStep: 0.01,
      maxLot: 100,
    },
    micro: { symbol: canon, tickSize: isJpy ? 0.01 : 0.0001, pointValue: 1000.0, tickValue: 1.0, minQty: 1, stepQty: 1, maxQty: 20, ratioToMini: 10 },
    mini: { symbol: canon, tickSize: isJpy ? 0.01 : 0.0001, pointValue: 10000.0, tickValue: 10.0, minQty: 1, stepQty: 1, maxQty: 10 },
  };
}

export function roundToTick(price, tickSize) {
  if (!Number.isFinite(price) || price <= 0) return 0;
  const ts = Number(tickSize || 0.01);
  if (!(ts > 0)) return price;
  const tsStr = String(ts);
  const decimals = tsStr.includes("e-")
    ? parseInt(tsStr.split("e-")[1], 10)
    : (tsStr.split(".")[1] || "").length;
  const rounded = Math.round(price / ts) * ts;
  return Number(rounded.toFixed(Math.min(8, Math.max(0, decimals))));
}

/**
 * Look up live synced broker/exchange quote metadata from account.symbolSpecs.
 * Supports canonical keys (NAS100), custom mapped broker symbols, and futures contracts (MNQ, NQ).
 */
export function findAccountLiveSpec(account, candidates = []) {
  const specs = account?.symbolSpecs;
  if (!specs || typeof specs !== "object") return null;
  for (const raw of candidates) {
    if (!raw) continue;
    const key = String(raw).trim();
    const upper = key.toUpperCase();
    const root = upper.split(/[\s./]/)[0];
    if (specs[key]) return specs[key];
    if (specs[upper]) return specs[upper];
    if (specs[root]) return specs[root];
  }
  return null;
}

function computePriceTranslation({ liveSpec, chartRefPx, effectiveSyncMode, accountBasisOffset, fallbackBasisOffset = 0 }) {
  const liveMid = Number(
    liveSpec?.mid > 0
      ? liveSpec.mid
      : Number(liveSpec?.bid) > 0 && Number(liveSpec?.ask) > 0
      ? (Number(liveSpec.bid) + Number(liveSpec.ask)) * 0.5
      : liveSpec?.bid || liveSpec?.ask || 0
  );
  const rawDelta = effectiveSyncMode !== "manual" && liveMid > 0 && chartRefPx > 0 ? liveMid - chartRefPx : 0;
  const hasValidLiveQuote =
    effectiveSyncMode !== "manual" && liveMid > 0 && chartRefPx > 0 && Math.abs(rawDelta) / chartRefPx <= 0.08;
  const autoBasis = hasValidLiveQuote ? rawDelta : 0;
  const manualShift = Number(accountBasisOffset ?? fallbackBasisOffset ?? 0);
  const effectiveShift = hasValidLiveQuote ? autoBasis + Number(accountBasisOffset || 0) : manualShift;
  const priceSource = hasValidLiveQuote ? "live_quote" : effectiveShift !== 0 ? "manual_basis" : "chart_feed";
  return { liveMid, autoBasis, effectiveShift, priceSource, hasValidLiveQuote };
}

function resolveAnchoredPriceSet({
  account,
  symbolCandidates,
  entryPrice,
  slPrice,
  tpPrice,
  tickSize,
  effectiveShift,
  autoBasis,
  hasValidLiveQuote,
  effectiveSyncMode,
  structuralAnchors,
  anchorMode = "structural",
}) {
  const uniformEntry = roundToTick(entryPrice + effectiveShift, tickSize);
  const uniformSl = roundToTick(slPrice + effectiveShift, tickSize);
  const uniformTp = roundToTick(tpPrice + effectiveShift, tickSize);

  const isBuy = entryPrice >= slPrice;
  if (effectiveSyncMode === "manual" || anchorMode === "live_flat" || !structuralAnchors) {
    return {
      entryPrice: uniformEntry,
      slPrice: uniformSl,
      tpPrice: uniformTp,
      entryOffsetUsed: Number(effectiveShift.toFixed(4)),
      slOffsetUsed: Number(effectiveShift.toFixed(4)),
      tpOffsetUsed: Number(effectiveShift.toFixed(4)),
      offsetSource: effectiveSyncMode === "manual" ? "manual_basis" : hasValidLiveQuote ? "live_quote" : "chart_feed",
    };
  }

  const manualFineTune = Number(account?.basisOffset || 0);
  const resolveOne = (anchor, rawPx) => {
    if (!anchor || !(rawPx > 0)) {
      return { px: roundToTick(rawPx + effectiveShift, tickSize), offset: effectiveShift, source: "uniform" };
    }
    const lu = lookupHourlyOffset({
      account,
      symbolCandidates,
      anchorTimeUtc: anchor.timeUtc,
      liveOffset: autoBasis,
      hasLiveQuote: hasValidLiveQuote,
    });
    const shift = lu.offset + manualFineTune;
    return {
      px: roundToTick(rawPx + shift, tickSize),
      offset: shift,
      source: lu.source,
    };
  };

  const eRes = resolveOne(structuralAnchors.entry, entryPrice);
  const sRes = resolveOne(structuralAnchors.sl, slPrice);
  const tRes = resolveOne(structuralAnchors.tp, tpPrice);

  const validDir = isBuy ? (sRes.px < eRes.px && tRes.px > eRes.px) : (sRes.px > eRes.px && tRes.px < eRes.px);
  if (!validDir) {
    return {
      entryPrice: uniformEntry,
      slPrice: uniformSl,
      tpPrice: uniformTp,
      entryOffsetUsed: Number(effectiveShift.toFixed(4)),
      slOffsetUsed: Number(effectiveShift.toFixed(4)),
      tpOffsetUsed: Number(effectiveShift.toFixed(4)),
      offsetSource: "uniform_guard",
    };
  }

  const preferredSource =
    [sRes.source, tRes.source, eRes.source].find((s) => s === "hourly_exact" || s === "hourly_tod") ||
    (hasValidLiveQuote ? "live_quote" : "chart_feed");

  return {
    entryPrice: eRes.px,
    slPrice: sRes.px,
    tpPrice: tRes.px,
    entryOffsetUsed: Number(eRes.offset.toFixed(4)),
    slOffsetUsed: Number(sRes.offset.toFixed(4)),
    tpOffsetUsed: Number(tRes.offset.toFixed(4)),
    offsetSource: preferredSource,
  };
}

/**
 * Translate a single CFD chart trade setup (Entry/SL/TP) into an account's native instrument,
 * using Structural Candle Anchors + Hourly VPS-vs-Account Offset Curves + Live Quotes,
 * plus Futures contract preference (MICRO vs MINI).
 */
export function resolveAccountExecutionSpec({
  account,
  cfdSymbol,
  entryPrice,
  slPrice,
  tpPrice,
  basisOffset = 0,
  chartLivePrice = 0,
  priceSyncMode = null,
  structuralAnchors = null,
  anchorMode = "structural",
}) {
  const spec = getInstrumentSpec(cfdSymbol);
  const isFutures = String(account?.platform || "MT5").toUpperCase() === "NT8";
  const pref = String(account?.contractPreference || "MICRO").toUpperCase();
  const effectiveSyncMode = String(priceSyncMode || account?.priceSyncMode || "auto").toLowerCase();

  const rawSlDist = entryPrice > 0 && slPrice > 0 ? Math.abs(entryPrice - slPrice) : 0;
  const rawTpDist = entryPrice > 0 && tpPrice > 0 ? Math.abs(tpPrice - entryPrice) : 0;
  const chartRefPx = Number(chartLivePrice > 0 ? chartLivePrice : entryPrice || 0);

  if (!isFutures) {
    const cfd = spec.cfd;
    const customSym = account?.symbolMap?.[spec.canon];
    const cfdCandidates = [customSym, spec.canon, cfd.symbol];
    const liveSpec = findAccountLiveSpec(account, cfdCandidates);
    const tickSize = Number(liveSpec?.tickSize) > 0 ? Number(liveSpec.tickSize) : cfd.tickSize;
    const dollarPerPoint =
      Number(liveSpec?.dollarPerPointPerLot) > 0
        ? Number(liveSpec.dollarPerPointPerLot)
        : cfd.dollarPerPointPerLot;
    const minQty = Number(liveSpec?.minLot) > 0 ? Number(liveSpec.minLot) : cfd.minLot;
    const stepQty = Number(liveSpec?.lotStep) > 0 ? Number(liveSpec.lotStep) : cfd.lotStep;
    const maxQty = Number(liveSpec?.maxLot) > 0 ? Number(liveSpec.maxLot) : cfd.maxLot;

    const { liveMid, autoBasis, effectiveShift, priceSource, hasValidLiveQuote } = computePriceTranslation({
      liveSpec,
      chartRefPx,
      effectiveSyncMode,
      accountBasisOffset: account?.basisOffset,
      fallbackBasisOffset: 0,
    });

    const anchored = resolveAnchoredPriceSet({
      account,
      symbolCandidates: cfdCandidates,
      entryPrice,
      slPrice,
      tpPrice,
      tickSize,
      effectiveShift,
      autoBasis,
      hasValidLiveQuote,
      effectiveSyncMode,
      structuralAnchors,
      anchorMode,
    });

    const effSlDist = anchored.entryPrice > 0 && anchored.slPrice > 0 ? Math.abs(anchored.entryPrice - anchored.slPrice) : rawSlDist;
    const effTpDist = anchored.entryPrice > 0 && anchored.tpPrice > 0 ? Math.abs(anchored.tpPrice - anchored.entryPrice) : rawTpDist;

    return {
      canon: spec.canon,
      isFutures: false,
      unitLabel: "Lots",
      symbol: customSym || liveSpec?.brokerSymbol || cfd.symbol,
      tickSize,
      dollarPerPoint,
      minQty,
      stepQty,
      maxQty,
      ratioToMini: null,
      miniSymbol: null,
      accountQuote: liveMid > 0 ? roundToTick(liveMid, tickSize) : null,
      bid: Number(liveSpec?.bid || 0) || null,
      ask: Number(liveSpec?.ask || 0) || null,
      autoBasis: Number(autoBasis.toFixed(4)),
      effectiveBasis: Number(anchored.entryOffsetUsed),
      entryOffsetUsed: anchored.entryOffsetUsed,
      slOffsetUsed: anchored.slOffsetUsed,
      tpOffsetUsed: anchored.tpOffsetUsed,
      offsetSource: anchored.offsetSource,
      priceSource,
      slDist: roundToTick(effSlDist, tickSize),
      tpDist: roundToTick(effTpDist, tickSize),
      entryPrice: anchored.entryPrice,
      slPrice: anchored.slPrice,
      tpPrice: anchored.tpPrice,
    };
  }

  const fut = pref === "MINI" ? spec.mini : spec.micro;
  const customSym = account?.symbolMap?.[spec.canon];
  const futCandidates = [customSym, fut.symbol, `${spec.canon}:${pref}`, spec.canon];
  const liveSpec = findAccountLiveSpec(account, futCandidates);
  const tickSize = Number(liveSpec?.tickSize) > 0 ? Number(liveSpec.tickSize) : fut.tickSize;
  const pointValue =
    Number(liveSpec?.dollarPerPointPerLot) > 0 ? Number(liveSpec.dollarPerPointPerLot) : fut.pointValue;

  const { liveMid, autoBasis, effectiveShift, priceSource, hasValidLiveQuote } = computePriceTranslation({
    liveSpec,
    chartRefPx,
    effectiveSyncMode,
    accountBasisOffset: account?.basisOffset,
    fallbackBasisOffset: basisOffset,
  });

  const anchored = resolveAnchoredPriceSet({
    account,
    symbolCandidates: futCandidates,
    entryPrice,
    slPrice,
    tpPrice,
    tickSize,
    effectiveShift,
    autoBasis,
    hasValidLiveQuote,
    effectiveSyncMode,
    structuralAnchors,
    anchorMode,
  });

  const effSlDist = anchored.entryPrice > 0 && anchored.slPrice > 0 ? Math.abs(anchored.entryPrice - anchored.slPrice) : rawSlDist;
  const effTpDist = anchored.entryPrice > 0 && anchored.tpPrice > 0 ? Math.abs(anchored.tpPrice - anchored.entryPrice) : rawTpDist;

  return {
    canon: spec.canon,
    isFutures: true,
    unitLabel: fut.symbol,
    symbol: customSym || liveSpec?.brokerSymbol || fut.symbol,
    tickSize,
    dollarPerPoint: pointValue,
    minQty: fut.minQty,
    stepQty: fut.stepQty,
    maxQty: fut.maxQty,
    ratioToMini: pref === "MICRO" ? (fut.ratioToMini || 10) : null,
    miniSymbol: spec.mini.symbol,
    accountQuote: liveMid > 0 ? roundToTick(liveMid, tickSize) : null,
    bid: Number(liveSpec?.bid || 0) || null,
    ask: Number(liveSpec?.ask || 0) || null,
    autoBasis: Number(autoBasis.toFixed(4)),
    effectiveBasis: Number(anchored.entryOffsetUsed),
    entryOffsetUsed: anchored.entryOffsetUsed,
    slOffsetUsed: anchored.slOffsetUsed,
    tpOffsetUsed: anchored.tpOffsetUsed,
    offsetSource: anchored.offsetSource,
    priceSource,
    slDist: roundToTick(effSlDist, tickSize),
    tpDist: roundToTick(effTpDist, tickSize),
    entryPrice: anchored.entryPrice,
    slPrice: anchored.slPrice,
    tpPrice: anchored.tpPrice,
  };
}

export function isSameMarketInstrument(symA, symB) {
  if (!symA || !symB) return false;
  const sA = getInstrumentSpec(symA);
  const sB = getInstrumentSpec(symB);
  if (sA.canon === sB.canon) return true;
  const norm = (v) => String(v || "").toUpperCase().trim().split(/[\s./]/)[0];
  const rootA = norm(symA);
  if (!rootA) return false;
  const aliasesB = new Set([
    sB.canon,
    norm(sB.cfd?.symbol),
    norm(sB.micro?.symbol),
    norm(sB.mini?.symbol),
  ]);
  return aliasesB.has(rootA);
}
