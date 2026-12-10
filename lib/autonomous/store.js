// Mongo store and configuration persistence for the Autonomous Brain Trader.

import { ObjectId } from "mongodb";
import { getCols, mongo } from "../mongo.js";
import { DEFAULT_COPIER_PROFILES } from "./magicEncoder.js";
import { calculateEffectiveGroupRisk } from "./risk.js";
import { JOURNAL_START_BROKER_SEC } from "../journal/store.js";
import {
  PORTFOLIO_MODEL_IDS,
  RECOMMENDED_PORTFOLIO_UNIVERSE,
  getDefaultPortfolioModelsMap,
  isPortfolioModelId,
} from "./portfolioModels.js";

const g = globalThis;

export const DEFAULT_AUTONOMOUS_CONFIG = {
  enabled: false,              // Master execution switch
  executionMode: "paper",      // "paper" | "copilot" | "auto"
  liveTrading: false,          // Direct MT5 broker execution switch (true: sends live orders to MT5, false: paper simulation)
  allowedDirections: "both",   // "both" | "long_only" | "short_only" (User Master Direction Filter)
  horizonMode: "day",          // Day Trade Expansion (4H-15M) strictly
  enabledHorizons: {
    day: true,                 // Day Trade Expansion (4H-15M)
    swing: true,               // Swing Trade Context (D1-4H)
    scalp: false,              // Scalp Horizon (15M-1M)
  },
  defaultManagementLogic: "prop_firm_safe", // Standardized: "prop_firm_safe" (1.5R–3.0R Bracket)

  // Pair Selection & Scanning
  minConviction: 55,           // Minimum Brain conviction to qualify a Retail Trap pair
  minRunwayPct: 12,            // Minimum remaining % runway to target DOL
  maxConcurrentTrades: 10,     // Max active positions open simultaneously
  singleTradePerSymbol: true,  // Strictly one active staged/open trade per symbol (Retail Trap default; portfolio profile allows 1 per model)
  singleTradePerModelPerSymbol: true, // Allow multiple distinct portfolio models concurrently on the same symbol
  maxConcurrentPerSymbol: 5,   // Max simultaneous distinct model positions on one portfolio asset
  strategyProfile: "recommended_3asset", // "recommended_3asset" | "retail_trap" | "combined"
  portfolioUniverse: [...RECOMMENDED_PORTFOLIO_UNIVERSE],
  respectPortfolioTargets: true,
  requireSmtConfirm: false,    // Require correlated basket SMT alignment
  avoidExhaustion: true,       // Block extreme range exhaustion unless HTF trap absorbs
  scanIntervalMs: 300_000,     // Auto-scan cadence (default 5 min)
  scanIntervalMinutes: 5,      // Scanning cadence: 1 | 5 | 10 | 15 (or "adaptive")

  // Level Selection & Entry
  minRR: 1.8,                  // Minimum Risk:Reward ratio on runner target
  propFirmMinRR: 1.8,          // Minimum Runner R:R for Retail Trap setups
  retailTrapMinTp1RR: 0.62,    // Minimum TP1 R:R at trapped Retail Stops (S_retail)
  retailTrapMaxTp1RR: 0.68,    // Cap reachable TP1 R:R so 55% partial + BE locks 60-65%+ WR
  confluenceThreshold: 55,     // Level scoring threshold (0..100)
  preferFvgCe: true,
  preferOte: true,
  preferOb: true,
  enableM5Traps: true,         // Evaluate M5 Retail Traps strictly during peak Killzones alongside M15
 
  // Risk Management & Partitioned Multi-Account Execution (Pure R-Measurement)
  riskPerTradePct: 1.0,        // 1.0% risk per trade nominal budget
  accountSize: 50000,          // Base simulated account size in USD
  enforceDollarRiskCaps: false,// Master demo sender: bypass fixed dollar caps & dollar drawdown vetoes (measured in R)
  measureRiskInR: true,        // Measure risk and performance strictly in R multiples (1.0R unit risk)
  maxDailyLossR: null,         // Daily loss circuit breaker in R (null = unconstrained, or e.g. 5.0 for -5R)
  capacityRiskLimit: null,     // Dollar risk capacity limit (disabled when enforceDollarRiskCaps is false)
  maxDailyLossPct: 10.0,       // Legacy Daily loss circuit breaker % (active only when enforceDollarRiskCaps is true)
  partitionedCopierRisk: true, // Partitioned risk evaluation for downstream trade copiers (evaluates per-receiver stream, prevents 2x fake inflation)
  maxSpreadToRisk: 0.25,       // Max acceptable spread-to-stop ratio (loosened from 0.15)
  accountFreshnessMs: 60000,   // Elevated to 60s tolerance for cloud/VPS MT5 bridge latency
  brokerPollMs: 5000,
  pendingExpiryMinutes: 180,   // Day trade limit order max resting life (mins - 3 hours)
  maxPendingRunawayR: 2.0,     // Cancel resting limit if price runs >= 2.0R beyond setup origin without fill
  dayStagedExpiryHours: 24,    // Day trade setups (4H-15M): valid up to 24 hours (full trading day)
  entryValidationMs: 15000,
  trailingPollMs: 30000,
  paperSymbolSpecs: {},       // Explicit account-currency contract specs; never guessed
  timestampSemantics: "UTC_INSTANT", // "UTC_INSTANT" | "BROKER_NAIVE"
  brokerTimeZone: "Europe/Athens",
  brokerUtcOffsetMinutes: null,
  useM1Refinement: false,
  breakevenTriggerR: 0.70,     // Move SL to breakeven immediately on TP1 / +0.70R
  allowFridayOvernightHold: false, // Flatten open TradFi Day-Trade positions before weekend close
  trailStopTriggerR: 2.5,      // Activate trailing stop when trade reaches 2.5R
  trailStepR: 0.5,             // Trailing step

  // Decisive Execution & Last-Step Friction Controls
  decisiveExecution: true,           // Decisive order execution (trusts Scanner edge, prevents over-filtering paralysis)
  queueOutOfSessionApprovals: true,  // Approving setups outside active sessions arms them to queue for session open rather than invalidating

  // Repetitive Trade & Duplicate Alert Safeguards
  cooldownMinutes: 15,         // Post-trade / post-invalidation symbol cooldown (mins - loosened from 45)
  lossCooldownMinutes: 15,     // Post-SL/invalidation directional cooldown to prevent whipsaw (mins - loosened from 30)
  dedupFingerprintWindowMinutes: 60, // Suppress identical setup fingerprint within window (mins - elevated from 20)
  cancelledDedupWindowMinutes: 120,  // Suppress re-staging/placing recently cancelled/expired setups (mins - 2 hours)
  alertThrottleMinutes: 15,    // Min time between repeated Telegram alerts for same symbol/setup (mins)
  exhaustedIdeaScope: "day",   // "day" | "none" - Blocks re-entry if trade idea was filled and hit TP or SL today

  // Sessions / Killzones & Time Slots (EET / Broker Server Time Standard)
  enforceSymbolSessions: true, // Institutional symbol session gating (NAS100 NY only, GER40 London & NY, etc.)
  sessionFilters: {
    asia: true,                // 02:00 - 06:00 EET
    london: true,              // 10:00 - 18:00 EET
    newyork: true,             // 16:25 - 20:30 EET
  },
  sessionTimings: {
    asia: { start: "02:00", end: "06:00" },
    london: { start: "10:00", end: "18:00" },
    newyork: { start: "16:25", end: "20:30" },
  },
  allowedTimeSlots: {
    asian_range: true,         // 02:00 - 06:00 EET (Asia Accumulation)
    pre_london_prep: true,     // 08:00 - 10:00 EET (Pre-London Session Setup)
    london_open: true,         // 10:00 - 13:00 EET (London Open Killzone)
    london_lunch: false,       // 13:00 - 15:00 EET (Midday Lull - disabled by default)
    pre_ny_prep: true,         // 15:00 - 16:25 EET (Pre-NY Session Setup - enabled by default for early NY hours)
    ny_open: true,             // 16:25 - 20:30 EET (New York Session / AM Killzone)
    ny_silver_bullet: true,    // 17:00 - 18:00 EET (New York Silver Bullet Window)
    london_close: true,        // 18:00 - 20:00 EET (London Close Killzone / NY Midday)
    ny_pm: true,               // 21:00 - 23:00 EET (New York PM Killzone)
    dead_zone: false,          // 00:00 - 02:00 EET (Daily Rollover / Spread Spikes - blocked)
  },
  deletedTimeSlots: [],        // Slot IDs deleted/omitted from user configuration (e.g. ["ny_silver_bullet"])
  // Granular user-configurable session & slot timings (HH:MM in EET standard)
  slotCustomTimings: {
    asian_range: { start: "02:00", end: "06:00" },
    pre_london_prep: { start: "08:00", end: "10:00" },
    london_open: { start: "10:00", end: "13:00" },
    london_lunch: { start: "13:00", end: "15:00" },
    pre_ny_prep: { start: "15:00", end: "16:25" },
    ny_open: { start: "16:25", end: "20:30" },
    ny_silver_bullet: { start: "17:00", end: "18:00" },
    london_close: { start: "18:00", end: "20:30" },
    ny_pm: { start: "21:00", end: "23:00" },
  },
  // Dynamic Adaptive Scheduling (Fast vs Standard intervals)
  fastScheduleConfig: {
    enabled: true,                  // Enable adaptive peak vs off-peak scheduling
    fastIntervalMinutes: 5,         // Fast interval (5 min) during peak hours
    standardIntervalMinutes: 15,    // Standard interval (15 min) during off-peak/lull hours
    asianPeakHours: 2,              // First 2 hours of Asian session (e.g. 02:00 - 04:00 EET)
    londonPeakHours: 2,             // First 2 hours of London session (e.g. 10:00 - 12:00 EET)
    newyorkPeakHours: 3,            // First 3 hours of New York session (e.g. 16:25 - 19:25 EET)
  },
  // Granular per-symbol allowed trading time slots (Array of slot IDs per symbol)
  symbolTimeSlots: {
    NAS100: ["pre_ny_prep", "ny_open", "ny_silver_bullet", "london_close", "ny_pm"],
    DJ30: ["pre_ny_prep", "ny_open", "ny_silver_bullet", "london_close", "ny_pm"],
    SP500: ["pre_ny_prep", "ny_open", "ny_silver_bullet", "london_close", "ny_pm"],
    GER40: ["pre_london_prep", "london_open", "london_lunch", "pre_ny_prep", "ny_open", "ny_silver_bullet", "london_close", "ny_pm"],
    EURUSD: ["pre_london_prep", "london_open", "london_lunch", "pre_ny_prep", "ny_open", "ny_silver_bullet", "london_close", "ny_pm"],
    XAUUSD: ["asian_range", "pre_london_prep", "london_open", "london_lunch", "pre_ny_prep", "ny_open", "ny_silver_bullet", "london_close", "ny_pm"],
    BTCUSD: ["asian_range", "pre_london_prep", "london_open", "london_lunch", "pre_ny_prep", "ny_open", "ny_silver_bullet", "london_close", "ny_pm"],
  },

  // Dedicated Retail Trap Entry Model Fleet (45% TP1 @ S_retail + BE Lock, 30% TP2, 25% HTF DOL Runner)
  enabledModels: {
    retail_trap_inducement: true,    // Horizontal S/R & EQH/EQL Bounce Trap
    retail_trap_trendline: true,     // 3+ Touch Trendline Liquidity Trap
    retail_trap_breakout: true,      // Breakout & Session/PDH-PDL Fakeout Trap
    retail_trap_shallow_pda: true,   // Shallow M15 FVG Inducement Trap
  },

  // Recommended 10-Model Multi-Asset Portfolio (XAUUSD v2 + BTCUSD v1 + Bidirectional NAS100)
  portfolioModels: getDefaultPortfolioModelsMap(),

  // Per-Model Specialized Conviction, Confluence & R:R Thresholds
  modelThresholds: {
    retail_trap_inducement: { minConviction: 55, minConfluence: 55, minRR: 1.8, requireSmt: false },
    retail_trap_trendline: { minConviction: 55, minConfluence: 55, minRR: 1.8, requireSmt: false },
    retail_trap_breakout: { minConviction: 55, minConfluence: 55, minRR: 1.8, requireSmt: false },
    retail_trap_shallow_pda: { minConviction: 55, minConfluence: 55, minRR: 1.8, requireSmt: false },
  },

  // Universe & Pair Controls (defaults to user's canonical Main Watchlist symbols)
  universe: [
    "NAS100", "XAUUSD", "EURUSD", "DJ30", "SP500", "GER40", "BTCUSD",
  ],
  blacklist: [],
  whitelist: [],
  telegram: true,

  // Multi-Account Copier Profiles & Diversification
  copierProfiles: DEFAULT_COPIER_PROFILES,
};

