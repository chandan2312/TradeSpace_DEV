// lib/execution/riskModels.js
// Dynamic Prop-Firm Drawdown Engine (Static, Trailing Intraday, Trailing EOD + Trail Lock),
// Auto-Detection Profiler, 8 Dynamic Risk Sizing Models & Multi-Account Ticket Calculator.

import { getInstrumentSpec, resolveAccountExecutionSpec } from "./cfdFuturesMapper.js";

export const RISK_MODELS = [
  { id: "flat_dollar", label: "Fixed Dollar RPT ($)", short: "Flat $", unit: "$", defaultVal: 250, quickVals: [100, 250, 500, 1000, 2000] },
  { id: "room_fraction", label: "DD Room % (Auto Scale)", short: "DD Room %", unit: "%", defaultVal: 15, quickVals: [5, 10, 15, 20, 25] },
  { id: "trailing_guard", label: "Trailing DD Guard (Pre/Post Lock)", short: "Trail Guard", unit: "%", defaultVal: 10, quickVals: [5, 8, 10, 15, 20] },
  { id: "static_dd_pct", label: "Max DD Budget % (Static Prop)", short: "DD Budget %", unit: "%", defaultVal: 10, quickVals: [5, 10, 15, 20, 25] },
  { id: "target_aware", label: "Target Snap (Eval Pass Optim)", short: "Target Snap", unit: "%", defaultVal: 28, quickVals: [15, 20, 28, 35] },
  { id: "ladder", label: "Profit / DD Ladder", short: "DD Ladder", unit: "x", defaultVal: 1.0, quickVals: [0.5, 1.0, 1.5, 2.0] },
  { id: "flat_percent", label: "Flat Balance %", short: "Flat %", unit: "%", defaultVal: 0.5, quickVals: [0.25, 0.5, 1.0, 1.5, 2.0] },
  { id: "fixed_size", label: "Fixed Lots / Contracts", short: "Fixed Qty", unit: "qty", defaultVal: 1, quickVals: [0.1, 0.5, 1, 2, 5] },
];

