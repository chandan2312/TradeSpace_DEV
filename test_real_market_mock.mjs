import { createAutonomousEngine } from "./lib/autonomous/engine.js";
import { normalizeJournalRow } from "./lib/journal/store.js";
import { evaluateExecutionVetoes } from "./lib/autonomous/models.js";

console.log("===============================================================================");
console.log("REAL-LIFE MARKET MOCK TEST: Live MT5 Order Flow & Retail Trap Execution Suite");
console.log("===============================================================================");

let passed = 0;
let failed = 0;
function assert(desc, condition, received = null) {
  if (condition) {
    console.log(`✅ PASS: ${desc}`);
    passed++;
  } else {
    console.error(`❌ FAIL: ${desc} (Received: ${JSON.stringify(received)})`);
    failed++;
  }
}

function makeMockCol(tradeMap, fallbackList = []) {
  return {
    findOne: async (q) => tradeMap.get(String(q?._id)) ? { ...tradeMap.get(String(q._id)) } : fallbackList.find(t => String(t._id) === String(q?._id)) || null,
    find: (q = {}) => ({
      toArray: async () => {
        if (q?.closedAt?.$gte) return fallbackList.filter(t => new Date(t.closedAt) >= q.closedAt.$gte);
        if (q?.isLive === true && q?.status?.$in && fallbackList.length) return fallbackList.filter(t => q.status.$in.includes(t.status));
        let items = Array.from(tradeMap.values());
        if (q?.status?.$in) items = items.filter(t => q.status.$in.includes(t.status));
        return items;
      },
    }),
    updateOne: async (q, u) => {
      const doc = tradeMap.get(String(q?._id));
      if (!doc) return { modifiedCount: 0, matchedCount: 0 };
      if (u?.$set) Object.assign(doc, u.$set);
      return { modifiedCount: 1, matchedCount: 1 };
    },
  };
}

// ---------------------------------------------------------------------------
// TEST SCENARIO 1: Live MT5 Retail Trap 3-Tier Partial Ladder (55% TP1+BE -> 25% TP2 -> 20% Runner)
// ---------------------------------------------------------------------------
console.log("\n--- TEST SCENARIO 1: Live MT5 3-Tier Partial Ladder (55% / 25% / 20%) ---");
const brokerCalls1 = { closePositions: [], modifyOrders: [] };
const tradeMap1 = new Map();
const engine1 = createAutonomousEngine({
  autonomousCols: async () => ({ tradesCol: makeMockCol(tradeMap1), controlCol: { findOne: async () => null, updateOne: async () => ({}) }, logsCol: { insertOne: async () => ({}) } }),
  getConfig: async () => ({ enabled: true, liveTrading: true, accountFreshnessMs: 60000, trailingPollMs: 5000, retailTrapMaxTp1RR: 0.68 }),
  getFrames: async () => ({ M15: [], H1: [], H4: [], D1: [] }),
  getMainWatchlistSymbols: async () => ["EURUSD"],
  isTradingPermittedNow: () => ({ permitted: true }),
  getMT5State: async () => ({
    ok: true,
    account: { login: 5512340, balance: 50000, equity: 50000 },
    positions: [{ ticket: 1099234, symbol: "EURUSD", volume: 1.0, sl: 1.07700, tp: 1.09500 }],
    orders: [],
    history: [],
    order_history: [],
    requests: [],
    at: Date.now() / 1000,
  }),
  getMT5Symbol: async () => ({ ok: true, symbol: { digits: 5, point: 0.00001, volume_step: 0.01, volume_min: 0.01, spreadPrice: 0.00010 } }),
  closeMT5Position: async (payload) => { brokerCalls1.closePositions.push(payload); return { ok: true, status: "closed", order: 88771122 }; },
  modifyMT5Order: async (payload) => { brokerCalls1.modifyOrders.push(payload); return { ok: true, status: "modified" }; },
  reconcileBrokerSnapshot: (trade) => ({ position: { ticket: trade.ticket, volume: trade.remainingVolume, sl: trade.slPrice } }),
  logEvent: async () => {},
});

