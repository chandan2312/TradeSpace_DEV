// lib/execution/bridgeStore.js
// Durable MongoDB Store, Account Registry & Command Dispatcher for Multi-Account Local Bridges (MT5 EA & NT8 AddOn).

import { randomUUID } from "node:crypto";
import { getCols, mongo } from "../mongo.js";
import { getAssetClass, getHorizonCode } from "../autonomous/magicEncoder.js";
import { canonOf } from "../autonomous/symbols.js";
import { loadHourlyOffsetSummaries, recordAccountHourlyOffsets } from "./offsetLedger.js";
import { detectPropAccountProfile } from "./riskModels.js";
import { getTradingDayKey } from "../time.js";
import { broadcast } from "../realtime.js";
import {
  hasActiveBridgeSocket,
  pushCommandToBridgeSocket,
  registerBridgeSocket,
  unregisterBridgeSocket,
  markPendingQueued,
  decrementPendingRam,
  setPendingRamCount,
  isAccountPendingKnownZero,
} from "./bridgeSocketHub.js";

const g = globalThis;

export const DEFAULT_FUTURES_MICRO_MAP = {
  NAS100: "MNQ",
  SP500: "MES",
  DJ30: "MYM",
  XAUUSD: "MGC",
  USOIL: "MCL",
  EURUSD: "M6E",
  GBPUSD: "M6B",
  USDJPY: "M6J",
  BTCUSD: "MBT",
};

export const DEFAULT_FUTURES_MINI_MAP = {
  NAS100: "NQ",
  SP500: "ES",
  DJ30: "YM",
  XAUUSD: "GC",
  USOIL: "CL",
  EURUSD: "6E",
  GBPUSD: "6B",
  USDJPY: "6J",
  BTCUSD: "BTC",
};

export function getBridgeToken(env = process.env) {
  return String(
    env.EXECUTION_BRIDGE_TOKEN ||
    env.MT5_BRIDGE_TOKEN ||
    env.NEXUS_MT5_REMOTE_TOKEN ||
    "chandan-yashwant-chaudhari-2312"
  ).trim();
}

export function verifyBridgeToken(reqToken) {
  const expected = getBridgeToken();
  if (!expected) return true;
  return String(reqToken || "").trim() === expected;
}

export function extractBridgeToken(request, body = {}) {
  const auth = request.headers.get("authorization") || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const hdr = request.headers.get("x-tradespace-token");
  if (hdr) return hdr.trim();
  if (body?.token) return String(body.token).trim();
  try {
    const { searchParams } = new URL(request.url);
    return searchParams.get("token") || "";
  } catch {
    return "";
  }
}

export async function executionCols() {
  await getCols();
  const db = mongo.db(process.env.MONGODB_DB || "Tradespace");
  const accountsCol = db.collection("execution_accounts");
  const commandsCol = db.collection("execution_commands");
  const configCol = db.collection("settings");

  if (!g._tsExecIndexesReady) {
    g._tsExecIndexesReady = (async () => {
      await accountsCol.createIndex({ accountKey: 1 }, { unique: true }).catch(() => {});
      await commandsCol.createIndex({ requestId: 1 }, { unique: true }).catch(() => {});
      await commandsCol.createIndex({ targetAccountKey: 1, status: 1, createdAt: 1 }).catch(() => {});
      await commandsCol.createIndex({ tradeId: 1, targetAccountKey: 1 }).catch(() => {});
    })();
  }
  await g._tsExecIndexesReady;
  return { accountsCol, commandsCol, configCol };
}

export async function getExecutionSettings() {
  const { configCol } = await executionCols();
  const doc = await configCol.findOne({ _id: "execution_bridge_settings" });
  return {
    fanOutAutonomousLive: doc?.config?.fanOutAutonomousLive ?? true,
    fanOutPaperToTestAccounts: doc?.config?.fanOutPaperToTestAccounts ?? false,
    defaultExpirySeconds: doc?.config?.defaultExpirySeconds ?? 300,
    updatedAt: doc?.config?.updatedAt || null,
  };
}

export async function updateExecutionSettings(patch = {}) {
  const { configCol } = await executionCols();
  const clean = {
    ...(typeof patch.fanOutAutonomousLive === "boolean" ? { "config.fanOutAutonomousLive": patch.fanOutAutonomousLive } : {}),
    ...(typeof patch.fanOutPaperToTestAccounts === "boolean" ? { "config.fanOutPaperToTestAccounts": patch.fanOutPaperToTestAccounts } : {}),
    ...(Number.isFinite(Number(patch.defaultExpirySeconds)) ? { "config.defaultExpirySeconds": Math.max(30, Number(patch.defaultExpirySeconds)) } : {}),
    "config.updatedAt": new Date(),
  };
  await configCol.updateOne(
    { _id: "execution_bridge_settings" },
    { $set: clean },
    { upsert: true }
  );
  return getExecutionSettings();
}

export function normalizeAccountKey(platform, accountId) {
  const plat = String(platform || "MT5").toUpperCase().trim();
  const id = String(accountId || "DEFAULT").trim();
  return `${plat}:${id}`;
}

export function resolveAccountSymbol(account, canonicalSymbol) {
  const canon = canonOf(canonicalSymbol).toUpperCase();
  const map = account?.symbolMap || {};
  if (map[canon]) return String(map[canon]).trim();
  if (map[canonicalSymbol]) return String(map[canonicalSymbol]).trim();

  if (String(account?.platform || "").toUpperCase() === "NT8") {
    const pref = String(account?.contractPreference || "MICRO").toUpperCase();
    const table = pref === "MINI" ? DEFAULT_FUTURES_MINI_MAP : DEFAULT_FUTURES_MICRO_MAP;
    return table[canon] || canon;
  }
  return canon;
}

/**
 * Upsert heartbeat telemetry from local MT5 EA or NT8 AddOn.
 * Telemetry updates NEVER overwrite user routing/risk configuration.
 */