export const PROP_TEMPLATES = {
  "tpl-apex-25k": {
    id: "tpl-apex-25k",
    name: "Apex 25K Trailing Intraday",
    firm: "Apex",
    market: "futures",
    startingBalance: 25000,
    profitTarget: 1500,
    maxDrawdown: { amount: 1500, type: "trailing_intraday", measuredOn: "equity", trailingLock: { triggerOffset: 1600, lockOffset: 100 } },
    dailyLoss: { enabled: false, amount: 0 },
    maxQty: 4,
  },
  "tpl-apex-50k": {
    id: "tpl-apex-50k",
    name: "Apex 50K Trailing Intraday",
    firm: "Apex",
    market: "futures",
    startingBalance: 50000,
    profitTarget: 3000,
    maxDrawdown: { amount: 2500, type: "trailing_intraday", measuredOn: "equity", trailingLock: { triggerOffset: 2600, lockOffset: 100 } },
    dailyLoss: { enabled: false, amount: 0 },
    maxQty: 10,
  },
  "tpl-apex-100k": {
    id: "tpl-apex-100k",
    name: "Apex 100K Trailing Intraday",
    firm: "Apex",
    market: "futures",
    startingBalance: 100000,
    profitTarget: 6000,
    maxDrawdown: { amount: 3000, type: "trailing_intraday", measuredOn: "equity", trailingLock: { triggerOffset: 3100, lockOffset: 100 } },
    dailyLoss: { enabled: false, amount: 0 },
    maxQty: 14,
  },
  "tpl-apex-150k": {
    id: "tpl-apex-150k",
    name: "Apex 150K Trailing Intraday",
    firm: "Apex",
    market: "futures",
    startingBalance: 150000,
    profitTarget: 9000,
    maxDrawdown: { amount: 5000, type: "trailing_intraday", measuredOn: "equity", trailingLock: { triggerOffset: 5100, lockOffset: 100 } },
    dailyLoss: { enabled: false, amount: 0 },
    maxQty: 17,
  },
  "tpl-apex-300k": {
    id: "tpl-apex-300k",
    name: "Apex 300K Trailing Intraday",
    firm: "Apex",
    market: "futures",
    startingBalance: 300000,
    profitTarget: 20000,
    maxDrawdown: { amount: 7500, type: "trailing_intraday", measuredOn: "equity", trailingLock: { triggerOffset: 7600, lockOffset: 100 } },
    dailyLoss: { enabled: false, amount: 0 },
    maxQty: 35,
  },
  "tpl-tradeify-50k": {
    id: "tpl-tradeify-50k",
    name: "Tradeify 50K EOD Trailing",
    firm: "Tradeify",
    market: "futures",
    startingBalance: 50000,
    profitTarget: 3000,
    maxDrawdown: { amount: 2000, type: "trailing_eod", measuredOn: "balance", trailingLock: { triggerOffset: 2100, lockOffset: 100 } },
    dailyLoss: { enabled: true, amount: 1250 },
    maxQty: 5,
  },
  "tpl-tradeify-100k": {
    id: "tpl-tradeify-100k",
    name: "Tradeify 100K EOD Trailing",
    firm: "Tradeify",
    market: "futures",
    startingBalance: 100000,
    profitTarget: 6000,
    maxDrawdown: { amount: 3500, type: "trailing_eod", measuredOn: "balance", trailingLock: { triggerOffset: 3600, lockOffset: 100 } },
    dailyLoss: { enabled: true, amount: 2500 },
    maxQty: 10,
  },
  "tpl-tradeify-150k": {
    id: "tpl-tradeify-150k",
    name: "Tradeify 150K EOD Trailing",
    firm: "Tradeify",
    market: "futures",
    startingBalance: 150000,
    profitTarget: 9000,
    maxDrawdown: { amount: 5000, type: "trailing_eod", measuredOn: "balance", trailingLock: { triggerOffset: 5100, lockOffset: 100 } },
    dailyLoss: { enabled: true, amount: 3750 },
    maxQty: 15,
  },
  "tpl-topstep-50k": {
    id: "tpl-topstep-50k",
    name: "Topstep 50K EOD",
    firm: "Topstep",
    market: "futures",
    startingBalance: 50000,
    profitTarget: 3000,
    maxDrawdown: { amount: 2000, type: "trailing_eod", measuredOn: "balance", trailingLock: { triggerOffset: 2000, lockOffset: 0 } },
    dailyLoss: { enabled: true, amount: 1000 },
    maxQty: 5,
  },
  "tpl-topstep-100k": {
    id: "tpl-topstep-100k",
    name: "Topstep 100K EOD",
    firm: "Topstep",
    market: "futures",
    startingBalance: 100000,
    profitTarget: 6000,
    maxDrawdown: { amount: 3000, type: "trailing_eod", measuredOn: "balance", trailingLock: { triggerOffset: 3000, lockOffset: 0 } },
    dailyLoss: { enabled: true, amount: 2000 },
    maxQty: 10,
  },
  "tpl-topstep-150k": {
    id: "tpl-topstep-150k",
    name: "Topstep 150K EOD",
    firm: "Topstep",
    market: "futures",
    startingBalance: 150000,
    profitTarget: 9000,
    maxDrawdown: { amount: 4500, type: "trailing_eod", measuredOn: "balance", trailingLock: { triggerOffset: 4500, lockOffset: 0 } },
    dailyLoss: { enabled: true, amount: 3000 },
    maxQty: 15,
  },
  "tpl-mffu-50k": {
    id: "tpl-mffu-50k",
    name: "MFFU 50K EOD Trailing",
    firm: "MFFU",
    market: "futures",
    startingBalance: 50000,
    profitTarget: 3000,
    maxDrawdown: { amount: 2000, type: "trailing_eod", measuredOn: "balance", trailingLock: { triggerOffset: 2100, lockOffset: 100 } },
    dailyLoss: { enabled: false, amount: 0 },
    maxQty: 5,
  },
  "tpl-mffu-100k": {
    id: "tpl-mffu-100k",
    name: "MFFU 100K EOD Trailing",
    firm: "MFFU",
    market: "futures",
    startingBalance: 100000,
    profitTarget: 6000,
    maxDrawdown: { amount: 3500, type: "trailing_eod", measuredOn: "balance", trailingLock: { triggerOffset: 3600, lockOffset: 100 } },
    dailyLoss: { enabled: false, amount: 0 },
    maxQty: 10,
  },
  "tpl-mffu-150k": {
    id: "tpl-mffu-150k",
    name: "MFFU 150K EOD Trailing",
    firm: "MFFU",
    market: "futures",
    startingBalance: 150000,
    profitTarget: 9000,
    maxDrawdown: { amount: 4500, type: "trailing_eod", measuredOn: "balance", trailingLock: { triggerOffset: 4600, lockOffset: 100 } },
    dailyLoss: { enabled: false, amount: 0 },
    maxQty: 15,
  },
  "tpl-tpt-50k": {
    id: "tpl-tpt-50k",
    name: "TakeProfitTrader 50K",
    firm: "TakeProfitTrader",
    market: "futures",
    startingBalance: 50000,
    profitTarget: 3000,
    maxDrawdown: { amount: 2000, type: "trailing_intraday", measuredOn: "equity", trailingLock: { triggerOffset: 2000, lockOffset: 0 } },
    dailyLoss: { enabled: false, amount: 0 },
    maxQty: 6,
  },
  "tpl-ftmo-25k": {
    id: "tpl-ftmo-25k",
    name: "FTMO 25K Static",
    firm: "FTMO",
    market: "cfd",
    startingBalance: 25000,
    profitTarget: 2500,
    maxDrawdown: { amount: 2500, type: "static", measuredOn: "balance" },
    dailyLoss: { enabled: true, amount: 1250 },
    maxQty: 10,
  },
  "tpl-ftmo-50k": {
    id: "tpl-ftmo-50k",
    name: "FTMO 50K Static",
    firm: "FTMO",
    market: "cfd",
    startingBalance: 50000,
    profitTarget: 5000,
    maxDrawdown: { amount: 5000, type: "static", measuredOn: "balance" },
    dailyLoss: { enabled: true, amount: 2500 },
    maxQty: 15,
  },
  "tpl-ftmo-100k": {
    id: "tpl-ftmo-100k",
    name: "FTMO 100K Static",
    firm: "FTMO",
    market: "cfd",
    startingBalance: 100000,
    profitTarget: 10000,
    maxDrawdown: { amount: 10000, type: "static", measuredOn: "balance" },
    dailyLoss: { enabled: true, amount: 5000 },
    maxQty: 20,
  },
  "tpl-ftmo-200k": {
    id: "tpl-ftmo-200k",
    name: "FTMO 200K Static",
    firm: "FTMO",
    market: "cfd",
    startingBalance: 200000,
    profitTarget: 20000,
    maxDrawdown: { amount: 20000, type: "static", measuredOn: "balance" },
    dailyLoss: { enabled: true, amount: 10000 },
    maxQty: 40,
  },
  "tpl-5ers-50k": {
    id: "tpl-5ers-50k",
    name: "The5ers 50K High Stakes",
    firm: "The5ers",
    market: "cfd",
    startingBalance: 50000,
    profitTarget: 4000,
    maxDrawdown: { amount: 5000, type: "static", measuredOn: "equity" },
    dailyLoss: { enabled: true, amount: 2500 },
    maxQty: 15,
  },
  "tpl-5ers-100k": {
    id: "tpl-5ers-100k",
    name: "The5ers 100K High Stakes",
    firm: "The5ers",
    market: "cfd",
    startingBalance: 100000,
    profitTarget: 8000,
    maxDrawdown: { amount: 10000, type: "static", measuredOn: "equity" },
    dailyLoss: { enabled: true, amount: 5000 },
    maxQty: 25,
  },
  "tpl-fundednext-50k": {
    id: "tpl-fundednext-50k",
    name: "FundedNext 50K",
    firm: "FundedNext",
    market: "cfd",
    startingBalance: 50000,
    profitTarget: 5000,
    maxDrawdown: { amount: 5000, type: "static", measuredOn: "balance" },
    dailyLoss: { enabled: true, amount: 2500 },
    maxQty: 15,
  },
  "tpl-fundednext-100k": {
    id: "tpl-fundednext-100k",
    name: "FundedNext 100K",
    firm: "FundedNext",
    market: "cfd",
    startingBalance: 100000,
    profitTarget: 10000,
    maxDrawdown: { amount: 10000, type: "static", measuredOn: "balance" },
    dailyLoss: { enabled: true, amount: 5000 },
    maxQty: 20,
  },
  "tpl-fundingpips-100k": {
    id: "tpl-fundingpips-100k",
    name: "FundingPips 100K",
    firm: "FundingPips",
    market: "cfd",
    startingBalance: 100000,
    profitTarget: 8000,
    maxDrawdown: { amount: 10000, type: "static", measuredOn: "equity" },
    dailyLoss: { enabled: true, amount: 5000 },
    maxQty: 25,
  },
  "tpl-personal": {
    id: "tpl-personal",
    name: "Personal Live / Equity %",
    firm: "Personal",
    market: "any",
    startingBalance: 50000,
    profitTarget: 0,
    maxDrawdown: { amount: 15000, type: "static", measuredOn: "equity" },
    dailyLoss: { enabled: false, amount: 0 },
    maxQty: 50,
  },
};

