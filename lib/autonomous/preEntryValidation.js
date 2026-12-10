// Autonomous Pre-Entry Validation Engine (APVE)
// Lightweight pre-entry thesis verification executed right before arming, limit order placement,
// and tick entry trigger to ensure that structural or market changes during the staged window
// have not invalidated the trade idea.

import { avgRange } from "../patterns/core.js";
import { getCurrentTimeSlot, getEetTime } from "./timeslots.js";
import { canonOf } from "./symbols.js";

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const finite = (v) => v != null && Number.isFinite(Number(v));
const positive = (v) => Number.isFinite(Number(v)) && Number(v) > 0;

/**
 * Pillar 1: Level Geometry & Structural Lifecycle
 * Lightweight checks: Stop Loss breach, Target already achieved, or Dealing Range extreme blowout.
 */
export function evaluateLevelGeometry(trade, currentPrice, frames = {}) {
  const vetoes = [];
  const entry = Number(trade.entryPrice);
  const sl = Number(trade.initialSlPrice ?? trade.slPrice);
  const tp = Number(trade.levelDetails?.fullTp ?? trade.fullTp ?? trade.targetDOL?.price ?? trade.targets?.at(-1)?.price ?? trade.tpPrice);
  const dir = Number(trade.dir);

  if (!positive(entry) || !positive(sl)) {
    return { pass: true, score: 25, details: { note: "Missing geometry bounds, bypassed" } };
  }

  // Gracefully fallback to latest candle close or entry if currentPrice is not a positive quote
  const price = positive(currentPrice)
    ? Number(currentPrice)
    : Number(frames?.M15?.at(-1)?.close ?? frames?.M5?.at(-1)?.close ?? entry);

  // 1. Structural stop breach or micro-distance violation before fill
  if (dir === 1 && price <= sl) {
    vetoes.push({
      code: "STOP_ALREADY_BREACHED",
      reason: `Structural stop level (${sl}) was breached prior to entry fill (current: ${price})`,
      pillar: "geometry",
    });
  } else if (dir === -1 && price >= sl) {
    vetoes.push({
      code: "STOP_ALREADY_BREACHED",
      reason: `Structural stop level (${sl}) was breached prior to entry fill (current: ${price})`,
      pillar: "geometry",
    });
  } else {
    // 1b. Proximity to stop loss check: If price has crossed the limit entry toward SL,
    // preserve disaster protection against slippage/gap crashes (>85% into stop) while allowing
    // valid tight structural stops on EURUSD / SP500 / GER40 to fill normally at entry touch.
    const currentRisk = Math.abs(price - sl);
    const rawInitRisk = Number(trade.initialRiskDistance || Math.abs(entry - sl) || 0);
    const minRequiredRisk = rawInitRisk > 0
      ? (rawInitRisk * 0.15)
      : Number(trade.slAudit?.assetNoiseFloor || 0);
    if (minRequiredRisk > 0 && currentRisk < minRequiredRisk) {
      if (dir === 1 && price <= entry) {
        vetoes.push({
          code: "PRICE_TOO_CLOSE_TO_SL",
          reason: `Current price (${price}) has crossed limit entry (${entry}) and is within ${currentRisk.toFixed(2)} of SL (${sl}); minimum required noise clearance is ${minRequiredRisk.toFixed(2)}`,
          pillar: "geometry",
        });
      } else if (dir === -1 && price >= entry) {
        vetoes.push({
          code: "PRICE_TOO_CLOSE_TO_SL",
          reason: `Current price (${price}) has crossed limit entry (${entry}) and is within ${currentRisk.toFixed(2)} of SL (${sl}); minimum required noise clearance is ${minRequiredRisk.toFixed(2)}`,
          pillar: "geometry",
        });
      }
    }
  }

  // 2. Full target already achieved before entry (move completed, chasing exhausted move)
  if (positive(tp)) {
    if (dir === 1 && price >= tp) {
      vetoes.push({
        code: "TARGET_ALREADY_REACHED",
        reason: `Target price (${tp}) was already reached prior to entry fill (move already played out)`,
        pillar: "geometry",
      });
    } else if (dir === -1 && price <= tp) {
      vetoes.push({
        code: "TARGET_ALREADY_REACHED",
        reason: `Target price (${tp}) was already reached prior to entry fill (move already played out)`,
        pillar: "geometry",
      });
    } else {
      // 2b. Target runway largely exhausted before placement (move already >= 70% completed)
      // Dual-Leg Normalization: evaluate runway against the structural target (or fullTp) so that
      // tight bracket legs (like tradeProp) do not suffer false exhaustion while tradeDefault passes.
      // Additionally require the move in R to be >= 1.0R so minor sub-R noise doesn't trigger vetoes.
      const structuralTp = Number(trade.levelDetails?.fullTp ?? trade.fullTp ?? trade.targetDOL?.price ?? trade.targets?.at(-1)?.price ?? tp);
      const effectiveTp = positive(structuralTp) ? structuralTp : tp;
      const totalTargetMove = dir === 1 ? (effectiveTp - entry) : (entry - effectiveTp);
      const riskDist = trade.initialRiskDistance || Math.abs(entry - sl);
      if (totalTargetMove > 0 && riskDist > 0) {
        const moveDone = dir === 1 ? (price - entry) : (entry - price);
        const moveInR = moveDone / riskDist;
        // Relaxed: Move threshold from 70% / 1.0R to 80% / 1.5R to prevent early impulse bounces from killing limits
        if (moveDone > 0 && (moveDone / totalTargetMove) >= 0.88 && moveInR >= 2.2) {
          const consumedPct = Math.round((moveDone / totalTargetMove) * 100);
          vetoes.push({
            code: "TARGET_RUNWAY_EXHAUSTED",
            reason: `Target distance already ${consumedPct}% consumed (${moveInR.toFixed(1)}R) before entry fill; awaiting retracement closer to limit entry.`,
            pillar: "geometry",
          });
        }
      }
    }
  }

  // 3. Dealing range structural extreme break (if dealingRange is recorded and stop was inside range)
  const range = trade.dealingRange || trade.brain?.dealingRange;
  const isRaidModel = String(trade.modelId || trade.entryModel?.id).toLowerCase().startsWith("retail_trap_");
  if (!isRaidModel && range && finite(range.high) && finite(range.low) && range.high > range.low) {
    const slInside = dir === 1 ? sl >= range.low : sl <= range.high;
    if (slInside) {
      const bars = frames?.M15 || frames?.H1 || [];
      const lastBar = bars.at(-1);
      if (lastBar) {
        if (dir === 1 && lastBar.close < range.low) {
          vetoes.push({
            code: "DEALING_RANGE_BLOWN",
            reason: `Dealing range low (${range.low}) broken with candle close (${lastBar.close}); range invalidated`,
            pillar: "geometry",
          });
        } else if (dir === -1 && lastBar.close > range.high) {
          vetoes.push({
            code: "DEALING_RANGE_BLOWN",
            reason: `Dealing range high (${range.high}) broken with candle close (${lastBar.close}); range invalidated`,
            pillar: "geometry",
          });
        }
      }
    }
  }

  const pass = vetoes.length === 0;
  return {
    pass,
    score: pass ? 25 : 0,
    vetoes,
    details: { entry, sl, tp, price, rangeVerified: Boolean(range) },
  };
}

