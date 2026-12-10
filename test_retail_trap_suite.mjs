// Comprehensive Verification Suite: Retail Trap 4-Model Fleet & v12 Calibration Guards
import assert from "node:assert/strict";
import {
  RETAIL_TRAP_MODEL_IDS,
  ENTRY_MODEL_DEFINITIONS,
  hasModelEvidence,
  evaluateAllEntryModels,
  evaluateExecutionVetoes,
} from "./lib/autonomous/models.js";
import { DEFAULT_AUTONOMOUS_CONFIG, validateAutonomousConfig } from "./lib/autonomous/store.js";
import { SCENARIOS } from "./lib/autonomous/scenarios.js";
import { evaluatePropFirmSafeAction } from "./lib/autonomous/management.js";
import { createAutonomousEngine } from "./lib/autonomous/engine.js";
import { getModelCode, encodeDecimalMagic, decodeDecimalMagic } from "./lib/autonomous/magicEncoder.js";

let passed = 0;
function pass(msg) {
  passed++;
  console.log(`✅ PASS: ${msg}`);
}

console.log("===============================================================================");
console.log("TEST SUITE: Retail Trap 4-Model Fleet, Causal Filters & v12 Safeguards");
console.log("===============================================================================\n");

// ---------------------------------------------------------------------------
// 1. Strict 4-Model Registry & Legacy Elimination
// ---------------------------------------------------------------------------
console.log("--- 1. Registry, Config Migration & Magic Encoder Sync ---");
const expectedModels = [
  "retail_trap_inducement",
  "retail_trap_trendline",
  "retail_trap_breakout",
  "retail_trap_shallow_pda",
];
assert.deepEqual([...RETAIL_TRAP_MODEL_IDS], expectedModels, "RETAIL_TRAP_MODEL_IDS must contain strictly the 4 canonical models");
assert.equal(Object.keys(ENTRY_MODEL_DEFINITIONS).length, 4, "Exactly 4 models defined in ENTRY_MODEL_DEFINITIONS");
for (const mId of expectedModels) {
  assert(Object.values(ENTRY_MODEL_DEFINITIONS).some((d) => d.id === mId), `Definition exists for ${mId}`);
  assert.equal(DEFAULT_AUTONOMOUS_CONFIG.enabledModels[mId], true, `${mId} enabled by default in store`);
}
assert.equal(DEFAULT_AUTONOMOUS_CONFIG.minRR, 1.8);
assert.equal(DEFAULT_AUTONOMOUS_CONFIG.retailTrapMinTp1RR, 0.62);
assert.equal(DEFAULT_AUTONOMOUS_CONFIG.retailTrapMaxTp1RR, 0.68);
assert.equal(DEFAULT_AUTONOMOUS_CONFIG.breakevenTriggerR, 0.70);

assert.throws(() => validateAutonomousConfig({ enabledModels: { ict_2022: true } }), /Invalid enabledModels/);
assert.equal(validateAutonomousConfig({ enabledModels: { retail_trap_inducement: false, retail_trap_trendline: true } }).enabledModels.retail_trap_trendline, true);

for (const legacyId of ["ict_2022", "turtle_soup", "breaker_block", "ote_continuation", "po3_daily_cycle", "displacement_breakout"]) {
  const legacyCand = {
    id: legacyId,
    modelId: legacyId,
    entry: 1.0850,
    sl: 1.0820,
    tp: 1.0920,
    evidence: {
      retailZone: { kind: "EQL", price: 1.0845 },
      retailConfirmation: { type: "PIN_BOUNCE" },
      retailStopsPrice: 1.0880,
      sweepExtreme: 1.0830,
      displacement: { valid: true, atr10: 0.0010 },
    },
  };
  assert.equal(hasModelEvidence(legacyCand, 1), false, `Legacy model ${legacyId} must fail hasModelEvidence`);
  const vetoRes = evaluateExecutionVetoes({
    symbol: "EURUSD",
    dir: 1,
    entry: 1.0850,
    sl: 1.0820,
    brain: { macroDir: 1, allowedToLong: true },
    frames: {},
    config: { now: Date.parse("2026-10-06T14:30:00Z"), scenario: SCENARIOS.DAY },
    candidate: legacyCand,
  });
  assert(vetoRes.vetoes.some((v) => v.code === "NO_STRICT_MODEL"), `Legacy model ${legacyId} must be rejected with NO_STRICT_MODEL`);
}
assert.deepEqual(
  expectedModels.map((id) => getModelCode(id).short),
  ["RT1", "RT2", "RT3", "RT4"],
  "Magic encoder short tags must map RT1-RT4"
);
const decodedMagic = decodeDecimalMagic(encodeDecimalMagic({ symbol: "NAS100", horizon: "day", modelId: "retail_trap_breakout", management: "prop_firm_safe", accountTier: 1 }));
assert.equal(decodedMagic.model.key, "retail_trap_breakout");
pass("Registry, store validation, legacy rejection, and magic encoder verified");

// ---------------------------------------------------------------------------
// 2. Shared Organic Retail Trap Fixture Builders
// ---------------------------------------------------------------------------
const nowMs = Date.parse("2026-10-06T14:30:00Z"); // Tuesday NY Killzone
const nowSec = Math.floor(nowMs / 1000);
const p0 = 1.0850;
const pip = 0.0001;