export async function upsertAccountHeartbeat({
  platform = "MT5",
  accountId,
  accountName,
  brokerOrConnection,
  machineId,
  currency = "USD",
  balance = 0,
  equity = 0,
  marginFree = 0,
  floatingPnl = 0,
  positions = [],
  orders = [],
  symbolSpecs = null,
  vpsQuoteOverride = null,
  pingMs = 0,
  bridgeVersion = "1.0",
}) {
  if (!accountId) throw new Error("accountId is required for heartbeat");
  const plat = String(platform).toUpperCase() === "NT8" ? "NT8" : "MT5";
  const accountKey = normalizeAccountKey(plat, accountId);
  const now = new Date();
  const { accountsCol } = await executionCols();

  let cleanSymbolSpecs = null;
  if (symbolSpecs && typeof symbolSpecs === "object" && !Array.isArray(symbolSpecs)) {
    cleanSymbolSpecs = {};
    for (const [rawKey, spec] of Object.entries(symbolSpecs)) {
      const k = String(rawKey || "").trim().toUpperCase().replace(/[.$]/g, "_");
      if (!k || !spec || typeof spec !== "object") continue;
      const dpp = Number(spec.dollarPerPointPerLot ?? spec.dollarPerPoint ?? spec.pointValue);
      const tickSize = Number(spec.tickSize);
      const minLot = Number(spec.minLot);
      const lotStep = Number(spec.lotStep);
      const maxLot = Number(spec.maxLot);
      const bid = Number(spec.bid);
      const ask = Number(spec.ask);
      const mid = Number(spec.mid) > 0 ? Number(spec.mid) : (bid > 0 && ask > 0 ? (bid + ask) * 0.5 : bid || ask || 0);
      cleanSymbolSpecs[k] = {
        brokerSymbol: spec.brokerSymbol ? String(spec.brokerSymbol) : "",
        ...(Number.isFinite(dpp) && dpp > 0 ? { dollarPerPointPerLot: dpp } : {}),
        ...(Number.isFinite(tickSize) && tickSize > 0 ? { tickSize } : {}),
        ...(Number.isFinite(minLot) && minLot > 0 ? { minLot } : {}),
        ...(Number.isFinite(lotStep) && lotStep > 0 ? { lotStep } : {}),
        ...(Number.isFinite(maxLot) && maxLot > 0 ? { maxLot } : {}),
        ...(Number.isFinite(bid) && bid > 0 ? { bid } : {}),
        ...(Number.isFinite(ask) && ask > 0 ? { ask } : {}),
        ...(Number.isFinite(mid) && mid > 0 ? { mid } : {}),
      };
    }
  }

  const liveFields = {
    accountKey,
    platform: plat,
    accountId: String(accountId),
    accountName: accountName ? String(accountName) : String(accountId),
    brokerOrConnection: brokerOrConnection ? String(brokerOrConnection) : (plat === "NT8" ? "NinjaTrader 8" : "MetaTrader 5"),
    machineId: machineId ? String(machineId) : "local-pc",
    currency: String(currency || "USD"),
    balance: Number(balance || 0),
    equity: Number(equity || balance || 0),
    marginFree: Number(marginFree || 0),
    floatingPnl: Number(floatingPnl || 0),
    openPositionsCount: Array.isArray(positions) ? positions.length : 0,
    pendingOrdersCount: Array.isArray(orders) ? orders.length : 0,
    positions: Array.isArray(positions) ? positions.slice(0, 50) : [],
    orders: Array.isArray(orders) ? orders.slice(0, 50) : [],
    ...(cleanSymbolSpecs ? { symbolSpecs: cleanSymbolSpecs } : {}),
    pingMs: Number(pingMs || 0),
    bridgeVersion: String(bridgeVersion || "1.0"),
    lastHeartbeatAt: now,
    updatedAt: now,
  };

  const detected = detectPropAccountProfile({
    platform: plat,
    accountId: String(accountId),
    accountName: accountName ? String(accountName) : String(accountId),
    brokerOrConnection: brokerOrConnection ? String(brokerOrConnection) : "",
    balance: Number(balance || 50000),
    equity: Number(equity || balance || 50000),
  });
  const currentDayKey = getTradingDayKey(now);

  const defaultsOnInsert = {
    enabled: false, // Safety default: must be explicitly turned ON in UI
    selected: false, // Default arm checkbox state for manual Multi-Account Risk Ticket
    roleLabel: detected.roleLabel,
    firm: detected.firm,
    accountType: detected.accountType,
    templateId: detected.templateId,
    setupStatus: "auto_detected",
    detectedReason: detected.detectedReason,
    riskModelOverride: "inherit",
    customRiskValue: null,
    riskMultiplier: 1.0,
    maxRiskUsdCap: null,
    customQtyOverride: null,
    priceSyncMode: "auto",
    groupTag: "",
    basisOffset: 0,
    startBalance: detected.startBalance,
    highWaterEquity: Math.max(detected.startBalance, Number(equity || balance || detected.startBalance)),
    highWaterEodBalance: Math.max(detected.startBalance, Number(balance || detected.startBalance)),
    dayStartBalance: Number(balance || detected.startBalance),
    lastTradingDayKey: currentDayKey,
    sizingMode: "FIXED_USD",
    riskPct: 0.5,
    fixedRiskUsd: 250,
    fixedSize: plat === "NT8" ? 1 : 0.1,
    contractPreference: detected.contractPreference || "MICRO",
    maxPositions: 3,
    maxDailyLossPct: 4.0,
    allowedAssets: ["all"],
    allowedSymbols: ["all"],
    allowedHorizons: ["all"],
    symbolMap: {},
    createdAt: now,
  };

  const existing = await accountsCol.findOne(
    { accountKey },
    { projection: { highWaterEquity: 1, highWaterEodBalance: 1, lastTradingDayKey: 1 } }
  );
  const curEq = Number(equity || balance || 0);
  const curBal = Number(balance || curEq || 0);
  if (existing) {
    if (curEq > Number(existing.highWaterEquity || 0)) {
      liveFields.highWaterEquity = curEq;
    }
    if (existing.lastTradingDayKey && existing.lastTradingDayKey !== currentDayKey) {
      liveFields.lastTradingDayKey = currentDayKey;
      liveFields.dayStartBalance = curBal;
      if (curBal > Number(existing.highWaterEodBalance || 0)) {
        liveFields.highWaterEodBalance = curBal;
      }
    } else if (!existing.lastTradingDayKey) {
      liveFields.lastTradingDayKey = currentDayKey;
    }
  }

  await accountsCol.updateOne(
    { accountKey },
    { $set: liveFields, $setOnInsert: defaultsOnInsert },
    { upsert: true }
  );

  if (cleanSymbolSpecs) {
    const db = mongo.db(process.env.MONGODB_DB || "Tradespace");
    await recordAccountHourlyOffsets({
      db,
      accountKey,
      cleanSymbolSpecs,
      nowMs: now.getTime(),
      vpsQuoteOverride,
    }).catch(() => {});
  }

  return accountsCol.findOne({ accountKey });
}