export const RESERVED_STATES = ["armed", "placing", "pending", "confirming", "reconciling", "cancelling", "active", "managing", "closing"];
export const OPEN_STATES = ["staged", ...RESERVED_STATES];
export const ACTIVE_STATES = ["active", "managing", "closing"];
export const TERMINAL_STATES = ["closed_tp", "closed_sl", "closed_be", "invalidated", "cancelled", "expired"];

export async function autonomousCols() {
  await getCols();
  if (!g._tsAutonomousCol) {
    const db = mongo.db(process.env.MONGODB_DB || "TradeSpace");
    const tradesCol = db.collection("autonomous_trades");
    const logsCol = db.collection("autonomous_logs");
    const controlCol = db.collection("autonomous_control");
    // Non-blocking background index initialization avoids 17s Atlas network stalls on startup
    Promise.allSettled([
      tradesCol.createIndex({ status: 1, symbol: 1 }),
      tradesCol.createIndex({ status: 1, createdAt: -1 }),
      tradesCol.createIndex({ status: 1, closedAt: -1, createdAt: -1 }),
      tradesCol.createIndex({ ticket: 1 }, { sparse: true }),
      tradesCol.createIndex({ positionId: 1 }, { sparse: true }),
      tradesCol.createIndex({ orderTicket: 1 }, { sparse: true }),
      tradesCol.createIndex({ createdAt: -1 }),
      tradesCol.createIndex({ "operation.requestId": 1 }, { sparse: true }),
      tradesCol.createIndex({ isLive: 1, orderTicket: 1, positionId: 1 }),
      tradesCol.createIndex({ fingerprint: 1, closedAt: -1 }),
      logsCol.createIndex({ createdAt: -1 }),
    ]).catch(() => {});
    g._tsAutonomousCol = { tradesCol, logsCol, controlCol };
  }
  return g._tsAutonomousCol;
}