export const DEFAULT_PRESETS = [
  {
    id: "default_balanced",
    name: "Default Fleet ($250 RPT)",
    riskModel: "flat_dollar",
    flatDollar: 250,
    roomFractionPct: 15,
    trailingPreLockPct: 10,
    staticDdPct: 10,
    flatPercent: 0.5,
    criticalBufferUsd: 250,
  },
  {
    id: "room_fraction_auto",
    name: "Dynamic DD Room (15%)",
    riskModel: "room_fraction",
    flatDollar: 250,
    roomFractionPct: 15,
    trailingPreLockPct: 10,
    staticDdPct: 10,
    flatPercent: 0.5,
    criticalBufferUsd: 250,
  },
  {
    id: "trailing_protector",
    name: "Trailing DD Shield (Pre-Lock 10%)",
    riskModel: "trailing_guard",
    roomFractionPct: 15,
    trailingPreLockPct: 10,
    staticDdPct: 10,
    flatDollar: 200,
    flatPercent: 0.4,
    criticalBufferUsd: 300,
  },
  {
    id: "apex_pass_sprint",
    name: "Eval Pass Sprint (Target Snap)",
    riskModel: "target_aware",
    roomFractionPct: 22,
    trailingPreLockPct: 14,
    staticDdPct: 15,
    flatDollar: 400,
    flatPercent: 0.75,
    criticalBufferUsd: 200,
  },
  {
    id: "conservative_shield",
    name: "Conservative Drawdown Ladder",
    riskModel: "ladder",
    roomFractionPct: 10,
    trailingPreLockPct: 8,
    staticDdPct: 8,
    flatDollar: 150,
    flatPercent: 0.35,
    criticalBufferUsd: 400,
  },
  {
    id: "high_cap_2k",
    name: "Aggressive Funded ($2000 RPT)",
    riskModel: "flat_dollar",
    roomFractionPct: 20,
    trailingPreLockPct: 12,
    staticDdPct: 15,
    flatDollar: 2000,
    flatPercent: 1.0,
    criticalBufferUsd: 250,
  },
];

