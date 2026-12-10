/**
 * scripts/export_modern_adaptive_v2_riskman.mjs
 *
 * Exports GOLDEN 1m Digital Twin (`exact=true`) trades for `MODERN_ADAPTIVE_V2`
 * (`2024-01-02 .. 2026-11-18`, 897 trades + 2025-2026 WFA 592 trades) into:
 *   1. Standard RiskMan CSV/JSON under `R:/TradeSpace/exports/riskman/`
 *   2. Direct RiskMan Custom OOS Feed bundles under `R:/RiskMan/public/sequences/`
 *   3. ONE single unified Saved Report (`rep_modern_adaptive_v2_futures_eod`) inside `R:/RiskMan/data/reports.json`
 *      computed natively via RiskMan's own TypeScript simulator (`portfolio-sim.ts` + `reports.ts`).
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { createJiti } = await import(
  pathToFileURL("R:/RiskMan/node_modules/jiti/lib/jiti.mjs").href
);

const SRC_TRADES =
  "C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/dt_mod24v2_all_trades_exactT.json";
const EXPORT_DIR = "R:/TradeSpace/exports/riskman";
const RISKMAN_SEQ_DIR = "R:/RiskMan/public/sequences";
const RISKMAN_REPORTS_FILE = "R:/RiskMan/data/reports.json";

const FIXED_1R_DOLLARS = 400.0;
const ROUND_TRIP_FEE_R = 0.04;

const jiti = createJiti(import.meta.url, {
  alias: { "@": "R:/RiskMan/src" },
  interopDefault: true,
});

const { buildCustomOosFeedBundle } = await jiti.import(
  pathToFileURL("R:/RiskMan/src/lib/custom-oos-feed.ts").href
);
const { runPortfolioSimulation } = await jiti.import(
  pathToFileURL("R:/RiskMan/src/lib/portfolio-sim.ts").href
);
const { toTradesPerDay } = await jiti.import(
  pathToFileURL("R:/RiskMan/src/lib/prop-sim.ts").href
);
const { buildReportSnapshot } = await jiti.import(
  pathToFileURL("R:/RiskMan/src/lib/reports.ts").href
);

function classifyExitReason(t, grossR) {
  const reason = String(t.closeReason || "").toLowerCase();
  const status = String(t.status || "").toLowerCase();
  if (reason.includes("eod") || status.includes("eod")) return "EOD";
  if (status === "closed_be" || Math.abs(grossR) <= 0.05) return "BE";
  if (status === "closed_tp" || reason.includes("target") || grossR >= 0.85) return "TP";
  if (reason.includes("stop") || grossR <= -0.5) return "SL";
  return grossR > 0 ? "WIN_EXIT" : "LOSS_EXIT";
}

function toRiskmanTradeRows(rawTrades) {
  const sorted = [...rawTrades].sort((a, b) => new Date(a.filledAt) - new Date(b.filledAt));
  return sorted.map((t, idx) => {
    const grossR = Number(Number(t.realizedR || 0).toFixed(4));
    const feeR = ROUND_TRIP_FEE_R;
    const netR = Number((grossR - feeR).toFixed(4));
    const grossDollars = Number((grossR * FIXED_1R_DOLLARS).toFixed(2));
    const feeDollars = Number((feeR * FIXED_1R_DOLLARS).toFixed(2));
    const netDollars = Number((netR * FIXED_1R_DOLLARS).toFixed(2));
    const side = t.dir === 1 || t.dir === "BUY" ? "LONG" : "SHORT";
    const exitReason = classifyExitReason(t, grossR);
    return {
      trade_id: idx + 1,
      strategy_id: t.modelId,
      symbol: t.sym,
      side,
      entry_time: t.filledAt,
      exit_time: t.closedAt,
      initial_risk_dollars: FIXED_1R_DOLLARS,
      gross_pnl_dollars: grossDollars,
      fees_and_slippage_dollars: feeDollars,
      net_pnl_dollars: netDollars,
      gross_r: grossR,
      fee_r: feeR,
      net_r: netR,
      is_win: netR > 0 ? 1 : 0,
      exit_reason: exitReason,
    };
  });
}

function writeCsv(rows, outPath) {
  const headers = [
    "trade_id",
    "strategy_id",
    "symbol",
    "side",
    "entry_time",
    "exit_time",
    "initial_risk_dollars",
    "gross_pnl_dollars",
    "fees_and_slippage_dollars",
    "net_pnl_dollars",
    "gross_r",
    "fee_r",
    "net_r",
    "is_win",
    "exit_reason",
  ];
  const lines = [
    headers.join(","),
    ...rows.map((r) => headers.map((h) => r[h]).join(",")),
  ];
  fs.writeFileSync(outPath, lines.join("\n"), "utf8");
}

function toOosRecords(rows) {
  return rows.map((r) => ({
    tradeId: String(r.trade_id),
    strategyId: r.strategy_id,
    symbol: r.symbol,
    side: r.side,
    entryTime: r.entry_time,
    exitTime: r.exit_time,
    grossR: r.gross_r,
    feeR: r.fee_r,
    netR: r.net_r,
    isWin: r.is_win === 1,
    exitReason: r.exit_reason,
  }));
}

const rawAll = JSON.parse(fs.readFileSync(SRC_TRADES, "utf8"));
const rawWfa = rawAll.filter((t) => Number(t.yr) >= 2025);

const rowsAll = toRiskmanTradeRows(rawAll);
const rowsWfa = toRiskmanTradeRows(rawWfa);

fs.mkdirSync(EXPORT_DIR, { recursive: true });
fs.mkdirSync(RISKMAN_SEQ_DIR, { recursive: true });

writeCsv(rowsAll, path.join(EXPORT_DIR, "modern_adaptive_v2_trades.csv"));
writeCsv(rowsWfa, path.join(EXPORT_DIR, "modern_adaptive_v2_wfa25_26_trades.csv"));
fs.writeFileSync(
  path.join(EXPORT_DIR, "modern_adaptive_v2_trades.json"),
  JSON.stringify(rowsAll, null, 2),
  "utf8"
);

const bundleAll = buildCustomOosFeedBundle(toOosRecords(rowsAll), {
  id: "modern-adaptive-v2",
  name: "Modern Adaptive V2 (2024–2026, 4 Assets)",
  sourceLabel: `modern_adaptive_v2_trades.csv (${rowsAll.length} Golden 1m DT trades, exact=true)`,
  sequencesCount: 1000,
  tradesPerSequence: 2500,
  blockSize: 5,
  mode: "block_bootstrap",
  seed: 20261210,
});

const bundleWfa = buildCustomOosFeedBundle(toOosRecords(rowsWfa), {
  id: "modern-adaptive-v2-wfa25-26",
  name: "Modern Adaptive V2 WFA (2025–2026, 4 Assets)",
  sourceLabel: `modern_adaptive_v2_wfa25_26_trades.csv (${rowsWfa.length} Golden 1m DT trades, exact=true)`,
  sequencesCount: 1000,
  tradesPerSequence: 2500,
  blockSize: 5,
  mode: "block_bootstrap",
  seed: 20261210,
});

fs.writeFileSync(
  path.join(RISKMAN_SEQ_DIR, "modern-adaptive-v2.json"),
  JSON.stringify(bundleAll.descriptor, null, 2),
  "utf8"
);
fs.writeFileSync(
  path.join(RISKMAN_SEQ_DIR, "modern-adaptive-v2-wfa25-26.json"),
  JSON.stringify(bundleWfa.descriptor, null, 2),
  "utf8"
);

fs.writeFileSync(
  path.join(EXPORT_DIR, "modern_adaptive_v2_summary.json"),
  JSON.stringify(
    {
      schemaVersion: "1.0.0",
      generatedAt: new Date().toISOString(),
      executionEngine: "Golden 1m Digital Twin (exactRestingFills: true, -0.04R extra cost + live spreads)",
      fixed1rDollars: FIXED_1R_DOLLARS,
      full_2024_2026: bundleAll.descriptor.sourceSummary,
      wfa_2025_2026: bundleWfa.descriptor.sourceSummary,
    },
    null,
    2
  ),
  "utf8"
);

// Build ONE single canonical SavedReportSnapshot for RiskMan ($50k Futures EOD @ R=$400 = 0.80%)
// Loading this single report inside RiskMan automatically syncs the feed across Futures, CFD & Perpetual tabs.
const srcAll = bundleAll.descriptor.sourceSummary;
const monthlyFreq = srcAll.tradesPerMonth; // 24.4..25.9 trades/mo
const params = {
  firmCategory: "futures",
  accountModel: "futures_eod",
  accountSize: 50000,
  phase1TargetPct: 6,
  phase2TargetPct: 0,
  maxDrawdownPct: 4,
  dailyLossLimitPct: 1.7,
  drawdownMode: "trailing_eod",
  lockTrailingAtStart: true,
  tradesPerDay: toTradesPerDay(monthlyFreq, "month", "futures"),
  challengeFee: 90,
  activationFee: 149,
  payoutTargetPct: 3.6,
  profitSplitPct: 90,
  feeCostPerTradeR: ROUND_TRIP_FEE_R,
  sequenceSource: "custom_oos",
  customFeedId: "modern-adaptive-v2",
  customFeedName: bundleAll.descriptor.name,
  customFeedSourceAvgFeeR: ROUND_TRIP_FEE_R,
  customFeedAvgWinR: srcAll.avgWinR,
  customFeedAvgLossR: srcAll.avgLossR,
  winratePct: srcAll.winRatePct,
  riskReward: srcAll.effectiveRr,
  tradeFreqValue: monthlyFreq,
  tradeFreqUnit: "month",
  sampleSize: 200,
  monteCarloRuns: 1000,
  seed: 20261210,
  halveRiskOnStreak: 0,
  futuresPlanId: "custom",
  fundedPayoutMode: "cycle_randomized",
  fundedCycleDays: 1,
  fundedMinPayoutPct: 0.5,
  fundedBufferPct: 4.0,
  fundedMllLockDollars: 100,
  fundedMinWinningDays: 5,
  fundedConsistencyRulePct: 40,
  rptPct: 0.8,
  phase2RptPct: 0.8,
  fundedRptPct: 0.8,
};

const portfolioConfig = {
  accountsCount: 20,
  maxPayoutsPerFunded: 4,
  targetMultiple: 4.5,
  batchCount: 1000,
  batchSeed: 881210,
  samplingMode: "stratified_full",
  riskTierMode: "uniform",
  riskTiers: [
    {
      id: "tier-1",
      label: "$400 R (0.80%)",
      rptPct: 0.8,
      phase2RptPct: 0.8,
      fundedRptPct: 0.8,
      accounts: 20,
    },
  ],
  slotRptOverrides: {},
  strategyCount: 1,
  winrateRangeMin: 60,
  winrateRangeMax: 65,
  assetStrategies: [
    {
      id: "combined-oos",
      name: `${bundleAll.descriptor.name} (Combined)`,
      winratePct: Math.max(25, Math.min(75, Math.round(srcAll.winRatePct))),
      tradeFreqValue: monthlyFreq,
      tradeFreqUnit: "month",
    },
  ],
  assignmentMode: "round_robin",
};

const simResult = runPortfolioSimulation(params, portfolioConfig, {}, bundleAll.sequences);

const snapshot = buildReportSnapshot({
  name: "Modern Adaptive V2 (2024–2026) — $50k Futures EOD",
  notes:
    `Golden 1m DT exact=true (${rowsAll.length} trades across SP500, DJ30, NAS100, XAUUSD | WR ${srcAll.winRatePct}% | AvgW +${srcAll.avgWinR.toFixed(3)}R | AvgL -${srcAll.avgLossR.toFixed(3)}R | Exp +${srcAll.expectancyNetR.toFixed(3)}R | Net +${srcAll.netTotalR}R | PF ${srcAll.profitFactor}). Single unified save: load once and switch between Futures / CFD / Perpetual / Scaling tabs freely.`,
  studioView: "batch",
  params,
  portfolioConfig,
  result: simResult,
});
snapshot.id = "rep_modern_adaptive_v2_futures_eod";

const existingReports = fs.existsSync(RISKMAN_REPORTS_FILE)
  ? JSON.parse(fs.readFileSync(RISKMAN_REPORTS_FILE, "utf8"))
  : [];
const filteredReports = existingReports.filter(
  (r) => !String(r.id || "").startsWith("rep_modern_adaptive_v2")
);
fs.writeFileSync(
  RISKMAN_REPORTS_FILE,
  JSON.stringify([snapshot, ...filteredReports], null, 2),
  "utf8"
);

console.log("=== EXPORT & RISKMAN SYNC COMPLETE ===");
console.log(`ALL (2024-2026): N=${srcAll.totalTrades} (${srcAll.tradesPerMonth}/mo) WR=${srcAll.winRatePct}% AvgW=+${srcAll.avgWinR}R AvgL=-${srcAll.avgLossR}R Exp=+${srcAll.expectancyNetR}R Net=+${srcAll.netTotalR}R PF=${srcAll.profitFactor} DD=${srcAll.maxDrawdownR}R`);
const srcWfa = bundleWfa.descriptor.sourceSummary;
console.log(`WFA (2025-2026): N=${srcWfa.totalTrades} (${srcWfa.tradesPerMonth}/mo) WR=${srcWfa.winRatePct}% AvgW=+${srcWfa.avgWinR}R AvgL=-${srcWfa.avgLossR}R Exp=+${srcWfa.expectancyNetR}R Net=+${srcWfa.netTotalR}R PF=${srcWfa.profitFactor} DD=${srcWfa.maxDrawdownR}R`);
console.log(
  `SAVED REPORT [rep_modern_adaptive_v2_futures_eod]: 20 Accts @ $400R | Pass=${snapshot.metrics.poolEvalPassRatePct}% Payout=${snapshot.metrics.poolPayoutRatePct}% | TotalInvested=$${snapshot.metrics.totalInvested} Gross=$${snapshot.metrics.grossReturnDollars} Net=$${snapshot.metrics.netProfitDollars} ROI=${snapshot.metrics.returnMultiple}x (>=4x Odds=${snapshot.metrics.prob4xPct}%) | MedPass=${snapshot.metrics.medianDaysToPass}d MedPay=${snapshot.metrics.medianDaysToFirstPayout}d`
);
