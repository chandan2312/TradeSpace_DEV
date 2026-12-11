import assert from "node:assert/strict";
import { computeBarCloseAlignedDelayMs, getAdaptiveScheduleWindow } from "./lib/autonomous/timeslots.js";
import { evaluateAllEntryModels } from "./lib/autonomous/models.js";
import { DEFAULT_AUTONOMOUS_CONFIG } from "./lib/autonomous/store.js";

console.log("===============================================================================");
console.log("TEST SUITE: Zero-Latency Structural Upgrades (Bar-Close, 3-Bar MSS, Proximal, M5 Bifurcation)");
console.log("===============================================================================");

// -----------------------------------------------------------------------------
// 1. Bar-Close Aligned Killzone Scheduling (Option #4)
// -----------------------------------------------------------------------------
{
  // At 10:02:47.000 UTC with 5m interval -> next close 10:05:00 + 3s = 10:05:03 => 136,000 ms
  const t1 = Date.UTC(2026, 11, 10, 10, 2, 47, 0);
  const d1 = computeBarCloseAlignedDelayMs(t1, 5, 3000);
  assert.equal(d1, 136_000, `Expected 136000ms to :05:03, got ${d1}`);

  // Right at 10:04:59.000 UTC -> target 10:05:03 (4000ms away)
  const t2 = Date.UTC(2026, 11, 10, 10, 4, 59, 0);
  const d2 = computeBarCloseAlignedDelayMs(t2, 5, 3000);
  assert.equal(d2, 4_000, `Expected 4000ms to :05:03, got ${d2}`);

  // At 10:05:02.000 UTC (<1.5s to 10:05:03) -> rolls cleanly to 10:10:03 (301,000ms)
  const t3 = Date.UTC(2026, 11, 10, 10, 5, 2, 0);
  const d3 = computeBarCloseAlignedDelayMs(t3, 5, 3000);
  assert.equal(d3, 301_000, `Expected rollover to 10:10:03 (301000ms), got ${d3}`);

  // Killzone fallback guarantees <= 5m even outside initial 2-3h peak counters (e.g. 19:00 EET London Close)
  // 19:00 EET (winter UTC+2) = 17:00 UTC
  const londonCloseUtc = new Date(Date.UTC(2026, 0, 15, 17, 0, 0));
  const sched = getAdaptiveScheduleWindow(londonCloseUtc, DEFAULT_AUTONOMOUS_CONFIG);
  assert.equal(sched.isPeak, true, "Killzone window stays in fast cadence");
  assert.ok(sched.effectiveIntervalMin <= 5, `Killzone effectiveIntervalMin <= 5, got ${sched.effectiveIntervalMin}`);
  console.log("✅ PASS: Bar-close scan alignment (+3s settle) & Killzone fast cadence verified");
}