export function snapPropTierBalance(rawBal) {
  const b = Number(rawBal || 50000);
  const tiers = [5000, 10000, 25000, 50000, 100000, 150000, 200000, 300000];
  for (const t of tiers) {
    if (b >= t * 0.85 && b <= t * 1.15) return t;
  }
  return b > 0 ? Math.round(b) : 50000;
}

/**
 * Intelligent Prop-Firm, Account Tier & Phase Detector from broker telemetry + naming patterns.
 */
export function detectPropAccountProfile({
  platform = "MT5",
  accountId = "",
  accountName = "",
  brokerOrConnection = "",
  balance = 50000,
  equity = balance,
} = {}) {
  const plat = String(platform || "MT5").toUpperCase() === "NT8" ? "NT8" : "MT5";
  const hay = `${accountName} ${accountId} ${brokerOrConnection}`.toLowerCase();
  const bal = Number(balance || equity || 50000);
  const snappedBal = snapPropTierBalance(bal);

  let accountType = "eval";
  if (
    /\b(pa|pa-|paapex|xfa|funded|live|pro\+|pro\b|high.?stakes)\b/i.test(hay) ||
    hay.includes("funded") ||
    hay.startsWith("pa-") ||
    hay.includes("paapex")
  ) {
    accountType = "funded";
  } else if (
    /(icmarkets|pepperstone|fusion|exness|oanda|vantage|tickmill|puprime|personal|self)/i.test(hay) &&
    !/prop|eval|challenge|demo/i.test(hay)
  ) {
    accountType = "personal";
  }

  let templateId = plat === "NT8" ? "tpl-apex-50k" : "tpl-ftmo-100k";
  let firm = plat === "NT8" ? "Futures Prop" : "CFD Prop";
  let confidence = "default";
  let suggestedRiskModel = "flat_dollar";

  if (hay.includes("apex") || hay.includes("paapex") || /\bpa-?\d/i.test(hay)) {
    firm = "Apex";
    confidence = "high";
    if (snappedBal >= 250000) templateId = "tpl-apex-300k";
    else if (snappedBal >= 135000) templateId = "tpl-apex-150k";
    else if (snappedBal >= 85000) templateId = "tpl-apex-100k";
    else if (snappedBal <= 32000) templateId = "tpl-apex-25k";
    else templateId = "tpl-apex-50k";
  } else if (hay.includes("tradeify") || hay.includes("tdf")) {
    firm = "Tradeify";
    confidence = "high";
    if (snappedBal >= 135000) templateId = "tpl-tradeify-150k";
    else if (snappedBal >= 85000) templateId = "tpl-tradeify-100k";
    else templateId = "tpl-tradeify-50k";
  } else if (hay.includes("topstep") || hay.includes("xfa") || hay.includes("tst")) {
    firm = "Topstep";
    confidence = "high";
    if (snappedBal >= 135000) templateId = "tpl-topstep-150k";
    else if (snappedBal >= 85000) templateId = "tpl-topstep-100k";
    else templateId = "tpl-topstep-50k";
  } else if (hay.includes("mffu") || hay.includes("myfunded") || hay.includes("my funded")) {
    firm = "MFFU";
    confidence = "high";
    if (snappedBal >= 135000) templateId = "tpl-mffu-150k";
    else if (snappedBal >= 85000) templateId = "tpl-mffu-100k";
    else templateId = "tpl-mffu-50k";
  } else if (hay.includes("takeprofit") || hay.includes("tpt")) {
    firm = "TakeProfitTrader";
    confidence = "high";
    templateId = "tpl-tpt-50k";
  } else if (hay.includes("ftmo")) {
    firm = "FTMO";
    confidence = "high";
    if (snappedBal >= 170000) templateId = "tpl-ftmo-200k";
    else if (snappedBal >= 85000) templateId = "tpl-ftmo-100k";
    else if (snappedBal >= 40000) templateId = "tpl-ftmo-50k";
    else templateId = "tpl-ftmo-25k";
  } else if (hay.includes("5ers") || hay.includes("five")) {
    firm = "The5ers";
    confidence = "high";
    templateId = snappedBal >= 85000 ? "tpl-5ers-100k" : "tpl-5ers-50k";
  } else if (hay.includes("fundednext")) {
    firm = "FundedNext";
    confidence = "high";
    templateId = snappedBal >= 85000 ? "tpl-fundednext-100k" : "tpl-fundednext-50k";
  } else if (hay.includes("fundingpips")) {
    firm = "FundingPips";
    confidence = "high";
    templateId = "tpl-fundingpips-100k";
  } else if (accountType === "personal") {
    firm = "Personal";
    confidence = "medium";
    templateId = "tpl-personal";
  } else if (plat === "NT8") {
    firm = "Futures Prop";
    confidence = "medium";
    if (snappedBal >= 135000) templateId = "tpl-apex-150k";
    else if (snappedBal >= 85000) templateId = "tpl-apex-100k";
    else templateId = "tpl-apex-50k";
  } else {
    firm = "CFD Prop";
    confidence = "medium";
    if (snappedBal >= 170000) templateId = "tpl-ftmo-200k";
    else if (snappedBal >= 85000) templateId = "tpl-ftmo-100k";
    else if (snappedBal >= 40000) templateId = "tpl-ftmo-50k";
    else templateId = "tpl-ftmo-25k";
  }

  const tpl = PROP_TEMPLATES[templateId] || PROP_TEMPLATES["tpl-personal"];
  const startBalance = accountType === "personal" ? Math.round(bal) : tpl.startingBalance || snappedBal;
  const contractPreference = plat === "NT8" ? (/\b(mini|\bnq\b|\bes\b|\bgc\b)/i.test(hay) ? "MINI" : "MICRO") : "MICRO";
  const roleLabel = `${firm} ${accountType === "funded" ? "Funded" : accountType === "personal" ? "Live" : "Eval"}`.slice(0, 32);

  return {
    templateId,
    startBalance,
    accountType,
    firm,
    roleLabel,
    suggestedRiskModel,
    contractPreference,
    confidence,
    detectedReason: `${firm} · $${Math.round(startBalance / 1000)}K · ${accountType.toUpperCase()}`,
  };
}