export async function listExecutionAccounts({ onlyOnline = false, staleMs = 30_000 } = {}) {
  const { accountsCol } = await executionCols();
  const db = mongo.db(process.env.MONGODB_DB || "Tradespace");
  const [docs, offsetMap] = await Promise.all([
    accountsCol.find({}).sort({ platform: 1, accountId: 1 }).toArray(),
    loadHourlyOffsetSummaries(db, { lookbackHours: 168 }).catch(() => new Map()),
  ]);
  const nowMs = Date.now();
  const enriched = docs.map((d) => {
    const hbMs = d.lastHeartbeatAt ? new Date(d.lastHeartbeatAt).getTime() : 0;
    const ageMs = hbMs > 0 ? Math.max(0, nowMs - hbMs) : Infinity;
    const hasLiveSocket = hasActiveBridgeSocket(d.accountKey);
    const isOnline = hasLiveSocket || ageMs <= staleMs;
    return {
      ...d,
      _id: String(d._id),
      isOnline,
      hasLiveSocket,
      transport: hasLiveSocket ? "WS_PUSH" : isOnline ? "FAST_POLL" : "OFFLINE",
      heartbeatAgeSec: Number.isFinite(ageMs) ? Math.round(ageMs / 1000) : null,
      hourlyOffsets: offsetMap.get(d.accountKey) || {},
    };
  });
  return onlyOnline ? enriched.filter((a) => a.isOnline) : enriched;
}

export async function updateAccountConfig(accountKey, patch = {}) {
  const { accountsCol } = await executionCols();
  const allowed = {};
  if (typeof patch.enabled === "boolean") allowed.enabled = patch.enabled;
  if (typeof patch.selected === "boolean") allowed.selected = patch.selected;
  if (typeof patch.roleLabel === "string") allowed.roleLabel = patch.roleLabel.slice(0, 40);
  if (typeof patch.firm === "string") allowed.firm = patch.firm.slice(0, 32);
  if (["auto_detected", "verified"].includes(patch.setupStatus)) allowed.setupStatus = patch.setupStatus;
  if (["eval", "funded", "personal"].includes(patch.accountType)) allowed.accountType = patch.accountType;
  if (typeof patch.templateId === "string") allowed.templateId = patch.templateId.slice(0, 40);
  if ([
    "inherit",
    "room_fraction",
    "trailing_guard",
    "static_dd_pct",
    "target_aware",
    "ladder",
    "flat_dollar",
    "flat_percent",
    "fixed_size",
  ].includes(patch.riskModelOverride)) {
    allowed.riskModelOverride = patch.riskModelOverride;
  }
  if (patch.customRiskValue === null || patch.customRiskValue === "") {
    allowed.customRiskValue = null;
  } else if (patch.customRiskValue !== undefined && Number.isFinite(Number(patch.customRiskValue))) {
    const v = Number(patch.customRiskValue);
    allowed.customRiskValue = v > 0 ? Math.min(100000, v) : null;
  }
  if (patch.riskMultiplier !== undefined && Number.isFinite(Number(patch.riskMultiplier))) {
    allowed.riskMultiplier = Math.max(0.1, Math.min(5.0, Number(patch.riskMultiplier)));
  }
  if (patch.maxRiskUsdCap === null || patch.maxRiskUsdCap === "") {
    allowed.maxRiskUsdCap = null;
  } else if (patch.maxRiskUsdCap !== undefined && Number.isFinite(Number(patch.maxRiskUsdCap))) {
    const c = Number(patch.maxRiskUsdCap);
    allowed.maxRiskUsdCap = c > 0 ? Math.min(50000, c) : null;
  }
  if (["auto", "manual"].includes(patch.priceSyncMode)) {
    allowed.priceSyncMode = patch.priceSyncMode;
  }
  if (typeof patch.groupTag === "string") {
    allowed.groupTag = patch.groupTag.trim().slice(0, 24);
  }
  if (patch.customQtyOverride === null) allowed.customQtyOverride = null;
  else if (patch.customQtyOverride && typeof patch.customQtyOverride === "object") {
    const sym = canonOf(patch.customQtyOverride.symbol || "").toUpperCase();
    const qty = Number(patch.customQtyOverride.qty);
    if (sym && Number.isFinite(qty) && qty >= 0) {
      allowed.customQtyOverride = { symbol: sym, qty: Math.min(100, qty) };
    }
  } else if (
    patch.customQtyOverride !== undefined &&
    Number.isFinite(Number(patch.customQtyOverride)) &&
    typeof patch.symbol === "string"
  ) {
    const sym = canonOf(patch.symbol).toUpperCase();
    if (sym) {
      allowed.customQtyOverride = {
        symbol: sym,
        qty: Math.max(0, Math.min(100, Number(patch.customQtyOverride))),
      };
    }
  }
  if (patch.basisOffset !== undefined && Number.isFinite(Number(patch.basisOffset))) allowed.basisOffset = Number(patch.basisOffset);
  if (patch.startBalance !== undefined && Number.isFinite(Number(patch.startBalance))) allowed.startBalance = Number(patch.startBalance);
  if (patch.highWaterEquity !== undefined && Number.isFinite(Number(patch.highWaterEquity))) allowed.highWaterEquity = Number(patch.highWaterEquity);
  if (patch.highWaterEodBalance !== undefined && Number.isFinite(Number(patch.highWaterEodBalance))) allowed.highWaterEodBalance = Number(patch.highWaterEodBalance);
  if (patch.dayStartBalance !== undefined && Number.isFinite(Number(patch.dayStartBalance))) allowed.dayStartBalance = Number(patch.dayStartBalance);
  if (patch.customMaxDdUsd === null || patch.customMaxDdUsd === "") allowed.customMaxDdUsd = null;
  else if (patch.customMaxDdUsd !== undefined && Number.isFinite(Number(patch.customMaxDdUsd))) allowed.customMaxDdUsd = Number(patch.customMaxDdUsd);
  if (patch.customDdType === null || patch.customDdType === "") allowed.customDdType = null;
  else if (["static", "trailing_intraday", "trailing_eod"].includes(patch.customDdType)) allowed.customDdType = patch.customDdType;
  if (patch.customTrailLockTriggerUsd === null || patch.customTrailLockTriggerUsd === "") allowed.customTrailLockTriggerUsd = null;
  else if (patch.customTrailLockTriggerUsd !== undefined && Number.isFinite(Number(patch.customTrailLockTriggerUsd))) {
    allowed.customTrailLockTriggerUsd = Number(patch.customTrailLockTriggerUsd);
  }
  if (patch.customTrailLockOffsetUsd === null || patch.customTrailLockOffsetUsd === "") allowed.customTrailLockOffsetUsd = null;
  else if (patch.customTrailLockOffsetUsd !== undefined && Number.isFinite(Number(patch.customTrailLockOffsetUsd))) {
    allowed.customTrailLockOffsetUsd = Number(patch.customTrailLockOffsetUsd);
  }
  if (patch.customDailyLimitUsd === null || patch.customDailyLimitUsd === "") allowed.customDailyLimitUsd = null;
  else if (patch.customDailyLimitUsd !== undefined && Number.isFinite(Number(patch.customDailyLimitUsd))) allowed.customDailyLimitUsd = Number(patch.customDailyLimitUsd);
  if (patch.customProfitTargetUsd === null || patch.customProfitTargetUsd === "") allowed.customProfitTargetUsd = null;
  else if (patch.customProfitTargetUsd !== undefined && Number.isFinite(Number(patch.customProfitTargetUsd))) allowed.customProfitTargetUsd = Number(patch.customProfitTargetUsd);
  if (patch.criticalBufferUsd !== undefined && Number.isFinite(Number(patch.criticalBufferUsd))) allowed.criticalBufferUsd = Number(patch.criticalBufferUsd);
  if (["RISK_PCT", "FIXED_USD", "FIXED_SIZE"].includes(patch.sizingMode)) allowed.sizingMode = patch.sizingMode;
  if (Number.isFinite(Number(patch.riskPct))) allowed.riskPct = Math.max(0.05, Math.min(10, Number(patch.riskPct)));
  if (Number.isFinite(Number(patch.fixedRiskUsd))) allowed.fixedRiskUsd = Math.max(10, Math.min(50000, Number(patch.fixedRiskUsd)));
  if (Number.isFinite(Number(patch.fixedSize))) allowed.fixedSize = Math.max(0.01, Math.min(100, Number(patch.fixedSize)));
  if (["MICRO", "MINI"].includes(patch.contractPreference)) allowed.contractPreference = patch.contractPreference;
  if (Number.isFinite(Number(patch.maxPositions))) allowed.maxPositions = Math.max(1, Math.min(20, Math.round(Number(patch.maxPositions))));
  if (Number.isFinite(Number(patch.maxDailyLossPct))) allowed.maxDailyLossPct = Math.max(0.5, Math.min(20, Number(patch.maxDailyLossPct)));
  if (Array.isArray(patch.allowedAssets)) allowed.allowedAssets = patch.allowedAssets.map((s) => String(s).toLowerCase());
  if (Array.isArray(patch.allowedSymbols)) allowed.allowedSymbols = patch.allowedSymbols.map((s) => String(s).toUpperCase());
  if (Array.isArray(patch.allowedHorizons)) allowed.allowedHorizons = patch.allowedHorizons.map((s) => String(s).toLowerCase());
  if (patch.symbolMap && typeof patch.symbolMap === "object") allowed.symbolMap = patch.symbolMap;
  allowed.updatedAt = new Date();

  await accountsCol.updateOne({ accountKey }, { $set: allowed });
  return accountsCol.findOne({ accountKey });
}