let cachedConfig = null;
let lastConfigTime = 0;
const CONFIG_CACHE_TTL = 10_000; // 10 seconds

export function invalidateConfigCache() {
  cachedConfig = null;
  lastConfigTime = 0;
}

export async function getConfig(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedConfig && (now - lastConfigTime < CONFIG_CACHE_TTL)) {
    return cachedConfig;
  }
  const { settingsCol } = await getCols();
  const doc = await settingsCol.findOne({ _id: "autonomous_config" });
  const saved = doc?.config || {};
  const cfg = { ...DEFAULT_AUTONOMOUS_CONFIG, ...saved };
  if (!saved.pendingExpiryMinutes || saved.pendingExpiryMinutes < 180) {
    cfg.pendingExpiryMinutes = 180;
  }
  if (!saved.scalpPendingExpiryMinutes || saved.scalpPendingExpiryMinutes < 60) {
    cfg.scalpPendingExpiryMinutes = 60;
  }
  if (!saved.swingPendingExpiryMinutes || saved.swingPendingExpiryMinutes < 720) {
    cfg.swingPendingExpiryMinutes = 720;
  }
  if (!saved.maxPendingRunawayR || saved.maxPendingRunawayR < 2.0) {
    cfg.maxPendingRunawayR = 2.0;
  }
  if (!saved.cancelledDedupWindowMinutes || saved.cancelledDedupWindowMinutes < 120) {
    cfg.cancelledDedupWindowMinutes = 120;
  }
  if (!saved.dedupFingerprintWindowMinutes || saved.dedupFingerprintWindowMinutes < 60) {
    cfg.dedupFingerprintWindowMinutes = 60;
  }
  for (const key of ["sessionFilters", "allowedTimeSlots", "enabledHorizons", "slotCustomTimings", "sessionTimings", "fastScheduleConfig"]) {
    cfg[key] = { ...DEFAULT_AUTONOMOUS_CONFIG[key], ...saved[key] };
  }
  // Cleanly scope enabledModels & modelThresholds to active Retail Trap models (strips retired legacy DB flags)
  const validModels = Object.keys(DEFAULT_AUTONOMOUS_CONFIG.enabledModels);
  cfg.enabledModels = Object.fromEntries(
    validModels.map((id) => [id, saved.enabledModels?.[id] ?? DEFAULT_AUTONOMOUS_CONFIG.enabledModels[id]])
  );
  cfg.modelThresholds = Object.fromEntries(
    validModels.map((id) => [id, { ...DEFAULT_AUTONOMOUS_CONFIG.modelThresholds[id], ...(saved.modelThresholds?.[id] || {}) }])
  );
  cfg.portfolioModels = Object.fromEntries(
    PORTFOLIO_MODEL_IDS.map((id) => [id, saved.portfolioModels?.[id] ?? DEFAULT_AUTONOMOUS_CONFIG.portfolioModels[id] ?? false])
  );
  cfg.strategyProfile = ["recommended_3asset", "retail_trap", "combined"].includes(saved.strategyProfile)
    ? saved.strategyProfile
    : "recommended_3asset";
  cfg.portfolioUniverse = Array.isArray(saved.portfolioUniverse) && saved.portfolioUniverse.length > 0
    ? saved.portfolioUniverse
    : [...RECOMMENDED_PORTFOLIO_UNIVERSE];
  cfg.deletedTimeSlots = Array.isArray(saved.deletedTimeSlots) ? [...saved.deletedTimeSlots] : [];
  if (saved.enableScalpHorizon !== undefined) {
    cfg.enableScalpHorizon = saved.enableScalpHorizon;
    if (cfg.enabledHorizons) cfg.enabledHorizons.scalp = saved.enableScalpHorizon;
  } else if (saved.enabledHorizons?.scalp !== undefined) {
    cfg.enableScalpHorizon = saved.enabledHorizons.scalp;
  }
  if (cfg.slotCustomTimings?.london_lunch?.start === "15:00" && cfg.slotCustomTimings?.london_lunch?.end === "16:25") {
    cfg.slotCustomTimings.london_lunch = { start: "13:00", end: "15:00" };
  }
  cfg.symbolTimeSlots = { ...(DEFAULT_AUTONOMOUS_CONFIG.symbolTimeSlots || {}), ...(saved.symbolTimeSlots || {}) };

  // Category profile keys that should never exist in individual asset symbolTimeSlots
  const CATEGORY_PROFILE_KEYS = new Set([
    "US_INDICES", "EU_INDICES", "METALS_CRYPTO", "EU_FOREX", "ASIA_YEN_FOREX", "CROSS_YEN_FOREX",
    "us_indices", "eu_indices", "metal_crypto", "eu_forex", "asia_yen_forex", "cross_yen_forex",
    "metals_crypto", "cross_yex_forex"
  ]);

  // Clean off_session_lull and category keys from symbolTimeSlots
  for (const s of Object.keys(cfg.symbolTimeSlots)) {
    if (CATEGORY_PROFILE_KEYS.has(s) || /_INDICES$|_FOREX$|_CRYPTO$/i.test(s)) {
      delete cfg.symbolTimeSlots[s];
      continue;
    }
    if (Array.isArray(cfg.symbolTimeSlots[s])) {
      cfg.symbolTimeSlots[s] = cfg.symbolTimeSlots[s].filter(slotId => slotId !== "off_session_lull");
    }
  }

  // Canonicalize US30 to DJ30
  if (cfg.symbolTimeSlots.US30 && !cfg.symbolTimeSlots.DJ30) {
    cfg.symbolTimeSlots.DJ30 = cfg.symbolTimeSlots.US30;
  }
  delete cfg.symbolTimeSlots.US30;

  // Auto-migration for early New York hours:
  // If pre_ny_prep is not explicitly deleted by user, ensure it is enabled in allowedTimeSlots
  if (!cfg.deletedTimeSlots.includes("pre_ny_prep")) {
    if (cfg.allowedTimeSlots.pre_ny_prep === false && saved.allowedTimeSlots?.pre_ny_prep === undefined) {
      cfg.allowedTimeSlots.pre_ny_prep = true;
    }
  }
  // Ensure symbols trading New York have pre_ny_prep in their allowedSlotIds so early NY hours work
  if (cfg.allowedTimeSlots.pre_ny_prep !== false && !cfg.deletedTimeSlots.includes("pre_ny_prep")) {
    for (const [sym, slots] of Object.entries(cfg.symbolTimeSlots)) {
      if (Array.isArray(slots) && slots.includes("ny_open") && !slots.includes("pre_ny_prep")) {
        slots.unshift("pre_ny_prep");
      }
    }
  }

  // Hydrate per-model specialized thresholds with defaults
  cfg.modelThresholds = {
    ...DEFAULT_AUTONOMOUS_CONFIG.modelThresholds,
    ...(cfg.modelThresholds || {}),
  };
  for (const [id, def] of Object.entries(DEFAULT_AUTONOMOUS_CONFIG.modelThresholds)) {
    cfg.modelThresholds[id] = { ...def, ...(cfg.modelThresholds[id] || {}) };
  }

  cachedConfig = cfg;
  lastConfigTime = now;
  return cfg;
}