export function resolvePropTemplate(acc) {
  if (acc?.templateId && PROP_TEMPLATES[acc.templateId]) return PROP_TEMPLATES[acc.templateId];
  const prof = detectPropAccountProfile(acc || {});
  if (PROP_TEMPLATES[prof.templateId]) return PROP_TEMPLATES[prof.templateId];
  const bal = Number(acc?.startBalance || acc?.balance || 50000);
  return {
    ...PROP_TEMPLATES["tpl-personal"],
    startingBalance: bal > 0 ? bal : 50000,
    maxDrawdown: { amount: Math.max(500, bal * 0.1), type: "static", measuredOn: "equity" },
    dailyLoss: { enabled: true, amount: Math.max(250, bal * 0.05) },
  };
}

export function calculateAccountPropMetrics(acc) {
  const tpl = resolvePropTemplate(acc);
  const startBal = Number(acc?.startBalance || tpl.startingBalance || acc?.balance || 50000);
  const balance = Number(acc?.balance || startBal);
  const equity = Number(acc?.equity ?? balance);
  const highWaterEquity = Math.max(startBal, balance, equity, Number(acc?.highWaterEquity || 0));
  const highWaterEod = Math.max(startBal, balance, Number(acc?.highWaterEodBalance || 0));

  const ddMax = Number(acc?.customMaxDdUsd || tpl.maxDrawdown?.amount || startBal * 0.1);
  const ddType = acc?.customDdType || tpl.maxDrawdown?.type || "static";

  const lock =
    acc?.customTrailLockTriggerUsd > 0
      ? {
          triggerOffset: Number(acc.customTrailLockTriggerUsd),
          lockOffset: Number(acc?.customTrailLockOffsetUsd ?? 100),
        }
      : !acc?.customMaxDdUsd
      ? tpl.maxDrawdown?.trailingLock || null
      : null;

  let floor = startBal - ddMax;
  let trailingLocked = false;
  let lockTriggerEquity = lock ? startBal + lock.triggerOffset : null;
  let lockFloor = lock ? startBal + lock.lockOffset : null;

  if (ddType === "trailing_intraday") {
    floor = highWaterEquity - ddMax;
    if (lock && highWaterEquity >= lockTriggerEquity) {
      floor = Math.min(floor, lockFloor);
      trailingLocked = true;
    }
  } else if (ddType === "trailing_eod") {
    floor = highWaterEod - ddMax;
    if (lock && highWaterEod >= lockTriggerEquity) {
      floor = Math.min(floor, lockFloor);
      trailingLocked = true;
    }
  } else {
    trailingLocked = true;
  }

  const measuredVal = tpl.maxDrawdown?.measuredOn === "balance" ? balance : equity;
  const ddRoom = Math.max(0, measuredVal - floor);
  const ddRoomPct = ddMax > 0 ? Math.min(100, Math.round((ddRoom / ddMax) * 100)) : 100;

  let dailyRoom = Infinity;
  let dailyCap = 0;
  let dayStart = balance;
  let dailyUsedUsd = 0;
  let dailyRoomPct = 100;
  const dailyEnabled = acc?.customDailyLimitUsd > 0 || (acc?.customDailyLimitUsd == null && tpl.dailyLoss?.enabled);
  if (dailyEnabled) {
    dailyCap = Number(acc?.customDailyLimitUsd || tpl.dailyLoss?.amount || startBal * 0.05);
    dayStart = Number(acc?.dayStartBalance || balance);
    const dayFloor = dayStart - dailyCap;
    dailyUsedUsd = Math.max(0, dayStart - equity);
    dailyRoom = Math.max(0, equity - dayFloor);
    dailyRoomPct = dailyCap > 0 ? Math.min(100, Math.max(0, Math.round((dailyRoom / dailyCap) * 100))) : 100;
  }

  const effectiveRoom = Math.min(ddRoom, dailyRoom);
  const targetAmount = Number(acc?.customProfitTargetUsd ?? tpl.profitTarget ?? 0);
  const profit = equity - startBal;
  const remainingToTarget = targetAmount > 0 ? Math.max(0, targetAmount - profit) : 0;
  const targetPct = targetAmount > 0 ? Math.min(100, Math.max(0, Math.round((profit / targetAmount) * 100))) : 0;

  const phaseType = String(acc?.accountType || (acc?.roleLabel?.toLowerCase().includes("funded") ? "funded" : "eval"));
  const criticalThreshold = Number(acc?.criticalBufferUsd || 250);
  const isNearDdLimit = ddRoom <= criticalThreshold || ddRoomPct <= 25;
  const isNearDailyLimit = dailyCap > 0 && (dailyRoom <= criticalThreshold || dailyRoomPct <= 25);

  let healthState = "normal_eval";
  if (ddRoom <= criticalThreshold || (dailyRoom !== Infinity && dailyRoom <= criticalThreshold * 0.75)) {
    healthState = "critical_dd";
  } else if (phaseType === "funded" || (targetAmount > 0 && profit >= targetAmount)) {
    healthState = "funded_healthy";
  } else if (targetAmount > 0 && targetPct >= 80) {
    healthState = "near_pass";
  }

  return {
    tpl,
    startBal,
    balance,
    equity,
    highWaterEquity,
    highWaterEod,
    floor,
    ddMax,
    ddType,
    trailingLocked,
    lockTriggerEquity,
    lockFloor,
    ddRoom,
    ddRoomPct,
    dailyCap,
    dayStart,
    dailyUsedUsd,
    dailyRoom,
    dailyRoomPct,
    effectiveRoom,
    isNearDdLimit,
    isNearDailyLimit,
    targetAmount,
    profit,
    remainingToTarget,
    targetPct,
    healthState,
  };
}