export async function getExecutionPresets() {
  const { configCol } = await executionCols();
  const doc = await configCol.findOne({ _id: "execution_risk_presets" });
  return {
    activePresetId: doc?.activePresetId || "default_balanced",
    presets: Array.isArray(doc?.presets) ? doc.presets : [],
  };
}

export async function saveExecutionPreset({ activePresetId, presets }) {
  const { configCol } = await executionCols();
  const clean = { updatedAt: new Date() };
  if (activePresetId) clean.activePresetId = String(activePresetId);
  if (Array.isArray(presets)) clean.presets = presets.slice(0, 20);
  await configCol.updateOne(
    { _id: "execution_risk_presets" },
    { $set: clean },
    { upsert: true }
  );
  return getExecutionPresets();
}

const RISK_PROFILE_ACCOUNT_FIELDS = [
  "selected",
  "enabled",
  "roleLabel",
  "firm",
  "accountType",
  "templateId",
  "riskModelOverride",
  "customRiskValue",
  "riskMultiplier",
  "maxRiskUsdCap",
  "sizingMode",
  "fixedRiskUsd",
  "riskPct",
  "fixedSize",
  "contractPreference",
  "priceSyncMode",
  "groupTag",
  "basisOffset",
  "startBalance",
  "customMaxDdUsd",
  "customDdType",
  "customTrailLockTriggerUsd",
  "customTrailLockOffsetUsd",
  "customDailyLimitUsd",
  "customProfitTargetUsd",
  "criticalBufferUsd",
];

export function extractAccountRiskSnapshot(acc = {}) {
  const snap = {};
  for (const field of RISK_PROFILE_ACCOUNT_FIELDS) {
    if (acc[field] !== undefined) snap[field] = acc[field];
  }
  return snap;
}

export async function getSavedRiskProfiles() {
  const { configCol } = await executionCols();
  const doc = await configCol.findOne({ _id: "execution_risk_profiles" });
  return {
    activeProfileId: doc?.activeProfileId || null,
    profiles: Array.isArray(doc?.profiles) ? doc.profiles : [],
  };
}