tradeMap1.set("trade_live_ladder_01", {
  _id: "trade_live_ladder_01",
  ticket: 1099234,
  brokerAccountLogin: 5512340,
  symbol: "EURUSD",
  dir: 1,
  dirLabel: "BUY",
  status: "active",
  isLive: true,
  modelId: "retail_trap_inducement",
  managementLogic: "prop_firm_safe",
  usePartialExits: true,
  entryPrice: 1.08000,
  filledPrice: 1.08000,
  slPrice: 1.07700,
  initialRiskDistance: 0.00300,
  tpPrice: 1.08900, // 3.0R runner
  targetRR: 3.0,
  initialVolume: 1.0,
  remainingVolume: 1.0,
  targets: [
    { id: "tp1", price: 1.08204, fraction: 0.55 }, // +0.68R
    { id: "tp2", price: 1.08480, fraction: 0.25 }, // +1.60R
    { id: "runner", price: 1.08900, fraction: 0.20 },
  ],
  symbolSpec: { digits: 5, point: 0.00001, volume_step: 0.01, volume_min: 0.01, spreadPrice: 0.00010 },
  isBreakeven: false,
  tp1Done: false,
  tp2Done: false,
});

await engine1.refreshBrokerState();

// Tick 1: +0.40R -> below TP1
await engine1.autonomousOnTicks({ EURUSD: { bid: 1.08120, ask: 1.08130, time: Date.now() } });
let doc1 = tradeMap1.get("trade_live_ladder_01");
assert("No partial close below TP1 (0.40R)", doc1.tp1Done === false && brokerCalls1.closePositions.length === 0, doc1.tp1Done);

// Tick 2: +0.68R (1.08204 bid) -> Books 55% TP1 & marks tp1Done
await engine1.autonomousOnTicks({ EURUSD: { bid: 1.08204, ask: 1.08214, time: Date.now() } });
doc1 = tradeMap1.get("trade_live_ladder_01");
assert("TP1 (55%) booked on live MT5 (0.55 lots exited)", brokerCalls1.closePositions.some(c => c.ticket === 1099234 && c.volume === 0.55), brokerCalls1.closePositions);
assert("tp1Done marked true", doc1.tp1Done === true, doc1.tp1Done);

// Tick 3: Follow-up tick moves live MT5 SL to Breakeven after TP1
await engine1.autonomousOnTicks({ EURUSD: { bid: 1.08220, ask: 1.08230, time: Date.now() } });
doc1 = tradeMap1.get("trade_live_ladder_01");
assert("Post-TP1 Breakeven SL moved on MT5", doc1.isBreakeven === true && brokerCalls1.modifyOrders.some(m => m.ticket === 1099234 && m.sl >= 1.08000), brokerCalls1.modifyOrders);

// Tick 4: +1.60R (1.08480 bid) -> Books 25% TP2 (0.25 lots)
await engine1.autonomousOnTicks({ EURUSD: { bid: 1.08480, ask: 1.08490, time: Date.now() } });
doc1 = tradeMap1.get("trade_live_ladder_01");
assert("TP2 (25%) booked on live MT5 (0.25 lots exited)", brokerCalls1.closePositions.some(c => c.ticket === 1099234 && c.volume === 0.25), brokerCalls1.closePositions);

// Tick 5: +3.0R (1.08900 bid) -> Exits remaining 0.20 lots runner
await engine1.autonomousOnTicks({ EURUSD: { bid: 1.08900, ask: 1.08910, time: Date.now() } });
doc1 = tradeMap1.get("trade_live_ladder_01");
assert("Runner (0.20 lots) exited full at 3.0R", brokerCalls1.closePositions.some(c => c.ticket === 1099234 && c.volume === 0.20), brokerCalls1.closePositions);
assert("Journal normalization maps live mode accurately", normalizeJournalRow(doc1).executionMode === "LIVE", normalizeJournalRow(doc1).executionMode);

// ---------------------------------------------------------------------------
// TEST SCENARIO 2: Live Single-Target Prop-Firm Safe Progression (0.74R Half-Risk -> 0.85R BE -> 2.0R Exit)
// ---------------------------------------------------------------------------
console.log("\n--- TEST SCENARIO 2: Live Prop-Firm Safe Progression ---");
const brokerCalls2 = { closePositions: [], modifyOrders: [] };
const tradeMap2 = new Map();
const engine2 = createAutonomousEngine({
  autonomousCols: async () => ({ tradesCol: makeMockCol(tradeMap2), controlCol: { findOne: async () => null, updateOne: async () => ({}) }, logsCol: { insertOne: async () => ({}) } }),
  getConfig: async () => ({ enabled: true, liveTrading: true, accountFreshnessMs: 60000, trailingPollMs: 5000 }),
  getFrames: async () => ({}),
  getMainWatchlistSymbols: async () => ["EURUSD"],
  isTradingPermittedNow: () => ({ permitted: true }),
  getMT5State: async () => ({
    ok: true,
    account: { login: 5512340, balance: 50000, equity: 50000 },
    positions: [{ ticket: 1099235, symbol: "EURUSD", volume: 1.0, sl: 1.07700, tp: 1.08600 }],
    orders: [], history: [], order_history: [], requests: [], at: Date.now() / 1000,
  }),
  getMT5Symbol: async () => ({ ok: true, symbol: { digits: 5, point: 0.00001, spreadPrice: 0.00010 } }),
  closeMT5Position: async (payload) => { brokerCalls2.closePositions.push(payload); return { ok: true }; },
  modifyMT5Order: async (payload) => { brokerCalls2.modifyOrders.push(payload); return { ok: true }; },
  reconcileBrokerSnapshot: (trade) => ({ position: { ticket: trade.ticket, volume: trade.remainingVolume, sl: trade.slPrice } }),
  logEvent: async () => {},
});

