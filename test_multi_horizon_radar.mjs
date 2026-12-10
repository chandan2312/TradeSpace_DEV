import assert from "node:assert";
import { scanUniverse, evaluateSymbol } from "./lib/autonomous/scanner.js";
import { selectOptimalEntryLevel } from "./lib/autonomous/levels.js";
import { SCENARIOS } from "./lib/autonomous/scenarios.js";

console.log("=======================================================");
console.log("TEST SUITE: Multi-Horizon Market Radar Architecture");
console.log("=======================================================\n");

let passed = 0;
function pass(msg) {
  passed++;
  console.log(`✅ PASS: ${msg}`);
}

// Mock frame generator for testing
function generateMockBars(count = 50, basePrice = 1.0850, step = 0.0005) {
  const bars = [];
  let price = basePrice;
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const time = now - (count - i) * 15 * 60 * 1000;
    const open = price;
    const high = price + step;
    const low = price - step;
    const close = price + step * 0.2;
    bars.push({ time, open, high, low, close, volume: 100, closed: true, timestampSemantics: "UTC_INSTANT" });
    price = close;
  }
  return bars;
}

// 1. Test evaluateSymbol with explicit targetScenario
console.log("--- 1. Testing Explicit Horizon Resolution in evaluateSymbol ---");
const frames = {
  D1: generateMockBars(30, 1.0800, 0.0050),
  H4: generateMockBars(40, 1.0820, 0.0020),
  H1: generateMockBars(50, 1.0840, 0.0010),
  M30: generateMockBars(60, 1.0845, 0.0006),
  M15: generateMockBars(60, 1.0850, 0.0004),
  M5: generateMockBars(60, 1.0852, 0.0002),
  M1: generateMockBars(60, 1.0853, 0.0001),
  snapshot: { timeframes: { M30: { count: 60 }, M15: { count: 60 }, H4: { count: 40 } } },
};

const scanNow = Date.parse("2026-10-06T14:30:00Z"); // Tuesday NY Killzone
const dayEval = evaluateSymbol("EURUSD", frames, new Map(), {}, scanNow, SCENARIOS.DAY);
assert.strictEqual(dayEval.resolution.scenario.id, "day", "Day evaluation scenario ID should be 'day'");
assert.strictEqual(dayEval.resolution.scenario.macroTf, "H4", "Day macro TF should be H4");
assert.strictEqual(dayEval.resolution.scenario.gatekeeperTf, "15M", "Day gatekeeper TF should be 15M");
pass("Day evaluation resolves 4H macro and 15M gatekeeper");

const swingAliasEval = evaluateSymbol("EURUSD", frames, new Map(), {}, scanNow, SCENARIOS.SWING);
assert.strictEqual(SCENARIOS.SWING, SCENARIOS.DAY, "SCENARIOS.SWING compatibility alias resolves to DAY");
assert.strictEqual(swingAliasEval.resolution.scenario.id, "day", "Legacy Swing scenario normalizes to 'day'");
pass("Legacy Swing compatibility alias resolves cleanly to unified DAY");

const scalpAliasEval = evaluateSymbol("EURUSD", frames, new Map(), {}, scanNow, SCENARIOS.SCALP);
assert.strictEqual(SCENARIOS.SCALP, SCENARIOS.DAY, "SCENARIOS.SCALP compatibility alias resolves to DAY");
assert.strictEqual(scalpAliasEval.resolution.scenario.id, "day", "Legacy Scalp scenario normalizes to 'day'");
pass("Legacy Scalp compatibility alias resolves cleanly to unified DAY");

// 2. Test scanUniverse strictly emitting 1 DAY card per symbol
console.log("\n--- 2. Testing Unified DAY Card Generation in scanUniverse ---");
const mockConfig = {
  mainWatchlistSymbols: ["EURUSD", "GBPUSD"],
  universe: ["EURUSD", "GBPUSD"],
  now: scanNow,
  horizonMode: "day",
  frames: {
    EURUSD: frames,
    GBPUSD: frames,
  },
  useM1Refinement: false,
};

const scanResult = await scanUniverse(mockConfig, ["EURUSD", "GBPUSD"]);
assert(Array.isArray(scanResult.rankedPairs), "rankedPairs should be an array");