export function getEffectiveRiskParamDisplay(account, globalPreset, effectiveModel) {
  const customVal = account?.customRiskValue != null && Number(account.customRiskValue) > 0 ? Number(account.customRiskValue) : null;
  if (effectiveModel === "flat_dollar") {
    const usdVal =
      customVal ??
      (account?.riskModelOverride === "flat_dollar" && Number(account?.fixedRiskUsd) > 0
        ? Number(account.fixedRiskUsd)
        : Number(globalPreset?.flatDollar || account?.fixedRiskUsd || 250));
    return `$${usdVal}`;
  }
  if (effectiveModel === "flat_percent") return `${customVal ?? Number(account?.riskPct || globalPreset?.flatPercent || 0.5)}%`;
  if (effectiveModel === "room_fraction") return `${customVal ?? Number(globalPreset?.roomFractionPct || 15)}%`;
  if (effectiveModel === "trailing_guard") return `${customVal ?? Number(globalPreset?.trailingPreLockPct || 10)}%`;
  if (effectiveModel === "static_dd_pct") return `${customVal ?? Number(globalPreset?.staticDdPct || 10)}%`;
  if (effectiveModel === "fixed_size") return `${customVal ?? Number(account?.fixedSize || (account?.platform === "NT8" ? 1 : 0.1))}`;
  return "";
}