tradeMap2.set("trade_live_prop_02", {
  _id: "trade_live_prop_02",
  ticket: 1099235,
  brokerAccountLogin: 5512340,
  symbol: "EURUSD",
  dir: 1,
  status: "active",
  isLive: true,
  managementLogic: "prop_firm_safe",
  legId: "prop_firm",
  entryPrice: 1.08000,
  filledPrice: 1.08000,
  slPrice: 1.07700,
  initialRiskDistance: 0.00300,
  tpPrice: 1.08600,
  targetRR: 2.0,
  initialVolume: 1.0,
  remainingVolume: 1.0,
  symbolSpec: { digits: 5, point: 0.00001, spreadPrice: 0.00010 },
  isBreakeven: false,
});

await engine2.refreshBrokerState();

// Step 1: +0.74R (1.08222) -> Half-risk cushion SL = 1.07850 (-0.5R)
await engine2.autonomousOnTicks({ EURUSD: { bid: 1.08222, ask: 1.08232, time: Date.now() } });
let doc2 = tradeMap2.get("trade_live_prop_02");
assert("Prop-firm trade reduced SL risk at 0.74R", doc2.slHalfMoved === true && doc2.slPrice === 1.07850, doc2.slPrice);
assert("MT5 broker received half-risk SL modification", brokerCalls2.modifyOrders.some(m => m.ticket === 1099235 && m.sl === 1.07850), brokerCalls2.modifyOrders);

// Step 2: +0.85R (1.08255) -> Breakeven SL move (>= 0.78R threshold)
await engine2.autonomousOnTicks({ EURUSD: { bid: 1.08255, ask: 1.08265, time: Date.now() } });
doc2 = tradeMap2.get("trade_live_prop_02");
assert("Prop-firm trade moved SL to BE at 0.85R", doc2.isBreakeven === true, doc2.isBreakeven);
assert("MT5 broker received Breakeven SL modification", brokerCalls2.modifyOrders.some(m => m.ticket === 1099235 && m.sl === doc2.slPrice), brokerCalls2.modifyOrders);

// Step 3: +2.0R (1.08600) -> Full TP close (1.0 lots)
await engine2.autonomousOnTicks({ EURUSD: { bid: 1.08600, ask: 1.08610, time: Date.now() } });
doc2 = tradeMap2.get("trade_live_prop_02");
assert("MT5 broker received full TP close call (1.0 lots)", brokerCalls2.closePositions.some(c => c.ticket === 1099235 && c.volume === 1.0), brokerCalls2.closePositions);
assert("Prop-firm trade terminal status reflects closure", ["closed", "closing", "closed_tp"].includes(doc2.status), doc2.status);

// ---------------------------------------------------------------------------
// TEST SCENARIO 3: Pre-Weekend TradFi Friday Flatten vs 24/7 Crypto Immunity
// ---------------------------------------------------------------------------
console.log("\n--- TEST SCENARIO 3: Friday 21:30 EET Pre-Weekend TradFi Flatten ---");
const fridayLateMs = Date.parse("2026-10-09T18:35:00Z"); // Friday 21:35 EEST (eetDay=5, min=1295 >= 1290)
const brokerCalls3 = { closePositions: [], modifyOrders: [] };
const tradeMap3 = new Map();
const engine3 = createAutonomousEngine({
  now: () => fridayLateMs,
  autonomousCols: async () => ({ tradesCol: makeMockCol(tradeMap3), controlCol: { findOne: async () => null, updateOne: async () => ({}) }, logsCol: { insertOne: async () => ({}) } }),
  getConfig: async () => ({ enabled: true, liveTrading: true, accountFreshnessMs: 60000, trailingPollMs: 5000, allowFridayOvernightHold: false }),
  getFrames: async () => ({}),
  getMainWatchlistSymbols: async () => ["EURUSD", "BTCUSD"],
  isTradingPermittedNow: () => ({ permitted: true }),
  getMT5State: async () => ({
    ok: true,
    account: { login: 5512340, balance: 50000, equity: 50000 },
    positions: [
      { ticket: 1099236, symbol: "EURUSD", volume: 1.0, sl: 1.07700, tp: 1.09500 },
      { ticket: 1099237, symbol: "BTCUSD", volume: 0.5, sl: 64000, tp: 66000 },
    ],
    orders: [], history: [], order_history: [], requests: [], at: fridayLateMs / 1000,
  }),
  getMT5Symbol: async () => ({ ok: true, symbol: { digits: 5, point: 0.00001 } }),
  closeMT5Position: async (payload) => { brokerCalls3.closePositions.push(payload); return { ok: true, status: "closed" }; },
  modifyMT5Order: async (payload) => { brokerCalls3.modifyOrders.push(payload); return { ok: true }; },
  reconcileBrokerSnapshot: (trade) => ({ position: { ticket: trade.ticket, volume: trade.remainingVolume, sl: trade.slPrice } }),
  logEvent: async () => {},
});

