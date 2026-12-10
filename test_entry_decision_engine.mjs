// Comprehensive Verification Suite: Entry Model Decision Engine (Zone Perfection & Structural Arbitration)
import assert from "node:assert";
import {
  evaluateEntryModelDecisionEngine,
  arbitratePairwiseStructuralSetups,
  evaluateZoneDepth,
  evaluateHtfAnchor,
  evaluateModelFitness,
  detectShallowTrap,
  extractHtfAnchorLevels,
} from "./lib/autonomous/entryDecisionEngine.js";
import { evaluateAllEntryModels } from "./lib/autonomous/models.js";

console.log("===============================================================================");
console.log("TEST SUITE: Dedicated Entry Model Decision Engine & Zone Perfection Arbiter");
console.log("===============================================================================\n");

let passedTests = 0;
const test = (desc, fn) => {
  try {
    fn();
    console.log(`✅ PASS: ${desc}`);
    passedTests++;
  } catch (err) {
    console.error(`❌ FAIL: ${desc}`);
    console.error(err);
    process.exit(1);
  }
};

// ---------------------------------------------------------------------------
// 1. Dealing Range Location & Depth Scoring
// ---------------------------------------------------------------------------
test("Long entry in Extreme Discount (< 20%) receives top location score (19-20 pts)", () => {
  const range = { high: 1.1000, low: 1.0000 };
  const res = evaluateZoneDepth({ entry: 1.0150, sl: 1.0050, dir: 1, range, evidence: {} });
  assert(res.isExtreme === true, "Must be flagged as extreme");
  assert(res.locationScore >= 19, `Expected >= 19, got ${res.locationScore}`);
  assert.strictEqual(res.depthTier, "EXTREME_DISCOUNT");
});

test("Long entry sweeping below Dealing Range Low receives 20 pts (Raid Zone)", () => {
  const range = { high: 1.1000, low: 1.0000 };
  const res = evaluateZoneDepth({ entry: 0.9990, sl: 0.9950, dir: 1, range, evidence: { raid: { extreme: 0.9980 } } });
  assert(res.isExtreme === true, "Must be flagged as extreme");
  assert.strictEqual(res.locationScore, 20);
  assert.strictEqual(res.depthTier, "EXTREME_SWEEP_DISCOUNT");
});

test("Long entry in Deep Discount OTE (20% - 40%) receives 18 pts", () => {
  const range = { high: 1.1000, low: 1.0000 };
  const res = evaluateZoneDepth({ entry: 1.0300, sl: 1.0100, dir: 1, range, evidence: {} });
  assert(res.isDeep === true, "Must be flagged as deep");
  assert.strictEqual(res.locationScore, 18);
  assert.strictEqual(res.depthTier, "DEEP_DISCOUNT_OTE");
});

test("Long entry in Equilibrium Fair Value (40% - 55%) receives 16 pts", () => {
  const range = { high: 1.1000, low: 1.0000 };
  const res = evaluateZoneDepth({ entry: 1.0480, sl: 1.0350, dir: 1, range, evidence: {} });
  assert.strictEqual(res.locationScore, 16);
  assert.strictEqual(res.depthTier, "EQUILIBRIUM_FAIR_VALUE");
});

test("Long entry in Shallow Momentum (> 55%) receives 14 pts", () => {
  const range = { high: 1.1000, low: 1.0000 };
  const res = evaluateZoneDepth({ entry: 1.0650, sl: 1.0500, dir: 1, range, evidence: {} });
  assert(res.isShallow === true, "Must be flagged as shallow");
  assert.strictEqual(res.locationScore, 14);
  assert.strictEqual(res.depthTier, "SHALLOW_MOMENTUM");
});