/**
 * Step-down floor quantity to nearest valid broker step so actual dollar risk
 * NEVER exceeds maxRiskUsd (e.g. $2000 RPT where 0.20=$1980 & 0.21=$2021 -> 0.20).
 */
export function floorQtyWithinMaxRisk({
  maxRiskUsd,
  riskPerUnit,
  minQty = 0.01,
  stepQty = 0.01,
  maxQty = 100,
}) {
  if (!(maxRiskUsd > 0) || !(riskPerUnit > 0) || !(stepQty > 0)) {
    return { qty: 0, clamped: false, reason: "INSUFFICIENT_ROOM" };
  }
  if (minQty * riskPerUnit > maxRiskUsd + 1e-6) {
    return { qty: 0, clamped: true, reason: "RPT_BELOW_MIN_LOT" };
  }
  const decimals = stepQty < 1 ? Math.min(4, (String(stepQty).split(".")[1] || "").length || 2) : 0;
  let steps = Math.floor(maxRiskUsd / riskPerUnit / stepQty + 1e-9);
  let qty = Number((steps * stepQty).toFixed(decimals));
  while (steps > 0 && qty * riskPerUnit > maxRiskUsd + 1e-6) {
    steps -= 1;
    qty = Number((steps * stepQty).toFixed(decimals));
  }
  const maxSteps = Math.floor(maxQty / stepQty + 1e-9);
  let hitMaxCap = false;
  if (steps > maxSteps) {
    qty = Number((maxSteps * stepQty).toFixed(decimals));
    hitMaxCap = true;
  }
  if (qty < minQty - 1e-9) {
    return { qty: 0, clamped: true, reason: "RPT_BELOW_MIN_LOT" };
  }
  return { qty, clamped: hitMaxCap, reason: null };
}

/**
 * Calculate dynamic risk-adjusted ticket sizing for one account given live RR setup.
 */