tradeMap3.set("trade_fri_fx", {
  _id: "trade_fri_fx", ticket: 1099236, brokerAccountLogin: 5512340, symbol: "EURUSD", canonicalSymbol: "EURUSD",
  dir: 1, status: "active", isLive: true, horizon: "day", entryPrice: 1.08000, slPrice: 1.07700, initialRiskDistance: 0.00300,
  tpPrice: 1.09500, initialVolume: 1.0, remainingVolume: 1.0, symbolSpec: { digits: 5, point: 0.00001 },
});
tradeMap3.set("trade_fri_btc", {
  _id: "trade_fri_btc", ticket: 1099237, brokerAccountLogin: 5512340, symbol: "BTCUSD", canonicalSymbol: "BTCUSD",
  dir: 1, status: "active", isLive: true, horizon: "day", entryPrice: 65000, slPrice: 64000, initialRiskDistance: 1000,
  tpPrice: 66500, initialVolume: 0.5, remainingVolume: 0.5, symbolSpec: { digits: 2, point: 0.01 },
});

await engine3.refreshBrokerState();
await engine3.autonomousOnTicks({
  EURUSD: { bid: 1.08150, ask: 1.08160, time: fridayLateMs },
  BTCUSD: { bid: 65200, ask: 65210, time: fridayLateMs },
});

assert("TradFi EURUSD flattened before weekend close", brokerCalls3.closePositions.some(c => c.ticket === 1099236), brokerCalls3.closePositions);
assert("24/7 BTCUSD remains open across Friday TradFi cutoff", tradeMap3.get("trade_fri_btc").status === "active" && !brokerCalls3.closePositions.some(c => c.ticket === 1099237), tradeMap3.get("trade_fri_btc").status);

// ---------------------------------------------------------------------------
// TEST SCENARIO 4: Sub-Second Rapid Tick Idempotency on TP1 Partial Exit
// ---------------------------------------------------------------------------
console.log("\n--- TEST SCENARIO 4: Sub-Second Rapid Tick Idempotency Test ---");
let tp1PartialCount = 0;
const tradeMap4 = new Map();
const engine4 = createAutonomousEngine({
  autonomousCols: async () => ({ tradesCol: makeMockCol(tradeMap4), controlCol: { findOne: async () => null, updateOne: async () => ({}) }, logsCol: { insertOne: async () => ({}) } }),
  getConfig: async () => ({ enabled: true, liveTrading: false, accountFreshnessMs: 60000, trailingPollMs: 5000, retailTrapMaxTp1RR: 0.68 }),
  getFrames: async () => ({}),
  getMainWatchlistSymbols: async () => ["EURUSD"],
  isTradingPermittedNow: () => ({ permitted: true }),
  logEvent: async (type) => { if (type === "PARTIAL_EXIT") tp1PartialCount++; },
});

tradeMap4.set("trade_stress_04", {
  _id: "trade_stress_04",
  symbol: "EURUSD",
  dir: 1,
  status: "active",
  isLive: false,
  managementLogic: "prop_firm_safe",
  usePartialExits: true,
  entryPrice: 1.08000,
  slPrice: 1.07700,
  initialRiskDistance: 0.00300,
  tpPrice: 1.08900,
  targetRR: 3.0,
  initialVolume: 1.0,
  remainingVolume: 1.0,
  targets: [
    { id: "tp1", price: 1.08204, fraction: 0.55 },
    { id: "tp2", price: 1.08480, fraction: 0.25 },
    { id: "runner", price: 1.08900, fraction: 0.20 },
  ],
  symbolSpec: { digits: 5, point: 0.00001, volume_step: 0.01, volume_min: 0.01 },
  tp1Done: false,
});