export async function saveRiskProfile({
  profileId = null,
  name,
  description = "",
  globalSettings = null,
  accountsSnapshot = null,
}) {
  const cleanName = String(name || "").trim().slice(0, 64);
  if (!cleanName) throw new Error("Risk profile name is required");

  const { accountsCol, configCol } = await executionCols();
  const curState = await getSavedRiskProfiles();

  let snap = {};
  if (accountsSnapshot && typeof accountsSnapshot === "object" && !Array.isArray(accountsSnapshot)) {
    for (const [k, v] of Object.entries(accountsSnapshot)) {
      if (k && v && typeof v === "object") {
        snap[String(k)] = extractAccountRiskSnapshot(v);
      }
    }
  } else {
    const dbAccounts = await accountsCol.find({}).toArray();
    for (const acc of dbAccounts) {
      snap[acc.accountKey] = extractAccountRiskSnapshot(acc);
    }
  }

  const nowIso = new Date().toISOString();
  const existing = profileId
    ? curState.profiles.find((p) => p.id === profileId)
    : curState.profiles.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());

  const profileObj = {
    id: existing?.id || `prof_${Date.now()}_${randomUUID().slice(0, 6)}`,
    name: cleanName,
    description: String(description || "").trim().slice(0, 120),
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
    globalSettings: globalSettings && typeof globalSettings === "object"
      ? {
          activePresetId: String(globalSettings.activePresetId || "default_balanced"),
          globalRiskModel: String(globalSettings.globalRiskModel || "flat_dollar"),
          globalHeatMultiplier: Number(globalSettings.globalHeatMultiplier || 1.0),
          flatDollar: Number(globalSettings.flatDollar || 250),
          flatPercent: Number(globalSettings.flatPercent || 0.5),
          roomFractionPct: Number(globalSettings.roomFractionPct || 15),
          trailingPreLockPct: Number(globalSettings.trailingPreLockPct || 10),
          staticDdPct: Number(globalSettings.staticDdPct || 10),
          criticalBufferUsd: Number(globalSettings.criticalBufferUsd || 250),
          basisOffset: Number(globalSettings.basisOffset || 0),
        }
      : existing?.globalSettings || {
          activePresetId: "default_balanced",
          globalRiskModel: "flat_dollar",
          globalHeatMultiplier: 1.0,
          flatDollar: 250,
        },
    accountsSnapshot: snap,
    accountCount: Object.keys(snap).length,
  };

  const nextProfiles = existing
    ? curState.profiles.map((p) => (p.id === existing.id ? profileObj : p))
    : [profileObj, ...curState.profiles].slice(0, 40);

  await configCol.updateOne(
    { _id: "execution_risk_profiles" },
    { $set: { activeProfileId: profileObj.id, profiles: nextProfiles, updatedAt: new Date() } },
    { upsert: true }
  );

  broadcast({ type: "execution_update", reason: "risk_profile_saved", profileId: profileObj.id });
  return { activeProfileId: profileObj.id, profile: profileObj, profiles: nextProfiles };
}

export async function loadRiskProfile(profileId) {
  if (!profileId) throw new Error("profileId is required");
  const { accountsCol, configCol } = await executionCols();
  const curState = await getSavedRiskProfiles();
  const profile = curState.profiles.find((p) => p.id === profileId);
  if (!profile) throw new Error("Saved risk profile not found");

  const existingDocs = await accountsCol.find({}, { projection: { accountKey: 1 } }).toArray();
  const existingKeys = new Set(existingDocs.map((d) => d.accountKey));

  let appliedCount = 0;
  for (const [accKey, rawSnap] of Object.entries(profile.accountsSnapshot || {})) {
    if (!existingKeys.has(accKey) || !rawSnap) continue;
    await updateAccountConfig(accKey, {
      ...extractAccountRiskSnapshot(rawSnap),
      customQtyOverride: null,
    });
    appliedCount += 1;
  }

  await configCol.updateOne(
    { _id: "execution_risk_profiles" },
    { $set: { activeProfileId: profile.id, updatedAt: new Date() } },
    { upsert: true }
  );

  broadcast({ type: "execution_update", reason: "risk_profile_loaded", profileId: profile.id });
  return { ok: true, activeProfileId: profile.id, profile, appliedCount, profiles: curState.profiles };
}

export async function deleteRiskProfile(profileId) {
  if (!profileId) throw new Error("profileId is required");
  const { configCol } = await executionCols();
  const curState = await getSavedRiskProfiles();
  const nextProfiles = curState.profiles.filter((p) => p.id !== profileId);
  const nextActive = curState.activeProfileId === profileId ? null : curState.activeProfileId;

  await configCol.updateOne(
    { _id: "execution_risk_profiles" },
    { $set: { activeProfileId: nextActive, profiles: nextProfiles, updatedAt: new Date() } },
    { upsert: true }
  );

  broadcast({ type: "execution_update", reason: "risk_profile_deleted", profileId });
  return { activeProfileId: nextActive, profiles: nextProfiles };
}

export async function deleteAccount(accountKey) {
  const { accountsCol } = await executionCols();
  await accountsCol.deleteOne({ accountKey });
  return { ok: true };
}

export async function autoDetectAndApplyProfile(accountKey = null) {
  const { accountsCol } = await executionCols();
  const docs = accountKey
    ? await accountsCol.find({ accountKey }).toArray()
    : await accountsCol.find({}).toArray();

  const updated = [];
  for (const acc of docs) {
    const prof = detectPropAccountProfile(acc);
    const patch = {
      templateId: prof.templateId,
      accountType: prof.accountType,
      firm: prof.firm,
      roleLabel: prof.roleLabel,
      startBalance: prof.startBalance,
      contractPreference: prof.contractPreference || acc.contractPreference || "MICRO",
      detectedReason: prof.detectedReason,
      setupStatus: "auto_detected",
      updatedAt: new Date(),
    };
    await accountsCol.updateOne({ accountKey: acc.accountKey }, { $set: patch });
    updated.push({ accountKey: acc.accountKey, ...prof });
  }
  return updated;
}