// -----------------------------------------------------------------------------
// Helper builders for causal closed bar fixtures
// -----------------------------------------------------------------------------
function makeM15IctSetup({ nowMs, tightDolPrice = null, use3BarOnlyPivot = false }) {
  const step = 900;
  const tEnd = Math.floor(nowMs / 1000) - step; // last bar closeTime <= now
  const bars = [];
  const baseT = tEnd - 29 * step;
  for (let i = 0; i < 30; i++) {
    bars.push({
      time: baseT + i * step,
      open: 1.0900,
      high: 1.0908,
      low: 1.0894,
      close: 1.0902,
      closed: true,
    });
  }
  // Pre-raid internal swing high (pivot) + low (to sweep)
  if (use3BarOnlyPivot) {
    // Low at idx 16 (5-bar low), High at idx 19 (3-bar only because idx 18 & 20 are close, idx 17 is HIGHER)
    bars[15] = { ...bars[15], open: 1.0910, high: 1.0920, low: 1.0900, close: 1.0905 };
    bars[16] = { ...bars[16], open: 1.0905, high: 1.0908, low: 1.0880, close: 1.0892 }; // confirmed low
    bars[17] = { ...bars[17], open: 1.0892, high: 1.0925, low: 1.0890, close: 1.0900 }; // blocks 5-bar high at idx 19!
    bars[18] = { ...bars[18], open: 1.0900, high: 1.0906, low: 1.0892, close: 1.0901 };
    bars[19] = { ...bars[19], open: 1.0901, high: 1.0915, low: 1.0898, close: 1.0903 }; // 3-bar swing high (NOT 5-bar!)
    bars[20] = { ...bars[20], open: 1.0903, high: 1.0909, low: 1.0895, close: 1.0896 }; // confirms idx 19 on idx 20
  } else {
    bars[16] = { ...bars[16], open: 1.0904, high: 1.0906, low: 1.0880, close: 1.0892 }; // confirmed 5-bar low
    bars[20] = { ...bars[20], open: 1.0900, high: 1.0915, low: 1.0895, close: 1.0902 }; // confirmed 5-bar high
  }
  // idx 23: Sweep below idx 16 low (1.0880) down to 1.0870, reclaim above 1.0880
  bars[23] = { ...bars[23], open: 1.0888, high: 1.0892, low: 1.0870, close: 1.0885 };
  // idx 24: Candle 1 of FVG (high 1.0896)
  bars[24] = { ...bars[24], open: 1.0885, high: 1.0896, low: 1.0883, close: 1.0894 };
  // idx 25: Displaced MSS close through 1.0915 (big bullish candle)
  bars[25] = { ...bars[25], open: 1.0894, high: 1.0934, low: 1.0893, close: 1.0932 };
  // idx 26: Candle 3 of FVG (low = 1.0916 -> FVG [1.0896, 1.0916], CE = 1.0906, proximal = 1.0916)
  bars[26] = { ...bars[26], open: 1.0932, high: 1.0940, low: 1.0916, close: 1.0935 };
  for (let i = 27; i < 30; i++) {
    bars[i] = { ...bars[i], open: 1.0932, high: 1.0942, low: 1.0928, close: 1.0938 };
  }

  const h1 = [
    { time: baseT - 4 * 3600, open: 1.0880, high: 1.0905, low: 1.0875, close: 1.0895, closed: true },
    { time: baseT - 3 * 3600, open: 1.0895, high: 1.0920, low: 1.0890, close: 1.0910, closed: true },
    { time: baseT - 2 * 3600, open: 1.0910, high: 1.0935, low: 1.0900, close: 1.0925, closed: true },
    { time: baseT - 1 * 3600, open: 1.0925, high: 1.0940, low: 1.0915, close: 1.0930, closed: true },
  ];
  const h4 = [
    { time: baseT - 4 * 14400, open: 1.0870, high: 1.0910, low: 1.0865, close: 1.0900, closed: true },
    { time: baseT - 3 * 14400, open: 1.0900, high: 1.0935, low: 1.0885, close: 1.0920, closed: true },
    { time: baseT - 2 * 14400, open: 1.0920, high: 1.0955, low: 1.0895, close: 1.0940, closed: true },
    { time: baseT - 1 * 14400, open: 1.0940, high: 1.0960, low: 1.0910, close: 1.0940, closed: true },
  ];
  const d1 = [
    { time: baseT - 2 * 86400, open: 1.0860, high: 1.0960, low: 1.0850, close: 1.0940, closed: true },
    { time: baseT - 1 * 86400, open: 1.0940, high: 1.0980, low: 1.0875, close: 1.0945, closed: true },
  ];
  const dolPrice = tightDolPrice ?? 1.1060;
  const rangeObj = { high: dolPrice, low: 1.0865, eq: (dolPrice + 1.0865) / 2, coveragePct: 35, highAnchor: { confirmationTime: h4[2].time }, lowAnchor: { confirmationTime: h4[2].time } };
  const targetDOL = { id: "DOL_HIGH", name: "H4 High", price: dolPrice, targetSide: "BSL", direction: 1, side: 1, causal: true, state: "UNCONSUMED", tf: "H4", confirmationTime: h4[2].time };
  const brain = {
    macroDir: 1,
    macroBias: "BULLISH",
    macroCompass: "BULLISH",
    action: "READY_FOR_LONG",
    verdict: "STRONG_BULLISH_EXPANSION",
    allowedToLong: true,
    dealingRange: rangeObj,
    targetDOL,
    horizons: { DAY: { macroCompass: "BULLISH", gatekeeper: { vetoActive: false, triggerStatus: "APPROVED" } } },
  };
  return {
    frames: { D1: d1, H4: h4, H1: h1, M15: bars },
    ranges: { ranges: { H4: rangeObj, H1: rangeObj, M15: rangeObj } },
    targetDOL,
    brain,
  };
}