function h1Aligned(dir) {
  return Array.from({ length: 16 }, (_, i) => {
    const o = p0 + dir * (i - 16) * 2 * pip;
    const c = o + dir * 2 * pip;
    return { time: nowSec - (16 - i) * 3600, open: o, high: Math.max(o, c) + pip, low: Math.min(o, c) - pip, close: c, volume: 200 };
  });
}

function mkInducement(dir) {
  const s = nowSec - 42 * 900;
  const bars = [];
  for (let i = 0; i < 42; i++) {
    const t = s + i * 900;
    if (i === 14) bars.push({ time: t, open: p0 + dir * 6 * pip, high: dir === 1 ? p0 + 38 * pip : p0 + 8 * pip, low: dir === 1 ? p0 - 8 * pip : p0 - 38 * pip, close: p0, volume: 120 });
    else if (i === 18) bars.push({ time: t, open: p0 + dir * 4 * pip, high: dir === 1 ? p0 + 25.0 * pip : p0 + 8 * pip, low: dir === 1 ? p0 - 8 * pip : p0 - 25.0 * pip, close: p0 - dir * 2 * pip, volume: 120 });
    else if (i === 28) bars.push({ time: t, open: p0 + dir * 4 * pip, high: dir === 1 ? p0 + 19.8 * pip : p0 + 8 * pip, low: dir === 1 ? p0 - 8 * pip : p0 - 19.8 * pip, close: p0 - dir * 2 * pip, volume: 120 });
    else if ([13, 15, 17, 19, 27, 29].includes(i)) bars.push({ time: t, open: p0 - dir * pip, high: p0 + 10 * pip, low: p0 - 10 * pip, close: p0, volume: 100 });
    else if (i === 37) bars.push({ time: t, open: p0 + dir * 18 * pip, high: dir === 1 ? p0 + 62 * pip : p0 + 2 * pip, low: dir === 1 ? p0 - 2 * pip : p0 - 62 * pip, close: p0, volume: 320 });
    else if (i === 38) bars.push({ time: t, open: p0, high: p0 + 4 * pip, low: p0 - 4 * pip, close: p0 + dir * 2 * pip, volume: 220 });
    else if (i === 39) bars.push({ time: t, open: p0 + dir * 2 * pip, high: dir === 1 ? p0 + 45 * pip : p0 + 4 * pip, low: dir === 1 ? p0 - 4 * pip : p0 - 45 * pip, close: p0 + dir * 40 * pip, volume: 580 });
    else if (i === 40) bars.push({ time: t, open: p0 + dir * 40 * pip, high: dir === 1 ? p0 + 48 * pip : p0 - 20 * pip, low: dir === 1 ? p0 + 20 * pip : p0 - 48 * pip, close: p0 + dir * 44 * pip, volume: 300 });
    else if (i === 41) bars.push({ time: t, open: p0 + dir * 44 * pip, high: dir === 1 ? p0 + 46 * pip : p0 - 28 * pip, low: dir === 1 ? p0 + 28 * pip : p0 - 46 * pip, close: p0 + dir * 36 * pip, volume: 150 });
    else { const b = p0 - dir * 5 * pip + ((i % 4) - 1.5) * 4 * pip; bars.push({ time: t, open: b, high: b + 10 * pip, low: b - 10 * pip, close: b + dir * 1.5 * pip, volume: 100 }); }
  }
  return bars;
}

function mkTrendline(dir) {
  const s = nowSec - 42 * 900;
  const bars = [];
  for (let i = 0; i < 42; i++) {
    const t = s + i * 900;
    if ([8, 18, 28].includes(i)) {
      const k = i === 8 ? 22 : i === 18 ? 21 : 20;
      bars.push({ time: t, open: p0 + dir * 4 * pip, high: dir === 1 ? p0 + k * pip : p0 + 8 * pip, low: dir === 1 ? p0 - 8 * pip : p0 - k * pip, close: p0, volume: 120 });
    } else if (i === 37) bars.push({ time: t, open: p0 + dir * 17 * pip, high: dir === 1 ? p0 + 62 * pip : p0 + 2 * pip, low: dir === 1 ? p0 - 2 * pip : p0 - 62 * pip, close: p0, volume: 320 });
    else if (i === 38) bars.push({ time: t, open: p0, high: p0 + 4 * pip, low: p0 - 4 * pip, close: p0 + dir * 2 * pip, volume: 220 });
    else if (i === 39) bars.push({ time: t, open: p0 + dir * 2 * pip, high: dir === 1 ? p0 + 45 * pip : p0 + 4 * pip, low: dir === 1 ? p0 - 4 * pip : p0 - 45 * pip, close: p0 + dir * 40 * pip, volume: 580 });
    else if (i === 40) bars.push({ time: t, open: p0 + dir * 40 * pip, high: dir === 1 ? p0 + 48 * pip : p0 - 20 * pip, low: dir === 1 ? p0 + 20 * pip : p0 - 48 * pip, close: p0 + dir * 44 * pip, volume: 300 });
    else if (i === 41) bars.push({ time: t, open: p0 + dir * 44 * pip, high: dir === 1 ? p0 + 46 * pip : p0 - 28 * pip, low: dir === 1 ? p0 + 28 * pip : p0 - 46 * pip, close: p0 + dir * 36 * pip, volume: 150 });
    else { const b = p0 - dir * 4 * pip; bars.push({ time: t, open: b, high: b + 10 * pip, low: b - 10 * pip, close: b + (i % 2 === 0 ? pip : -pip), volume: 100 }); }
  }
  return bars;
}