test("Short entry in Extreme Premium (< 20% from high) receives top location score (19-20 pts)", () => {
  const range = { high: 1.1000, low: 1.0000 };
  const res = evaluateZoneDepth({ entry: 1.0850, sl: 1.0950, dir: -1, range, evidence: {} });
  assert(res.isExtreme === true, "Must be flagged as extreme for shorts");
  assert(res.locationScore >= 19);
  assert.strictEqual(res.depthTier, "EXTREME_PREMIUM");
});

// ---------------------------------------------------------------------------
// 2. HTF Structural Anchor Confluence
// ---------------------------------------------------------------------------
test("Candidate overlapping Major PDL receives 25 anchor points", () => {
  const anchors = [
    { id: "PDL:1", name: "PDL", price: 1.0800, side: -1, type: "PDL", major: true },
    { id: "EQ:1", name: "EQ", price: 1.0850, side: 0, type: "RANGE_EQ", major: false },
  ];
  const units = { pip: 0.0001, point: 0.00001 };
  const res = evaluateHtfAnchor({ entry: 1.0802, zoneLow: 1.0800, zoneHigh: 1.0804, dir: 1, anchors, units });
  assert.strictEqual(res.anchorScore, 25);
  assert.strictEqual(res.anchorTag, "MAJOR_PDL_ANCHOR");
});

test("Candidate overlapping HTF Order Block receives 22 anchor points", () => {
  const anchors = [
    { id: "H4:OB", name: "H4 Order Block", price: 1.0820, top: 1.0830, bottom: 1.0810, side: -1, type: "HTF_OB", major: true },
  ];
  const units = { pip: 0.0001, point: 0.00001 };
  const res = evaluateHtfAnchor({ entry: 1.0818, zoneLow: 1.0815, zoneHigh: 1.0825, dir: 1, anchors, units });
  assert.strictEqual(res.anchorScore, 22);
  assert.strictEqual(res.anchorTag, "HTF_ORDER_BLOCK_ANCHOR");
});

test("Floating candidate with no HTF level receives baseline 10 points", () => {
  const anchors = [
    { id: "PDL:1", name: "PDL", price: 1.0700, side: -1, type: "PDL", major: true },
  ];
  const units = { pip: 0.0001, point: 0.00001 };
  const res = evaluateHtfAnchor({ entry: 1.0850, zoneLow: 1.0848, zoneHigh: 1.0852, dir: 1, anchors, units });
  assert.strictEqual(res.anchorScore, 10);
  assert.strictEqual(res.anchorTag, "LOCAL_INTRADAY_ANCHOR");
});

// ---------------------------------------------------------------------------
// 3. Model-to-Context Fitness Matrix
// ---------------------------------------------------------------------------
test("Retail Trap Inducement (EQ cluster) at an Extreme Raid receives maximum 20 fitness points", () => {
  const res = evaluateModelFitness({ modelId: "retail_trap_inducement", depthTier: "EXTREME_SWEEP_DISCOUNT", isExtreme: true, evidence: { retailZone: { touches: 2 } }, dir: 1 });
  assert.strictEqual(res.fitnessScore, 20);
  assert.strictEqual(res.fitnessTag, "SR_EQ_CLUSTER_TRAP_PRIME");
});

test("Retail Trap Inducement in shallow zone receives 15 displaced trap fitness score", () => {
  const res = evaluateModelFitness({ modelId: "retail_trap_inducement", depthTier: "SHALLOW_DISCOUNT", isShallow: true, dir: 1 });
  assert.strictEqual(res.fitnessScore, 15);
  assert.strictEqual(res.fitnessTag, "SR_DISPLACED_TRAP");
});

test("Retail Trap Trendline (4+ touches) receives maximum 20 fitness points", () => {
  const evidence = { failedOrderBlock: { top: 1.0850, bottom: 1.0840 }, displacement: { valid: true } };
  const res = evaluateModelFitness({ modelId: "retail_trap_trendline", depthTier: "EQUILIBRIUM_FAIR_VALUE", isShallow: true, evidence: { ...evidence, retailZone: { touches: 4 } }, dir: 1 });
  assert.strictEqual(res.fitnessScore, 20);
  assert.strictEqual(res.fitnessTag, "TRENDLINE_MULTI_TOUCH_TRAP_PRIME");
});