for (let i = 0; i < 10; i++) {
  const p = 1.08205 + i * 0.00002;
  await engine4.autonomousOnTicks({ EURUSD: { bid: p, ask: p + 0.0001, time: Date.now() } });
}

const finalStress = tradeMap4.get("trade_stress_04");
assert("Rapid ticks marked tp1Done and BE strictly once", finalStress.tp1Done === true && finalStress.isBreakeven === true, finalStress);
assert("Remaining volume accurately decremented once (0.45 lots)", Math.abs(finalStress.remainingVolume - 0.45) < 1e-6, finalStress.remainingVolume);

// ---------------------------------------------------------------------------
// TEST SCENARIO 5: Live MT5 Breakeven + M5 Fractal Trailing Stop-Loss (>= 2.0R)
// ---------------------------------------------------------------------------
console.log("\n--- TEST SCENARIO 5: Live MT5 Breakeven & M5 Fractal Trailing Stop ---");
const brokerCalls5 = { closePositions: [], modifyOrders: [] };
const tradeMap5 = new Map();
const nowSec5 = Math.floor(Date.now() / 1000);
const microBars5 = [
  { t: (nowSec5 - 2400) * 1000, o: 1.0840, h: 1.0850, l: 1.0835, c: 1.0842 },
  { t: (nowSec5 - 2100) * 1000, o: 1.0842, h: 1.0845, l: 1.0830, c: 1.0838 },
  { t: (nowSec5 - 1800) * 1000, o: 1.0838, h: 1.0840, l: 1.0822, c: 1.0832 }, // Confirmed fractal low @ 1.0822
  { t: (nowSec5 - 1500) * 1000, o: 1.0832, h: 1.0852, l: 1.0830, c: 1.0848 },
  { t: (nowSec5 - 1200) * 1000, o: 1.0848, h: 1.0868, l: 1.0845, c: 1.0865 },
  { t: (nowSec5 - 900) * 1000,  o: 1.0865, h: 1.0880, l: 1.0860, c: 1.0875 },
];

const engine5 = createAutonomousEngine({
  autonomousCols: async () => ({ tradesCol: makeMockCol(tradeMap5), controlCol: { findOne: async () => null, updateOne: async () => ({}) }, logsCol: { insertOne: async () => ({}) } }),
  getConfig: async () => ({ enabled: true, liveTrading: true, accountFreshnessMs: 60000, trailingPollMs: 1000 }),
  getFrames: async () => ({}),
  getMainWatchlistSymbols: async () => ["EURUSD"],
  isTradingPermittedNow: () => ({ permitted: true }),
  getMT5MicroBars: async () => ({ ok: true, bars: microBars5 }),
  getMT5State: async () => ({
    ok: true,
    account: { login: 5512340, balance: 50000, equity: 50000 },
    positions: [{ ticket: 1099238, symbol: "EURUSD", volume: 0.45, sl: 1.08005, tp: 1.09500 }],
    orders: [], history: [], order_history: [], requests: [], at: Date.now() / 1000,
  }),
  getMT5Symbol: async () => ({ ok: true, symbol: { digits: 5, point: 0.00001, trade_stops_level: 10 } }),
  closeMT5Position: async (payload) => { brokerCalls5.closePositions.push(payload); return { ok: true }; },
  modifyMT5Order: async (payload) => { brokerCalls5.modifyOrders.push(payload); return { ok: true, status: "modified" }; },
  reconcileBrokerSnapshot: (trade) => ({ position: { ticket: trade.ticket, volume: trade.remainingVolume, sl: trade.slPrice } }),
  logEvent: async () => {},
});

tradeMap5.set("trade_live_trail_05", {
  _id: "trade_live_trail_05",
  ticket: 1099238,
  brokerAccountLogin: 5512340,
  symbol: "EURUSD",
  dir: 1,
  status: "active",
  isLive: true,
  managementLogic: "prop_firm_safe",
  entryPrice: 1.08000,
  filledPrice: 1.08000,
  slPrice: 1.08005,
  initialSlPrice: 1.07700,
  initialRiskDistance: 0.00300,
  tpPrice: 1.09500,
  targetRR: 5.0,
  initialVolume: 1.0,
  remainingVolume: 0.45,
  isBreakeven: true,
  slHalfMoved: true,
  tp1Done: true,
  symbolSpec: { digits: 5, point: 0.00001, trade_stops_level: 10 },
});