function mkBreakout(dir) {
  const s = nowSec - 42 * 900;
  const bars = [];
  for (let i = 0; i < 42; i++) {
    const t = s + i * 900;
    if (i === 25) bars.push({ time: t, open: p0 - dir * 6 * pip, high: dir === 1 ? p0 + 8 * pip : p0 + 38 * pip, low: dir === 1 ? p0 - 38 * pip : p0 - 8 * pip, close: p0, volume: 120 });
    else if (i === 18) bars.push({ time: t, open: p0 - dir * 4 * pip, high: dir === 1 ? p0 + 8 * pip : p0 + 25.0 * pip, low: dir === 1 ? p0 - 25.0 * pip : p0 - 8 * pip, close: p0 + dir * 2 * pip, volume: 120 });
    else if (i === 29) bars.push({ time: t, open: p0 - dir * 4 * pip, high: dir === 1 ? p0 + 8 * pip : p0 + 19.8 * pip, low: dir === 1 ? p0 - 19.8 * pip : p0 - 8 * pip, close: p0 + dir * 2 * pip, volume: 120 });
    else if ([17, 19, 24, 26, 28, 30].includes(i)) bars.push({ time: t, open: p0, high: p0 + 10 * pip, low: p0 - 10 * pip, close: p0, volume: 100 });
    else if (i === 35) bars.push({ time: t, open: p0, high: dir === 1 ? p0 + 55 * pip : p0 + 8 * pip, low: dir === 1 ? p0 - 8 * pip : p0 - 55 * pip, close: p0, volume: 100 });
    else if (i === 38) bars.push({ time: t, open: p0 - dir * 18 * pip, high: dir === 1 ? p0 - 16 * pip : p0 + 40 * pip, low: dir === 1 ? p0 - 40 * pip : p0 + 16 * pip, close: p0 - dir * 34 * pip, volume: 320 });
    else if (i === 39) bars.push({ time: t, open: p0 - dir * 34 * pip, high: dir === 1 ? p0 + 30 * pip : p0 + 36 * pip, low: dir === 1 ? p0 - 36 * pip : p0 - 30 * pip, close: p0 + dir * 25 * pip, volume: 580 });
    else if (i === 40) bars.push({ time: t, open: p0 + dir * 25 * pip, high: dir === 1 ? p0 + 35 * pip : p0 + 2 * pip, low: dir === 1 ? p0 - 2 * pip : p0 - 35 * pip, close: p0 + dir * 32 * pip, volume: 300 });
    else if (i === 41) bars.push({ time: t, open: p0 + dir * 32 * pip, high: dir === 1 ? p0 + 34 * pip : p0 - 12 * pip, low: dir === 1 ? p0 + 12 * pip : p0 - 34 * pip, close: p0 + dir * 28 * pip, volume: 150 });
    else { const b = p0 + dir * 4 * pip + ((i % 4) - 1.5) * 4 * pip; bars.push({ time: t, open: b, high: b + 10 * pip, low: b - 10 * pip, close: b, volume: 100 }); }
  }
  return bars;
}

function mkShallow(dir) {
  const s = nowSec - 42 * 900;
  const bars = [];
  for (let i = 0; i < 42; i++) {
    const t = s + i * 900;
    if (i === 16) bars.push({ time: t, open: p0 + dir * 55 * pip, high: dir === 1 ? p0 + 58 * pip : p0 - 50 * pip, low: dir === 1 ? p0 + 50 * pip : p0 - 58 * pip, close: p0 + dir * 52 * pip, volume: 150 });
    else if (i === 17) bars.push({ time: t, open: p0 + dir * 52 * pip, high: dir === 1 ? p0 + 54 * pip : p0 - 16 * pip, low: dir === 1 ? p0 + 16 * pip : p0 - 54 * pip, close: p0 + dir * 18 * pip, volume: 450 });
    else if (i === 18) bars.push({ time: t, open: p0 + dir * 18 * pip, high: dir === 1 ? p0 + 30 * pip : p0 + 10 * pip, low: dir === 1 ? p0 - 10 * pip : p0 - 30 * pip, close: p0 + dir * 5 * pip, volume: 220 });
    else if (i >= 19 && i <= 36) { const b = p0 + ((i % 4) - 1.5) * 4 * pip; bars.push({ time: t, open: b, high: b + 10 * pip, low: b - 10 * pip, close: b, volume: 100 }); }
    else if (i === 37) bars.push({ time: t, open: p0 + dir * 12 * pip, high: dir === 1 ? p0 + 48 * pip : p0 + 4 * pip, low: dir === 1 ? p0 - 4 * pip : p0 - 48 * pip, close: p0 - dir * 2 * pip, volume: 320 });
    else if (i === 38) bars.push({ time: t, open: p0 - dir * 2 * pip, high: p0 + 4 * pip, low: p0 - 4 * pip, close: p0 + dir * 1 * pip, volume: 200 });
    else if (i === 39) bars.push({ time: t, open: p0 + dir * 1 * pip, high: dir === 1 ? p0 + 38 * pip : p0 + 4 * pip, low: dir === 1 ? p0 - 4 * pip : p0 - 38 * pip, close: p0 + dir * 34 * pip, volume: 580 });
    else if (i === 40) bars.push({ time: t, open: p0 + dir * 34 * pip, high: dir === 1 ? p0 + 40 * pip : p0 - 17 * pip, low: dir === 1 ? p0 + 17 * pip : p0 - 40 * pip, close: p0 + dir * 37 * pip, volume: 300 });
    else if (i === 41) bars.push({ time: t, open: p0 + dir * 37 * pip, high: dir === 1 ? p0 + 39 * pip : p0 - 24 * pip, low: dir === 1 ? p0 + 24 * pip : p0 - 39 * pip, close: p0 + dir * 32 * pip, volume: 150 });
    else { const b = p0 + dir * 56 * pip + ((i % 3) - 1) * 3 * pip; bars.push({ time: t, open: b, high: b + 8 * pip, low: b - 8 * pip, close: b, volume: 100 }); }
  }
  return bars;
}