/**
 * Pillar 2: Adverse Freight Train / Momentum Expansion
 * Differentiates healthy gradual retracements from violent multi-candle marubozu expansions
 * crashing straight through the POI without deceleration.
 */
export function evaluateAdverseVelocity(trade, frames = {}) {
  const vetoes = [];
  const dir = Number(trade.dir);
  const tf = trade.tf || "M15";
  const canonTf = tf === "5M" ? "M5" : tf === "15M" ? "M15" : tf === "30M" ? "M30" : tf === "1H" ? "H1" : tf === "4H" ? "H4" : tf === "1D" ? "D1" : tf;
  const bars = frames?.[tf] || frames?.[canonTf] || frames?.M15 || frames?.M5 || [];

  if (bars.length < 5) {
    return { pass: true, score: 25, vetoes: [], details: { state: "INSUFFICIENT_BARS_PASS" } };
  }

  const aRange = avgRange(bars, 30);
  const recent = bars.slice(-3); // Last 3 completed candles approaching the zone

  // Check if ALL 3 recent candles are strongly adverse (bearish for buy, bullish for sell)
  const allAdverse = recent.every((b) => (dir === 1 ? b.close < b.open : b.close > b.open));

  if (allAdverse) {
    const avgBody = recent.reduce((sum, b) => sum + Math.abs(b.close - b.open), 0) / 3;
    const avgCandleRange = recent.reduce((sum, b) => sum + (b.high - b.low), 0) / 3;
    const bodyRatio = avgCandleRange > 0 ? avgBody / avgCandleRange : 0;
    const atrMultiplier = aRange > 0 ? avgCandleRange / aRange : 1;

    // Freight train: 3 consecutive adverse candles, > 75% body ratio (marubozu), and > 2.0x average ATR
    if (bodyRatio >= 0.75 && atrMultiplier >= 2.0) {
      vetoes.push({
        code: "ADVERSE_FREIGHT_TRAIN",
        reason: `Violent adverse momentum expansion (${atrMultiplier.toFixed(1)}x ATR, ${(bodyRatio * 100).toFixed(0)}% body) crashing towards entry without deceleration`,
        pillar: "velocity",
      });
    }
  }

  const pass = vetoes.length === 0;
  return {
    pass,
    score: pass ? 25 : 0,
    vetoes,
    details: { allAdverse, avgRange: aRange },
  };
}