await engine5.refreshBrokerState();
await engine5.autonomousOnTicks({ EURUSD: { bid: 1.08700, ask: 1.08710, time: Date.now() } }); // +2.33R

const doc5 = tradeMap5.get("trade_live_trail_05");
assert("Runner trailing stop activated above +2.0R", doc5.isTrailing === true, doc5.isTrailing);
assert("SL trailed to confirmed M5 fractal low (1.08220)", doc5.slPrice === 1.08220, doc5.slPrice);
assert("MT5 broker received trailing SL modification (1.08220)", brokerCalls5.modifyOrders.some(m => m.ticket === 1099238 && m.sl === 1.08220), brokerCalls5.modifyOrders);

// ---------------------------------------------------------------------------
// TEST SCENARIO 6: Concurrent Multi-Position Isolation
// ---------------------------------------------------------------------------
console.log("\n--- TEST SCENARIO 6: Concurrent Sibling Position Isolation ---");
const brokerCalls6 = { closePositions: [], modifyOrders: [] };
const tradeMap6 = new Map();
const engine6 = createAutonomousEngine({
  autonomousCols: async () => ({ tradesCol: makeMockCol(tradeMap6), controlCol: { findOne: async () => null, updateOne: async () => ({}) }, logsCol: { insertOne: async () => ({}) } }),
  getConfig: async () => ({ enabled: true, liveTrading: true, accountFreshnessMs: 60000, trailingPollMs: 5000 }),
  getFrames: async () => ({}),
  getMainWatchlistSymbols: async () => ["EURUSD"],
  isTradingPermittedNow: () => ({ permitted: true }),
  getMT5State: async () => ({
    ok: true,
    account: { login: 5512340, balance: 50000, equity: 50000 },
    positions: [
      { ticket: 1099234, identifier: 1099234, symbol: "EURUSD", magic: 23421201, comment: "TS:EUR:15M:RT1:MG2:T01", volume: 1.0, sl: 1.07700, tp: 1.09500 },
      { ticket: 1099235, identifier: 1099235, symbol: "EURUSD", magic: 23422201, comment: "TS:EUR:15M:RT2:MG2:T01", volume: 1.0, sl: 1.07700, tp: 1.08600 },
    ],
    orders: [], history: [], order_history: [], requests: [], at: Date.now() / 1000,
  }),
  getMT5Symbol: async () => ({ ok: true, symbol: { digits: 5, point: 0.00001, trade_stops_level: 10 } }),
  closeMT5Position: async (payload) => { brokerCalls6.closePositions.push(payload); return { ok: true }; },
  modifyMT5Order: async (payload) => { brokerCalls6.modifyOrders.push(payload); return { ok: true }; },
  logEvent: async () => {},
});

tradeMap6.set("trade_dual_1", {
  _id: "trade_dual_1", ticket: 1099234, brokerAccountLogin: 5512340, symbol: "EURUSD", dir: 1, status: "active", isLive: true,
  managementLogic: "prop_firm_safe", entryPrice: 1.08000, filledPrice: 1.08000, slPrice: 1.07700, initialRiskDistance: 0.00300,
  tpPrice: 1.09500, targetRR: 5.0, initialVolume: 1.0, remainingVolume: 1.0, symbolSpec: { digits: 5, point: 0.00001 }, isBreakeven: false,
});
tradeMap6.set("trade_dual_2", {
  _id: "trade_dual_2", ticket: 1099235, brokerAccountLogin: 5512340, symbol: "EURUSD", dir: 1, status: "active", isLive: true,
  managementLogic: "prop_firm_safe", entryPrice: 1.08000, filledPrice: 1.08000, slPrice: 1.07700, initialRiskDistance: 0.00300,
  tpPrice: 1.08600, targetRR: 2.0, initialVolume: 1.0, remainingVolume: 1.0, symbolSpec: { digits: 5, point: 0.00001 }, isBreakeven: false,
});

await engine6.refreshBrokerState();

// +0.74R -> Leg 2 (2.0R) triggers 0.72R half-risk while Leg 1 (5.0R) stays untouched (needs 0.88R)
await engine6.autonomousOnTicks({ EURUSD: { bid: 1.08222, ask: 1.08232, time: Date.now() } });
let leg1 = tradeMap6.get("trade_dual_1");
let leg2 = tradeMap6.get("trade_dual_2");
assert("0.74R tick: 2.0R leg moved SL to half-risk", leg2.slHalfMoved === true && leg2.slPrice === 1.07850, leg2.slPrice);
assert("0.74R tick: 5.0R runner leg SL stays at initial risk", leg1.slHalfMoved !== true && leg1.slPrice === 1.07700, leg1.slPrice);