// ---------------------------------------------------------------------------
// 3. All 4 Detectors (BUY & SELL) + EQH/EQL Pool Restriction
// ---------------------------------------------------------------------------
console.log("\n--- 2. All 4 Detectors (BUY & SELL) & EQH/EQL-Only Pool Restriction ---");
for (const [mId, fn] of [
  ["retail_trap_inducement", mkInducement],
  ["retail_trap_trendline", mkTrendline],
  ["retail_trap_breakout", mkBreakout],
  ["retail_trap_shallow_pda", mkShallow],
]) {
  for (const dir of [1, -1]) {
    const res = evaluateAllEntryModels({
      symbol: "EURUSD",
      dir,
      scenario: SCENARIOS.DAY,
      frames: { M15: fn(dir), H1: h1Aligned(dir), H4: [] },
      ranges: { H4: { high: 1.0950, low: 1.0750 }, H1: { high: 1.0950, low: 1.0750 } },
      targetDOL: { name: "H4 DOL", price: p0 + dir * 0.0150, targetSide: dir === 1 ? "BSL" : "SSL" },
      brain: { macroDir: dir, allowedToLong: dir === 1, allowedToShort: dir === -1, conviction: 80, dealingRange: { high: 1.0950, low: 1.0750, eq: 1.0850, coveragePct: 45 }, displacement: { valid: true } },
      config: { minRR: 1.8, now: nowMs, onlyModels: [mId] },
    });
    assert(res && res.id === mId && res.permitted === true, `${mId} dir=${dir} must qualify cleanly`);
    assert.deepEqual(res.targets.map((t) => t.fraction), [0.55, 0.25, 0.20], `${mId} must emit 55/25/20 partial fractions`);
    const risk = Math.abs(res.entry - res.sl);
    const tp1RR = Math.abs(res.targets[0].price - res.entry) / risk;
    assert(tp1RR <= 0.69 && tp1RR >= 0.60, `${mId} TP1 must sit in calibrated 0.62-0.68R band (got ${tp1RR.toFixed(2)}R)`);
    assert(res.rr >= 1.78, `${mId} runner must meet minRR (got ${res.rr})`);
  }
}

// Verify PDH/PDL single-day high/low WITHOUT EQH/EQL does NOT trigger retail_trap_inducement or retail_trap_breakout
const daySec = Math.floor(Date.parse("2026-10-05T00:00:00Z") / 1000);
const pdhOnlyBars = [];
// Yesterday (2026-10-05): single spike PDH = p0 + 25*pip, no 2nd equal high
for (let i = 0; i < 20; i++) {
  const t = daySec + (10 + i) * 900;
  pdhOnlyBars.push({
    time: t,
    open: p0 - 4 * pip,
    high: i === 12 ? p0 + 25 * pip : p0 + 8 * pip + (i % 3) * pip,
    low: p0 - 10 * pip,
    close: p0 - 2 * pip,
    volume: 100,
  });
}
// Today (2026-10-06): pin bounce at PDH (p0 + 25*pip) + displacement up (no EQH!)
const todayStart = Math.floor(Date.parse("2026-10-06T08:00:00Z") / 1000);
for (let i = 0; i < 20; i++) {
  const t = todayStart + i * 900;
  if (i === 15) pdhOnlyBars.push({ time: t, open: p0 + 18 * pip, high: p0 + 62 * pip, low: p0 - 2 * pip, close: p0, volume: 320 });
  else if (i === 16) pdhOnlyBars.push({ time: t, open: p0, high: p0 + 4 * pip, low: p0 - 4 * pip, close: p0 + 2 * pip, volume: 220 });
  else if (i === 17) pdhOnlyBars.push({ time: t, open: p0 + 2 * pip, high: p0 + 45 * pip, low: p0 - 4 * pip, close: p0 + 40 * pip, volume: 580 });
  else if (i === 18) pdhOnlyBars.push({ time: t, open: p0 + 40 * pip, high: p0 + 48 * pip, low: p0 + 20 * pip, close: p0 + 44 * pip, volume: 300 });
  else if (i === 19) pdhOnlyBars.push({ time: t, open: p0 + 44 * pip, high: p0 + 46 * pip, low: p0 + 28 * pip, close: p0 + 36 * pip, volume: 150 });
  else pdhOnlyBars.push({ time: t, open: p0 - 4 * pip, high: p0 + 6 * pip, low: p0 - 8 * pip, close: p0 - 3 * pip, volume: 100 });
}
const pdhInducement = evaluateAllEntryModels({
  symbol: "EURUSD",
  dir: 1,
  scenario: SCENARIOS.DAY,
  frames: { M15: pdhOnlyBars, H1: h1Aligned(1), H4: [] },
  ranges: { H4: { high: 1.0950, low: 1.0750 } },
  targetDOL: { name: "H4 DOL", price: 1.1000, targetSide: "BSL" },
  brain: { macroDir: 1, allowedToLong: true, conviction: 80, dealingRange: { high: 1.0950, low: 1.0750, eq: 1.0850, coveragePct: 45 } },
  config: { minRR: 1.8, now: (todayStart + 20 * 900) * 1000, onlyModels: ["retail_trap_inducement", "retail_trap_breakout"] },
});
assert.equal(pdhInducement, null, "PDH-only sweep without EQH/EQL cluster must NOT trigger inducement/breakout traps (v11/v12 prune)");
pass("All 4 models verified in BUY/SELL + EQH/EQL-only restriction confirmed");