/**
 * Pillar 3: Model-Specific Entry Integrity
 * Tailored lightweight structural checks for each distinct entry model.
 */
export function evaluateModelSpecificIntegrity(trade, frames = {}, currentPrice = null) {
  const vetoes = [];
  const modelId = String(trade.modelId || trade.entryModel?.id || trade.stagedLevel?.modelId || "retail_trap_inducement").toLowerCase();
  const dir = Number(trade.dir);
  const tf = trade.tf || "M15";
  const canonTf = tf === "5M" ? "M5" : tf === "15M" ? "M15" : tf === "30M" ? "M30" : tf === "1H" ? "H1" : tf === "4H" ? "H4" : tf === "1D" ? "D1" : tf;
  const bars = frames?.[tf] || frames?.[canonTf] || frames?.M15 || frames?.H1 || frames?.M5 || [];

  if (modelId.startsWith("retail_trap_")) {
    const ev = trade.evidence || trade.stagedLevel?.evidence || trade.levelDetails?.evidence || {};
    const sweepExtreme = Number(ev.sweepExtreme ?? trade.stagedLevel?.extreme);
    const retailBounceExtreme = Number(ev.retailBounceExtreme ?? ev.retailStopsPrice);
    const formationTime = Number(ev.formationTime || 0);
    const lastBar = bars.at(-1);
    const isFilledOrActive = Boolean(trade.filledAt || ["active", "managing", "closing"].includes(trade.status));

    // Check A: Institutional reversal extreme breached
    if (finite(sweepExtreme) && lastBar) {
      if (dir === 1 && lastBar.close < sweepExtreme) {
        vetoes.push({
          code: "RETAIL_TRAP_ORIGIN_BREACHED",
          reason: `${tf} closed (${lastBar.close}) below counter-reversal extreme (${sweepExtreme}); trap thesis invalidated`,
          pillar: "modelSpecific",
        });
      } else if (dir === -1 && lastBar.close > sweepExtreme) {
        vetoes.push({
          code: "RETAIL_TRAP_ORIGIN_BREACHED",
          reason: `${tf} closed (${lastBar.close}) above counter-reversal extreme (${sweepExtreme}); trap thesis invalidated`,
          pillar: "modelSpecific",
        });
      }
    }

    // Check B: Stop-Integrity Guard (Untapped Retail Stops S_retail prior to entry fill)
    if (!isFilledOrActive && finite(retailBounceExtreme)) {
      const postBars = formationTime > 0 ? bars.filter((b) => Number(b.time || 0) > formationTime) : [];
      const sweptOnBar = postBars.some((b) => (dir === -1 ? b.low <= retailBounceExtreme : b.high >= retailBounceExtreme));
      const sweptOnPrice = positive(currentPrice) && (dir === -1 ? Number(currentPrice) <= retailBounceExtreme : Number(currentPrice) >= retailBounceExtreme);
      if (sweptOnBar || sweptOnPrice) {
        vetoes.push({
          code: "RETAIL_STOPS_ALREADY_SWEPT",
          reason: `Retail confirmation stops (${retailBounceExtreme}) were already swept prior to limit fill; trap fuel exhausted`,
          pillar: "modelSpecific",
        });
      }
    }
  }

  const pass = vetoes.length === 0;
  return {
    pass,
    score: pass ? 25 : 0,
    vetoes,
    details: { modelId },
  };
}