export function evaluateAccountEligibility(account, trade = {}) {
  if (!account?.enabled) return { eligible: false, reason: "Account execution switch disabled" };

  const canon = canonOf(trade.symbol || "").toUpperCase();
  const assetClass = getAssetClass(canon);
  const allowedAssets = account.allowedAssets || ["all"];
  if (!allowedAssets.includes("all") && !allowedAssets.includes(assetClass.key)) {
    return { eligible: false, reason: `Asset class '${assetClass.key}' filtered out` };
  }

  const allowedSymbols = account.allowedSymbols || ["all"];
  if (!allowedSymbols.includes("all") && allowedSymbols.length > 0) {
    const matched = allowedSymbols.some((s) => canonOf(s).toUpperCase() === canon);
    if (!matched) return { eligible: false, reason: `Symbol '${canon}' not in allowed list` };
  }

  const allowedHorizons = account.allowedHorizons || ["all"];
  if (!allowedHorizons.includes("all") && allowedHorizons.length > 0) {
    const h = getHorizonCode(trade.scenario || trade.horizon || "DAY");
    if (!allowedHorizons.includes(h.key)) {
      return { eligible: false, reason: `Horizon '${h.key}' filtered out` };
    }
  }

  const maxPos = Number(account.maxPositions || 3);
  if ((account.openPositionsCount || 0) >= maxPos) {
    return { eligible: false, reason: `Max open positions (${maxPos}) reached` };
  }

  return { eligible: true, mappedSymbol: resolveAccountSymbol(account, canon) };
}

export function formatCommandPayload(cmd) {
  return {
    id: cmd.requestId,
    requestId: cmd.requestId,
    tradeId: cmd.tradeId,
    action: cmd.action,
    symbol: cmd.mappedSymbol || cmd.symbol,
    canonicalSymbol: cmd.symbol,
    side: cmd.side,
    orderType: cmd.orderType,
    entryPrice: cmd.entryPrice,
    slPrice: cmd.slPrice,
    tpPrice: cmd.tpPrice,
    slDist: Number(cmd.slDist || 0),
    tpDist: Number(cmd.tpDist || 0),
    anchorTf: cmd.anchorTf || "",
    eTime: Number(cmd.eTime || 0),
    eField: cmd.eField || "",
    ePad: Number(cmd.ePad || 0),
    sTime: Number(cmd.sTime || 0),
    sField: cmd.sField || "",
    sPad: Number(cmd.sPad || 0),
    tTime: Number(cmd.tTime || 0),
    tField: cmd.tField || "",
    tPad: Number(cmd.tPad || 0),
    riskPct: cmd.riskPct,
    fixedRiskUsd: cmd.fixedRiskUsd,
    sizingMode: cmd.sizingMode,
    fixedSize: cmd.fixedSize,
    contractPreference: cmd.contractPreference,
    closeFraction: cmd.closeFraction,
    brokerTicket: cmd.brokerTicket || "",
    magic: cmd.magic,
    comment: cmd.comment,
    expiresAtSec: Math.floor(new Date(cmd.expiresAt).getTime() / 1000),
  };
}

/**
 * Enqueue a single command directly for one target account (or test/flatten).
 */
export async function enqueueExecutionCommand({
  targetAccountKey,
  platform,
  tradeId,
  action,
  symbol,
  mappedSymbol,
  side,
  orderType = "LIMIT",
  entryPrice = 0,
  slPrice = 0,
  tpPrice = 0,
  slDist = 0,
  tpDist = 0,
  anchorTf = "",
  eTime = 0,
  eField = "",
  ePad = 0,
  sTime = 0,
  sField = "",
  sPad = 0,
  tTime = 0,
  tField = "",
  tPad = 0,
  riskPct = 0.5,
  fixedRiskUsd = 250,
  sizingMode = "FIXED_USD",
  fixedSize = 0.1,
  contractPreference = "MICRO",
  closeFraction = 1.0,
  brokerTicket = "",
  magic = 231223,
  comment = "TradeSpace",
  ttlSeconds = 300,
  requestId,
}) {
  const { commandsCol } = await executionCols();
  const now = new Date();
  const reqId = requestId || `${tradeId || "CMD"}:${action}:${targetAccountKey}:${randomUUID().slice(0, 8)}`;

  const doc = {
    requestId: reqId,
    targetAccountKey,
    platform: String(platform || "MT5").toUpperCase(),
    tradeId: String(tradeId || ""),
    action: String(action).toUpperCase(),
    symbol: canonOf(symbol || "").toUpperCase(),
    mappedSymbol: mappedSymbol || canonOf(symbol || "").toUpperCase(),
    side: side ? String(side).toUpperCase() : "BUY",
    orderType: String(orderType || "LIMIT").toUpperCase(),
    entryPrice: Number(entryPrice || 0),
    slPrice: Number(slPrice || 0),
    tpPrice: Number(tpPrice || 0),
    slDist: Number(slDist || 0),
    tpDist: Number(tpDist || 0),
    anchorTf: String(anchorTf || ""),
    eTime: Number(eTime || 0),
    eField: String(eField || ""),
    ePad: Number(ePad || 0),
    sTime: Number(sTime || 0),
    sField: String(sField || ""),
    sPad: Number(sPad || 0),
    tTime: Number(tTime || 0),
    tField: String(tField || ""),
    tPad: Number(tPad || 0),
    riskPct: Number(riskPct || 0.5),
    fixedRiskUsd: Number(fixedRiskUsd || 250),
    sizingMode: String(sizingMode || "FIXED_USD"),
    fixedSize: Number(fixedSize || 0.1),
    contractPreference: String(contractPreference || "MICRO"),
    closeFraction: Number(closeFraction ?? 1.0),
    brokerTicket: brokerTicket ? String(brokerTicket) : "",
    magic: Number(magic || 231223),
    comment: String(comment || "TradeSpace").slice(0, 31),
    status: "pending",
    retryCount: 0,
    createdAt: now,
    expiresAt: new Date(now.getTime() + Math.max(15, ttlSeconds) * 1000),
  };

  try {
    await commandsCol.insertOne(doc);
    markPendingQueued(targetAccountKey);

    let pushedViaSocket = false;
    if (hasActiveBridgeSocket(targetAccountKey)) {
      const payload = formatCommandPayload(doc);
      if (pushCommandToBridgeSocket(targetAccountKey, payload)) {
        const claimedWs = await commandsCol.updateOne(
          { _id: doc._id, status: "pending" },
          { $set: { status: "dispatched", dispatchedAt: new Date(), transport: "ws" } }
        );
        if (claimedWs.modifiedCount === 1) {
          decrementPendingRam(targetAccountKey, 1);
          pushedViaSocket = true;
        }
      }
    }

    broadcast({ type: "execution_update", reason: "command_enqueued", accountKey: targetAccountKey, pushedViaSocket });
    return { ok: true, command: doc, pushedViaSocket };
  } catch (err) {
    if (err.code === 11000) {
      return { ok: true, deduplicated: true, requestId: reqId };
    }
    throw err;
  }
}