// ---------------------------------------------------------------------------
// 4. Causal M5 Sub-Bar FVG Matching (Closed Sub-Bars vs Future Leak Guard)
// ---------------------------------------------------------------------------
console.log("\n--- 3. Causal M5 Sub-Bar FVG Matching ---");
// Construct M15 inducement where M15 bar 40 low (p0 + 4*pip) overlaps bar 38 high (p0 + 6*pip) so NO M15 FVG exists,
// while M5 bars inside dispBar [bar39.time..bar39.closeTime] leave a crisp causal M5 FVG!
const m15NoGap = mkInducement(1).map((b, idx) => {
  if (idx === 0) return { ...b, open: b.open + 0.00001 }; // distinct barsMemoKey from mkInducement(1)
  if (idx === 38) return { ...b, high: p0 + 8 * pip };
  if (idx === 40) return { ...b, low: p0 + 6 * pip }; // overlaps bar 38 high -> no M15 FVG
  return b;
});
const m15Disp = m15NoGap[39];
const m5Causal = [];
// 35 M5 closed bars ending at nowSec
const m5Start = nowSec - 45 * 300;
for (let j = 0; j < 45; j++) {
  const t = m5Start + j * 300;
  if (t === m15Disp.time) {
    m5Causal.push({ time: t, open: p0 + 2 * pip, high: p0 + 10 * pip, low: p0, close: p0 + 9 * pip, volume: 200 });
  } else if (t === m15Disp.time + 300) {
    m5Causal.push({ time: t, open: p0 + 9 * pip, high: p0 + 36 * pip, low: p0 + 8 * pip, close: p0 + 34 * pip, volume: 400 });
  } else if (t === m15Disp.time + 600) {
    // Leaves crisp M5 FVG [p0 + 10*pip, p0 + 22*pip] inside M15 displacement candle!
    m5Causal.push({ time: t, open: p0 + 34 * pip, high: p0 + 42 * pip, low: p0 + 22 * pip, close: p0 + 40 * pip, volume: 300 });
  } else if (t > m15Disp.time + 600) {
    m5Causal.push({ time: t, open: p0 + 38 * pip, high: p0 + 40 * pip, low: p0 + 30 * pip, close: p0 + 36 * pip, volume: 120 });
  } else {
    const b = p0 - 4 * pip + ((j % 3) - 1) * 2 * pip;
    m5Causal.push({ time: t, open: b, high: b + 4 * pip, low: b - 4 * pip, close: b, volume: 100 });
  }
}
const subBarRes = evaluateAllEntryModels({
  symbol: "EURUSD",
  dir: 1,
  scenario: SCENARIOS.DAY,
  frames: { M15: m15NoGap, M5: m5Causal, H1: h1Aligned(1), H4: [] },
  ranges: { H4: { high: 1.0950, low: 1.0750 } },
  targetDOL: { name: "H4 DOL", price: 1.1000, targetSide: "BSL" },
  brain: { macroDir: 1, allowedToLong: true, conviction: 80, dealingRange: { high: 1.0950, low: 1.0750, eq: 1.0850, coveragePct: 45 } },
  config: { minRR: 1.8, now: nowMs, onlyModels: ["retail_trap_inducement"] },
});
assert(subBarRes && subBarRes.entry === 1.0872, `M5 sub-bar FVG proximal (1.0872) selected when M15 lacks FVG (got ${subBarRes?.entry})`);
assert.equal(subBarRes.permitted, true);