export function validateAutonomousConfig(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Configuration must be an object");
  const ranges = {
    riskPerTradePct: [0, 10],
    accountSize: [1, 1e10],
    maxDailyLossPct: [0.01, 100],
    maxDailyLossR: [0.1, 100],
    maxConcurrentTrades: [1, 100],
    minConviction: [1, 100],
    minRunwayPct: [0, 100],
    minRR: [0.1, 50],
    propFirmMinRR: [0.1, 50],
    maxSpreadToRisk: [0.01, 1.0],
    cooldownMinutes: [0, 1440],
    lossCooldownMinutes: [0, 1440],
    dedupFingerprintWindowMinutes: [0, 1440],
    cancelledDedupWindowMinutes: [0, 1440],
    alertThrottleMinutes: [0, 1440],
    accountFreshnessMs: [1000, 300000],
    brokerPollMs: [1000, 60000],
    pendingExpiryMinutes: [1, 1440],
    scalpPendingExpiryMinutes: [1, 1440],
    swingPendingExpiryMinutes: [1, 1440],
    maxPendingRunawayR: [0.2, 20.0],
    entryValidationMs: [1000, 60000],
    trailingPollMs: [5000, 300000],
    maxConcurrentPerSymbol: [1, 20],
  };
  for (const [key, [min, max]] of Object.entries(ranges)) if (patch[key] !== undefined && patch[key] !== null && (typeof patch[key] !== "number" || !Number.isFinite(patch[key]) || patch[key] < min || patch[key] > max || ((key === "maxConcurrentTrades" || key === "maxConcurrentPerSymbol") && !Number.isInteger(patch[key])))) throw new Error(`Invalid ${key}`);
  if (patch.capacityRiskLimit !== undefined && patch.capacityRiskLimit !== null && (typeof patch.capacityRiskLimit !== "number" || !Number.isFinite(patch.capacityRiskLimit) || patch.capacityRiskLimit <= 0)) throw new Error("Invalid capacityRiskLimit");
  for (const [key, values] of Object.entries({ executionMode: ["paper", "copilot", "auto"], horizonMode: ["adaptive", "swing", "day", "scalp", "intraday"], defaultManagementLogic: ["milestone_50", "prop_firm_safe"], exhaustedIdeaScope: ["day", "none"], timestampSemantics: ["UTC_INSTANT", "BROKER_NAIVE"], strategyProfile: ["recommended_3asset", "retail_trap", "combined"] })) if (patch[key] !== undefined && !values.includes(patch[key])) throw new Error(`Invalid ${key}`);
  if (patch.brokerUtcOffsetMinutes != null && (!Number.isFinite(patch.brokerUtcOffsetMinutes) || Math.abs(patch.brokerUtcOffsetMinutes) > 840)) throw new Error("Invalid brokerUtcOffsetMinutes");
  if (patch.brokerTimeZone !== undefined) { if (typeof patch.brokerTimeZone !== "string") throw new Error("Invalid brokerTimeZone"); new Intl.DateTimeFormat("en-US", { timeZone: patch.brokerTimeZone }); }
  if (patch.symbolTimeSlots !== undefined && patch.symbolTimeSlots !== null) {
    if (typeof patch.symbolTimeSlots !== "object" || Array.isArray(patch.symbolTimeSlots)) throw new Error("Invalid symbolTimeSlots: must be an object");
    for (const [sym, slots] of Object.entries(patch.symbolTimeSlots)) {
      if (!Array.isArray(slots) || slots.some((s) => typeof s !== "string")) throw new Error(`Invalid symbolTimeSlots for ${sym}: slots must be an array of strings`);
    }
  }
  if (patch.slotCustomTimings !== undefined && patch.slotCustomTimings !== null) {
    if (typeof patch.slotCustomTimings !== "object" || Array.isArray(patch.slotCustomTimings)) throw new Error("Invalid slotCustomTimings: must be an object");
    for (const [id, t] of Object.entries(patch.slotCustomTimings)) {
      if (!t || typeof t !== "object" || typeof t.start !== "string" || typeof t.end !== "string") {
        throw new Error(`Invalid slotCustomTimings for ${id}: must contain start and end strings`);
      }
    }
  }
  if (patch.sessionTimings !== undefined && patch.sessionTimings !== null) {
    if (typeof patch.sessionTimings !== "object" || Array.isArray(patch.sessionTimings)) throw new Error("Invalid sessionTimings: must be an object");
    for (const [id, t] of Object.entries(patch.sessionTimings)) {
      if (!t || typeof t !== "object" || typeof t.start !== "string" || typeof t.end !== "string") {
        throw new Error(`Invalid sessionTimings for ${id}: must contain start and end strings`);
      }
    }
  }
  if (patch.modelThresholds !== undefined && patch.modelThresholds !== null) {
    if (typeof patch.modelThresholds !== "object" || Array.isArray(patch.modelThresholds)) {
      throw new Error("Invalid modelThresholds: must be an object");
    }
  }
  if (patch.scanIntervalMinutes !== undefined && patch.scanIntervalMinutes !== null) {
    if (patch.scanIntervalMinutes !== "adaptive" && (typeof patch.scanIntervalMinutes !== "number" || !Number.isFinite(patch.scanIntervalMinutes) || patch.scanIntervalMinutes < 1 || patch.scanIntervalMinutes > 1440)) {
      throw new Error("Invalid scanIntervalMinutes: must be a number between 1 and 1440, or 'adaptive'");
    }
  }
  if (patch.allowedDirections !== undefined && patch.allowedDirections !== null) {
    if (!["both", "long_only", "short_only"].includes(patch.allowedDirections)) {
      throw new Error("Invalid allowedDirections: must be 'both', 'long_only', or 'short_only'");
    }
  }
  for (const [key, value] of Object.entries(patch)) {
    if (["copierProfiles", "symbolTimeSlots", "slotCustomTimings", "sessionTimings", "modelThresholds", "fastScheduleConfig"].includes(key)) continue;
    if (typeof DEFAULT_AUTONOMOUS_CONFIG[key] === "boolean" && typeof value !== "boolean") throw new Error(`Invalid ${key}`);
    if (Array.isArray(DEFAULT_AUTONOMOUS_CONFIG[key]) && (!Array.isArray(value) || value.some((s) => typeof s !== "string"))) throw new Error(`Invalid ${key}`);
    if (["sessionFilters", "allowedTimeSlots", "enabledModels", "enabledHorizons", "portfolioModels"].includes(key)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${key}`);
      const allowedKeys = key === "enabledHorizons"
        ? ["day", "swing", "scalp"]
        : Object.keys(DEFAULT_AUTONOMOUS_CONFIG[key] || {});
      if (Object.entries(value).some(([k, v]) => !allowedKeys.includes(k) || typeof v !== "boolean")) {
        throw new Error(`Invalid ${key}`);
      }
    }
    if (key === "paperSymbolSpecs" && (!value || typeof value !== "object" || Array.isArray(value))) throw new Error("Invalid paperSymbolSpecs");
  }
  return patch;
}

export async function setConfig(patch) {
  if (patch && typeof patch === "object") {
    if (patch.enableScalpHorizon !== undefined && patch.enabledHorizons?.scalp === undefined) {
      patch.enabledHorizons = { ...(patch.enabledHorizons || {}), scalp: patch.enableScalpHorizon };
    } else if (patch.enabledHorizons?.scalp !== undefined && patch.enableScalpHorizon === undefined) {
      patch.enableScalpHorizon = patch.enabledHorizons.scalp;
    }
    if (patch.enabledHorizons && typeof patch.enabledHorizons === "object" && !Array.isArray(patch.enabledHorizons)) {
      patch.enabledHorizons = {
        day: patch.enabledHorizons.day !== false,
        swing: Boolean(patch.enabledHorizons.swing),
        scalp: Boolean(patch.enabledHorizons.scalp),
      };
    }
    if (patch.symbolTimeSlots && typeof patch.symbolTimeSlots === "object") {
      const CATEGORY_PROFILE_KEYS = new Set([
        "US_INDICES", "EU_INDICES", "METALS_CRYPTO", "EU_FOREX", "ASIA_YEN_FOREX", "CROSS_YEN_FOREX",
        "us_indices", "eu_indices", "metal_crypto", "eu_forex", "asia_yen_forex", "cross_yen_forex",
        "metals_crypto", "cross_yex_forex"
      ]);
      const sanitizedSlots = {};
      for (const [k, v] of Object.entries(patch.symbolTimeSlots)) {
        if (!CATEGORY_PROFILE_KEYS.has(k) && !/_INDICES$|_FOREX$|_CRYPTO$/i.test(k)) {
          sanitizedSlots[k] = v;
        }
      }
      patch.symbolTimeSlots = sanitizedSlots;
    }
    if (patch.scanIntervalMinutes !== undefined && patch.scanIntervalMinutes !== null) {
      if (patch.scanIntervalMinutes === "adaptive") {
        patch.scanIntervalMinutes = "adaptive";
        if (patch.fastScheduleConfig) patch.fastScheduleConfig.enabled = true;
      } else {
        const parsed = typeof patch.scanIntervalMinutes === "string" ? parseInt(patch.scanIntervalMinutes, 10) : Number(patch.scanIntervalMinutes);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 120) {
          patch.scanIntervalMinutes = parsed;
          patch.scanIntervalMs = parsed * 60_000;
          if (patch.fastScheduleConfig) {
            patch.fastScheduleConfig = {
              ...patch.fastScheduleConfig,
              enabled: false,
              fastIntervalMinutes: parsed,
              standardIntervalMinutes: parsed,
            };
          }
        }
      }
    }
  }
  validateAutonomousConfig(patch);
  const { settingsCol } = await getCols();
  const clean = {};
  for (const k of Object.keys(DEFAULT_AUTONOMOUS_CONFIG)) {
    if (patch[k] !== undefined) clean[`config.${k}`] = patch[k];
  }
  clean["config.updatedAt"] = new Date();
  await settingsCol.updateOne(
    { _id: "autonomous_config" },
    { $set: clean },
    { upsert: true }
  );
  invalidateConfigCache();
  return getConfig(true);
}

// One atomic account-scoped capacity ledger protects simultaneous arming calls.
export async function reserveTradeCapacity(trade, cfg, riskUsd) {
  const { controlCol } = await autonomousCols();
  const key = "capacity";
  await controlCol.updateOne({ _id: key }, { $setOnInsert: { slots: [] } }, { upsert: true });
  const tradeId = String(trade._id);
  const tradeSymbol = trade.canonicalSymbol || trade.symbol;
  const groupId = trade.groupId || null;
  const { tradesCol } = await autonomousCols();
  let current = await controlCol.findOne({ _id: key });
  const existingSlots = [...(current?.slots || [])];
  // Terminal, cancelling, or orphaned records (deleted docs) must not hold capacity slots forever.
  const trackedIds = existingSlots.map((s) => s.tradeId).filter(Boolean);
  if (trackedIds.length > 0) {
    const queryIds = trackedIds.flatMap((id) => (ObjectId.isValid(id) ? [new ObjectId(id), String(id)] : [String(id)]));
    const existingDocs = await tradesCol.find(
      { _id: { $in: queryIds } },
      { projection: { _id: 1, status: 1 } }
    ).toArray();
    const docStatusMap = new Map(existingDocs.map((d) => [String(d._id), d.status]));
    const staleIds = trackedIds.filter((id) => {
      const st = docStatusMap.get(String(id));
      return !st || TERMINAL_STATES.includes(st) || st === "cancelling";
    });
    if (staleIds.length) {
      await controlCol.updateOne({ _id: key }, { $pull: { slots: { tradeId: { $in: staleIds } } } });
      current = await controlCol.findOne({ _id: key });
      existingSlots.splice(0, existingSlots.length, ...(current?.slots || []));
    }
  }

  if (existingSlots.some((s) => s.tradeId === tradeId)) {
    const otherSlots = existingSlots.filter((s) => s.tradeId !== tradeId);
    let totalWithUpdatedRisk;
    if (cfg?.partitionedCopierRisk !== false) {
      totalWithUpdatedRisk = calculateEffectiveGroupRisk(otherSlots, { groupId, riskUsd }).totalWithNew;
    } else {
      totalWithUpdatedRisk = otherSlots.reduce((sum, s) => sum + (Number(s.riskUsd) || 0), 0) + riskUsd;
    }
    if (cfg?.enforceDollarRiskCaps === true && Number.isFinite(cfg?.capacityRiskLimit) && totalWithUpdatedRisk > cfg.capacityRiskLimit + 1e-6) return false;
    const result = await controlCol.updateOne({ _id: key, "slots.tradeId": tradeId }, { $set: { "slots.$.riskUsd": riskUsd } });
    return result.matchedCount === 1;
  }

  const isSibling = Boolean(groupId && existingSlots.some((s) => s.groupId === groupId));
  const tradeModelId = trade.modelId || trade.entryModel?.id || null;
  const allowMultiModelPerSymbol = Boolean(
    cfg?.singleTradePerSymbol === false ||
    (cfg?.singleTradePerModelPerSymbol !== false && Boolean(
      trade?.levelDetails?.respectCustomTargets ||
      trade?.stagedLevel?.respectCustomTargets ||
      isPortfolioModelId(tradeModelId)
    ))
  );
  if (allowMultiModelPerSymbol) {
    const isNamedPortfolio = isPortfolioModelId(tradeModelId);
    const sameModelConflict = existingSlots.some((s) =>
      s.symbol === tradeSymbol &&
      (!groupId || s.groupId !== groupId) &&
      (s.modelId ? s.modelId === tradeModelId : (!tradeModelId || !isNamedPortfolio))
    );
    if (sameModelConflict) return false;
    const sameSymbolOtherGroups = new Set(
      existingSlots.filter((s) => s.symbol === tradeSymbol && (!groupId || s.groupId !== groupId)).map((s) => s.groupId || s.tradeId)
    );
    if (!isSibling && sameSymbolOtherGroups.size >= (cfg?.maxConcurrentPerSymbol ?? 5)) return false;
  } else {
    const hasAlienConflict = existingSlots.some((s) => s.symbol === tradeSymbol && (!groupId || s.groupId !== groupId));
    if (hasAlienConflict) return false;
  }

  const distinctGroups = new Set();
  let distinctSetupCount = 0;
  for (const s of existingSlots) {
    if (s.groupId) {
      if (!distinctGroups.has(s.groupId)) {
        distinctGroups.add(s.groupId);
        distinctSetupCount++;
      }
    } else {
      distinctSetupCount++;
    }
  }
  const maxConcurrent = cfg?.maxConcurrentTrades ?? 10;
  if (!isSibling && distinctSetupCount >= maxConcurrent) return false;

  let totalWithNewRisk;
  if (cfg?.partitionedCopierRisk !== false) {
    totalWithNewRisk = calculateEffectiveGroupRisk(existingSlots, { groupId, riskUsd }).totalWithNew;
  } else {
    totalWithNewRisk = existingSlots.reduce((sum, s) => sum + (Number(s.riskUsd) || 0), 0) + riskUsd;
  }
  if (cfg?.enforceDollarRiskCaps === true && Number.isFinite(cfg?.capacityRiskLimit) && totalWithNewRisk > cfg.capacityRiskLimit + 1e-6) return false;

  const newSlot = { tradeId, groupId, symbol: tradeSymbol, modelId: tradeModelId, riskUsd, at: new Date() };
  const pushRes = await controlCol.updateOne({ _id: key, "slots.tradeId": { $ne: tradeId } }, { $push: { slots: newSlot } });
  return pushRes.modifiedCount === 1;
}
export async function releaseTradeCapacity(tradeId) {
  const { controlCol } = await autonomousCols();
  await controlCol.updateOne({ _id: "capacity" }, { $pull: { slots: { tradeId: String(tradeId) } } });
}
export async function getDailyBaseline(dayKey, equity) {
  const { controlCol } = await autonomousCols();
  const _id = `day:${dayKey}`;
  await controlCol.updateOne({ _id }, { $setOnInsert: { equity, createdAt: new Date() } }, { upsert: true });
  return (await controlCol.findOne({ _id }))?.equity;
}

let logInsertCounter = 0;
export async function logEvent(type, message, details = {}) {
  try {
    const { logsCol } = await autonomousCols();
    const doc = {
      type,
      message,
      details,
      createdAt: new Date(),
    };
    await logsCol.insertOne(doc);
    // Keep logs bounded to last 2,000 entries — run asynchronously and only every 50 inserts
    if (++logInsertCounter % 50 === 0) {
      logsCol.countDocuments().then(async (count) => {
        if (count > 2500) {
          const oldest = await logsCol.find().sort({ createdAt: 1 }).limit(500).toArray();
          if (oldest.length) {
            await logsCol.deleteMany({ _id: { $in: oldest.map((d) => d._id) } });
          }
        }
      }).catch(() => {});
    }
  } catch (err) {
    console.error("[autonomous log error]", err);
  }
}

let cachedMetrics = null;
let lastMetricsTime = 0;
const METRICS_CACHE_TTL = 15_000; // 15 seconds

export function invalidateMetricsCache() {
  cachedMetrics = null;
  lastMetricsTime = 0;
}

export async function getMetrics(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedMetrics && (now - lastMetricsTime < METRICS_CACHE_TTL)) {
    return cachedMetrics;
  }
  const { tradesCol } = await autonomousCols();
  const foreignExclusion = {
    brokerComment: { $not: { $regex: /^MQ:/i } },
    comment: { $not: { $regex: /^MQ:/i } },
    magicNumber: { $not: { $gte: 800000, $lte: 899999 } },
  };
  const allClosed = await tradesCol.find(
    {
      status: { $in: ["closed_tp", "closed_sl", "closed_be"] },
      ...foreignExclusion,
      $or: [
        { brokerEntryTime: { $gte: JOURNAL_START_BROKER_SEC } },
        { filledAt: { $gte: new Date(JOURNAL_START_BROKER_SEC * 1000) } },
        { createdAt: { $gte: new Date(JOURNAL_START_BROKER_SEC * 1000) } },
      ],
    },
    { projection: { realizedR: 1, status: 1, targetRR: 1, isBreakeven: 1 } }
  ).toArray();
  const activeCount = await tradesCol.countDocuments({ status: { $in: ACTIVE_STATES }, ...foreignExclusion });
  const stagedCount = await tradesCol.countDocuments({ status: { $in: OPEN_STATES.filter((s) => !ACTIVE_STATES.includes(s)) }, ...foreignExclusion });

  let wins = 0;
  let losses = 0;
  let breakevens = 0;
  let totalR = 0;
  let grossWinR = 0;
  let grossLossR = 0;

  for (const t of allClosed) {
    const r = t.realizedR ?? (t.status === "closed_tp" ? (t.targetRR || 2) : (t.status === "closed_be" ? 0 : -1));
    totalR += r;

    // Check breakeven first: explicit closed_be status or near-zero R (|r| <= 0.05) or BE flag with r near zero
    if (t.status === "closed_be" || (Math.abs(r) <= 0.05) || (t.isBreakeven && r >= -0.1 && r <= 0.25)) {
      breakevens++;
      if (r > 0) grossWinR += r;
      else if (r < 0) grossLossR += Math.abs(r);
    } else if (r > 0.05) {
      wins++;
      grossWinR += r;
    } else {
      losses++;
      grossLossR += Math.abs(r);
    }
  }

  const decidedClosed = wins + losses;
  const totalClosed = wins + losses + breakevens;
  // Win rate calculated on decided trades (wins + losses) so BE does not distort into a losing rate
  const winRate = decidedClosed > 0 ? Math.round((wins / decidedClosed) * 100) : (totalClosed > 0 && wins > 0 ? Math.round((wins / totalClosed) * 100) : 0);
  const beRate = totalClosed > 0 ? Math.round((breakevens / totalClosed) * 100) : 0;
  const profitFactor = grossLossR > 0 ? Math.round((grossWinR / grossLossR) * 100) / 100 : (grossWinR > 0 ? 99 : 0);

  cachedMetrics = {
    totalClosed,
    decidedClosed,
    wins,
    losses,
    breakevens,
    winRate,
    beRate,
    totalR: Math.round(totalR * 100) / 100,
    profitFactor,
    activeCount,
    stagedCount,
  };
  lastMetricsTime = now;
  return cachedMetrics;
}