// -----------------------------------------------------------------------------
// 2 & 3. R:R-Gated Proximal Limit + 3-Bar Post-Sweep MSS
// -----------------------------------------------------------------------------
{
  // 17:15 UTC = 19:15 EET (active London Close Killzone)
  const nowMs = Date.UTC(2026, 0, 15, 17, 15, 0);
  const f1 = makeM15IctSetup({ nowMs, tightDolPrice: null, use3BarOnlyPivot: true });
  const resProx = evaluateAllEntryModels({
    symbol: "EURUSD",
    dir: 1,
    scenario: { id: "day", horizonCode: 2, minRR: 1.8 },
    frames: f1.frames,
    ranges: f1.ranges,
    targetDOL: f1.targetDOL,
    brain: f1.brain,
    config: {
      ...DEFAULT_AUTONOMOUS_CONFIG,
      now: nowMs,
      enabledModels: { ict_2022: true, turtle_soup: false, breaker_block: false, ote_continuation: false, silver_bullet: false, displacement_breakout: false, judas_swing: false, smt_divergence_sweep: false, fvg_rejection: false, po3_daily_cycle: false },
    },
  });
  assert.ok(resProx, "3-bar post-sweep MSS + ICT 2022 qualified");
  assert.equal(resProx.modelId, "ict_2022");
  assert.equal(resProx.evidence.entryCalibration, "PROXIMAL", "Proximal FVG edge selected when R:R clears minRR");
  assert.equal(resProx.entry, 1.0916, `Expected proximal FVG top 1.0916, got ${resProx.entry}`);
  assert.ok(resProx.rr >= 1.8, `Proximal R:R must be >= 1.8, got ${resProx.rr}`);

  // Now set a tighter DOL where proximal entry (1.0916) drops R:R < 2.2 while distal CE (1.0906) clears it cleanly
  // SL ~ 1.0867 -> risk at 1.0916 = 0.0049, risk at 1.0906 = 0.0039
  // At DOL = 1.1000: prox reward = 0.0084 (1.71R < 2.2R), CE reward = 0.0094 (2.41R >= 2.2R)
  const fTight = makeM15IctSetup({ nowMs, tightDolPrice: 1.1000, use3BarOnlyPivot: false });
  const resDistal = evaluateAllEntryModels({
    symbol: "EURUSD",
    dir: 1,
    scenario: { id: "day", horizonCode: 2, minRR: 2.2 },
    frames: fTight.frames,
    ranges: fTight.ranges,
    targetDOL: fTight.targetDOL,
    brain: fTight.brain,
    config: {
      ...DEFAULT_AUTONOMOUS_CONFIG,
      now: nowMs,
      minRR: 2.2,
      modelThresholds: { ict_2022: { minConviction: 70, minConfluence: 70, minRR: 2.2 } },
      enabledModels: { ict_2022: true, turtle_soup: false, breaker_block: false, ote_continuation: false, silver_bullet: false, displacement_breakout: false, judas_swing: false, smt_divergence_sweep: false, fvg_rejection: false, po3_daily_cycle: false },
    },
  });
  assert.ok(resDistal, "Distal CE fallback succeeds when proximal lacks minRR");
  assert.equal(resDistal.evidence.entryCalibration, "DISTAL", "Must fall back to DISTAL CE when proximal RR < minRR");
  assert.ok(Math.abs(resDistal.entry - 1.0906) < 1e-6, `Expected CE 1.0906 fallback, got ${resDistal.entry}`);
  console.log("✅ PASS: 3-bar post-sweep MSS & R:R-gated Proximal/Distal fallback verified");
}