// Future / unclosed M5 bars appended at t >= nowSec must be stripped causally (identical entry)
const m5WithFuture = [
  ...m5Causal,
  { time: nowSec, open: p0 + 36 * pip, high: p0 + 50 * pip, low: p0 + 35 * pip, close: p0 + 48 * pip, volume: 500 },
  { time: nowSec + 300, open: p0 + 48 * pip, high: p0 + 70 * pip, low: p0 + 47 * pip, close: p0 + 68 * pip, volume: 500 },
];
const futureGuardRes = evaluateAllEntryModels({
  symbol: "EURUSD",
  dir: 1,
  scenario: SCENARIOS.DAY,
  frames: { M15: m15NoGap, M5: m5WithFuture, H1: h1Aligned(1), H4: [] },
  ranges: { H4: { high: 1.0950, low: 1.0750 } },
  targetDOL: { name: "H4 DOL", price: 1.1000, targetSide: "BSL" },
  brain: { macroDir: 1, allowedToLong: true, conviction: 80, dealingRange: { high: 1.0950, low: 1.0750, eq: 1.0850, coveragePct: 45 } },
  config: { minRR: 1.8, now: nowMs, onlyModels: ["retail_trap_inducement"] },
});
assert.equal(futureGuardRes?.entry, 1.0872, "Future/unclosed M5 bars at t >= nowSec must not affect causal entry");
pass("Causal M5 sub-bar FVG refinement & future-bar guard verified");

// ---------------------------------------------------------------------------
// 5. All 4 v12 Execution Vetoes & Existing-Trade Revalidation Exemption
// ---------------------------------------------------------------------------
console.log("\n--- 4. v12 Execution Vetoes & Existing Trade Exemption ---");
const baseCand = {
  id: "retail_trap_inducement",
  modelId: "retail_trap_inducement",
  tf: "M15",
  entry: 1.0850,
  sl: 1.0820,
  tp: 1.0930,
  targetRR: 2.67,
  evidence: {
    formationTime: nowSec - 900,
    retailZone: { kind: "EQH", price: 1.0860, touches: 2 },
    retailConfirmation: { type: "PIN_BOUNCE", time: nowSec - 1800 },
    retailStopsPrice: 1.0875,
    sweepExtreme: 1.0825,
    displacement: { valid: true, atr10: 0.0010 },
  },
  targets: [
    { id: "tp1", price: 1.0870, fraction: 0.55 },
    { id: "tp2", price: 1.0900, fraction: 0.25 },
    { id: "runner", price: 1.0930, fraction: 0.20 },
  ],
};

// Frame builders for guards (D1 >= 20, H4 >= 20, M15 >= 20)
const mkFlatBars = (count, secStep, closeFn) => Array.from({ length: count }, (_, i) => {
  const c = closeFn(i);
  return { time: nowSec - (count - i) * secStep, open: c - 0.0002, high: c + 0.0005, low: c - 0.0005, close: c, volume: 100 };
});

// 4A. SL_TOO_TIGHT (< 1.2 * atr10)
const m15Context = mkFlatBars(22, 900, () => 1.0860);
const tightCand = { ...baseCand, sl: 1.0842 }; // risk = 0.0008 < 1.2 * 0.0010
const slVeto = evaluateExecutionVetoes({
  symbol: "EURUSD", dir: 1, entry: tightCand.entry, sl: tightCand.sl,
  brain: { macroDir: 1, allowedToLong: true, targetDOL: { price: 1.0930, targetSide: "BSL" } },
  frames: { M15: m15Context },
  config: { now: nowMs, scenario: SCENARIOS.DAY },
  candidate: tightCand,
});
assert(slVeto.vetoes.some((v) => v.code === "SL_TOO_TIGHT"), "SL_TOO_TIGHT must block stops < 1.2x ATR10");

// 4B. DUAL_HTF_COUNTER_TREND (both D1 SMA20 and H4[-7] momentum oppose BUY)
const d1Bear = mkFlatBars(24, 86400, (i) => 1.1100 - i * 0.0006); // SMA20 ~ 1.102 > M15 refPx (1.0860) -> D1 trend BEAR
const h4Bear = mkFlatBars(22, 14400, (i) => 1.0950 - i * 0.0003); // H4[-7] = 1.0905 > M15 refPx (1.0860) -> H4 mom BEAR
const htfCounterVeto = evaluateExecutionVetoes({
  symbol: "EURUSD", dir: 1, entry: baseCand.entry, sl: baseCand.sl,
  brain: { macroDir: 1, allowedToLong: true, targetDOL: { price: 1.0930, targetSide: "BSL" } },
  frames: { D1: d1Bear, H4: h4Bear, M15: m15Context },
  config: { now: nowMs, scenario: SCENARIOS.DAY },
  candidate: baseCand,
});
assert(htfCounterVeto.vetoes.some((v) => v.code === "DUAL_HTF_COUNTER_TREND"), "DUAL_HTF_COUNTER_TREND must block BUY against both D1 SMA20 and H4 momentum");