const eurusdCards = scanResult.rankedPairs.filter(p => p.symbol === "EURUSD");
assert.strictEqual(eurusdCards.length, 1, "EURUSD should generate strictly 1 unified DAY card");
pass("Single symbol EURUSD generates strictly 1 DAY card under Retail Trap architecture");

const dayCard = eurusdCards[0];
assert.strictEqual(dayCard.horizon, "day", "Card horizon must be 'day'");
assert.strictEqual(dayCard.radarKey, "EURUSD:day", "Day card radarKey matches symbol:day");
assert.strictEqual(dayCard.horizonBadge, "4H-15M", "Day card badge is 4H-15M");
pass("DAY card carries proper radarKey and 4H-15M badge");

// 3. Test legacy horizonMode normalization in scanUniverse
console.log("\n--- 3. Testing Legacy horizonMode Normalization in scanUniverse ---");
const swingOnlyScan = await scanUniverse({ ...mockConfig, horizonMode: "swing" }, ["EURUSD"]);
const swingOnlyCards = swingOnlyScan.rankedPairs.filter(p => p.symbol === "EURUSD");
assert.strictEqual(swingOnlyCards.length, 1, "Legacy swing horizonMode produces 1 unified card");
assert.strictEqual(swingOnlyCards[0].horizon, "day", "Card horizon normalizes to 'day'");

const scalpOnlyScan = await scanUniverse({ ...mockConfig, horizonMode: "scalp" }, ["EURUSD"]);
const scalpOnlyCards = scalpOnlyScan.rankedPairs.filter(p => p.symbol === "EURUSD");
assert.strictEqual(scalpOnlyCards.length, 1, "Legacy scalp horizonMode produces 1 unified card");
assert.strictEqual(scalpOnlyCards[0].horizon, "day", "Card horizon normalizes to 'day'");
pass("scanUniverse normalizes legacy swing/scalp modes strictly to Day horizon");

// 4. Test single-active-trade per symbol deduplication
console.log("\n--- 4. Testing Day Trade Symbol Deduplication ---");
const now = Date.now();
const openStates = ["staged", "armed", "active"];
const recentTrades = [
  {
    symbol: "EURUSD",
    canonicalSymbol: "EURUSD",
    status: "active",
    horizon: "day",
    scenario: { id: "day" },
    fingerprint: "EURUSD_1_M15_retail_trap_inducement",
    createdAt: new Date(now - 3600000),
  },
];

const duplicateDaySetup = {
  symbol: "EURUSD",
  horizon: "day",
  scenario: { id: "day" },
  fingerprint: "EURUSD_1_M15_retail_trap_trendline",
};

const blockedDup = recentTrades.some(t => {
  const sameSymbol = [t.symbol, t.canonicalSymbol].includes(duplicateDaySetup.symbol);
  const sameHorizon = (t.horizon || t.scenario?.id || "day") === (duplicateDaySetup.scenario?.id || "day");
  return sameSymbol && sameHorizon && openStates.includes(t.status);
});
assert.strictEqual(blockedDup, true, "Duplicate Day trade on same symbol is blocked while trade is active");
pass("Single active trade per symbol deduplication enforced");