/**
 * Fan out a TradeSpace entry/lifecycle command to all enabled online local MT5 & NT8 accounts.
 */
export async function fanOutTradeCommand(action, trade, extra = {}) {
  try {
    const accounts = await listExecutionAccounts({ onlyOnline: false });
    const enabled = accounts.filter((a) => a.enabled);
    if (!enabled.length) return { ok: true, dispatched: 0, accounts: [] };

    const { commandsCol } = await executionCols();
    const results = [];
    const side = trade.dir === 1 ? "BUY" : "SELL";
    const tradeIdStr = String(trade._id || extra.tradeId || "");

    for (const acc of enabled) {
      // Only send lifecycle updates (MODIFY/PARTIAL_CLOSE/CLOSE/CANCEL) to accounts that actually received the open trade
      if (["MODIFY_POSITION", "PARTIAL_CLOSE", "CLOSE_POSITION", "CANCEL_ORDER"].includes(action)) {
        const priorPlace = await commandsCol.findOne(
          {
            tradeId: tradeIdStr,
            targetAccountKey: acc.accountKey,
            action: { $in: ["PLACE_LIMIT", "PLACE_MARKET"] },
          },
          { sort: { createdAt: -1 } }
        );
        if (!priorPlace) continue;

        const res = await enqueueExecutionCommand({
          targetAccountKey: acc.accountKey,
          platform: acc.platform,
          tradeId: tradeIdStr,
          action,
          symbol: trade.symbol,
          mappedSymbol: priorPlace.mappedSymbol || resolveAccountSymbol(acc, trade.symbol),
          side,
          slPrice: extra.slPrice ?? trade.slPrice ?? 0,
          tpPrice: extra.tpPrice ?? trade.tpPrice ?? 0,
          closeFraction: extra.closeFraction ?? 1.0,
          brokerTicket: priorPlace.brokerTicket || "",
          magic: priorPlace.magic || trade.magicNumber || 231223,
          comment: priorPlace.comment || trade.brokerComment || `TS:${tradeIdStr.slice(-6)}`,
          ttlSeconds: 180,
          requestId: extra.stepKey ? `${tradeIdStr}:${action}:${acc.accountKey}:${extra.stepKey}` : undefined,
        });
        results.push({ accountKey: acc.accountKey, ...res });
        continue;
      }

      // Entry action (PLACE_LIMIT or PLACE_MARKET): check full account eligibility rules
      const check = evaluateAccountEligibility(acc, trade);
      if (!check.eligible) {
        results.push({ accountKey: acc.accountKey, ok: false, skipped: true, reason: check.reason });
        continue;
      }

      const res = await enqueueExecutionCommand({
        targetAccountKey: acc.accountKey,
        platform: acc.platform,
        tradeId: tradeIdStr,
        action,
        symbol: trade.symbol,
        mappedSymbol: check.mappedSymbol,
        side,
        orderType: action === "PLACE_MARKET" ? "MARKET" : "LIMIT",
        entryPrice: extra.entryPrice ?? trade.entryPrice ?? 0,
        slPrice: extra.slPrice ?? trade.initialSlPrice ?? trade.slPrice ?? 0,
        tpPrice: extra.tpPrice ?? trade.tpPrice ?? 0,
        riskPct: acc.riskPct ?? 0.5,
        fixedRiskUsd: acc.fixedRiskUsd ?? 250,
        sizingMode: acc.sizingMode || "FIXED_USD",
        fixedSize: acc.fixedSize || 0.1,
        contractPreference: acc.contractPreference || "MICRO",
        magic: trade.magicNumber || 231223,
        comment: trade.brokerComment || `TS_${canonOf(trade.symbol)}_${tradeIdStr.slice(-6)}`,
        ttlSeconds: 600,
        requestId: `${tradeIdStr}:${action}:${acc.accountKey}`,
      });
      results.push({ accountKey: acc.accountKey, ...res });
    }

    return { ok: true, dispatched: results.filter((r) => r.ok && !r.skipped).length, results };
  } catch (err) {
    console.warn("[bridgeStore fanOutTradeCommand]", err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Atomically claim pending commands for a polling local MT5 EA or NT8 AddOn.
 */
export async function pollPendingCommands({ platform, accountId }) {
  const accountKey = normalizeAccountKey(platform, accountId);

  // Zero-DB-Load In-Memory Fast-Path when no pending commands are queued for this account
  if (isAccountPendingKnownZero(accountKey)) {
    return [];
  }

  const { commandsCol } = await executionCols();
  const now = new Date();

  // Auto-expire stale unacked commands
  await commandsCol.updateMany(
    { targetAccountKey: accountKey, status: "pending", expiresAt: { $lte: now } },
    { $set: { status: "expired", updatedAt: now } }
  ).catch(() => {});

  const pending = await commandsCol
    .find({ targetAccountKey: accountKey, status: "pending", expiresAt: { $gt: now } })
    .sort({ createdAt: 1 })
    .limit(20)
    .toArray();

  if (!pending.length) {
    setPendingRamCount(accountKey, 0);
    return [];
  }

  const claimed = [];
  for (const cmd of pending) {
    const upd = await commandsCol.updateOne(
      { _id: cmd._id, status: "pending" },
      { $set: { status: "dispatched", dispatchedAt: now, transport: "http_poll" } }
    );
    if (upd.modifiedCount === 1) {
      claimed.push(formatCommandPayload(cmd));
    }
  }
  setPendingRamCount(accountKey, pending.length >= 20 ? 1 : 0);
  return claimed;
}

/**
 * Record execution acknowledgement / fill ticket / error from MT5 EA or NT8 AddOn.
 */
export async function ackExecutionCommand({
  requestId,
  platform,
  accountId,
  ok = true,
  brokerTicket = "",
  fillPrice = 0,
  fillVolume = 0,
  slippagePts = 0,
  latencyMs = 0,
  error = "",
}) {
  const { commandsCol } = await executionCols();
  const now = new Date();
  const accountKey = accountId ? normalizeAccountKey(platform, accountId) : undefined;
  const query = accountKey ? { requestId, targetAccountKey: accountKey } : { requestId };

  const status = ok ? "acked" : "failed";
  await commandsCol.updateOne(query, {
    $set: {
      status,
      brokerTicket: brokerTicket ? String(brokerTicket) : "",
      fillPrice: Number(fillPrice || 0),
      fillVolume: Number(fillVolume || 0),
      slippagePts: Number(slippagePts || 0),
      latencyMs: Number(latencyMs || 0),
      error: error ? String(error) : "",
      ackedAt: now,
    },
  });

  // Backfill brokerTicket on sibling tradeId commands for subsequent modify/close calls
  if (ok && brokerTicket) {
    const cmd = await commandsCol.findOne(query);
    if (cmd?.tradeId && ["PLACE_LIMIT", "PLACE_MARKET"].includes(cmd.action)) {
      await commandsCol.updateMany(
        { tradeId: cmd.tradeId, targetAccountKey: cmd.targetAccountKey, brokerTicket: "" },
        { $set: { brokerTicket: String(brokerTicket) } }
      ).catch(() => {});
    }
  }
  return { ok: true, status };
}

export async function listRecentCommands(limit = 60) {
  const { commandsCol } = await executionCols();
  const docs = await commandsCol.find({}).sort({ createdAt: -1 }).limit(limit).toArray();
  return docs.map((d) => ({ ...d, _id: String(d._id) }));
}

const gBridgeSyncBroadcast = globalThis;

/**
 * Process authenticated bridge WebSocket frames (`bridge_auth`, `bridge_sync`, `bridge_ack`)
 * arriving over `/ws` in server.js.
 */
export async function handleBridgeWebSocketMessage(ws, msg = {}) {
  const type = String(msg.type || "");
  const token = String(msg.token || ws._bridgeReqToken || "").trim();
  const platform = String(msg.platform || "NT8").toUpperCase() === "MT5" ? "MT5" : "NT8";

  if (type === "bridge_auth") {
    if (!verifyBridgeToken(token)) {
      try {
        ws.send(JSON.stringify({ type: "bridge_auth_err", error: "Invalid bridge token" }));
        ws.close(4003, "Invalid bridge token");
      } catch {}
      return { ok: false, error: "Invalid bridge token" };
    }

    const rawIds = Array.isArray(msg.accountIds)
      ? msg.accountIds
      : msg.accountId
      ? [msg.accountId]
      : [];
    const accountKeys = rawIds.map((id) => normalizeAccountKey(platform, id));
    unregisterBridgeSocket(ws);
    registerBridgeSocket(ws, accountKeys);

    try {
      ws.send(
        JSON.stringify({
          type: "bridge_auth_ok",
          authorized: true,
          platform,
          accountKeys,
          serverTimeSec: Math.floor(Date.now() / 1000),
        })
      );
    } catch {}

    // Flush any pending commands waiting in MongoDB right down the newly connected socket
    for (const accId of rawIds) {
      const pendingCmds = await pollPendingCommands({ platform, accountId: accId }).catch(() => []);
      const accKey = normalizeAccountKey(platform, accId);
      for (const cmd of pendingCmds) {
        pushCommandToBridgeSocket(accKey, cmd);
      }
    }
    broadcast({ type: "execution_update", reason: "bridge_auth", platform, count: accountKeys.length });
    return { ok: true, accountKeys };
  }

  if (!ws.isBridgeAuthorized && !verifyBridgeToken(token)) {
    try { ws.send(JSON.stringify({ type: "bridge_error", error: "Unauthorized bridge socket" })); } catch {}
    return { ok: false, error: "Unauthorized" };
  }

  if (type === "bridge_sync") {
    const accountsPayload = Array.isArray(msg.accounts) ? msg.accounts : msg.accountId ? [msg] : [];
    const registeredKeys = [];
    for (const item of accountsPayload) {
      if (!item?.accountId) continue;
      const doc = await upsertAccountHeartbeat({
        platform: item.platform || platform,
        accountId: item.accountId,
        accountName: item.accountName,
        brokerOrConnection: item.brokerOrConnection || item.broker || item.connection,
        machineId: item.machineId || msg.machineId,
        currency: item.currency || "USD",
        balance: item.balance,
        equity: item.equity,
        marginFree: item.marginFree,
        floatingPnl: item.floatingPnl,
        positions: item.positions || [],
        orders: item.orders || [],
        symbolSpecs: item.symbolSpecs || msg.symbolSpecs || null,
        vpsQuoteOverride: item.vpsQuotes || msg.vpsQuotes || null,
        pingMs: item.pingMs ?? msg.pingMs,
        bridgeVersion: item.bridgeVersion || msg.bridgeVersion || "2.0",
      });
      registeredKeys.push(doc.accountKey);
    }
    if (registeredKeys.length) {
      registerBridgeSocket(ws, registeredKeys);
      const now = Date.now();
      if (now - (gBridgeSyncBroadcast._lastUiSyncBroadcastMs || 0) > 1800) {
        gBridgeSyncBroadcast._lastUiSyncBroadcastMs = now;
        broadcast({ type: "execution_update", reason: "bridge_sync", platform });
      }
    }
    return { ok: true, syncedCount: registeredKeys.length };
  }

  if (type === "bridge_ack") {
    if (!msg.requestId) return { ok: false, error: "requestId required" };
    const res = await ackExecutionCommand({
      requestId: msg.requestId,
      platform: msg.platform || platform,
      accountId: msg.accountId || "",
      ok: msg.ok !== false,
      brokerTicket: msg.brokerTicket || msg.ticket || "",
      fillPrice: msg.fillPrice || msg.openPrice || 0,
      fillVolume: msg.fillVolume || msg.lots || msg.quantity || 0,
      slippagePts: msg.slippagePts || 0,
      latencyMs: msg.latencyMs || 0,
      error: msg.error || "",
    });
    broadcast({ type: "execution_update", reason: "bridge_ack", requestId: msg.requestId, ok: msg.ok !== false });
    return res;
  }

  return { ok: false, error: `Unknown bridge message: ${type}` };
}