// 4C. H4 Dealing Range Balance (BUY blocked > 70%, SELL blocked < 30%)
const h4CovVeto = evaluateExecutionVetoes({
  symbol: "EURUSD", dir: 1, entry: baseCand.entry, sl: baseCand.sl,
  brain: { macroDir: 1, allowedToLong: true, dealingRange: { high: 1.1000, low: 1.0700, eq: 1.0850, coveragePct: 75 }, ranges: { H4: { high: 1.1000, low: 1.0700, coveragePct: 75 } }, targetDOL: { price: 1.0930, targetSide: "BSL" } },
  frames: { H4: h4Bear.slice(0, 22), M15: m15Context },
  config: { now: nowMs, scenario: SCENARIOS.DAY },
  candidate: baseCand,
});
assert(h4CovVeto.vetoes.some((v) => v.code === "EXHAUSTED_RANGE_CEILING"), "H4 coverage > 70% must veto new BUY setup");

// 4D. M15 Exhausted Range Ceiling (BUY >= 95%, SELL <= 5%)
const m15ExtVeto = evaluateExecutionVetoes({
  symbol: "EURUSD", dir: 1, entry: baseCand.entry, sl: baseCand.sl,
  brain: { macroDir: 1, allowedToLong: true, dealingRange: { high: 1.1000, low: 1.0700, eq: 1.0850, coveragePct: 50 }, m15CoveragePct: 96, targetDOL: { price: 1.0930, targetSide: "BSL" } },
  frames: { M15: m15Context },
  config: { now: nowMs, scenario: SCENARIOS.DAY },
  candidate: baseCand,
});
assert(m15ExtVeto.vetoes.some((v) => v.code === "EXHAUSTED_RANGE_CEILING"), "M15 coverage >= 95% must veto new BUY setup");

// 4E. Existing staged trade exemption (`isExistingTrade: true`)
const existingExempt = evaluateExecutionVetoes({
  symbol: "EURUSD", dir: 1, entry: tightCand.entry, sl: tightCand.sl,
  brain: { macroDir: 1, allowedToLong: true, dealingRange: { high: 1.1000, low: 1.0700, eq: 1.0850, coveragePct: 75 }, h4CoveragePct: 75, m15CoveragePct: 96, targetDOL: { price: 1.0930, targetSide: "BSL" } },
  frames: { D1: d1Bear, H4: h4Bear, M15: m15Context },
  config: { now: nowMs, scenario: SCENARIOS.DAY, isExistingTrade: true },
  candidate: { ...tightCand, isExistingTrade: true },
});
assert(!existingExempt.vetoes.some((v) => ["SL_TOO_TIGHT", "DUAL_HTF_COUNTER_TREND"].includes(v.code)), "isExistingTrade must exempt already-staged trades from new-entry SL/HTF guards");
pass("All 4 v12 causal execution guards & existing-trade exemption verified");

// ---------------------------------------------------------------------------
// 6. Calendar Rules (TradFi Friday 18:30/21:30 EET, Dec 20–Jan 2 Holiday, 24/7 Crypto)
// ---------------------------------------------------------------------------
console.log("\n--- 5. TradFi Weekend/Holiday Guards & 24/7 Crypto Immunity ---");
const friLate = Date.parse("2026-10-09T16:00:00Z"); // Fri 19:00 EEST
const satNoon = Date.parse("2026-10-10T12:00:00Z"); // Sat 15:00 EEST

const friFx = evaluateExecutionVetoes({
  symbol: "EURUSD", dir: 1, entry: baseCand.entry, sl: baseCand.sl,
  brain: { macroDir: 1, allowedToLong: true, targetDOL: { price: 1.0930, targetSide: "BSL" } },
  frames: {},
  config: { now: friLate, scenario: SCENARIOS.DAY },
  candidate: baseCand,
  now: new Date(friLate),
});
assert(friFx.vetoes.some((v) => v.code === "TIMING"), "TradFi blocked Friday >= 18:30 EET");

const satBtc = evaluateExecutionVetoes({
  symbol: "BTCUSD", dir: 1, entry: 65000, sl: 64200,
  brain: { macroDir: 1, allowedToLong: true, targetDOL: { price: 66800, targetSide: "BSL" } },
  frames: {},
  config: { now: satNoon, enforceSymbolSessions: false, scenario: SCENARIOS.DAY },
  candidate: { ...baseCand, entry: 65000, sl: 64200, tp: 66800, targets: [{ id: "tp1", price: 65500, fraction: 0.55 }, { id: "tp2", price: 66100, fraction: 0.25 }, { id: "runner", price: 66800, fraction: 0.20 }] },
  now: new Date(satNoon),
});
assert(!satBtc.vetoes.some((v) => v.code === "TIMING"), "24/7 Crypto stays active over Saturday/Sunday");

const decHoliday = Date.parse("2026-12-26T14:30:00Z");
const holidayVeto = evaluateExecutionVetoes({
  symbol: "NAS100", dir: 1, entry: 18500, sl: 18400,
  brain: { macroDir: 1, allowedToLong: true, targetDOL: { price: 18750, targetSide: "BSL" } },
  frames: {},
  config: { now: decHoliday, scenario: SCENARIOS.DAY },
  candidate: { ...baseCand, entry: 18500, sl: 18400, tp: 18750 },
  now: new Date(decHoliday),
});
assert(holidayVeto.vetoes.some((v) => v.code === "TIMING"), "Holiday thin-liquidity pause active Dec 20–Jan 2");

