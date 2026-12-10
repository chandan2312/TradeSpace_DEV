import { getFrames, normalizeClosedBars, FRAME_SPEC } from "../bias/data.js";
import { computeSymbolBias } from "../bias/engine.js";
import { SMT_PAIRS, smtDivergence } from "../bias/context.js";
import { analyzeStructure } from "../bias/structure.js";
import { avgRange } from "../patterns/core.js";
import { SCENARIOS, resolveScenarioForPair } from "./scenarios.js";
import { selectOptimalEntryLevel, evaluateExecutionVetoes } from "./levels.js";
import { symbolUnits } from "./models.js";
import { getMainWatchlistSymbols, isSymbolInMainWatchlist, getBrokerWatchlistSymbol } from "./watchlist.js";
import { canonOf, baseOf } from "./symbols.js";
import { isTradingPermittedNow, getCurrentTimeSlot, getSymbolSessionProfile } from "./timeslots.js";
import { evaluateSetupVsSetupComparison } from "./entryDecisionEngine.js";
import { getEetDayOfWeek, isDeadZone } from "../time.js";
import {
  evaluatePortfolioModelsForSymbol,
  getPortfolioAssetModelStatuses,
  RECOMMENDED_PORTFOLIO_UNIVERSE,
  isPortfolioModelId,
} from "./portfolioModels.js";
import { hasModernAdaptiveV2Enabled, hydrateDeepHistoryForPortfolio } from "./deepHistoryCache.js";

function normalizeFrames(frames = {}, now, semantics = "BROKER_NAIVE") {
  if (!frames) return {};
  const result = { ...frames };
  for (const tf of Object.keys(FRAME_SPEC)) {
    if (frames?.[tf]?.length) {
      const sample = frames[tf][0];
      if (sample?.closed && sample?.timestampSemantics === "UTC_INSTANT") {
        result[tf] = frames[tf];
      } else {
        result[tf] = normalizeClosedBars(frames[tf], tf, { now, timestampSemantics: semantics });
      }
    }
  }
  return result;
}

async function fetchFrameSet(symbol, cfg, now, forceRefresh = false) {
  const supplied = cfg.frames?.[symbol] || cfg.frames?.[canonOf(symbol)] || (cfg.frames?.H4 ? cfg.frames : null);
  if (supplied) return normalizeFrames(supplied, now);
  const provider = cfg.getFrames || (cfg.isReplay ? null : getFrames);
  if (!provider) {
    return normalizeFrames({ M5: [], M15: [], M30: [], H1: [], H4: [], D1: [] }, now);
  }
  const wantModernV2 = Boolean(cfg.usePortfolioModels !== false && hasModernAdaptiveV2Enabled(cfg));
  const timeframes = cfg.timeframes || (cfg.exclusivePortfolio
    ? (wantModernV2 ? ["D1", "H4", "H1", "M15", "M5", "M1"] : ["D1", "H4", "H1", "M15"])
    : ["D1", "H4", "H1", "M15", "M5", ...(cfg.useM1Refinement === true || wantModernV2 ? ["M1"] : [])]);
  return normalizeFrames(await provider(symbol, {
    timeframes,
    isReplay: Boolean(cfg.isReplay),
    ...cfg.feedOptions, now, forceRefresh, includeM1: cfg.useM1Refinement === true || wantModernV2,
    timestampSemantics: cfg.timestampSemantics || cfg.feedOptions?.timestampSemantics,
    brokerUtcOffsetMinutes: cfg.brokerUtcOffsetMinutes ?? cfg.feedOptions?.brokerUtcOffsetMinutes,
    brokerTimeZone: cfg.brokerTimeZone || cfg.feedOptions?.brokerTimeZone,
  }), now);
}

function contextExtras(symbol, frames, gathered, cfg, now) {
  const partnerFrames = {};
  const smtEvidence = [];
  for (const partner of SMT_PAIRS[canonOf(symbol)] || []) {
    const data = gathered.get(canonOf(partner)) || cfg.partnerFrames?.[partner];
    if (!data) continue;
    partnerFrames[partner] = data;
    if (frames.snapshot?.timeframes?.M15?.stale || data.snapshot?.timeframes?.M15?.stale) continue;
    const evidence = smtDivergence(frames.M15, data.M15, partner);
    if (evidence && now - evidence.time * 1000 <= 12 * 900000) smtEvidence.push({ ...evidence, partner, confirmed: true });
  }
  const riskDirs = ["US500", "BTCUSD"].map(s => gathered.get(s)?.H1).filter(b => b?.length >= 12).map(b => analyzeStructure(b, avgRange(b)).dir).filter(d => d !== 0);
  const risk = cfg.risk || (riskDirs.length ? { score: Math.round(riskDirs.reduce((a, b) => a + b, 0) / riskDirs.length * 100), note: "Closed H1 cross-asset structure" } : null);
  return { now, partnerFrames, smtEvidence, risk, news: cfg.news || [], snapshot: frames.snapshot, priorState: cfg.priorStates?.[canonOf(symbol)] || cfg.priorState || null };
}

export function computeMacroConfluenceBreakdown({ dir = 0, brain = {}, bias = {}, activeTimeSlot, currentPrice }) {
  const dol = brain.targetDOL || bias.htfLiquidity?.drawOnLiquidity;
  const dolAligned = Boolean(
    dol?.price && dir !== 0 && (dir === 1 ? dol.price > currentPrice : dol.price < currentPrice)
  );

  let dolScore = 0;
  if (dolAligned) {
    const atr = bias.ranges?.H1?.atr || bias.ranges?.M15?.atr || (currentPrice ? currentPrice * 0.005 : 1.0);
    const dolDist = Math.abs(dol.price - currentPrice);
    // Runway proportional scaling: >= 1.5 ATR gives full 25 pts; 0.75-1.5 gives 20 pts; base aligned gives 16 pts
    dolScore = atr > 0 ? (dolDist >= 1.5 * atr ? 25 : (dolDist >= 0.75 * atr ? 20 : 16)) : 20;
  }

  const range = brain.dealingRange || bias.ranges?.H4 || bias.ranges?.D1;
  const eq = range?.eq || (range?.high && range?.low ? (range.high + range.low) / 2 : null);
  const inDiscountOrPremium = Boolean(
    dir !== 0 && eq != null && currentPrice != null && (dir === 1 ? currentPrice <= eq : currentPrice >= eq)
  );

  let pdScore = 0;
  if (inDiscountOrPremium) {
    const rangeSpan = range?.high && range?.low ? Math.abs(range.high - range.low) : 0;
    const depthPct = (rangeSpan > 0 && currentPrice != null)
      ? (dir === 1 ? (range.high - currentPrice) / rangeSpan : (currentPrice - range.low) / rangeSpan)
      : 0.5;
    // OTE Golden Pocket depth (55% - 82%) gives full 20 pts; standard discount gives 18 pts
    pdScore = (depthPct >= 0.55 && depthPct <= 0.82) ? 20 : 18;
  } else if (range && currentPrice != null) {
    // Near equilibrium within 8% band gives 12 pts partial credit (accumulation)
    const distToEq = Math.abs(currentPrice - eq);
    const rangeSpan = range.high && range.low ? Math.abs(range.high - range.low) : 0;
    if (rangeSpan > 0 && (distToEq / rangeSpan) <= 0.08) pdScore = 12;
  }

  const hasDisplacement = Boolean(
    brain.displacement?.valid ||
    bias.displacement?.valid ||
    brain.dayTraderContext?.ltfGatekeeper?.triggerStatus === "CONFIRMED" ||
    brain.dayTraderContext?.displacement
  );
  const dispScore = hasDisplacement ? 20 : (brain.action && !brain.action.includes("STAND_ASIDE") ? 14 : 0);

  // Retracement Quality (from institutional retracement engine)
  const retrace = brain.retracement?.m15 || bias.retracements?.M15;
  let retraceScore = 10; // fair default baseline
  if (retrace) {
    const qGrade = retrace.qualityGrade || retrace.grade;
    if (qGrade === "A+") retraceScore = 15;
    else if (qGrade === "A") retraceScore = 13;
    else if (retrace.stage === "EQUILIBRIUM_DISCOUNT") retraceScore = 11;
    else if (qGrade === "F") retraceScore = 0;
    else retraceScore = 8;
  }

  const isKillzone = Boolean(activeTimeSlot?.isKillzone);
  const isDeadZone = Boolean(activeTimeSlot?.isDeadZone);
  const kzScore = isKillzone ? 15 : (isDeadZone ? 0 : 10);

  const hasSmt = Boolean(brain.smtEvidence?.some(x => x.dir === dir && x.confirmed !== false));
  const isHtfPdArray = Boolean(bias.htfFvg?.respected?.length || brain.htfPdArray);

  const positiveBreakdown = {
    dolAlignment: dolScore,
    premiumDiscount: pdScore,
    displacement: dispScore,
    retracementQuality: retraceScore,
    killzone: kzScore,
    smt: hasSmt ? 10 : 0,
    htfPdArray: isHtfPdArray ? 10 : 0,
  };
  const positiveScore = Object.values(positiveBreakdown).reduce((a, b) => a + b, 0);

  let velocityPenalty = (retrace?.isFreightTrain || (retrace?.qualityGrade || retrace?.grade) === "F") ? -14 : 0;
  let headwindPenalty = (brain.macroDir && dir && brain.macroDir !== dir) ? -15 : (brain.action?.includes("STAND_ASIDE") ? -8 : 0);
  let timingPenalty = isDeadZone ? -15 : 0;

  const negativeBreakdown = {
    velocityDrag: velocityPenalty,
    macroHeadwind: headwindPenalty,
    timingLull: timingPenalty,
  };
  const negativeScore = Object.values(negativeBreakdown).reduce((a, b) => a + b, 0);

  return {
    ...positiveBreakdown,
    ...negativeBreakdown,
    positiveScore,
    negativeScore,
    netScore: Math.max(10, Math.min(100, Math.round(positiveScore + negativeScore))),
  };
}