test("Retail Trap Breakout Fakeout at HTF Extreme receives maximum 20 fitness points", () => {
  const res = evaluateModelFitness({ modelId: "retail_trap_breakout", depthTier: "EXTREME_SWEEP_DISCOUNT", isExtreme: true, evidence: { htfPoiRejection: true }, dir: 1 });
  assert.strictEqual(res.fitnessScore, 20);
  assert.strictEqual(res.fitnessTag, "BREAKOUT_FAKEOUT_HTF_PRIME");
});

test("Retail Trap Shallow PDA with HTF POI in deep pocket receives 19 fitness points", () => {
  const res = evaluateModelFitness({ modelId: "retail_trap_shallow_pda", depthTier: "DEEP_DISCOUNT_OTE", isDeep: true, evidence: { htfPoiRejection: true }, dir: 1 });
  assert.strictEqual(res.fitnessScore, 19);
  assert.strictEqual(res.fitnessTag, "SHALLOW_INDUCEMENT_HTF_MAGNET");
});

// ---------------------------------------------------------------------------
// 4. Impending Extreme & Shallow Trap Detector
// ---------------------------------------------------------------------------
test("Shallow model formed right ahead of unmitigated HTF Extreme is flagged as SHALLOW TRAP", () => {
  const candidate = { entry: 1.0860, sl: 1.0840 }; // 20 pip stop
  const anchors = [
    { name: "Daily Order Block", price: 1.0845, type: "HTF_OB", major: true }, // Lies between entry and SL!
  ];
  const units = { pip: 0.0001, point: 0.00001 };
  const trap = detectShallowTrap({ candidate, anchors, dir: 1, isShallow: true, isExtreme: false, units });
  
  assert.strictEqual(trap.shallowTrap, true);
  assert.strictEqual(trap.trapPenalty, 25);
  assert(trap.trapWarning.includes("Impending HTF Extreme"), "Must warn of looming extreme");
  assert.strictEqual(trap.sovereigntyTag, "SHALLOW_TRAP_AHEAD_OF_EXTREME");
});

test("Extreme model receives EXTREME_ZONE_SOVEREIGNTY bonus (+5 pts) and zero trap penalty", () => {
  const candidate = { entry: 1.0800, sl: 1.0780 };
  const anchors = [{ name: "PDL", price: 1.0800, type: "PDL", major: true }];
  const units = { pip: 0.0001, point: 0.00001 };
  const trap = detectShallowTrap({ candidate, anchors, dir: 1, isShallow: false, isExtreme: true, units });

  assert.strictEqual(trap.shallowTrap, false);
  assert.strictEqual(trap.trapPenalty, 0);
  assert.strictEqual(trap.extremeBonus, 5);
  assert.strictEqual(trap.sovereigntyTag, "EXTREME_ZONE_SOVEREIGNTY");
});

test("Strict extreme preference vetoes shallow trap candidate with SHALLOW_AHEAD_OF_EXTREME", () => {
  const candidates = [
    {
      id: "retail_trap_shallow_pda",
      modelId: "retail_trap_shallow_pda",
      entry: 1.0835,
      sl: 1.0815,
      rr: 3.5,
      permitted: true,
      confluenceScore: 75,
      evidence: { displacement: { valid: true } },
    },
  ];
  const range = { high: 1.0950, low: 1.0750 };
  const res = evaluateEntryModelDecisionEngine({
    candidates,
    symbol: "EURUSD",
    dir: 1,
    ranges: { H4: range },
    brain: {
      dealingRange: range,
      htfLiquidity: { keyLevels: { L1: { name: "PDL", price: 1.0820, side: -1, type: "PDL" } } },
    },
    config: { strictExtremePreference: true },
  });

  assert.strictEqual(res.permitted, false);
  assert(res.vetoes.some(v => v.code === "SHALLOW_AHEAD_OF_EXTREME"), "Must have SHALLOW_AHEAD_OF_EXTREME veto");
});