/**
 * Pillar 4: External Market & Macro Regime
 * Lightweight checks for macro trend inversion and toxic spread rollover dead zones.
 */
export function evaluateExternalRegime(trade, brain = null, config = {}, now = new Date()) {
  const vetoes = [];
  const dir = Number(trade.dir);

  // 1. Toxic Rollover Dead Zone Check (00:00 - 02:00 EET spread spikes)
  const { h } = getEetTime(new Date(now));
  const isDeadZone = h >= 0 && h < 2;
  const allowDeadZone = config.allowedTimeSlots?.dead_zone === true;

  if (isDeadZone && !allowDeadZone) {
    vetoes.push({
      code: "DEAD_ZONE_RESTRICTION",
      reason: "Entry triggered inside 00:00–02:00 EET daily rollover window (high spread friction)",
      pillar: "externalRegime",
    });
  }

  // 2. Macro Directional Thesis Inversion
  // If higher-timeframe brain bias has flipped completely opposing the trade with high conviction (>= 60)
  if (brain) {
    const macroDir = brain.macroDir ?? (brain.macroBias === "BULLISH" ? 1 : brain.macroBias === "BEARISH" ? -1 : 0);
    const conviction = Number(brain.conviction || brain.macroConviction || 50);
    const isPoiTrapException = Boolean(
      String(trade.modelId || trade.entryModel?.id || "").toLowerCase().startsWith("retail_trap_") &&
      (trade.evidence?.htfPoiRejection === true || trade.stagedLevel?.evidence?.htfPoiRejection === true || trade.levelDetails?.evidence?.htfPoiRejection === true || brain?.retailTrapContext?.allowNeutralPoiTrap === true) &&
      macroDir === 0
    );

    if (macroDir !== 0 && dir !== 0 && macroDir !== dir && conviction >= 60) {
      vetoes.push({
        code: "MACRO_BIAS_INVERTED",
        reason: `Higher timeframe macro bias inverted to ${brain.macroBias} (${conviction}% conviction) against trade`,
        pillar: "externalRegime",
      });
    }

    // 3. Sovereign Directional Permission Check
    if (brain.action === "STAND_ASIDE" && !isPoiTrapException) {
      vetoes.push({
        code: "BRAIN_NOT_PERMITTED",
        reason: `Authoritative institutional brain requires STAND_ASIDE before entry (verdict: ${brain.verdict || "UNKNOWN"})`,
        pillar: "externalRegime",
      });
    } else if (!isPoiTrapException) {
      const isPullbackState = brain.action === "WAIT_FOR_15M_PULLBACK" || brain.action === "WAIT_FOR_15M_TRIGGER" || brain.action === "TRAP_ABSORPTION_WATCH";
      const isLimitOrder = trade.orderType === "limit" || trade.status === "staged" || trade.status === "pending";
      const compass = brain.macroCompass || brain.compass || (brain.macroDir === 1 ? "BULLISH" : brain.macroDir === -1 ? "BEARISH" : null);
      const compassAligned = dir === 1 ? (compass === "BULLISH" || brain.macroDir === 1) : (compass === "BEARISH" || brain.macroDir === -1);
      // Resting limits waiting for pullbacks aligned with macro compass are safe
      const isExemptPullbackLimit = isPullbackState && isLimitOrder && (compassAligned || brain.action === "TRAP_ABSORPTION_WATCH");

      if (dir === 1 && brain.allowedToLong === false && !isExemptPullbackLimit) {
        vetoes.push({
          code: "BRAIN_NOT_PERMITTED",
          reason: `Authoritative institutional brain forbids LONG before entry (action: ${brain.action || "BLOCKED"}, verdict: ${brain.verdict || "UNKNOWN"})`,
          pillar: "externalRegime",
        });
      } else if (dir === -1 && brain.allowedToShort === false && !isExemptPullbackLimit) {
        vetoes.push({
          code: "BRAIN_NOT_PERMITTED",
          reason: `Authoritative institutional brain forbids SHORT before entry (action: ${brain.action || "BLOCKED"}, verdict: ${brain.verdict || "UNKNOWN"})`,
          pillar: "externalRegime",
        });
      }
    }
  }

  const pass = vetoes.length === 0;
  return {
    pass,
    score: pass ? 25 : 0,
    vetoes,
    details: { isDeadZone, macroVerified: Boolean(brain) },
  };
}