export function evaluateSymbol(symbol, frames, gathered, cfg, now, targetScenario = null, precomputedBias = null) {
  const extras = contextExtras(symbol, frames, gathered, cfg, now);
  const bias = precomputedBias || (cfg.computeBias || computeSymbolBias)(canonOf(symbol), frames, extras);
  const htfLiq = bias.htfLiquidity || {};

  // Resolve target scenario if not explicitly provided
  let resolution;
  let scenario;
  if (targetScenario) {
    scenario = targetScenario;
    resolution = { scenario, mode: `configured_${scenario.id}`, rationale: scenario.description };
  } else {
    resolution = resolveScenarioForPair({ symbol, brain: bias.brain, ranges: bias.ranges, config: cfg });
    scenario = resolution.scenario;
  }

  const horizonKey = scenario.id === "swing" ? "SWING" : scenario.id === "scalp" ? "SCALP" : "DAY";
  const horizonData = bias.brain?.horizons?.[horizonKey] || {};

  const brainVerdict = String(bias.brain?.verdict || "");
  const isBrainChopOrExhausted = 
    brainVerdict.includes("CHOP") ||
    brainVerdict.includes("EXHAUSTED") ||
    bias.brain?.action === "STAND_ASIDE";

  // Horizon-specific macro compass and directional bias: Chop/Exhaustion strictly resets macroBias to NEUTRAL (0) BEFORE bullish/bearish substring match
  let macroBias = horizonData.macroCompass;
  if (isBrainChopOrExhausted) {
    macroBias = "NEUTRAL";
  } else if (brainVerdict.includes("BEARISH")) {
    macroBias = "BEARISH";
  } else if (brainVerdict.includes("BULLISH")) {
    macroBias = "BULLISH";
  } else if (!macroBias || macroBias === "NEUTRAL") {
    if (scenario.id === "swing") {
      macroBias = htfLiq.macroBias || (bias.score > 15 ? "BULLISH" : bias.score < -15 ? "BEARISH" : "NEUTRAL");
    } else if (scenario.id === "scalp") {
      macroBias = horizonData.macroCompass || (bias.score > 15 ? "BULLISH" : bias.score < -15 ? "BEARISH" : "NEUTRAL");
    } else {
      macroBias = htfLiq.macroBias || bias.brain?.dayTraderContext?.macroCompass || (bias.score > 15 ? "BULLISH" : bias.score < -15 ? "BEARISH" : "NEUTRAL");
    }
  }
  const macroDir = macroBias === "BULLISH" ? 1 : macroBias === "BEARISH" ? -1 : 0;

  // Horizon-specific gatekeeper
  const ltfGate = horizonData.gatekeeper || (scenario.id === "day" ? bias.brain?.dayTraderContext?.ltfGatekeeper : {}) || {};

  // Horizon-specific dealing range (Day mode uses H4 / H1)
  const horizonDealingRange = bias.ranges?.H4 || bias.ranges?.H1 || null;

  // Horizon-specific Draw on Liquidity (DOL): Day mode uses 4H/1H session dealing range extreme
  let horizonTargetDOL = bias.brain?.targetDOL || htfLiq.drawOnLiquidity || null;
  const dirGuess = macroDir || (bias.score > 0 ? 1 : bias.score < 0 ? -1 : 0);
  const isDolAligned = horizonTargetDOL && (
    dirGuess === 1
      ? (horizonTargetDOL.targetSide === "BSL" || horizonTargetDOL.direction === 1 || horizonTargetDOL.side === 1)
      : (horizonTargetDOL.targetSide === "SSL" || horizonTargetDOL.direction === -1 || horizonTargetDOL.side === -1)
  );
  if (!isDolAligned) {
    horizonTargetDOL = null;
  }

  if (dirGuess !== 0 && horizonDealingRange) {
    const rangeTargetPrice = dirGuess === 1 ? horizonDealingRange.high : horizonDealingRange.low;
    const macroPrice = Number(horizonTargetDOL?.price);
    const span = Math.abs((horizonDealingRange.high || 0) - (horizonDealingRange.low || 0));
    if (Number.isFinite(rangeTargetPrice)) {
      if (!macroPrice || (span > 0 && Math.abs(macroPrice - rangeTargetPrice) > span * 2.5)) {
        horizonTargetDOL = {
          id: `range_day_${dirGuess === 1 ? "bsl" : "ssl"}`,
          price: rangeTargetPrice,
          targetSide: dirGuess === 1 ? "BSL" : "SSL",
          direction: dirGuess,
          side: dirGuess,
          causal: true,
          state: "UNCONSUMED",
          name: "4H/1H Dealing Range Extreme",
          catalyst: "Day Trade Range Expansion toward Session Liquidity",
          tf: "H4",
        };
      }
    }
  }

  const brain = {
    ...bias.brain,
    macroBias,
    macroDir,
    macroCompass: macroBias,
    thesisId: htfLiq.drawOnLiquidity?.catalyst || bias.brain?.verdict || "HTF_STRUCTURE",
    gatekeeperStatus: ltfGate.triggerStatus || "NEUTRAL",
    gatekeeperVeto: Boolean(ltfGate.vetoActive),
    gatekeeperReason: ltfGate.vetoReason || null,
    targetDOL: horizonTargetDOL,
    dealingRange: horizonDealingRange,
    ranges: bias.ranges || {},
    htfLiquidity: bias.htfLiquidity,
    smtEvidence: extras.smtEvidence,
    snapshot: frames.snapshot,
    currentHorizon: scenario.id,
  };
  let dir = brain.macroDir || 0;
  if (cfg.allowedDirections === "long_only" && dir === -1) {
    dir = 0;
  } else if (cfg.allowedDirections === "short_only" && dir === 1) {
    dir = 0;
  }
  const config = { ...cfg, scenario, now, symbolMeta: frames.symbolMeta || cfg.symbolMeta };
  let stagedLevel = dir ? selectOptimalEntryLevel({ symbol, dir, scenario, frames, ranges: bias.ranges, htfFvg: bias.htfFvg, targetDOL: horizonTargetDOL, config, brain }) : null;

  // Neutral / Choppy / Strict H4-D1 POI Absorption / Exhaustion-Fade Macro Exception for surviving Retail Trap Models
  const hasEnabledRetailTrap = [
    "retail_trap_inducement",
    "retail_trap_trendline",
    "retail_trap_breakout",
    "retail_trap_shallow_pda",
  ].some((id) => cfg.enabledModels?.[id] !== false);
  const fullMinConviction = cfg.minConviction ?? 55;
  if (!stagedLevel && dir === 0 && hasEnabledRetailTrap && brain.conviction >= fullMinConviction) {
    const fadeDir = brain?.retailTrapContext?.exhaustionFadeDir || 0;
    let allowedDirs = cfg.allowedDirections === "long_only" ? [1] : cfg.allowedDirections === "short_only" ? [-1] : [1, -1];
    if (fadeDir !== 0) allowedDirs = allowedDirs.filter((d) => d === fadeDir);
    const poiCandidates = [];
    for (const d of allowedDirs) {
      const rangeDol = horizonDealingRange
        ? {
            id: `range_day_${d === 1 ? "bsl" : "ssl"}`,
            price: d === 1 ? horizonDealingRange.high : horizonDealingRange.low,
            targetSide: d === 1 ? "BSL" : "SSL",
            direction: d,
            side: d,
            causal: true,
            state: "UNCONSUMED",
            name: "4H/D1 Dealing Range Extreme",
            catalyst: fadeDir === d ? "HTF Exhaustion Trap Fade" : "H4/D1 POI Trap Expansion",
            tf: "H4",
          }
        : null;
      const cand = selectOptimalEntryLevel({
        symbol,
        dir: d,
        scenario,
        frames,
        ranges: bias.ranges,
        htfFvg: bias.htfFvg,
        targetDOL: rangeDol,
        config,
        brain: { ...brain, targetDOL: rangeDol },
      });
      if (cand && (cand.evidence?.htfPoiRejection === true || fadeDir === d)) {
        poiCandidates.push({ cand, rangeDol });
      }
    }
    if (poiCandidates.length > 0) {
      poiCandidates.sort((a, b) => Number(b.cand.permitted !== false) - Number(a.cand.permitted !== false) || (b.cand.netCompositeScore || 0) - (a.cand.netCompositeScore || 0));
      stagedLevel = poiCandidates[0].cand;
      dir = stagedLevel.dir;
      if (!horizonTargetDOL && poiCandidates[0].rangeDol) {
        horizonTargetDOL = poiCandidates[0].rangeDol;
        brain.targetDOL = poiCandidates[0].rangeDol;
      }
    }
  }
  
  if (stagedLevel) {
    const mId = stagedLevel.modelId || stagedLevel.id;
    if (mId && cfg.enabledModels?.[mId] === false) {
      stagedLevel = null;
    }
  }

  let execution;
  if (stagedLevel) {
    // Brain's institutional conviction is sovereign and must not be diluted by model scores!
    const macroConviction = Number(brain.conviction || 70);
    const modelScore = Number(stagedLevel.confluenceScore || 70);
    brain.macroConviction = macroConviction;
    brain.modelScore = modelScore;
    brain.conviction = macroConviction;
    stagedLevel.conviction = macroConviction;

    execution = evaluateExecutionVetoes({ symbol, dir, entry: stagedLevel.entry, sl: stagedLevel.sl, brain, frames, config: { ...config, candidate: stagedLevel }, now: new Date(now) });

    const modelId = stagedLevel.modelId || stagedLevel.id;
    const modelThresholds = cfg.modelThresholds?.[modelId] || {};

    // Strictly enforce full institutional conviction threshold across all setups (disable conviction=40 neutral chop bypass)
    const minConviction = modelThresholds.minConviction ?? cfg.minConviction ?? 55;
    if (macroConviction < minConviction) {
      execution.vetoes.push({ code: "CONVICTION", reason: `[${stagedLevel.modelName || modelId}] Brain conviction (${macroConviction}%) is below required threshold (${minConviction}%).` });
    }
    const minConfluence = modelThresholds.confluenceThreshold ?? modelThresholds.minConfluence ?? cfg.confluenceThreshold ?? 40;
    if (modelScore < minConfluence) {
      execution.vetoes.push({ code: "CONFLUENCE", reason: `[${stagedLevel.modelName || modelId}] Setup confluence score (${modelScore}) is below required threshold (${minConfluence}).` });
    }
    const requireSmt = modelThresholds.requireSmt ?? cfg.requireSmtConfirm ?? false;
    if (requireSmt && !stagedLevel.evidence?.hasSmtDivergence && !brain?.smtEvidence?.hasDivergence) {
      execution.vetoes.push({ code: "SMT_REQUIRED", reason: `[${stagedLevel.modelName || modelId}] Setup requires correlated SMT divergence confirmation.` });
    }
    if (stagedLevel.zoneGrade === "C" && (stagedLevel.zoneScore != null && stagedLevel.zoneScore < 40)) {
      execution.vetoes.push({ code: "LOW_ZONE_GRADE", reason: `Structural zone grade (${stagedLevel.zoneGrade || "C"}, score: ${stagedLevel.zoneScore || 0}) does not meet institutional execution grade (A/B).` });
    }
    if (stagedLevel.shallowTrap && cfg.strictExtremePreference === true) {
      execution.vetoes.push({ code: "SHALLOW_AHEAD_OF_EXTREME", reason: stagedLevel.trapWarning || "Entry is a shallow trap ahead of unmitigated HTF extreme." });
    }
    const range = brain.dealingRange || bias.ranges?.H4;
    const remainingRunwayPct = range && dir ? (dir === 1 ? 100 - range.coveragePct : range.coveragePct) : 0;
    if (remainingRunwayPct < (cfg.minRunwayPct ?? 10)) execution.vetoes.push({ code: "RUNWAY", reason: "Insufficient protected HTF runway." });
    execution.permitted = execution.vetoes.length === 0;
    Object.assign(stagedLevel, { permitted: execution.permitted, vetoes: execution.vetoes });
  } else {
    const clock = isTradingPermittedNow(new Date(now), config, symbol);
    const vetoes = [];
    if (!clock.permitted) vetoes.push({ code: clock.isDeadZone ? "DEAD_ZONE" : "TIMING", reason: clock.reason });
    if (bias.brain?.blockReasons?.length) {
      vetoes.push({ code: "MARKET_BRAIN_BLOCKED", reason: bias.brain.blockReasons.join(" · ") });
    } else if (dir === 0) {
      vetoes.push({ code: "MACRO_NEUTRAL", reason: `Market structure on ${scenario.macroTf || "HTF"} is in consolidation equilibrium; awaiting directional expansion.` });
    } else {
      vetoes.push({ code: "SCANNING_RETRACE", reason: `Holding ${macroBias} macro bias on ${scenario.macroTf || "HTF"}. Scanning for ${scenario.gatekeeperTf || "LTF"} entry retracement.` });
    }
    execution = { permitted: false, vetoes };
  }
  const range = brain.dealingRange || bias.ranges?.H4;
  const remainingRunwayPct = range && dir ? (dir === 1 ? 100 - range.coveragePct : range.coveragePct) : 0;
  return { bias, brain, resolution, dir, stagedLevel, execution, remainingRunwayPct };
}