// ---------------------------------------------------------------------------
// 5. Arbitration: Extreme Zone Beats Shallow Model with Higher Nominal R:R
// ---------------------------------------------------------------------------
test("ARBITRATION PROOF: Extreme Model (2.3R) decisively beats Shallow Model claiming 4.5R", () => {
  const range = { high: 1.1000, low: 1.0000 }; // 1000 pips range

  // Candidate A: Shallow FVG PDA trap at 48% discount with tiny stop claiming 4.5R
  const candShallow = {
    id: "retail_trap_shallow_pda",
    modelId: "retail_trap_shallow_pda",
    name: "Shallow PDA Inducement",
    badge: "Shallow PDA",
    entry: 1.0480,
    sl: 1.0420,
    rr: 4.5,
    permitted: true,
    confluenceScore: 80,
    evidence: { displacement: { valid: true, bodyRatio: 0.62 } },
  };

  // Candidate B: Extreme Inducement Trap at EQL with wide structural stop offering 2.3R
  const candExtreme = {
    id: "retail_trap_inducement",
    modelId: "retail_trap_inducement",
    name: "S/R Inducement Sweep & Snap",
    badge: "S/R Inducement",
    entry: 1.0020,
    sl: 0.9980,
    rr: 2.3,
    permitted: true,
    confluenceScore: 80,
    evidence: {
      sweepExtreme: 0.9990,
      levelPrice: 1.0020,
      touches: 2,
      displacement: { valid: true, bodyRatio: 0.68 },
    },
  };

  const decision = evaluateEntryModelDecisionEngine({
    candidates: [candShallow, candExtreme],
    symbol: "EURUSD",
    dir: 1,
    ranges: { H4: range },
    brain: {
      dealingRange: range,
      htfLiquidity: { keyLevels: { L1: { price: 1.0020, side: -1 } } },
    },
    config: { strictExtremePreference: false },
  });

  const shallowEvaluated = decision.allCandidates.find(c => c.id === "retail_trap_shallow_pda");
  assert.strictEqual(decision.modelId, "retail_trap_inducement", "Extreme Inducement Trap must beat shallow model");
  assert(decision.zoneScore > shallowEvaluated.zoneScore, `Extreme zone score (${decision.zoneScore}) must exceed shallow (${shallowEvaluated.zoneScore})`);
  assert(decision.decisionEngine.winnerTier.includes("EXTREME"), "Winner tier must be EXTREME");
  console.log(`   --> Cand Extreme Zone Score: ${decision.zoneScore} | Cand Shallow Zone Score: ${shallowEvaluated.zoneScore}`);
  console.log(`   --> Decisive Winner: [${decision.modelId.toUpperCase()}] with Zone Score ${decision.zoneScore}/100 (Grade ${decision.zoneGrade})`);
});