// -----------------------------------------------------------------------------
// 4. HTF/M15 Pool Sweep + M5 Causal Bifurcation + Anti-Noise Rejection
// -----------------------------------------------------------------------------
{
  const nowMs = Date.UTC(2026, 0, 15, 17, 15, 0);
  const nowSec = Math.floor(nowMs / 1000);
  const m15Step = 900;
  const m5Step = 300;

  // Construct M15 bars where a PDL/swing sweep JUST happened on M15, with NO M15 MSS+FVG yet (so M15 models alone return null)
  const m15Bars = [];
  const m15Start = nowSec - 25 * m15Step;
  for (let i = 0; i < 25; i++) {
    m15Bars.push({ time: m15Start + i * m15Step, open: 1.0900, high: 1.0908, low: 1.0894, close: 1.0900, closed: true });
  }
  // M15 confirmed low at idx 12
  m15Bars[12] = { ...m15Bars[12], open: 1.0896, high: 1.0900, low: 1.0882, close: 1.0894 };
  // M15 sweep below 1.0882 down to 1.0872 and reclaim on idx 23 (no M15 FVG yet!)
  m15Bars[23] = { ...m15Bars[23], open: 1.0888, high: 1.0892, low: 1.0872, close: 1.0886 };
  m15Bars[24] = { ...m15Bars[24], open: 1.0886, high: 1.0910, low: 1.0885, close: 1.0908 };

  // Construct M5 bars where after that 1.0872 sweep, M5 already closed a displaced MSS + virgin FVG!
  const m5Bars = [];
  const m5Start = nowSec - 40 * m5Step;
  for (let i = 0; i < 40; i++) {
    m5Bars.push({ time: m5Start + i * m5Step, open: 1.0900, high: 1.0906, low: 1.0894, close: 1.0898, closed: true });
  }
  // Confirmed M5 low (idx 28) & swing high (idx 31)
  m5Bars[28] = { ...m5Bars[28], open: 1.0896, high: 1.0898, low: 1.0882, close: 1.0892 };
  m5Bars[31] = { ...m5Bars[31], open: 1.0895, high: 1.0902, low: 1.0892, close: 1.0896 };
  // idx 34: M5 sweep of 1.0882 down to 1.0872
  m5Bars[34] = { ...m5Bars[34], open: 1.0888, high: 1.0890, low: 1.0872, close: 1.0885 };
  // idx 35-37: M5 Displaced MSS above 1.0902 + Virgin FVG [1.0892, 1.0912]
  m5Bars[35] = { ...m5Bars[35], open: 1.0885, high: 1.0892, low: 1.0884, close: 1.0890 };
  m5Bars[36] = { ...m5Bars[36], open: 1.0890, high: 1.0925, low: 1.0889, close: 1.0922 };
  m5Bars[37] = { ...m5Bars[37], open: 1.0922, high: 1.0930, low: 1.0912, close: 1.0926 };
  m5Bars[38] = { ...m5Bars[38], open: 1.0926, high: 1.0932, low: 1.0920, close: 1.0929 };
  m5Bars[39] = { ...m5Bars[39], open: 1.0929, high: 1.0934, low: 1.0922, close: 1.0930 };

  const h1 = [
    { time: m15Start - 3 * 3600, open: 1.0885, high: 1.0910, low: 1.0880, close: 1.0900, closed: true },
    { time: m15Start - 2 * 3600, open: 1.0900, high: 1.0925, low: 1.0895, close: 1.0915, closed: true },
    { time: m15Start - 1 * 3600, open: 1.0915, high: 1.0935, low: 1.0905, close: 1.0925, closed: true },
  ];
  const h4 = [
    { time: m15Start - 3 * 14400, open: 1.0870, high: 1.0915, low: 1.0865, close: 1.0900, closed: true },
    { time: m15Start - 2 * 14400, open: 1.0900, high: 1.0940, low: 1.0885, close: 1.0925, closed: true },
    { time: m15Start - 1 * 14400, open: 1.0925, high: 1.0960, low: 1.0910, close: 1.0940, closed: true },
  ];
  const d1 = [
    { time: m15Start - 2 * 86400, open: 1.0860, high: 1.0960, low: 1.0850, close: 1.0940, closed: true },
    { time: m15Start - 1 * 86400, open: 1.0940, high: 1.0980, low: 1.0882, close: 1.0945, closed: true },
  ];
  const rangeObj = { high: 1.1080, low: 1.0865, eq: (1.1080 + 1.0865) / 2, coveragePct: 32, highAnchor: { confirmationTime: h4[1].time }, lowAnchor: { confirmationTime: h4[1].time } };
  const targetDOL = { id: "DOL_HIGH", name: "H4 High", price: 1.1080, targetSide: "BSL", direction: 1, side: 1, causal: true, state: "UNCONSUMED", tf: "H4", confirmationTime: h4[1].time };
  const brain = {
    macroDir: 1,
    macroBias: "BULLISH",
    macroCompass: "BULLISH",
    action: "READY_FOR_LONG",
    verdict: "STRONG_BULLISH_EXPANSION",
    allowedToLong: true,
    dealingRange: rangeObj,
    targetDOL,
    horizons: { DAY: { macroCompass: "BULLISH", gatekeeper: { vetoActive: false, triggerStatus: "APPROVED" } } },
  };

  const resBif = evaluateAllEntryModels({
    symbol: "EURUSD",
    dir: 1,
    scenario: { id: "day", horizonCode: 2, minRR: 1.8 },
    frames: { D1: d1, H4: h4, H1: h1, M15: m15Bars, M5: m5Bars },
    ranges: { ranges: { H4: rangeObj, H1: rangeObj, M15: rangeObj } },
    targetDOL,
    brain,
    config: {
      ...DEFAULT_AUTONOMOUS_CONFIG,
      now: nowMs,
      enabledModels: { ict_2022: true, turtle_soup: false, breaker_block: false, ote_continuation: false, silver_bullet: false, displacement_breakout: false, judas_swing: false, smt_divergence_sweep: false, fvg_rejection: false, po3_daily_cycle: false },
    },
  });
  assert.ok(resBif, "M5 causal trigger qualifies immediately after M15 pool sweep before M15 FVG closes");
  assert.equal(resBif.tf, "M5", "Trigger timeframe correctly resolved to M5");
  assert.equal(resBif.evidence.bifurcatedM5, true, "Setup marked as bifurcatedM5");
  assert.ok(resBif.sl < 1.0872, `SL (${resBif.sl}) must stay strictly below HTF sweep extreme 1.0872`);

  // Adversarial check: Remove sweep from M15 (flat M15 bars, D1 low moved down to 1.0800 so no PDL sweep!)
  const flatM15 = m15Bars.map(b => ({ ...b, low: Math.max(b.low, 1.0894), open: 1.0900, high: 1.0906, close: 1.0900 }));
  const lowD1 = d1.map(b => ({ ...b, low: 1.0800 }));
  const resNoHtfSweep = evaluateAllEntryModels({
    symbol: "EURUSD",
    dir: 1,
    scenario: { id: "day", horizonCode: 2, minRR: 1.8 },
    frames: { D1: lowD1, H4: h4, H1: h1, M15: flatM15, M5: m5Bars },
    ranges: { ranges: { H4: rangeObj, H1: rangeObj, M15: rangeObj } },
    targetDOL,
    brain,
    config: {
      ...DEFAULT_AUTONOMOUS_CONFIG,
      now: nowMs,
      enabledModels: { ict_2022: true, turtle_soup: false, breaker_block: false, ote_continuation: false, silver_bullet: false, displacement_breakout: false, judas_swing: false, smt_divergence_sweep: false, fvg_rejection: false, po3_daily_cycle: false },
    },
  });
  assert.equal(resNoHtfSweep, null, "Random M5 setup WITHOUT an HTF/M15/Session liquidity sweep must be strictly rejected");
  console.log("✅ PASS: HTF/M15-anchored M5 trigger bifurcation & zero-chop anti-noise guard verified");
}

console.log("\n🎯 ALL ZERO-LATENCY STRUCTURAL UPGRADE TESTS PASSED WITH 100% SUCCESS!");