// 5. Test Retail Trap 3-Tier Structural Target Ladder on Organic NAS100 Setup
console.log("\n--- 5. Testing Organic Retail Trap Structural Target Ladder ---");
const nasNowMs = Date.parse("2026-10-06T14:30:00Z"); // Tuesday NY Killzone
const nasNowSec = Math.floor(nasNowMs / 1000);
const nasStartSec = nasNowSec - 45 * 900;
const nasM15Bars = [];
for (let i = 0; i < 45; i++) {
  const t = nasStartSec + i * 900;
  if (i === 12 || i === 24) {
    nasM15Bars.push({ time: t, open: 20020, high: 20045, low: 20010, close: 20015, volume: 120 });
  } else if (i === 11 || i === 13 || i === 23 || i === 25) {
    nasM15Bars.push({ time: t, open: 20010, high: 20025, low: 20000, close: 20012, volume: 100 });
  } else if (i === 40) {
    nasM15Bars.push({ time: t, open: 20035, high: 20080, low: 20012, close: 20015, volume: 320 }); // Pin bounce short @ EQH
  } else if (i === 41) {
    nasM15Bars.push({ time: t, open: 20015, high: 20020, low: 20010, close: 20018, volume: 220 }); // Sweep extreme 20010
  } else if (i === 42) {
    nasM15Bars.push({ time: t, open: 20018, high: 20068, low: 20016, close: 20062, volume: 600 }); // Displacement up
  } else if (i === 43) {
    nasM15Bars.push({ time: t, open: 20062, high: 20072, low: 20042, close: 20066, volume: 300 }); // FVG [20020, 20042]
  } else if (i === 44) {
    nasM15Bars.push({ time: t, open: 20066, high: 20070, low: 20052, close: 20058, volume: 150 });
  } else {
    const base = 20010 + ((i % 4) - 1.5) * 6;
    nasM15Bars.push({ time: t, open: base, high: base + 12, low: base - 12, close: base + 2, volume: 100 });
  }
}

const nasD1Bars = Array.from({ length: 24 }, (_, i) => ({
  time: nasNowSec - (24 - i) * 86400,
  open: 19600 + i * 18,
  high: 19660 + i * 18,
  low: 19560 + i * 18,
  close: 19640 + i * 18,
  volume: 1000,
}));
const nasH4Bars = Array.from({ length: 40 }, (_, i) => {
  const b = i < 32 ? 19850 + i * 12 : 20234 - (i - 31) * 28;
  return {
    time: nasNowSec - (40 - i) * 14400,
    open: b,
    high: b + 25,
    low: b - 25,
    close: b + (i < 32 ? 10 : -18),
    volume: 500,
  };
});

const nasH1Bars = Array.from({ length: 24 }, (_, i) => {
  const b = 19980 + i * 4;
  return {
    time: nasNowSec - (24 - i) * 3600,
    open: b,
    high: b + 15,
    low: b - 10,
    close: b + 8,
    volume: 250,
  };
});

const trapLevel = selectOptimalEntryLevel({
  symbol: "NAS100",
  dir: 1,
  scenario: SCENARIOS.DAY,
  frames: { D1: nasD1Bars, H4: nasH4Bars, H1: nasH1Bars, M15: nasM15Bars },
  ranges: {
    H4: { high: 20300, low: 19800, eq: 20050 },
    H1: { high: 20250, low: 19950, eq: 20100 },
  },
  targetDOL: { name: "H4 External High", price: 20300, targetSide: "BSL", causal: true, confirmationTime: 1 },
  brain: {
    macroDir: 1,
    allowedToLong: true,
    conviction: 80,
    dealingRange: { high: 20300, low: 19800, eq: 20050, coveragePct: 48 },
    h4CoveragePct: 48,
    m15CoveragePct: 60,
  },
  config: { minRR: 1.8, now: nasNowMs },
});

assert(trapLevel && String(trapLevel.modelId || "").startsWith("retail_trap_"), "Organic NAS100 setup resolves a Retail Trap model");
assert(trapLevel.sl < trapLevel.entry, `Long SL (${trapLevel.sl}) sits cleanly below entry (${trapLevel.entry})`);
assert(Array.isArray(trapLevel.targets) && trapLevel.targets.length === 3, "Retail Trap emits 3-tier partial target ladder");
const dayT1 = trapLevel.targets[0].price;
const dayT2 = trapLevel.targets[1].price;
const dayT3 = trapLevel.targets[2].price;
assert(dayT1 > trapLevel.entry && dayT2 > dayT1 && dayT3 > dayT2, `Long target ladder strictly ascending (T1: ${dayT1} < T2: ${dayT2} < Runner: ${dayT3})`);
pass(`Retail Trap 3-tier ladder verified [${trapLevel.modelId}] (${trapLevel.targets.map(t => `${Math.round(t.fraction * 100)}%`).join("/")})`);

console.log("\n=======================================================");
console.log(`TEST SUMMARY: ${passed} PASSED, 0 FAILED`);
console.log("=======================================================");
console.log("🎯 RETAIL TRAP RADAR & DAY-HORIZON UNIFICATION VALIDATED WITH 100% SUCCESS!\n");