// ---------------------------------------------------------------------------
// 6. Balanced Portfolio Verification Across All 4 Retail Trap Models
// ---------------------------------------------------------------------------
test("All 4 models receive institutional grade evaluation and valid zone breakdowns", () => {
  const range = { high: 1.1000, low: 1.0000 };
  const models = [
    { id: "retail_trap_inducement", modelId: "retail_trap_inducement", entry: 1.0100, sl: 1.0050, rr: 2.5, permitted: true, evidence: { touches: 2, levelPrice: 1.0100, sweepExtreme: 1.0080 } },
    { id: "retail_trap_trendline", modelId: "retail_trap_trendline", entry: 1.0350, sl: 1.0100, rr: 2.8, permitted: true, evidence: { touches: 4, displacement: { valid: true } } },
    { id: "retail_trap_breakout", modelId: "retail_trap_breakout", entry: 1.0450, sl: 1.0250, rr: 2.2, permitted: true, evidence: { displacement: { valid: true } } },
    { id: "retail_trap_shallow_pda", modelId: "retail_trap_shallow_pda", entry: 1.0250, sl: 1.0120, rr: 2.4, permitted: true, evidence: { displacement: { valid: true }, fvg: { ce: 1.0250 } } },
  ];

  const decision = evaluateEntryModelDecisionEngine({
    candidates: models,
    symbol: "EURUSD",
    dir: 1,
    ranges: { H4: range },
    brain: { dealingRange: range },
  });

  assert(decision != null, "Decision must not be null");
  assert(decision.allCandidates.length >= 4, "Must score all candidates");
  for (const c of decision.allCandidates) {
    assert(c.zoneScore > 0 && c.zoneScore <= 100, `Model ${c.id} zone score must be 0-100: got ${c.zoneScore}`);
    assert(["A+", "A", "B", "C"].includes(c.zoneGrade), `Model ${c.id} must receive valid grade: got ${c.zoneGrade}`);
    assert(c.zoneBreakdown != null, `Model ${c.id} must include full zone breakdown`);
  }
});

// ---------------------------------------------------------------------------
// 7. Case 1: Intra-Zone Overlap (No Blending — Clean Highest-Scoring Model Wins)
// ---------------------------------------------------------------------------
test("Case 1: Intra-Zone Overlap preserves clean unblended Retail Trap setups for outright ranking", () => {
  const cand1 = {
    id: "trendline_shallow",
    modelId: "retail_trap_trendline",
    name: "Trendline Trap Layer",
    entry: 1.0830,
    sl: 1.0810,
    rr: 2.2,
    permitted: true,
    confluenceScore: 78,
    zoneScore: 75,
    targets: [{ price: 1.0874 }, { price: 1.0890 }, { price: 1.0910 }],
    evidence: { touches: 3 },
  };

  const cand2 = {
    id: "inducement_deep",
    modelId: "retail_trap_inducement",
    name: "Inducement Deep Layer",
    entry: 1.0820, // Inside Cand 1 SL path (1.0830 > 1.0820 >= 1.0810)
    sl: 1.0805,
    rr: 2.8,
    permitted: true,
    confluenceScore: 82,
    zoneScore: 80,
    targets: [{ price: 1.0874 }, { price: 1.0890 }, { price: 1.0910 }],
    evidence: { fvg: { top: 1.0825, bottom: 1.0815, ce: 1.0820 }, touches: 2 },
  };

  const result = arbitratePairwiseStructuralSetups({
    evaluated: [cand1, cand2],
    dir: 1,
    units: { digits: 5, pip: 0.0001 },
  });

  assert.strictEqual(result.length, 2, "Arbiter must keep unblended candidates intact");
  assert.strictEqual(cand1.permitted, true, "Cand 1 stays unmerged and permitted");
  assert.strictEqual(cand2.permitted, true, "Cand 2 stays unmerged and permitted");
  assert(!result.some(c => c.isBlended), "Multi-model blending is disabled for Retail Trap cleanliness");
});