const isCryptoSymbol = (s) => /^(BTC|ETH|SOL|XRP|DOGE|LTC)/i.test(canonOf(s)) || /^(BTC|ETH|SOL|XRP|DOGE|LTC)/i.test(baseOf(s));

export async function scanUniverse(config = {}, preloadedWatchlist = null) {
  const now = new Date(config.now ?? Date.now()).getTime();
  const watchlist = preloadedWatchlist || config.mainWatchlistSymbols || await getMainWatchlistSymbols();
  const blacklist = new Set((config.blacklist || []).map(canonOf));
  const whitelist = new Set((config.whitelist || []).map(canonOf));
  // Canonical deduplication keeps the exact watchlist broker spelling first.
  const universe = new Map();
  for (const symbol of [...watchlist, ...(config.universe || [])]) if (!blacklist.has(canonOf(symbol)) && !universe.has(canonOf(symbol))) universe.set(canonOf(symbol), symbol);

  // 1. Weekend Guard: If it's Saturday or Sunday in Europe/Athens and no crypto symbols are active,
  // skip all data fetches and heavy calculations to reduce CPU & memory to zero.
  const eetDay = getEetDayOfWeek(now);
  const isWeekend = eetDay === 6 || eetDay === 0;
  const hasOpenWeekendSymbols = [...universe.keys()].some(isCryptoSymbol);

  if (isWeekend && !hasOpenWeekendSymbols && !config.forceRefresh) {
    const weekendPairs = [];
    for (const [canonical, symbol] of universe) {
      const isInMainWatchlist = isSymbolInMainWatchlist(symbol, watchlist);
      const tradeableSymbol = getBrokerWatchlistSymbol(symbol, watchlist);
      weekendPairs.push({
        radarKey: `${symbol}:day:weekend`,
        symbol, tradeableSymbol, isInMainWatchlist, isTradeable: false, permitted: false,
        dir: 0, dirLabel: "NEUTRAL", status: "OFF_SESSION_WEEKEND",
        statusReason: "Weekend Market Close: Forex & Indices markets closed until Monday 00:00 EET.",
        opportunityScore: 0, rawScore: 0,
        vetoes: [{ code: "WEEKEND_CLOSED", reason: "Market closed for the weekend." }],
        scenario: SCENARIOS.DAY, horizon: "day", horizonBadge: "WEEKEND", horizonLabel: "Weekend Close",
        scannedAt: new Date(now).toISOString(),
        at: now,
      });
    }
    return {
      scannedAt: new Date(now),
      activeTimeSlot: { id: "weekend", name: "Weekend Market Close", eetRange: "Sat-Sun EET", isDeadZone: false, isKillzone: false },
      timeSlotPermitted: false,
      timeSlotReason: "Forex & Indices markets closed for the weekend.",
      totalScanned: weekendPairs.length,
      mainWatchlistCount: weekendPairs.filter(r => r.isInMainWatchlist).length,
      contextOnlyCount: weekendPairs.filter(r => !r.isTradeable).length,
      mainWatchlistSymbols: watchlist,
      rankedPairs: weekendPairs,
      primeSetups: [],
      primeCount: 0,
      watchingCount: 0,
      blockedCount: weekendPairs.length,
    };
  }

  // 2. Daily Rollover Dead Zone Guard (00:00 - 02:00 EET): Spreads widen drastically.
  // Order entry is blocked across all brokers. Skip heavy calculations during rollover.
  const inDeadZone = isDeadZone(now);
  if (inDeadZone && !config.forceRefresh) {
    const deadZonePairs = [];
    for (const [canonical, symbol] of universe) {
      const isInMainWatchlist = isSymbolInMainWatchlist(symbol, watchlist);
      const tradeableSymbol = getBrokerWatchlistSymbol(symbol, watchlist);
      deadZonePairs.push({
        radarKey: `${symbol}:day:dead_zone`,
        symbol, tradeableSymbol, isInMainWatchlist, isTradeable: false, permitted: false,
        dir: 0, dirLabel: "NEUTRAL", status: "OFF_SESSION_DEAD_ZONE",
        statusReason: "Daily Rollover Dead Zone (00:00 - 02:00 EET): Spread protection active. Scanning paused.",
        opportunityScore: 0, rawScore: 0,
        vetoes: [{ code: "DEAD_ZONE", reason: "Daily Rollover Dead Zone spread protection active." }],
        scenario: SCENARIOS.DAY, horizon: "day", horizonBadge: "DEAD-ZONE", horizonLabel: "Dead Zone",
        scannedAt: new Date(now).toISOString(),
        at: now,
      });
    }
    return {
      scannedAt: new Date(now),
      activeTimeSlot: { id: "dead_zone", name: "Daily Rollover Dead Zone", eetRange: "00:00 - 02:00 EET", isDeadZone: true, isKillzone: false },
      timeSlotPermitted: false,
      timeSlotReason: "Daily Rollover Dead Zone: spreads widened, entries paused until 02:00 EET.",
      totalScanned: deadZonePairs.length,
      mainWatchlistCount: deadZonePairs.filter(r => r.isInMainWatchlist).length,
      contextOnlyCount: deadZonePairs.filter(r => !r.isTradeable).length,
      mainWatchlistSymbols: watchlist,
      rankedPairs: deadZonePairs,
      primeSetups: [],
      primeCount: 0,
      watchingCount: 0,
      blockedCount: deadZonePairs.length,
    };
  }

  const activeTimeSlot = getCurrentTimeSlot(new Date(now), config);
  const timeCheck = isTradingPermittedNow(new Date(now), config);

  const requestedProfile = config?.strategyProfile || (config?.portfolioModels ? "recommended_3asset" : "retail_trap");
  const portfolioList = Array.isArray(config?.portfolioUniverse) && config.portfolioUniverse.length > 0
    ? config.portfolioUniverse.map(canonOf)
    : RECOMMENDED_PORTFOLIO_UNIVERSE;
  const hasPortfolioSymbols = portfolioList.some((s) => universe.has(s) || isSymbolInMainWatchlist(s, watchlist));
  const usePortfolioEngine = (requestedProfile === "recommended_3asset" || requestedProfile === "combined")
    && config?.usePortfolioModels !== false
    && typeof config?.computeBias !== "function"
    && typeof config?.evaluateSymbolOverride !== "function"
    && hasPortfolioSymbols;
  const exclusivePortfolio = usePortfolioEngine && requestedProfile === "recommended_3asset";

  if (exclusivePortfolio) {
    for (const canonical of [...universe.keys()]) {
      if (!portfolioList.includes(canonical)) {
        universe.delete(canonical);
      }
    }
    for (const psym of portfolioList) {
      if (!blacklist.has(psym) && !universe.has(psym) && isSymbolInMainWatchlist(psym, watchlist)) {
        universe.set(psym, getBrokerWatchlistSymbol(psym, watchlist) || psym);
      }
    }
  }

  // Pre-classify each universe symbol into in-session or session-blocked
  const sessionChecks = new Map();
  const inSessionSymbols = new Set();
  const bypassSessionFilter = config.enforceSymbolSessions === false || config.forceAllSymbols === true;

  for (const [canonical, symbol] of universe) {
    if (isWeekend && !isCryptoSymbol(canonical) && !config.forceRefresh) {
      sessionChecks.set(canonical, {
        permitted: false,
        isOffSession: true,
        isWeekend: true,
        reason: "Weekend Market Close: Forex & Indices markets closed until Monday 00:00 EET.",
        code: "WEEKEND_CLOSED",
      });
      continue;
    }

    if (exclusivePortfolio) {
      if (!portfolioList.includes(canonical)) {
        sessionChecks.set(canonical, {
          permitted: false,
          isOffSession: true,
          reason: "Outside Recommended 3-Asset Portfolio scope (XAUUSD, BTCUSD, NAS100).",
          code: "OUT_OF_PORTFOLIO_SCOPE",
        });
        continue;
      }
      if (!isWeekend || config.forceRefresh) {
        sessionChecks.set(canonical, { permitted: true });
        inSessionSymbols.add(canonical);
      } else {
        sessionChecks.set(canonical, {
          permitted: false,
          isOffSession: true,
          isWeekend: true,
          reason: "Weekend Standby: Recommended 3-Asset Portfolio trades Mon-Fri EET.",
          code: "WEEKEND_CLOSED",
        });
      }
      continue;
    }

    if (bypassSessionFilter) {
      sessionChecks.set(canonical, { permitted: true });
      inSessionSymbols.add(canonical);
      continue;
    }

    const check = isTradingPermittedNow(new Date(now), config, symbol);
    sessionChecks.set(canonical, check);
    if (check.permitted) {
      inSessionSymbols.add(canonical);
    }
  }

  // Correlated symbols required by active in-session symbols (skipped for exclusive portfolio mode)
  const correlatedSymbolsNeeded = new Set();
  if (!exclusivePortfolio) {
    for (const inSessionCanon of inSessionSymbols) {
      for (const partner of SMT_PAIRS[inSessionCanon] || []) {
        correlatedSymbolsNeeded.add(canonOf(partner));
      }
    }
  }

  // Build fetchSymbols: ONLY in-session symbols AND correlated symbols needed by in-session symbols
  const fetchSymbols = new Map();
  for (const [canonical, symbol] of universe) {
    if (inSessionSymbols.has(canonical)) {
      fetchSymbols.set(canonical, symbol);
    }
  }
  if (usePortfolioEngine && hasModernAdaptiveV2Enabled(config)) {
    if (inSessionSymbols.has("SP500") && !fetchSymbols.has("DJ30")) {
      fetchSymbols.set("DJ30", universe.get("DJ30") || getBrokerWatchlistSymbol("DJ30", watchlist) || "DJ30");
    }
    if (inSessionSymbols.has("DJ30") && !fetchSymbols.has("SP500")) {
      fetchSymbols.set("SP500", universe.get("SP500") || getBrokerWatchlistSymbol("SP500", watchlist) || "SP500");
    }
  }
  for (const partnerCanon of correlatedSymbolsNeeded) {
    if (!fetchSymbols.has(partnerCanon)) {
      const brokerSymbol = universe.get(partnerCanon) || getBrokerWatchlistSymbol(partnerCanon, watchlist);
      fetchSymbols.set(partnerCanon, brokerSymbol);
    }
  }

  // Stage one: Paced symbol gathering. Gather symbols sequentially with 350ms spacing
  // to spread data requests evenly over 5-8 seconds, preventing CPU/network spikes.
  const gathered = new Map();
  const errors = new Map();
  const fetchList = [...fetchSymbols];
  for (let i = 0; i < fetchList.length; i++) {
    const [canonical, symbol] = fetchList[i];
    // If it's weekend, skip non-crypto symbol fetches
    if (isWeekend && !isCryptoSymbol(canonical) && !config.forceRefresh) {
      continue;
    }
    try {
      gathered.set(canonical, await fetchFrameSet(symbol, exclusivePortfolio ? { ...config, exclusivePortfolio: true } : config, now));
    } catch (error) {
      errors.set(canonical, error.message);
    }
    // Yield and pace between symbol fetches (350ms ensures ~5-8s total span for symbols)
    if (!config.isReplay && i + 1 < fetchList.length) {
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  if (usePortfolioEngine && !config.isReplay) {
    await hydrateDeepHistoryForPortfolio({ gathered, universe, cfg: config, now });
  }

  const rankedPairs = [];
  const extraPortfolioPrimeSetups = [];

  // Stage two: Paced sequential evaluation (Day Trading Mode strictly)
  // Yield to the V8 event loop between symbols to prevent CPU spikes and event loop blocking.
  const scenario = SCENARIOS.DAY;
  for (const [canonical, symbol] of universe) {
    const isInMainWatchlist = isSymbolInMainWatchlist(symbol, watchlist);
    const tradeableSymbol = getBrokerWatchlistSymbol(symbol, watchlist);
    const sessionCheck = sessionChecks.get(canonical) || isTradingPermittedNow(new Date(now), config, symbol);
    const sessionProfile = getSymbolSessionProfile(symbol, config);

    // If symbol is NOT in session (and session filter is not bypassed), skip heavy calculations!
    if (!inSessionSymbols.has(canonical)) {
      const isCorrelatedPartner = correlatedSymbolsNeeded.has(canonical);
      const frames = gathered.get(canonical);
      const currentPrice = frames?.M5?.at(-1)?.close ?? frames?.M15?.at(-1)?.close ?? null;
      const isWeekendClosed = sessionCheck.isWeekend;
      const isDeadZone = sessionCheck.isDeadZone;
      const isUserSlotDisabled = sessionCheck.isUserSlotDisabled;

      const status = isWeekendClosed
        ? "OFF_SESSION_WEEKEND"
        : isDeadZone
        ? "OFF_SESSION_DEAD_ZONE"
        : isUserSlotDisabled
        ? "BLOCKED_SESSION_DISABLED"
        : "OFF_SESSION_GATING";

      const statusReason = sessionCheck.reason ||
        `Outside active trading session (${sessionProfile.eetHoursLabel || "Off-Session"}).`;

      const vetoCode = isWeekendClosed
        ? "WEEKEND_CLOSED"
        : isDeadZone
        ? "DEAD_ZONE"
        : "TIMING";

      rankedPairs.push({
        radarKey: `${symbol}:day`,
        symbol,
        tradeableSymbol,
        isInMainWatchlist,
        isTradeable: isInMainWatchlist,
        permitted: false,
        dir: 0,
        dirLabel: "NEUTRAL",
        status,
        statusReason,
        opportunityScore: 0,
        rawScore: 0,
        vetoes: [{ code: vetoCode, reason: statusReason }],
        scenario: SCENARIOS.DAY,
        horizon: "day",
        horizonBadge: isWeekendClosed ? "WEEKEND" : (isDeadZone ? "DEAD-ZONE" : "4H-15M"),
        horizonLabel: isWeekendClosed ? "Weekend Close" : (isDeadZone ? "Dead Zone" : SCENARIOS.DAY.label),
        isSymbolChampion: true,
        brain: {
          narrative: `Asset is outside approved trading hours (${sessionProfile.eetHoursLabel || "Off-Session"}). Scanning paused until session open.`,
          verdict: "OFF_SESSION",
          macroBias: "NEUTRAL",
          conviction: 0,
        },
        convictionBreakdown: null,
        primaryDrag: null,
        ranges: null,
        dealingRange: null,
        thesisId: null,
        ideaId: null,
        evidence: isCorrelatedPartner ? [{ type: "CORRELATED_PARTNER", note: "Active as correlated SMT partner for in-session symbols" }] : [],
        targets: [],
        confluenceBreakdown: null,
        range: null,
        stagedLevel: null,
        entryModel: null,
        snapshot: frames?.snapshot || null,
        activeTimeSlot,
        sessionProfile: { ...sessionProfile, isCurrentlyActive: false },
        currentPrice,
        isWhitelisted: whitelist.has(canonical),
        scannedAt: new Date(now).toISOString(),
        at: now,
      });
      continue;
    }

    // In-session symbol: proceed with heavy calculations!
    // Yield to let V8 handle ticks, I/O, and WebSockets before evaluating next symbol
    if (!config.isReplay) {
      await new Promise((r) => setTimeout(r, 60));
    }

    const frames = gathered.get(canonical);
    try {
      if (!frames?.M15?.length || !frames?.H4?.length) {
        const detail = errors.get(canonical)
          || frames?.snapshot?.timeframes?.M15?.error
          || frames?.snapshot?.timeframes?.H4?.error
          || "Required closed timeframe data unavailable";
        throw new Error(detail);
      }

      if (usePortfolioEngine && portfolioList.includes(canonical)) {
        const portPrice = frames?.M5?.at(-1)?.close ?? frames?.M15?.at(-1)?.close ?? frames?.H1?.at(-1)?.close ?? null;
        const portRes = evaluatePortfolioModelsForSymbol({
          symbol,
          frames,
          gathered: {
            spec: config.paperSymbolSpecs?.[symbol] || config.paperSymbolSpecs?.[canonical] || {},
            currentPrice: portPrice,
            partnerFrames: {
              SP500: gathered.get("SP500"),
              DJ30: gathered.get("DJ30"),
            },
          },
          cfg: config,
          now,
          recentTrades: config.recentTrades || [],
          enforceRecency: config.enforcePortfolioRecency !== false,
        });
        const qualifiedPort = (portRes.setups || []).filter((s) => s.permitted && isInMainWatchlist);
        for (const q of qualifiedPort) {
          extraPortfolioPrimeSetups.push({
            ...q,
            symbol,
            tradeableSymbol,
            canonicalSymbol: canonical,
            frames,
            activeTimeSlot,
            sessionProfile: { ...sessionProfile, isCurrentlyActive: true },
            isInMainWatchlist,
            isTradeable: isInMainWatchlist,
          });
        }
        if (exclusivePortfolio) {
          const lead = qualifiedPort[0] || null;
          const ctx = portRes.context || {};
          const ctxBias = ctx.d1Up ? 1 : ctx.d1Down ? -1 : 0;
          const dir = lead ? lead.dir : ctxBias;
          const status = !isInMainWatchlist
            ? "RESTRICTED_CONTEXT_ONLY"
            : lead
            ? "PRIME_QUALIFIED"
            : (dir !== 0 ? "WATCHING_RETRACE" : "SCANNING_NEUTRAL");
          const activeWinCount = (ctx.modelStatuses || []).filter((m) => m.state === "ACTIVE_WINDOW" || m.state === "TRIGGERED").length;
          const statusReason = lead
            ? `${lead.entryModel.name} (${lead.stagedLevel.tf}) qualified · ${lead.stagedLevel.pureBracket ? `Pure Bracket @ ${lead.stagedLevel.targetRR}R` : lead.stagedLevel.usePartialExits ? "40/30/30 @ 1.5/2.5/4.0R" : `${Number(lead.stagedLevel.beTriggerR ?? 0.7).toFixed(2)}R BE @ ${lead.stagedLevel.targetRR}R`}${qualifiedPort.length > 1 ? ` · ${qualifiedPort.length} concurrent signals` : ""}`
            : (ctx.ready === false
              ? (ctx.reason || "Warming up multi-timeframe portfolio frames")
              : `${dir === 1 ? "Bullish D1 Trend" : dir === -1 ? "Bearish D1 Trend" : "Neutral D1"} · ${activeWinCount}/${(ctx.modelStatuses || []).length} models in active window`);
          rankedPairs.push({
            radarKey: `${symbol}:day`,
            symbol,
            tradeableSymbol,
            isInMainWatchlist,
            isTradeable: isInMainWatchlist,
            permitted: Boolean(lead && isInMainWatchlist),
            dir,
            dirLabel: dir === 1 ? "BUY" : dir === -1 ? "SELL" : "NEUTRAL",
            status,
            statusReason,
            opportunityScore: lead ? 88 : (activeWinCount > 0 ? 68 : dir !== 0 ? 58 : 42),
            rawScore: lead ? 88 : (activeWinCount > 0 ? 68 : 42),
            vetoes: !isInMainWatchlist ? [{ code: "WATCHLIST_RESTRICTED", reason: "Symbol not in Main Watchlist" }] : [],
            scenario: lead?.scenario || { ...SCENARIOS.DAY, mode: "portfolio_3asset", rationale: "Multi-Asset Portfolio (40/30/30 Ladder or Pure 2.2R Bracket)" },
            horizon: "day",
            horizonBadge: lead?.stagedLevel?.tf || "D1→M15/H1",
            horizonLabel: "Portfolio Fleet",
            isSymbolChampion: true,
            brain: {
              narrative: statusReason,
              verdict: lead ? "PRIME_QUALIFIED" : "SCANNING",
              macroBias: dir === 1 ? "BULLISH" : dir === -1 ? "BEARISH" : "NEUTRAL",
              macroDir: dir,
              conviction: lead ? 88 : (activeWinCount > 0 ? 70 : 55),
            },
            convictionBreakdown: null,
            primaryDrag: null,
            ranges: null,
            dealingRange: null,
            thesisId: null,
            ideaId: lead?.stagedLevel?.signalBarTime ? `${canonical}_${lead.entryModel.id}_${lead.stagedLevel.signalBarTime}` : null,
            evidence: { ...(lead?.stagedLevel?.evidence || {}), ...ctx, modelStatuses: ctx.modelStatuses || [] },
            portfolioContext: ctx,
            modelStatuses: ctx.modelStatuses || [],
            qualifiedSetupsCount: qualifiedPort.length,
            allQualifiedModels: qualifiedPort.map((q) => ({
              id: q.entryModel?.id,
              name: q.entryModel?.name,
              badge: q.entryModel?.badge,
              dir: q.dir,
              tf: q.stagedLevel?.tf,
              entry: q.stagedLevel?.entry,
              sl: q.stagedLevel?.sl,
              tp: q.stagedLevel?.tp,
            })),
            targets: lead?.stagedLevel?.targets || [],
            confluenceBreakdown: null,
            range: null,
            stagedLevel: lead?.stagedLevel || null,
            entryModel: lead?.entryModel || null,
            activeModelsCount: qualifiedPort.length,
            snapshot: frames.snapshot,
            activeTimeSlot,
            sessionProfile: { ...sessionProfile, isCurrentlyActive: true },
            currentPrice: portPrice,
            isWhitelisted: whitelist.has(canonical),
            scannedAt: new Date(now).toISOString(),
            at: now,
          });
          continue;
        }
      }

      const extras = contextExtras(symbol, frames, gathered, config, now);
      const precomputedBias = config.precomputedBiasMap?.get(canonical) || (config.computeBias || computeSymbolBias)(canonical, frames, extras);

      const evaluation = evaluateSymbol(symbol, frames, gathered, config, now, scenario, precomputedBias);
      const { brain, dir, stagedLevel, execution, resolution, remainingRunwayPct } = evaluation;

      if (!isInMainWatchlist) execution.vetoes.unshift({ code: "WATCHLIST_RESTRICTED", reason: "Context only: symbol is not in the Main Watchlist." });
      const permitted = isInMainWatchlist && execution.permitted;
      const first = execution.vetoes[0];
      const isAwaitingRetrace = execution.vetoes.some(v =>
        v.code === "TARGET_RUNWAY_EXHAUSTED" ||
        v.code === "ENTRY_TOO_DISTANT" ||
        v.code === "INVERTED_LIMIT_ENTRY" ||
        v.code === "PREMIUM_DISCOUNT" ||
        (v.code === "LTF_GATEKEEPER" && (v.reason?.includes("pullback") || v.reason?.includes("retracement") || v.reason?.includes("Awaiting")))
      );
      const status = !isInMainWatchlist
        ? "RESTRICTED_CONTEXT_ONLY"
        : permitted
        ? "PRIME_QUALIFIED"
        : execution.vetoes.some(v => v.code === "STALE_DATA")
        ? "BLOCKED_STALE_DATA"
        : execution.vetoes.some(v => v.code === "DEAD_ZONE")
        ? "OFF_SESSION_DEAD_ZONE"
        : isAwaitingRetrace
        ? "WATCHING_RETRACE"
        : !stagedLevel
        ? (dir !== 0 ? "WATCHING_RETRACE" : "SCANNING_NEUTRAL")
        : `BLOCKED_${first?.code || "CONFLICT"}`;
      const statusReason = permitted
        ? "Causal model, macro/DOL, fresh closed frames and all execution vetoes approved."
        : execution.vetoes.map(v => v.reason).join(" · ");
      const currentPrice = frames.M5?.at(-1)?.close ?? frames.M15?.at(-1)?.close;
      const symbolTimeSlot = getCurrentTimeSlot(new Date(now), config, symbol);
      const macroConfluenceBreakdown = computeMacroConfluenceBreakdown({
        dir,
        brain,
        bias: evaluation.bias,
        activeTimeSlot: symbolTimeSlot,
        currentPrice,
      });
      const macroScore = Number(
        macroConfluenceBreakdown.netScore ??
        Math.max(10, Math.min(100, Math.round(macroConfluenceBreakdown.positiveScore + (macroConfluenceBreakdown.negativeScore || 0))))
      );
      const effectiveBreakdown = stagedLevel?.confluenceBreakdown || macroConfluenceBreakdown;
      const rawScore = Math.max(0, Math.min(100, Math.round(stagedLevel?.netCompositeScore ?? stagedLevel?.confluenceScore ?? macroScore)));
      const opportunityScore = Math.max(0, Math.min(100, Math.round(stagedLevel?.confluenceScore ?? macroScore)));

      const radarKey = `${symbol}:day`;
      rankedPairs.push({
        radarKey,
        symbol, tradeableSymbol, isInMainWatchlist, isTradeable: isInMainWatchlist, permitted,
        dir, dirLabel: dir === 1 ? "BUY" : dir === -1 ? "SELL" : "NEUTRAL", status, statusReason,
        opportunityScore, rawScore,
        vetoes: execution.vetoes, scenario: { ...scenario, mode: resolution.mode, rationale: resolution.rationale },
        horizon: "day",
        horizonBadge: "4H-15M",
        horizonLabel: scenario.label,
        isSymbolChampion: true,
        brain,
        convictionBreakdown: brain?.convictionBreakdown || null,
        primaryDrag: brain?.primaryDrag || null,
        ranges: evaluation.bias.ranges, dealingRange: brain.dealingRange, thesisId: brain.thesisId,
        ideaId: stagedLevel?.ideaId, evidence: stagedLevel?.evidence || brain.evidence,
        targets: stagedLevel?.targets || [], confluenceBreakdown: effectiveBreakdown,
        range: { ...(brain.dealingRange || {}), h4Zone: brain.h4Zone, h4CoveragePct: brain.h4CoveragePct, remainingRunwayPct, isExhausted: brain.dealingRange?.isExhausted || false },
        stagedLevel: (stagedLevel && config.enabledModels?.[stagedLevel.modelId || stagedLevel.id] !== false) ? stagedLevel : null,
        entryModel: (stagedLevel && config.enabledModels?.[stagedLevel.modelId || stagedLevel.id] !== false) ? { ...stagedLevel, id: stagedLevel.modelId, name: stagedLevel.modelName, badge: stagedLevel.modelBadge } : null,
        snapshot: frames.snapshot, activeTimeSlot: symbolTimeSlot,
        sessionProfile: { ...sessionProfile, isCurrentlyActive: true },
        currentPrice,
        isWhitelisted: whitelist.has(canonical),
        scannedAt: new Date(now).toISOString(),
        at: now,
      });
    } catch (error) {
      const rawMsg = String(error?.message || "");
      let friendlyReason = rawMsg;
      if (rawMsg.includes("circuit open") || rawMsg.includes("Bridge unreachable") || rawMsg.includes("Bridge offline") || rawMsg.includes("timeout") || rawMsg.includes("ECONNREFUSED") || rawMsg.includes("fetch error")) {
        friendlyReason = "MT5 Bridge Offline: Start mt5_server.py (Port 8765)";
      } else if (rawMsg.includes("not-connected") || rawMsg.includes("not initialized")) {
        friendlyReason = "MT5 Disconnected: Open & log into MetaTrader 5";
      } else if (rawMsg.includes("symbol-missing") || rawMsg.includes("no MT5 symbol")) {
        friendlyReason = `Symbol ${symbol} missing from MT5 Market Watch`;
      }
      rankedPairs.push({
        symbol, tradeableSymbol, radarKey: `${symbol}:day:error`,
        isInMainWatchlist, isTradeable: isInMainWatchlist, permitted: false, dir: 0,
        status: isInMainWatchlist ? "BLOCKED_DATA_ERROR" : "RESTRICTED_CONTEXT_ONLY",
        statusReason: friendlyReason, opportunityScore: 0, rawScore: 0, brain: {}, stagedLevel: null,
        vetoes: [{ code: "DATA_UNAVAILABLE", reason: friendlyReason }], snapshot: frames?.snapshot || null,
        scenario: SCENARIOS.DAY, horizon: "day",
        horizonBadge: exclusivePortfolio ? "D1→M15/H1" : "4H-15M",
        horizonLabel: exclusivePortfolio ? "Portfolio Fleet" : SCENARIOS.DAY.label,
        modelStatuses: exclusivePortfolio ? getPortfolioAssetModelStatuses(canonical, config, "STANDBY", friendlyReason) : undefined,
        isSymbolChampion: true,
        scannedAt: new Date(now).toISOString(),
        at: now,
      });
    }
  }
  const statusTier = (s) => (s === "PRIME_QUALIFIED" ? 4 : s?.startsWith("WATCHING") ? 3 : s?.startsWith("SCANNING") ? 2 : 1);
  const gradeTier = (p) => (p.stagedLevel?.tier === "GRADE_B" || p.stagedLevel?.modelGrade === "GRADE_B" ? 1 : 2);
  rankedPairs.sort((a, b) =>
    Number(b.isInMainWatchlist) - Number(a.isInMainWatchlist) ||
    statusTier(b.status) - statusTier(a.status) ||
    gradeTier(b) - gradeTier(a) ||
    (b.opportunityScore || 0) - (a.opportunityScore || 0) ||
    (b.rawScore || b.stagedLevel?.confluenceScore || 0) - (a.rawScore || a.stagedLevel?.confluenceScore || 0) ||
    (b.brain?.conviction || 0) - (a.brain?.conviction || 0) ||
    (b.stagedLevel?.zoneScore || 0) - (a.stagedLevel?.zoneScore || 0) ||
    (b.stagedLevel?.rr || b.stagedLevel?.targetRR || 0) - (a.stagedLevel?.rr || a.stagedLevel?.targetRR || 0) ||
    a.symbol.localeCompare(b.symbol)
  );

  // Portfolio-level Concurrent Index Limit (Bug 3 Hardening: Max 2 concurrent open equity index prime setups)
  const INDEX_SET = new Set(["NAS100", "US500", "SP500", "US30", "DJ30", "GER40", "UK100", "JP225"]);
  let indexCount = 0;
  for (const pair of rankedPairs) {
    if (pair.status === "PRIME_QUALIFIED" && pair.isTradeable && pair.permitted) {
      if (INDEX_SET.has(canonOf(pair.symbol))) {
        if (indexCount >= 2) {
          pair.permitted = false;
          pair.status = "BLOCKED_CONCURRENT_INDEX_LIMIT";
          pair.statusReason = "Max 2 concurrent equity index positions reached to prevent correlated drawdown.";
          pair.vetoes.push({ code: "CONCURRENT_INDEX_LIMIT", reason: pair.statusReason });
        } else {
          indexCount++;
        }
      }
    }
  }

  const legacyPrime = rankedPairs.filter(r => r.status === "PRIME_QUALIFIED" && r.isTradeable && r.permitted);
  const seenPrimeKeys = new Set(
    legacyPrime.map((s) => `${canonOf(s.symbol)}:${s.entryModel?.id || s.stagedLevel?.modelId || ""}:${s.stagedLevel?.signalBarTime || ""}`)
  );
  const primeSetups = [...legacyPrime];
  for (const ps of extraPortfolioPrimeSetups) {
    if (!ps?.permitted || !ps?.stagedLevel) continue;
    const pk = `${canonOf(ps.symbol)}:${ps.entryModel?.id || ps.stagedLevel?.modelId || ""}:${ps.stagedLevel?.signalBarTime || ""}`;
    if (!seenPrimeKeys.has(pk)) {
      seenPrimeKeys.add(pk);
      primeSetups.push(ps);
    }
  }
  return {
    scannedAt: new Date(now), activeTimeSlot, timeSlotPermitted: timeCheck.permitted, timeSlotReason: timeCheck.reason,
    totalScanned: rankedPairs.length, mainWatchlistCount: rankedPairs.filter(r => r.isInMainWatchlist).length,
    contextOnlyCount: rankedPairs.filter(r => !r.isTradeable).length, mainWatchlistSymbols: watchlist, rankedPairs, primeSetups,
    primeCount: primeSetups.length, watchingCount: rankedPairs.filter(r => r.status === "WATCHING_RETRACE").length,
    blockedCount: rankedPairs.filter(r => (r.status.startsWith("BLOCKED") || r.status.startsWith("OFF_SESSION")) && r.isTradeable).length,
  };
}

function sameRange(before, after) {
  if (!before || !after) return true;
  return Math.abs(Number(before.high) - Number(after.high)) <= 0.05 * Math.abs(Number(before.high) - Number(before.low) || 1) &&
    Math.abs(Number(before.low) - Number(after.low)) <= 0.05 * Math.abs(Number(before.high) - Number(before.low) || 1);
}

// Arming and execution revalidate macro context, structural bounds, and risk boundaries.
// Resting limit orders are not discarded merely because price is in-between retracement.
export async function revalidateTradeIdea(trade, cfg = {}, now = new Date()) {
  const vetoes = [];
  let brain = null;
  let evaluation = null;
  let comparisonResult = null;
  try {
    const nowMs = new Date(now).getTime();
    const symbol = trade.symbol || trade.tradeableSymbol;
    const watchlist = cfg.mainWatchlistSymbols || await getMainWatchlistSymbols();
    if (!isSymbolInMainWatchlist(symbol, watchlist)) vetoes.push({ code: "WATCHLIST_RESTRICTED", reason: "Trade symbol is no longer in the Main Watchlist." });
    if ((cfg.blacklist || []).some(s => canonOf(s) === canonOf(symbol))) vetoes.push({ code: "BLACKLISTED", reason: "Trade symbol is blacklisted." });

    const original = trade.stagedLevel || trade.snapshot?.stagedLevel || trade;
    const sl = trade.initialSlPrice ?? trade.slPrice ?? original.sl;
    const tp = trade.fullTp ?? trade.targetDOL?.price ?? trade.targets?.at(-1)?.price ?? trade.tpPrice ?? original.fullTp ?? original.tp;
    const isFilledOrActive = Boolean(trade.filledAt || ["active", "managing", "closing"].includes(trade.status));

    const isPortfolioReval = Boolean(
      trade.levelDetails?.skipRevalidation ||
      trade.stagedLevel?.skipRevalidation ||
      trade.levelDetails?.respectCustomTargets ||
      isPortfolioModelId(trade.modelId || trade.entryModel?.id)
    );
    if (isPortfolioReval) {
      if (!isFilledOrActive && isDeadZone(nowMs)) {
        vetoes.push({ code: "DEAD_ZONE", reason: "Daily Rollover Dead Zone (00:00 - 02:00 EET)." });
      }
      const frames = await fetchFrameSet(symbol, cfg, nowMs, false).catch(() => null);
      const current = frames?.M5?.at(-1)?.close ?? frames?.M15?.at(-1)?.close ?? trade.currentPrice ?? null;
      if (!isFilledOrActive && current != null && sl != null && (trade.dir === 1 ? current <= sl : current >= sl)) {
        vetoes.push({ code: "STRUCTURE_INVALIDATED", reason: "Structural stop level already breached prior to entry." });
      }
      return {
        permitted: vetoes.length === 0,
        vetoes,
        brain: trade.brain || null,
        evaluation: null,
        comparisonResult: null,
        freshLevel: null,
      };
    }

    const gathered = new Map();
    const names = [symbol, ...(SMT_PAIRS[canonOf(symbol)] || []).map(s => getBrokerWatchlistSymbol(s, watchlist))];
    await Promise.all(names.map(async s => gathered.set(canonOf(s), await fetchFrameSet(s, cfg, nowMs, false))));
    const frames = gathered.get(canonOf(symbol));
    
    const entry = trade.entryPrice ?? original.entry;
    const isProp = trade.managementLogic === "prop_firm_safe" || trade.legId === "prop_firm";
    const current = frames?.M5?.at(-1)?.close ?? frames?.M15?.at(-1)?.close;

    // 1. Structural stop breach before fill (only for pre-fill resting limit orders)
    if (!isFilledOrActive && current != null && sl != null && (trade.dir === 1 ? current <= sl : current >= sl)) {
      vetoes.push({ code: "STRUCTURE_INVALIDATED", reason: "Structural invalidation has already traded before entry fill." });
    }
    // 2. Full target already achieved before limit retracement (only for pre-fill resting limit orders)
    if (!isFilledOrActive && current != null && tp != null && (trade.dir === 1 ? current >= tp : current <= tp)) {
      vetoes.push({ code: "TARGET_ALREADY_HIT", reason: "Target has already traded prior to limit entry fill." });
    }

    const beforeBrain = trade.brain || trade.snapshot?.brain || {};
    const targetScenario = SCENARIOS.DAY;
    evaluation = evaluateSymbol(symbol, frames, gathered, { ...cfg, priorState: beforeBrain }, nowMs, targetScenario);
    brain = evaluation.brain;

    // 3. Macro directional inversion
    const macroDir = brain.macroDir ?? (brain.macroBias === "BULLISH" ? 1 : brain.macroBias === "BEARISH" ? -1 : 0);
    if (macroDir !== 0 && trade.dir !== 0 && macroDir !== trade.dir) {
      vetoes.push({ code: "THESIS_CHANGED", reason: `Macro directional thesis inverted to ${brain.macroBias} against trade.` });
    }

    // 4. Dealing range structural integrity
    const range = brain.dealingRange || evaluation.bias?.ranges?.H4;
    if (range && (!Number.isFinite(Number(range.high)) || !Number.isFinite(Number(range.low)) || Number(range.high) <= Number(range.low))) {
      vetoes.push({ code: "RANGE_CHANGED", reason: "Protected dealing range anchors are invalid." });
    }

    // 5. Target DOL consumed
    const dol = trade.targetDOL || original.targetDOL || beforeBrain.targetDOL;
    const fresh = evaluation.stagedLevel;
    const dolConsumed = dol && brain.targetDOL && (
      brain.targetDOL.consumed === true ||
      ["swept", "consumed", "broken"].includes(String(brain.targetDOL.state || "").toLowerCase())
    );
    if (dolConsumed) {
      // Target Progression: if original DOL was consumed favorably and fresh setup establishes next target in same direction, do not veto
      const thresholdRR = isProp ? (cfg.propFirmMinRR || 1.0) : (cfg.minRR || 1.0);
      const hasNextValidSetup = fresh && fresh.dir === trade.dir && (fresh.targetRR >= thresholdRR || fresh.confluenceScore >= 60);
      const dirAligned = (trade.dir === 1 ? (macroDir >= 0) : (macroDir <= 0));
      if (!hasNextValidSetup || !dirAligned) {
        vetoes.push({ code: "DOL_CHANGED", reason: "Original draw on liquidity was consumed and no active forward target runway remains." });
      }
    }

    // 6. Retain candidate identity and score without demanding a new synthetic bar trigger
    const originalConfluence = Number(original.confluenceScore || trade.confluenceScore || original.opportunityScore || 70);
    const confluenceScore = (fresh && fresh.dir === trade.dir) ? (fresh.confluenceScore || originalConfluence) : originalConfluence;
    const candidate = {
      ...original,
      modelId: trade.modelId || original.modelId || trade.entryModel?.id || original.id || "retail_trap_inducement",
      tf: original.tf || trade.tf || "M15",
      targets: trade.targets || original.targets,
      evidence: trade.evidence || original.evidence,
      confluenceScore,
      isExistingTrade: true,
      managementLogic: trade.managementLogic || original.managementLogic,
      legId: trade.legId || original.legId,
      isPropFirm: Boolean(isProp),
      tp: trade.tpPrice ?? trade.tp ?? original.tp,
      targetRR: trade.targetRR ?? original.targetRR ?? trade.rr ?? original.rr,
    };

    const gate = evaluateExecutionVetoes({
      symbol,
      dir: trade.dir,
      entry,
      sl,
      brain,
      frames,
      config: {
        ...cfg,
        scenario: evaluation.resolution.scenario,
        candidate,
        isExistingTrade: true,
        skipLimitGeometryCheck: true,
        managementLogic: candidate.managementLogic,
        legId: candidate.legId,
        isPropFirm: Boolean(isProp),
      },
      now,
    });
    vetoes.push(...gate.vetoes);

    // Continuous Setup-vs-Setup Comparison & Hot-Swap Redecision
    const freshChampion = evaluation?.stagedLevel;
    const topContenders = freshChampion?.topContenders || freshChampion?.allCandidates?.slice(0, 3) || [];
    comparisonResult = evaluateSetupVsSetupComparison({
      currentTrade: trade,
      freshChampion,
      topContenders,
      brain,
      dir: trade.dir,
      units: symbolUnits(symbol, cfg),
    });

    if (comparisonResult.action === "UPGRADE_HTF_MAGNET") {
      vetoes.push({ code: "HTF_MAGNET_TRAP", reason: comparisonResult.reason });
    }
  } catch (error) {
    vetoes.push({ code: "REVALIDATION_UNAVAILABLE", reason: `Fresh thesis validation failed: ${error.message}` });
  }
  return {
    permitted: vetoes.length === 0,
    vetoes: vetoes.filter((v, i, all) => all.findIndex(x => x.code === v.code) === i),
    brain,
    freshLevel: evaluation?.stagedLevel,
    topContenders: evaluation?.stagedLevel?.topContenders || evaluation?.stagedLevel?.allCandidates?.slice(0, 3) || [],
    comparisonResult,
    evaluation,
  };
}

function liveDolMatch(before, after) {
  if (!before || !after) return true;
  return after.consumed !== true && !["swept", "consumed", "broken"].includes(String(after.state || "").toLowerCase());
}