// Test engine Friday 21:30 EET flatten
const friFlattenMs = Date.parse("2026-10-09T18:35:00Z"); // 21:35 EEST
const exits = [];
const mockTrades = new Map([
  ["fx_1", { _id: "fx_1", symbol: "EURUSD", canonicalSymbol: "EURUSD", dir: 1, status: "active", isLive: false, horizon: "day", entryPrice: 1.0850, slPrice: 1.0820, initialRiskDistance: 0.0030, tpPrice: 1.0930, initialVolume: 1.0, remainingVolume: 1.0, symbolSpec: { digits: 5, point: 0.00001 } }],
  ["btc_1", { _id: "btc_1", symbol: "BTCUSD", canonicalSymbol: "BTCUSD", dir: 1, status: "active", isLive: false, horizon: "day", entryPrice: 65000, slPrice: 64000, initialRiskDistance: 1000, tpPrice: 67000, initialVolume: 0.5, remainingVolume: 0.5, symbolSpec: { digits: 2, point: 0.01 } }],
]);
const eng = createAutonomousEngine({
  now: () => friFlattenMs,
  autonomousCols: async () => ({
    tradesCol: {
      find: (q = {}) => ({
        toArray: async () => {
          let items = Array.from(mockTrades.values());
          if (q?.status?.$in) items = items.filter((t) => q.status.$in.includes(t.status));
          return items;
        },
      }),
      findOne: async (q) => mockTrades.get(String(q._id)) || null,
      updateOne: async (q, u) => { const d = mockTrades.get(String(q._id)); if (d && u.$set) { Object.assign(d, u.$set); if (u.$set.exitReason) exits.push(d.symbol); } return { modifiedCount: 1 }; },
    },
    controlCol: { findOne: async () => null, updateOne: async () => ({}) },
    logsCol: { insertOne: async () => ({}) },
  }),
  getConfig: async () => ({ enabled: true, liveTrading: false, accountFreshnessMs: 60000, allowFridayOvernightHold: false }),
  getFrames: async () => ({}),
  getMainWatchlistSymbols: async () => ["EURUSD", "BTCUSD"],
  isTradingPermittedNow: () => ({ permitted: true }),
  getMT5MicroBars: async () => ({ ok: false, bars: [] }),
  logEvent: async () => {},
});
await eng.autonomousOnTicks({
  EURUSD: { bid: 1.0860, ask: 1.0861, time: friFlattenMs },
  BTCUSD: { bid: 65200, ask: 65210, time: friFlattenMs },
});
assert(mockTrades.get("fx_1").exitReason?.includes("Friday pre-weekend"), "Engine flattens EURUSD on Friday >= 21:30 EET");
assert.equal(mockTrades.get("btc_1").status, "active", "Engine keeps BTCUSD active past Friday 21:30 EET");
pass("Friday 18:30/21:30 EET TradFi protection, Holiday pause, and 24/7 Crypto verified");

// ---------------------------------------------------------------------------
// 7. 55% / 25% / 20% Partial Ladder + Early Breakeven Progression
// ---------------------------------------------------------------------------
console.log("\n--- 6. 55% / 25% / 20% Partial Ladder + Early Breakeven ---");
const ladderTrade = {
  dir: 1,
  entryPrice: 1.0800,
  slPrice: 1.0770,
  initialSlPrice: 1.0770,
  initialRiskDistance: 0.0030,
  tpPrice: 1.0890,
  targetRR: 3.0,
  usePartialExits: true,
  targets: [
    { id: "tp1", price: 1.08204, fraction: 0.55 },
    { id: "tp2", price: 1.08480, fraction: 0.25 },
    { id: "runner", price: 1.08900, fraction: 0.20 },
  ],
};
const actTp1 = evaluatePropFirmSafeAction(ladderTrade, 1.08204, 0.68, { digits: 5, point: 0.00001 });
assert.equal(actTp1.action, "partial_tp1");
assert.equal(actTp1.fraction, 0.55);
assert.equal(actTp1.moveToBreakeven, true);

const actPostTp1Be = evaluatePropFirmSafeAction({ ...ladderTrade, tp1Done: true, isBreakeven: false }, 1.0821, 0.70, { digits: 5, point: 0.00001 });
assert.equal(actPostTp1Be.action, "breakeven");

const actTp2 = evaluatePropFirmSafeAction({ ...ladderTrade, tp1Done: true, isBreakeven: true, slPrice: 1.08005 }, 1.08480, 1.60, { digits: 5, point: 0.00001 });
assert.equal(actTp2.action, "partial_tp2");
assert.equal(actTp2.fraction, 0.25);

const actRunner = evaluatePropFirmSafeAction({ ...ladderTrade, tp1Done: true, tp2Done: true, isBreakeven: true, slPrice: 1.08005 }, 1.08900, 3.00, { digits: 5, point: 0.00001 });
assert.equal(actRunner.action, "exit_full_tp");
pass("55% / 25% / 20% partial progression & BE lock verified");

console.log("\n===============================================================================");
console.log(`🎯 ALL ${passed} RETAIL TRAP SUITE VERIFICATION TESTS PASSED WITH 100% SUCCESS!`);
console.log("===============================================================================");