// ---------------------------------------------------------------------------
// 8. Case 2: Multi-Regime HTF Magnet Arbitration (Authoritative Magnet vs Shallow Trap)
// ---------------------------------------------------------------------------
test("Case 2: Authoritative HTF Magnet suppresses shallow trade with HTF_MAGNET_TRAP", () => {
  const candShallow = {
    id: "m15_shallow_pda",
    modelId: "retail_trap_shallow_pda",
    name: "M15 Shallow PDA Retest",
    tf: "M15",
    entry: 1.0840,
    sl: 1.0830, // Stops at 1.0830
    rr: 3.0,
    permitted: true,
    confluenceScore: 70,
    confluenceBreakdown: { velocityDrag: -14 },
    zoneBreakdown: { anchorTag: "LOCAL_INTRADAY", depthTier: "SHALLOW_MOMENTUM", depthPct: 60 },
  };

  const candHtfMagnet = {
    id: "h4_ob_pdl",
    modelId: "retail_trap_inducement",
    name: "H4 Major Order Block & EQL Raid",
    tf: "H4",
    entry: 1.0800, // Deeper than candShallow.sl (1.0800 < 1.0830)
    sl: 1.0780,
    rr: 2.5,
    permitted: true,
    confluenceScore: 88,
    zoneBreakdown: { anchorTag: "MAJOR_HTF_ORDER_BLOCK_PDL", depthTier: "EXTREME_DISCOUNT", depthPct: 15 },
    evidence: { majorLevel: true, sweepExtreme: 1.0800, touches: 2 },
  };

  const result = arbitratePairwiseStructuralSetups({
    evaluated: [candShallow, candHtfMagnet],
    dir: 1,
    units: { digits: 5, pip: 0.0001 },
  });

  const winner = result[0];
  assert.strictEqual(winner.id, "h4_ob_pdl", "Authoritative HTF Magnet must be promoted to winner");
  assert.strictEqual(winner.isHtfMagnetWinner, true);
  assert(winner.magnetAuthorityScore >= 55, `Expected magnet authority score >= 55, got ${winner.magnetAuthorityScore}`);
  assert.strictEqual(candShallow.permitted, false, "Shallow candidate must be suppressed");
  assert(candShallow.vetoes.some(v => v.code === "HTF_MAGNET_TRAP"), "Must record HTF_MAGNET_TRAP veto on shallow candidate");
  console.log(`   --> Magnet Winner: [${winner.id}] (Score: ${winner.magnetAuthorityScore}/100) | Shallow candidate vetoed: [${candShallow.vetoes[0].code}]`);
});

test("Case 2: Weak secondary candidate does NOT suppress shallow trade (Momentum Priority retained)", () => {
  const candShallow = {
    id: "m15_breakout",
    modelId: "retail_trap_breakout",
    name: "M15 Breakout Fakeout",
    tf: "M15",
    entry: 1.0850,
    sl: 1.0835,
    rr: 2.8,
    permitted: true,
    confluenceScore: 82,
    zoneScore: 80,
    confluenceBreakdown: { velocityDrag: 0 },
    zoneBreakdown: { anchorTag: "LOCAL_INTRADAY", depthTier: "EQUILIBRIUM_FAIR_VALUE", depthPct: 45 },
  };

  const candWeakDeep = {
    id: "m5_weak_swing",
    modelId: "retail_trap_shallow_pda",
    name: "M5 Minor Shallow Pocket",
    tf: "M5", // Lower timeframe than candShallow!
    entry: 1.0810, // Deeper than candShallow.sl (1.0810 < 1.0835)
    sl: 1.0795,
    rr: 2.1,
    permitted: true,
    confluenceScore: 65,
    zoneScore: 60,
    zoneBreakdown: { anchorTag: "LOCAL_INTRADAY", depthTier: "EQUILIBRIUM_FAIR_VALUE", depthPct: 40 },
  };

  const result = arbitratePairwiseStructuralSetups({
    evaluated: [candShallow, candWeakDeep],
    dir: 1,
    units: { digits: 5, pip: 0.0001 },
  });

  const winner = result[0];
  assert.strictEqual(winner.id, "m15_breakout", "Shallow trade must retain momentum priority when deeper setup is weak");
  assert.strictEqual(winner.permitted, true);
  assert(!candShallow.vetoes?.some(v => v.code === "HTF_MAGNET_TRAP"), "Weak deeper setup must NOT veto shallow breakout trap");
  assert(!winner.isHtfMagnetWinner, "Weak deeper setup must NOT be promoted as HTF Magnet Winner");
});

console.log("\n===============================================================================");
console.log(`🎯 ALL ${passedTests} ENTRY MODEL DECISION ENGINE TESTS PASSED WITH 100% SUCCESS!`);
console.log("===============================================================================");