// +2.0R -> 2.0R leg closes full while 5.0R runner stays active
await engine6.autonomousOnTicks({ EURUSD: { bid: 1.08600, ask: 1.08610, time: Date.now() } });
leg1 = tradeMap6.get("trade_dual_1");
leg2 = tradeMap6.get("trade_dual_2");
assert("2.0R tick: Short target leg closed full (ticket 1099235)", ["closed", "closing", "closed_tp"].includes(leg2.status) && brokerCalls6.closePositions.some(c => c.ticket === 1099235), leg2.status);
assert("2.0R tick: High-RR runner remains active without cross-contamination", ["active", "managing"].includes(leg1.status), leg1.status);

// ---------------------------------------------------------------------------
// TEST SCENARIO 7: Calendar Session Protections (Friday 18:30 EET & Dec 20–Jan 2 Holiday Block)
// ---------------------------------------------------------------------------
console.log("\n--- TEST SCENARIO 7: TradFi Friday 18:30 EET & Holiday Execution Guards ---");
const baseTrapCand = {
  modelId: "retail_trap_inducement",
  id: "retail_trap_inducement",
  tf: "M15",
  entry: 1.0850,
  sl: 1.0820,
  tp: 1.0920,
  targetRR: 2.33,
  evidence: {
    formationTime: 1700000000,
    retailZone: { type: "EQL", price: 1.0848 },
    retailConfirmation: { type: "PIN_BOUNCE", time: 1700000000 },
    retailStopsPrice: 1.0875,
    sweepExtreme: 1.0828,
    displacement: { valid: true, atr10: 0.0010 },
  },
};
const friCutoffVetoes = evaluateExecutionVetoes({
  symbol: "EURUSD", dir: 1, entry: 1.0850, sl: 1.0820,
  brain: { macroDir: 1, allowedToLong: true, targetDOL: { price: 1.0920, targetSide: "BSL" } },
  frames: {},
  config: { now: Date.parse("2026-10-09T16:00:00Z"), candidate: baseTrapCand, scenario: { id: "day" } }, // Fri 19:00 EEST
  candidate: baseTrapCand,
  now: new Date("2026-10-09T16:00:00Z"),
});
assert("TradFi blocked after Friday 18:30 EET", friCutoffVetoes.permitted === false && friCutoffVetoes.vetoes.some(v => v.code === "TIMING"), friCutoffVetoes.vetoes);

const holidayVetoes = evaluateExecutionVetoes({
  symbol: "EURUSD", dir: 1, entry: 1.0850, sl: 1.0820,
  brain: { macroDir: 1, allowedToLong: true, targetDOL: { price: 1.0920, targetSide: "BSL" } },
  frames: {},
  config: { now: Date.parse("2026-12-25T15:00:00Z"), candidate: baseTrapCand, scenario: { id: "day" } },
  candidate: baseTrapCand,
  now: new Date("2026-12-25T15:00:00Z"),
});
assert("Holiday thin-liquidity pause active Dec 20–Jan 2", holidayVetoes.permitted === false && holidayVetoes.vetoes.some(v => v.code === "TIMING"), holidayVetoes.vetoes);