export function computeDynamicAccountTicket({
  account,
  globalPreset,
  cfdSymbol,
  entryPrice,
  slPrice,
  tpPrice,
  basisOffset = 0,
  chartLivePrice = 0,
  priceSyncMode = null,
  structuralAnchors = null,
  anchorMode = "structural",
  globalHeatMultiplier = 1.0,
}) {
  const metrics = calculateAccountPropMetrics(account);
  const execSpec = resolveAccountExecutionSpec({
    account,
    cfdSymbol,
    entryPrice,
    slPrice,
    tpPrice,
    basisOffset,
    chartLivePrice,
    priceSyncMode,
    structuralAnchors,
    anchorMode,
  });

  const slDist = Math.abs(execSpec.entryPrice - execSpec.slPrice);
  const tpDist = Math.abs(execSpec.tpPrice - execSpec.entryPrice);
  const rrRatio = slDist > 0 ? tpDist / slDist : 1.5;
  const riskPerUnit = slDist * execSpec.dollarPerPoint; // $ loss per 1 lot OR per 1 contract

  const effectiveModel =
    account?.riskModelOverride && account.riskModelOverride !== "inherit"
      ? account.riskModelOverride
      : globalPreset?.riskModel || "flat_dollar";

  const criticalBuffer = Number(account?.criticalBufferUsd ?? globalPreset?.criticalBufferUsd ?? 250);
  const isCriticalDd = metrics.healthState === "critical_dd" || metrics.effectiveRoom <= criticalBuffer;

  const customParam = account?.customRiskValue != null && Number(account.customRiskValue) > 0
    ? Number(account.customRiskValue)
    : null;
  const heatMult = Math.max(0.1, Number(globalHeatMultiplier || 1.0)) * Math.max(0.1, Number(account?.riskMultiplier || 1.0));

  let targetRiskUsd = 0;
  let qty = 0;
  let clamped = false;
  let blockedReason = null;

  const activeCanon = getInstrumentSpec(cfdSymbol).canon;
  const rawOverride = account?.customQtyOverride;
  let manualOverrideQty = null;
  if (rawOverride != null && typeof rawOverride === "object") {
    if (rawOverride.symbol && getInstrumentSpec(rawOverride.symbol).canon === activeCanon) {
      const parsed = Number(rawOverride.qty);
      if (Number.isFinite(parsed) && parsed >= 0) manualOverrideQty = parsed;
    }
  }
  const hasManualOverride = manualOverrideQty !== null && !isCriticalDd;

  if (isCriticalDd) {
    clamped = true;
    blockedReason = "DD_SAFETY_CLAMP";
    qty = 0;
  } else if (hasManualOverride) {
    qty = manualOverrideQty;
    targetRiskUsd = qty * riskPerUnit;
  } else {
    const safeRoomBudget = Math.max(0, metrics.effectiveRoom - criticalBuffer);

    if (effectiveModel === "fixed_size") {
      const baseQty = customParam ?? Number(account?.fixedSize || (execSpec.isFutures ? 1 : 0.1));
      const scaledQty = baseQty * heatMult;
      const decimals = execSpec.stepQty < 1 ? 2 : 0;
      const maxAllowed = Math.min(execSpec.maxQty, Number(metrics.tpl?.maxQty || execSpec.maxQty));
      qty = Number(Math.max(execSpec.minQty, Math.min(maxAllowed, Math.floor(scaledQty / execSpec.stepQty) * execSpec.stepQty)).toFixed(decimals));
      targetRiskUsd = qty * riskPerUnit;
    } else {
      if (effectiveModel === "flat_dollar") {
        const flatBase =
          customParam ??
          (account?.riskModelOverride === "flat_dollar" && Number(account?.fixedRiskUsd) > 0
            ? Number(account.fixedRiskUsd)
            : Number(globalPreset?.flatDollar || account?.fixedRiskUsd || 250));
        targetRiskUsd = flatBase * heatMult;
      } else if (effectiveModel === "flat_percent") {
        const pct = customParam ?? Number(account?.riskPct || globalPreset?.flatPercent || 0.5);
        targetRiskUsd = metrics.balance * (pct / 100) * heatMult;
      } else if (effectiveModel === "trailing_guard") {
        const prePct = customParam ?? Number(globalPreset?.trailingPreLockPct || 10);
        const postPct = Math.min(28, prePct * 1.8);
        const effectivePct = metrics.trailingLocked ? postPct : prePct;
        targetRiskUsd = safeRoomBudget * (effectivePct / 100) * heatMult;
      } else if (effectiveModel === "static_dd_pct") {
        const ddPct = customParam ?? Number(globalPreset?.staticDdPct || 10);
        targetRiskUsd = metrics.ddMax * (ddPct / 100) * heatMult;
      } else if (effectiveModel === "ladder") {
        const pnlPct = ((metrics.equity - metrics.startBal) / (metrics.startBal || 1)) * 100;
        const pct = pnlPct < -1.0 ? 0.25 : pnlPct >= 2.0 ? 0.9 : 0.5;
        targetRiskUsd = metrics.balance * (pct / 100) * (customParam ?? 1.0) * heatMult;
      } else if (effectiveModel === "target_aware") {
        const capPct = (customParam ?? 28) / 100;
        if (metrics.remainingToTarget > 0 && rrRatio > 0) {
          const neededRisk = metrics.remainingToTarget / Math.max(1.0, rrRatio);
          targetRiskUsd = Math.min(neededRisk * heatMult, safeRoomBudget * capPct);
        } else {
          targetRiskUsd = safeRoomBudget * 0.12 * heatMult;
        }
      } else {
        const frac = (customParam ?? Number(globalPreset?.roomFractionPct || 15)) / 100;
        targetRiskUsd = safeRoomBudget * frac * heatMult;
      }

      if (account?.maxRiskUsdCap != null && Number(account.maxRiskUsdCap) > 0 && targetRiskUsd > Number(account.maxRiskUsdCap)) {
        targetRiskUsd = Number(account.maxRiskUsdCap);
        clamped = true;
      }

      const hardRoomCap = effectiveModel === "flat_dollar" ? safeRoomBudget : safeRoomBudget * 0.35;
      if (targetRiskUsd > hardRoomCap) {
        targetRiskUsd = hardRoomCap;
        clamped = true;
      }

      const maxAllowed = Math.min(execSpec.maxQty, Number(metrics.tpl?.maxQty || execSpec.maxQty));
      const floored = floorQtyWithinMaxRisk({
        maxRiskUsd: targetRiskUsd,
        riskPerUnit,
        minQty: execSpec.minQty,
        stepQty: execSpec.stepQty,
        maxQty: maxAllowed,
      });
      qty = floored.qty;
      if (floored.clamped) clamped = true;
      if (floored.reason) blockedReason = floored.reason;
    }
  }

  const dollarRisk = qty * riskPerUnit;
  const dollarReward = dollarRisk * rrRatio;
  const miniEquivalent =
    execSpec.isFutures && execSpec.ratioToMini
      ? Number((qty / execSpec.ratioToMini).toFixed(2))
      : null;

  return {
    account,
    metrics,
    execSpec,
    effectiveModel,
    effectiveParamLabel: getEffectiveRiskParamDisplay(account, globalPreset, effectiveModel),
    heatMult,
    targetRiskUsd: Number(targetRiskUsd.toFixed(2)),
    qty,
    miniEquivalent,
    dollarRisk,
    dollarReward,
    rrRatio,
    clamped,
    blockedReason,
    hasManualOverride,
  };
}