/**
 * Master Coordinator: Autonomous Pre-Entry Validation Engine (APVE)
 * Synthesizes all 4 pillars to deliver a definitive, non-restrictive go/no-go verdict on entry.
 */
export async function validatePreEntrySetup({
  trade,
  frames = {},
  currentPrice = null,
  brain = null,
  config = {},
  now = new Date(),
} = {}) {
  if (!trade) {
    return { ok: false, action: "VETO", score: 0, vetoes: [{ code: "MISSING_TRADE", reason: "No trade provided" }] };
  }

  const geometry = evaluateLevelGeometry(trade, currentPrice, frames);
  const skipLegacyPreEntry = Boolean(
    trade.levelDetails?.skipLegacyPreEntry ||
    trade.stagedLevel?.skipLegacyPreEntry ||
    trade.levelDetails?.respectCustomTargets
  );
  if (skipLegacyPreEntry) {
    const orderType = trade.orderType || trade.levelDetails?.entryOrderType || "limit";
    if (orderType === "market" && positive(currentPrice) && positive(trade.entryPrice)) {
      const risk = Math.abs(Number(trade.entryPrice) - Number(trade.initialSlPrice ?? trade.slPrice));
      const drift = Math.abs(Number(currentPrice) - Number(trade.entryPrice));
      // Allow normal 5-minute scan interval movement; only veto runaway chase (>85% R drift)
      if (risk > 0 && drift > risk * 0.85) {
        geometry.vetoes.push({
          code: "MARKET_DRIFT_EXCESSIVE",
          reason: `Market quote (${currentPrice}) drifted ${drift.toFixed(2)} (>85% R) away from signal bar close (${trade.entryPrice})`,
          pillar: "geometry",
        });
      }
    }
    const ok = geometry.vetoes.length === 0;
    return {
      ok,
      action: ok ? "PROCEED" : "VETO",
      score: ok ? 88 : 0,
      modelId: trade.modelId || trade.entryModel?.id || "portfolio_model",
      horizon: trade.horizon || "day",
      vetoes: geometry.vetoes,
      reasons: geometry.vetoes.map((v) => v.reason),
      pillars: { geometry },
      evaluatedAt: new Date(now),
    };
  }

  const velocity = evaluateAdverseVelocity(trade, frames);
  const modelSpecific = evaluateModelSpecificIntegrity(trade, frames, currentPrice);
  const externalRegime = evaluateExternalRegime(trade, brain || trade.brain, config, now);

  const allVetoes = [
    ...geometry.vetoes,
    ...velocity.vetoes,
    ...modelSpecific.vetoes,
    ...externalRegime.vetoes,
  ];

  const totalScore = geometry.score + velocity.score + modelSpecific.score + externalRegime.score;
  const ok = allVetoes.length === 0;

  return {
    ok,
    action: ok ? "PROCEED" : "VETO",
    score: totalScore,
    modelId: trade.modelId || trade.entryModel?.id || "retail_trap_inducement",
    horizon: trade.horizon || "day",
    vetoes: allVetoes,
    reasons: allVetoes.map((v) => v.reason),
    pillars: {
      geometry,
      velocity,
      modelSpecific,
      externalRegime,
    },
    evaluatedAt: new Date(now),
  };
}