// ---------------------------------------------------------------------------
// TEST SCENARIO 8: Copier Receiver Partitioned Risk & Drawdown Isolation Mock
// ---------------------------------------------------------------------------
console.log("\n--- TEST SCENARIO 8: Copier Receiver Partitioned Risk & Drawdown Isolation ---");
const tradeMap8 = new Map();
const closedTradeList8 = [
  { _id: "closed_def_prev", groupId: "grp_prev_stopped", symbol: "EURUSD", isLive: true, status: "closed_sl", realizedPnl: -500, managementLogic: "milestone_50", legId: "default", closedAt: new Date(Date.now() - 1800000) },
  { _id: "closed_prop_prev", groupId: "grp_prev_stopped", symbol: "EURUSD", isLive: true, status: "closed_sl", realizedPnl: -500, managementLogic: "prop_firm_safe", legId: "prop_firm", closedAt: new Date(Date.now() - 1800000) },
];
const mockCapacitySlots8 = [];
const engine8 = createAutonomousEngine({
  autonomousCols: async () => ({
    tradesCol: makeMockCol(tradeMap8, closedTradeList8),
    controlCol: {
      findOne: async () => ({ _id: "capacity", slots: mockCapacitySlots8 }),
      updateOne: async (_q, update) => { if (update.$push?.slots) mockCapacitySlots8.push(update.$push.slots); return { matchedCount: 1, modifiedCount: 1 }; },
    },
    logsCol: { insertOne: async () => ({}) },
  }),
  getConfig: async () => ({
    enabled: true, liveTrading: true, accountFreshnessMs: 60000, trailingPollMs: 5000, timestampSemantics: "BROKER_NAIVE",
    maxConcurrentTrades: 10, maxDailyLossPct: 10, partitionedCopierRisk: true,
  }),
  getFrames: async () => ({
    M5: [{ open: 1.0800, high: 1.0810, low: 1.0790, close: 1.0805, time: Math.floor(Date.now() / 1000) }],
    M15: [{ open: 1.0800, high: 1.0810, low: 1.0790, close: 1.0805, time: Math.floor(Date.now() / 1000) }],
    H1: [{ open: 1.0800, high: 1.0810, low: 1.0790, close: 1.0805, time: Math.floor(Date.now() / 1000) }],
    H4: [{ open: 1.0800, high: 1.0810, low: 1.0790, close: 1.0805, time: Math.floor(Date.now() / 1000) }],
    D1: [{ open: 1.0800, high: 1.0810, low: 1.0790, close: 1.0805, time: Math.floor(Date.now() / 1000) }],
    symbolMeta: { digits: 5, point: 0.00001 },
  }),
  getMainWatchlistSymbols: async () => ["NAS100"],
  isTradingPermittedNow: () => ({ permitted: true }),
  revalidateTradeIdea: async () => ({ permitted: true, vetoes: [] }),
  getDailyBaseline: async () => 50000,
  getMT5State: async () => ({ ok: true, account: { login: 88812345, balance: 49000, equity: 49000, dailyPnl: -1000 }, positions: [], orders: [], history: [], order_history: [], requests: [], at: Date.now() / 1000 }),
  getMT5Symbol: async () => ({ ok: true, symbol: { trade_tick_value_loss: 1, trade_tick_size: 0.00001, digits: 5, point: 0.00001 } }),
  getMT5LossPerLot: async () => ({ ok: true, lossPerLot: 300 }),
  reserveTradeCapacity: async (trade, _cfg, riskUsd) => { mockCapacitySlots8.push({ tradeId: String(trade._id), groupId: trade.groupId, symbol: trade.symbol, riskUsd }); return true; },
  logEvent: async () => {},
});

await engine8.refreshBrokerState();
const newSetupDefault = {
  _id: "trade_new_def_08", groupId: "grp_nas_08", symbol: "NAS100", canonicalSymbol: "NAS100",
  isLive: true, dir: 1, entryPrice: 18000, slPrice: 17950, tpPrice: 18150, initialRiskUsd: 490, riskUsd: 490, status: "staged", legId: "default", managementLogic: "milestone_50",
};
const guardResult1 = await engine8.guard(newSetupDefault, { enabled: true, liveTrading: true, maxConcurrentTrades: 10, maxDailyLossPct: 2.5, riskPerTradePct: 1.0, accountSize: 50000, partitionedCopierRisk: true });
assert("Partitioned guard permits new setup after sibling stopouts", guardResult1.permitted === true, guardResult1.vetoes);
assert("No DAILY_DRAWDOWN veto triggered", !guardResult1.vetoes.some(v => v.code === "DAILY_DRAWDOWN"), guardResult1.vetoes);
tradeMap8.set("trade_new_def_08", { ...newSetupDefault, status: "armed" });
const newSetupProp = {
  _id: "trade_new_prop_08", groupId: "grp_nas_08", symbol: "NAS100", canonicalSymbol: "NAS100",
  isLive: true, dir: 1, entryPrice: 18000, slPrice: 17950, tpPrice: 18100, initialRiskUsd: 490, riskUsd: 490, status: "staged", legId: "prop_firm", managementLogic: "prop_firm_safe",
};
const guardResult2 = await engine8.guard(newSetupProp, { enabled: true, liveTrading: true, maxConcurrentTrades: 10, maxDailyLossPct: 2.5, riskPerTradePct: 1.0, accountSize: 50000, partitionedCopierRisk: true });
assert("Partitioned guard permits sibling Prop leg without incremental risk penalty", guardResult2.permitted === true, guardResult2.vetoes);

console.log("\n===============================================================================");
console.log(`REAL MARKET MOCK TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log("===============================================================================");
if (failed > 0) process.exit(1);
console.log("🎯 ALL REAL-LIFE MARKET MOCK CONDITIONS PASSED WITH 100% SUCCESS!\n");
