"use client";

import { useState } from "react";
import { AlertOctagon, Shield, Scissors, XCircle, Zap, SlidersHorizontal, Lock, Unlock } from "lucide-react";
import { isSameMarketInstrument } from "../../lib/execution/cfdFuturesMapper";

const QUICK_RPT_DOLLARS = [100, 250, 500, 1000, 2000];
const SIMPLE_MODES = [
  { id: "flat_dollar", label: "$ RPT", unit: "$" },
  { id: "flat_percent", label: "% Bal", unit: "%" },
  { id: "fixed_size", label: "Fixed Qty", unit: "qty" },
];

function fmtMoney(v, withSign = false) {
  const n = Number(v || 0);
  const abs = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n < 0) return `-$${abs}`;
  return (withSign && n > 0 ? "+$" : "$") + abs;
}

function fmtPrice(p) {
  const n = Number(p || 0);
  if (!Number.isFinite(n) || n <= 0) return "-";
  if (n >= 1000) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n >= 10) return n.toFixed(2);
  return n.toFixed(5);
}

export default function AccountRiskCard({
  ticket,
  currentPrice,
  hasRrDrawing = false,
  compact = false,
  globalPreset,
  onToggleSelect,
  onStepQty,
  onQuickUpdateAccount,
  onAccountBeSl,
  onAccountPartialTp,
  onAccountFlatten,
  busy = false,
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const {
    account,
    metrics,
    execSpec,
    effectiveModel,
    targetRiskUsd = 0,
    qty,
    miniEquivalent,
    dollarRisk,
    clamped,
    blockedReason,
    hasManualOverride,
  } = ticket;

  const selected = Boolean(account.selected);
  const isCritical = metrics.healthState === "critical_dd" || blockedReason === "DD_SAFETY_CLAMP";
  const nearLimit = Boolean(metrics.isNearDdLimit || metrics.isNearDailyLimit || clamped || blockedReason === "RPT_BELOW_MIN_LOT");
  const isTrailing = metrics.ddType === "trailing_intraday" || metrics.ddType === "trailing_eod";
  const ddBadgeText =
    metrics.ddType === "trailing_intraday"
      ? metrics.trailingLocked
        ? "TRAIL LOCKED"
        : "TRAIL INT"
      : metrics.ddType === "trailing_eod"
      ? metrics.trailingLocked
        ? "EOD LOCKED"
        : "TRAIL EOD"
      : "STATIC DD";

  const activePositions = Array.isArray(account.positions) ? account.positions : [];
  const primaryPos =
    activePositions.find((p) => isSameMarketInstrument(p?.symbol, execSpec.symbol)) ||
    activePositions[0] ||
    null;
  const isSameSymbolPos = Boolean(primaryPos && isSameMarketInstrument(primaryPos.symbol, execSpec.symbol));
  const openPnl = activePositions.reduce((s, p) => s + Number(p.profit || 0), 0);

  // Estimate TP progress if active position matches chart symbol & has TP
  let tpProgressPct = 0;
  let ptsDelta = 0;
  if (primaryPos && isSameSymbolPos && Number(currentPrice) > 0 && Number(primaryPos.openPrice) > 0) {
    const dir = String(primaryPos.side || "").toUpperCase() === "SELL" ? -1 : 1;
    const markPx = execSpec.isFutures ? Number(currentPrice) + Number(account.basisOffset || 0) : Number(currentPrice);
    ptsDelta = (markPx - Number(primaryPos.openPrice)) * dir;
    if (Number(primaryPos.tp) > 0) {
      const fullDist = Math.abs(Number(primaryPos.tp) - Number(primaryPos.openPrice));
      tpProgressPct = fullDist > 0 ? Math.max(0, Math.min(100, Math.round((ptsDelta / fullDist) * 100))) : 0;
    } else {
      tpProgressPct = openPnl > 0 ? Math.min(85, Math.max(20, Math.round((openPnl / 500) * 50))) : 15;
    }
  } else if (primaryPos) {
    tpProgressPct = openPnl > 0 ? Math.min(85, Math.max(20, Math.round((openPnl / 500) * 50))) : 15;
  }

  let borderColor = "#232F42";
  let bgTint = "#18202F";
  let shadow = "none";
  let dotColor = "#00D2FF";
  if (!selected && !primaryPos) {
    borderColor = "#1F2937";
    bgTint = "rgba(24, 32, 47, 0.45)";
    dotColor = "#475569";
  } else if (isCritical) {
    borderColor = "#FF3B69";
    bgTint = "rgba(127, 29, 29, 0.24)";
    shadow = "0 0 12px rgba(255, 59, 105, 0.24)";
    dotColor = "#FF3B69";
  } else if (nearLimit) {
    borderColor = "#F59E0B";
    bgTint = "rgba(120, 53, 15, 0.18)";
    shadow = "0 0 10px rgba(245, 158, 11, 0.16)";
    dotColor = "#F59E0B";
  } else if (selected) {
    borderColor = "#00F090";
    bgTint = "rgba(6, 78, 59, 0.15)";
    dotColor = "#00F090";
  }

  const accHeat = Number(account?.riskMultiplier || 1);
  const simpleMode =
    effectiveModel === "flat_percent" || effectiveModel === "fixed_size" ? effectiveModel : "flat_dollar";
  const defaultGlobalRpt = Number(globalPreset?.flatDollar || 250);
  const shownParamVal =
    account?.customRiskValue != null && Number(account.customRiskValue) > 0
      ? Number(account.customRiskValue)
      : simpleMode === "flat_dollar" && account?.riskModelOverride === "flat_dollar" && Number(account?.fixedRiskUsd) > 0
      ? Number(account.fixedRiskUsd)
      : "";
  const placeholderVal =
    simpleMode === "flat_dollar"
      ? String(defaultGlobalRpt)
      : simpleMode === "flat_percent"
      ? String(globalPreset?.flatPercent || 0.5)
      : account?.platform === "NT8"
      ? "1"
      : "0.1";

  const handleRptInputChange = (rawVal) => {
    if (rawVal === "") {
      onQuickUpdateAccount?.(account.accountKey, {
        riskModelOverride: "inherit",
        customRiskValue: null,
        customQtyOverride: null,
      });
      return;
    }
    const num = Number(rawVal);
    if (!Number.isFinite(num) || num <= 0) return;
    if (simpleMode === "flat_dollar") {
      onQuickUpdateAccount?.(account.accountKey, {
        riskModelOverride: "flat_dollar",
        sizingMode: "FIXED_USD",
        customRiskValue: num,
        fixedRiskUsd: num,
        customQtyOverride: null,
      });
    } else if (simpleMode === "flat_percent") {
      onQuickUpdateAccount?.(account.accountKey, {
        riskModelOverride: "flat_percent",
        sizingMode: "RISK_PCT",
        customRiskValue: num,
        riskPct: num,
        customQtyOverride: null,
      });
    } else {
      onQuickUpdateAccount?.(account.accountKey, {
        riskModelOverride: "fixed_size",
        sizingMode: "FIXED_SIZE",
        customRiskValue: num,
        fixedSize: num,
        customQtyOverride: null,
      });
    }
  };

  const handleModeSwitch = (nextMode) => {
    if (nextMode === "flat_dollar") {
      const usd = Number(account?.fixedRiskUsd || defaultGlobalRpt);
      onQuickUpdateAccount?.(account.accountKey, {
        riskModelOverride: "flat_dollar",
        sizingMode: "FIXED_USD",
        customRiskValue: account?.customRiskValue != null && simpleMode === "flat_dollar" ? account.customRiskValue : usd,
        fixedRiskUsd: usd,
        customQtyOverride: null,
      });
    } else if (nextMode === "flat_percent") {
      const pct = Number(account?.riskPct || globalPreset?.flatPercent || 0.5);
      onQuickUpdateAccount?.(account.accountKey, {
        riskModelOverride: "flat_percent",
        sizingMode: "RISK_PCT",
        customRiskValue: pct,
        riskPct: pct,
        customQtyOverride: null,
      });
    } else {
      const sz = Number(account?.fixedSize || (account?.platform === "NT8" ? 1 : 0.1));
      onQuickUpdateAccount?.(account.accountKey, {
        riskModelOverride: "fixed_size",
        sizingMode: "FIXED_SIZE",
        customRiskValue: sz,
        fixedSize: sz,
        customQtyOverride: null,
      });
    }
  };

  const ddColor = isCritical || metrics.ddRoomPct <= 20 ? "#FF3B69" : metrics.isNearDdLimit ? "#F59E0B" : "#00F090";
  const dailyColor = metrics.dailyRoomPct <= 20 ? "#FF3B69" : metrics.isNearDailyLimit ? "#F59E0B" : "#00D2FF";

  if (compact) {
    return (
      <div
        style={{
          border: `1px solid ${borderColor}`,
          background: bgTint,
          boxShadow: shadow,
          opacity: !selected && !primaryPos ? 0.6 : 1,
          fontFamily: "var(--mono, 'JetBrains Mono', monospace)",
          fontSize: 10,
          padding: "5px 7px",
          display: "flex",
          flexDirection: "column",
          gap: 4,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 5 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0, flex: 1 }}>
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onToggleSelect?.(account.accountKey)}
              style={{ width: 13, height: 13, accentColor: "#00F090", cursor: "pointer", margin: 0, flexShrink: 0 }}
            />
            <span
              style={{
                width: 6, height: 6, borderRadius: "50%", flexShrink: 0,
                background: account.isOnline === false ? "#475569" : dotColor,
              }}
            />
            <span style={{ fontWeight: 800, color: "#F1F5F9", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {account.accountName || account.accountId}
            </span>
            <span style={{ fontSize: 8, padding: "1px 3px", background: "#232F42", color: "#cbd5e1", flexShrink: 0 }}>
              {account.platform}
            </span>
            {primaryPos && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onAccountFlatten?.(account.accountKey)}
                style={{
                  padding: "1px 4px", fontSize: 8, fontWeight: 800, cursor: "pointer",
                  background: openPnl >= 0 ? "rgba(0,240,144,0.16)" : "rgba(255,59,105,0.2)",
                  border: `1px solid ${openPnl >= 0 ? "#00F09066" : "#FF3B6966"}`,
                  color: openPnl >= 0 ? "#00F090" : "#FF3B69",
                  fontFamily: "inherit", flexShrink: 0,
                }}
                title={`Close open ${primaryPos.symbol} position`}
              >
                {fmtMoney(openPnl, true)} &times;
              </button>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <div style={{ display: "inline-flex", alignItems: "center", background: "#0B0E14", border: "1px solid #232F42", height: 20, padding: "0 3px", gap: 2 }}>
              <span style={{ fontSize: 8, color: "#00D2FF", fontWeight: 800 }}>
                {simpleMode === "flat_dollar" ? "$" : simpleMode === "flat_percent" ? "%" : "Q"}
              </span>
              <input
                type="number"
                step="any"
                placeholder={placeholderVal}
                value={shownParamVal}
                onChange={(e) => handleRptInputChange(e.target.value)}
                style={{ width: 42, background: "transparent", border: "none", color: "#F1F5F9", fontSize: 9, fontWeight: 800, outline: "none", fontFamily: "inherit" }}
                title="Direct Risk Per Trade ($ / % / Qty)"
              />
            </div>

            <div style={{ display: "flex", alignItems: "center", border: "1px solid #232F42", background: "#0B0E14", height: 20 }}>
              <button
                type="button"
                onClick={() => onStepQty?.(account.accountKey, qty, -execSpec.stepQty, execSpec.stepQty)}
                style={{ width: 14, height: "100%", background: "none", border: "none", color: "#cbd5e1", cursor: "pointer", fontWeight: 800, padding: 0 }}
              >
                -
              </button>
              <span style={{ minWidth: 24, textAlign: "center", fontWeight: 800, color: qty > 0 ? "#00F090" : "#64748b", fontSize: 9 }}>
                {qty}
              </span>
              <button
                type="button"
                onClick={() => onStepQty?.(account.accountKey, qty, execSpec.stepQty, execSpec.stepQty)}
                style={{ width: 14, height: "100%", background: "none", border: "none", color: "#cbd5e1", cursor: "pointer", fontWeight: 800, padding: 0 }}
              >
                +
              </button>
            </div>

            <span style={{ minWidth: 40, textAlign: "right", fontSize: 9, fontWeight: 800, color: dollarRisk > 0 ? "#FF3B69" : "#64748b" }}>
              -{fmtMoney(dollarRisk).replace(".00", "")}
            </span>
          </div>
        </div>

        {/* Compact DD & Daily Progress Bar Row */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, fontSize: 8, color: "#94a3b8" }}>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span>
              DD <b style={{ color: ddColor }}>${metrics.ddRoom.toLocaleString("en-US", { maximumFractionDigits: 0 })}</b>/{metrics.ddMax.toLocaleString("en-US", { maximumFractionDigits: 0 })}
            </span>
            <span style={{ color: isTrailing && !metrics.trailingLocked ? "#F59E0B" : "#62758F" }}>({ddBadgeText})</span>
            {metrics.dailyCap > 0 && (
              <span>
                · Day <b style={{ color: dailyColor }}>${metrics.dailyRoom.toLocaleString("en-US", { maximumFractionDigits: 0 })}</b>/{metrics.dailyCap.toLocaleString("en-US", { maximumFractionDigits: 0 })}
              </span>
            )}
          </span>
          <button
            type="button"
            onClick={() => setDrawerOpen((o) => !o)}
            style={{ background: "#0B0E14", border: "1px solid #232F42", color: "#00D2FF", fontSize: 8, fontWeight: 800, padding: "0 4px", cursor: "pointer", fontFamily: "inherit" }}
          >
            {drawerOpen ? "Close" : "Limits"}
          </button>
        </div>

        <div style={{ display: "flex", gap: 3, height: 3 }}>
          <div style={{ flex: 1, background: "#0B0E14", overflow: "hidden" }} title={`DD Room Remaining: ${metrics.ddRoomPct}%`}>
            <div style={{ width: `${metrics.ddRoomPct}%`, height: "100%", background: ddColor }} />
          </div>
          {metrics.dailyCap > 0 && (
            <div style={{ flex: 1, background: "#0B0E14", overflow: "hidden" }} title={`Daily Limit Remaining: ${metrics.dailyRoomPct}%`}>
              <div style={{ width: `${metrics.dailyRoomPct}%`, height: "100%", background: dailyColor }} />
            </div>
          )}
        </div>

        {drawerOpen && (
          <InlineAccountDrawer
            account={account}
            metrics={metrics}
            simpleMode={simpleMode}
            accHeat={accHeat}
            onModeSwitch={handleModeSwitch}
            onRptInputChange={handleRptInputChange}
            onQuickUpdateAccount={onQuickUpdateAccount}
          />
        )}
      </div>
    );
  }

  return (
    <div
      style={{
        border: `1px solid ${borderColor}`,
        background: bgTint,
        boxShadow: shadow,
        opacity: !selected && !primaryPos ? 0.58 : 1,
        fontFamily: "var(--mono, 'JetBrains Mono', monospace)",
        fontSize: 11,
        transition: "all 0.15s ease",
      }}
    >
      {/* Top Banner 1: Live Open Position Telemetry & Quick Manage Buttons */}
      {primaryPos && (
        <div style={{ position: "relative", padding: "7px 8px", borderBottom: `1px solid ${borderColor}55`, background: "#111722", overflow: "hidden" }}>
          <div
            style={{
              position: "absolute",
              inset: "0 auto 0 0",
              width: `${Math.max(8, tpProgressPct)}%`,
              background: "linear-gradient(90deg, rgba(0,240,144,0.22), rgba(0,210,255,0.18))",
              borderRight: "2px solid #00F090",
              pointerEvents: "none",
            }}
          />
          <div style={{ position: "relative", zIndex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                <span
                  style={{
                    padding: "1px 5px", fontSize: 9, fontWeight: 800,
                    background: String(primaryPos.side).toUpperCase() === "SELL" ? "#FF3B69" : "#00F090",
                    color: String(primaryPos.side).toUpperCase() === "SELL" ? "#fff" : "#0B0E14",
                  }}
                >
                  {String(primaryPos.side || "BUY").toUpperCase()} {primaryPos.volume} {primaryPos.symbol}
                </span>
                {miniEquivalent && primaryPos.volume >= 1 && (
                  <span style={{ fontSize: 9, padding: "1px 4px", background: "rgba(0,0,0,0.45)", color: "#00D2FF", border: "1px solid rgba(0,210,255,0.3)" }}>
                    ={(Number(primaryPos.volume) / 10).toFixed(1)} {execSpec.miniSymbol}
                  </span>
                )}
                <span style={{ fontSize: 9, color: "#94a3b8" }}>
                  {isSameSymbolPos ? (
                    <>
                      {fmtPrice(primaryPos.openPrice)} &rarr;{" "}
                      <b style={{ color: openPnl >= 0 ? "#00F090" : "#FF3B69" }}>{fmtPrice(currentPrice)}</b>
                    </>
                  ) : (
                    <>Entry {fmtPrice(primaryPos.openPrice)}</>
                  )}
                </span>
              </div>

              <div style={{ textAlign: "right", fontWeight: 800, color: openPnl >= 0 ? "#00F090" : "#FF3B69", whiteSpace: "nowrap" }}>
                {fmtMoney(openPnl, true)}
                {isSameSymbolPos && (
                  <span style={{ fontSize: 9, marginLeft: 4, opacity: 0.85 }}>
                    ({ptsDelta >= 0 ? "+" : ""}{ptsDelta.toFixed(1)}p)
                  </span>
                )}
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
              <span style={{ fontSize: 9, color: "#00D2FF", display: "flex", alignItems: "center", gap: 4, fontWeight: 700 }}>
                <Zap size={10} />
                {Number(primaryPos.tp) > 0 ? `${tpProgressPct}% to TP (${fmtPrice(primaryPos.tp)})` : "Active Live Position"}
              </span>

              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onAccountBeSl?.(account.accountKey)}
                  style={{ padding: "2px 6px", fontSize: 9, fontWeight: 800, cursor: "pointer", background: "#18202F", border: "1px solid #232F42", color: "#E1E2EB", display: "inline-flex", alignItems: "center", gap: 3 }}
                  title="Move SL to Entry Breakeven"
                >
                  <Shield size={9} color="#00F090" /> BE SL
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onAccountPartialTp?.(account.accountKey)}
                  style={{ padding: "2px 6px", fontSize: 9, fontWeight: 800, cursor: "pointer", background: "#18202F", border: "1px solid #232F42", color: "#F59E0B", display: "inline-flex", alignItems: "center", gap: 3 }}
                  title="Book 50% Partial Profit"
                >
                  <Scissors size={9} /> &frac12; TP
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onAccountFlatten?.(account.accountKey)}
                  style={{ padding: "2px 6px", fontSize: 9, fontWeight: 800, cursor: "pointer", background: "rgba(255, 59, 105, 0.2)", border: "1px solid rgba(255, 59, 105, 0.45)", color: "#FF3B69", display: "inline-flex", alignItems: "center", gap: 3 }}
                  title="Close Position on This Account"
                >
                  <XCircle size={9} /> FLAT
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Top Banner 2: Breach Lockout / Near-Limit Warning */}
      {(isCritical || nearLimit) && !primaryPos && (
        <div
          style={{
            padding: "4px 8px",
            borderBottom: `1px solid ${isCritical ? "rgba(255,59,105,0.35)" : "rgba(245,158,11,0.35)"}`,
            background: isCritical ? "rgba(127,29,29,0.42)" : "rgba(120,53,15,0.32)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 9,
            fontWeight: 800,
            color: isCritical ? "#FF3B69" : "#F59E0B",
          }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <AlertOctagon size={11} />
            {isCritical
              ? "NEAR DD BREACH • TRADE LOCKED"
              : blockedReason === "RPT_BELOW_MIN_LOT"
              ? "MIN LOT EXCEEDS MAX RPT"
              : clamped
              ? "CLAMPED TO REMAINING DD / DAILY ROOM"
              : metrics.isNearDailyLimit
              ? "APPROACHING DAILY LOSS LIMIT"
              : "APPROACHING MAX / TRAILING DD LIMIT"}
          </span>
          <span style={{ padding: "1px 5px", background: "rgba(0,0,0,0.35)", border: `1px solid ${isCritical ? "#FF3B6966" : "#F59E0B66"}` }}>
            {isCritical ? `0 ${execSpec.symbol}` : `Room $${Math.round(metrics.effectiveRoom)}`}
          </span>
        </div>
      )}

      {/* Main Card Body */}
      <div style={{ padding: "7px 8px", display: "flex", flexDirection: "column", gap: 6 }}>
        {/* Header: Checkbox + Account Name + Calculated Qty + Max Risk */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onToggleSelect?.(account.accountKey)}
              style={{ width: 14, height: 14, accentColor: "#00F090", cursor: "pointer", margin: 0, flexShrink: 0 }}
              title={selected ? "Unselect from next fleet order" : "Select for next fleet order"}
            />
            <span
              style={{
                width: 7, height: 7, borderRadius: "50%", flexShrink: 0,
                background: account.isOnline === false ? "#475569" : dotColor,
                boxShadow: account.isOnline !== false ? `0 0 6px ${dotColor}` : "none",
              }}
              title={account.isOnline === false ? "Offline" : `Online (${account.pingMs || 0}ms)`}
            />
            <span style={{ fontWeight: 800, color: "#F1F5F9", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {account.accountName || account.accountId}
            </span>
            <span style={{ fontSize: 8, padding: "1px 4px", background: "#232F42", color: "#cbd5e1", fontWeight: 700, flexShrink: 0 }}>
              {account.platform}
            </span>
            {account.hasLiveSocket && (
              <span style={{ fontSize: 7, padding: "1px 4px", background: "rgba(0,240,144,0.16)", color: "#00F090", border: "1px solid rgba(0,240,144,0.35)", fontWeight: 800, flexShrink: 0 }}>
                WS
              </span>
            )}
          </div>

          {/* Stepper & Actual Exact Floored $ Risk */}
          <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
            <div style={{ display: "flex", alignItems: "center", border: "1px solid #232F42", background: "#0B0E14", height: 22 }}>
              <button
                type="button"
                onClick={() => onStepQty?.(account.accountKey, qty, -execSpec.stepQty, execSpec.stepQty)}
                style={{ width: 18, height: "100%", background: "none", border: "none", color: "#cbd5e1", cursor: "pointer", fontWeight: 800, padding: 0 }}
              >
                -
              </button>
              <span style={{ minWidth: 32, textAlign: "center", fontWeight: 800, color: qty > 0 ? "#00F090" : "#64748b", fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
                {qty}
              </span>
              <button
                type="button"
                onClick={() => onStepQty?.(account.accountKey, qty, execSpec.stepQty, execSpec.stepQty)}
                style={{ width: 18, height: "100%", background: "none", border: "none", color: "#cbd5e1", cursor: "pointer", fontWeight: 800, padding: 0 }}
              >
                +
              </button>
            </div>

            <div
              style={{ minWidth: 48, textAlign: "right", fontSize: 10, fontWeight: 800, color: dollarRisk > 0 ? "#FF3B69" : "#64748b", fontVariantNumeric: "tabular-nums" }}
              title={
                simpleMode === "flat_dollar" && targetRiskUsd > 0
                  ? `Exact floored risk at ${qty} ${execSpec.unitLabel}: ${fmtMoney(dollarRisk)} (Max RPT: ${fmtMoney(targetRiskUsd)})`
                  : undefined
              }
            >
              -{fmtMoney(dollarRisk).replace(".00", "")}
            </div>

            <span
              style={{
                fontSize: 8, fontWeight: 800, padding: "2px 4px",
                background: !selected ? "rgba(100,116,139,0.2)" : isCritical || qty <= 0 ? "rgba(255,59,105,0.2)" : "rgba(0,240,144,0.16)",
                color: !selected ? "#94a3b8" : isCritical || qty <= 0 ? "#FF3B69" : "#00F090",
                border: `1px solid ${!selected ? "#334155" : isCritical || qty <= 0 ? "rgba(255,59,105,0.4)" : "rgba(0,240,144,0.35)"}`,
              }}
            >
              {!selected ? "BENCH" : isCritical ? "LOCKED" : clamped ? "CLAMP" : "ARMED"}
            </span>
          </div>
        </div>

        {/* Fast Dollar RPT Control Strip + Instrument/Quote */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
            padding: "4px 6px",
            background: "#0B0E14",
            border: "1px solid rgba(35,47,66,0.8)",
            fontSize: 9,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <select
              value={simpleMode}
              onChange={(e) => handleModeSwitch(e.target.value)}
              style={{ height: 20, background: "#18202F", border: "1px solid #232F42", color: "#00D2FF", fontSize: 9, fontWeight: 800, fontFamily: "inherit", padding: "0 3px" }}
              title="Risk Sizing Type (Default: Dollar RPT)"
            >
              {SIMPLE_MODES.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>

            <div style={{ display: "inline-flex", alignItems: "center", background: "#111722", border: `1px solid ${shownParamVal !== "" ? "#00F09066" : "#232F42"}`, height: 20, padding: "0 4px", gap: 2 }}>
              <span style={{ color: "#00F090", fontWeight: 800 }}>
                {simpleMode === "flat_dollar" ? "$" : simpleMode === "flat_percent" ? "%" : "Qty"}
              </span>
              <input
                type="number"
                step="any"
                placeholder={placeholderVal}
                value={shownParamVal}
                onChange={(e) => handleRptInputChange(e.target.value)}
                style={{ width: 54, background: "transparent", border: "none", color: "#F1F5F9", fontSize: 10, fontWeight: 800, outline: "none", fontFamily: "inherit" }}
                title="Set exact max Risk Per Trade (floor-rounded down so actual SL never exceeds this limit)"
              />
            </div>

            {accHeat !== 1 && (
              <span style={{ padding: "1px 4px", fontSize: 8, fontWeight: 800, background: "rgba(245,158,11,0.16)", color: "#F59E0B" }}>
                ×{accHeat}
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 5, color: "#94a3b8", fontVariantNumeric: "tabular-nums" }}>
            <span>
              <b style={{ color: "#E1E2EB" }}>{execSpec.symbol}</b>
              {execSpec.accountQuote ? (
                <span style={{ color: "#00D2FF", marginLeft: 4 }}>
                  {fmtPrice(execSpec.accountQuote)}
                  {execSpec.effectiveBasis !== 0 ? ` (${execSpec.effectiveBasis >= 0 ? "+" : ""}${execSpec.effectiveBasis.toFixed(1)}p)` : ""}
                </span>
              ) : (
                <span style={{ color: "#62758F", marginLeft: 4 }}>${execSpec.dollarPerPoint}/pt</span>
              )}
              {hasManualOverride && <span style={{ color: "#F59E0B", marginLeft: 4 }}>[MAN]</span>}
            </span>

            <button
              type="button"
              onClick={() => setDrawerOpen((o) => !o)}
              style={{
                display: "inline-flex", alignItems: "center", gap: 3,
                height: 20, padding: "0 5px", fontSize: 8, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                background: drawerOpen ? "rgba(0,210,255,0.18)" : "#18202F",
                border: `1px solid ${drawerOpen ? "#00D2FF" : "#232F42"}`,
                color: drawerOpen ? "#00D2FF" : "#cbd5e1",
              }}
              title="Quick RPT buttons, Heat Scale & DD/Daily Limit Settings"
            >
              <SlidersHorizontal size={8} /> DD Limits
            </button>
          </div>
        </div>

        {/* Translated Chart Prices Row (when RR box active) */}
        {hasRrDrawing && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 9, color: "#cbd5e1", padding: "0 2px", fontVariantNumeric: "tabular-nums" }}>
            <span>
              E <b style={{ color: "#F1F5F9" }}>{fmtPrice(execSpec.entryPrice)}</b>{" · "}
              <span style={{ color: "#FF3B69" }}>SL {fmtPrice(execSpec.slPrice)}</span>{" · "}
              <span style={{ color: "#00F090" }}>TP {fmtPrice(execSpec.tpPrice)}</span>
            </span>
            <span style={{ color: "#62758F", fontSize: 8 }}>
              Eq ${metrics.equity.toLocaleString("en-US", { maximumFractionDigits: 0 })}
            </span>
          </div>
        )}

        {/* Dual Breach-Protection Progress Bars: (1) Max / Trailing DD + (2) Daily Loss Limit */}
        <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 3, borderTop: "1px solid rgba(35,47,66,0.6)" }}>
          {/* Bar 1: Max or Trailing DD Limit */}
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 9, color: "#94a3b8" }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <span
                  style={{
                    display: "inline-flex", alignItems: "center", gap: 2,
                    padding: "0px 4px", fontSize: 8, fontWeight: 800,
                    background: isTrailing && !metrics.trailingLocked ? "rgba(245,158,11,0.14)" : "rgba(35,47,66,0.7)",
                    color: isTrailing && !metrics.trailingLocked ? "#F59E0B" : metrics.trailingLocked ? "#00F090" : "#cbd5e1",
                  }}
                >
                  {isTrailing ? (metrics.trailingLocked ? <Lock size={7} /> : <Unlock size={7} />) : null}
                  {ddBadgeText}
                </span>
                <span>
                  Left <b style={{ color: ddColor }}>${metrics.ddRoom.toLocaleString("en-US", { maximumFractionDigits: 0 })}</b>
                  {" / "}
                  ${metrics.ddMax.toLocaleString("en-US", { maximumFractionDigits: 0 })}
                </span>
              </span>
              <span style={{ fontSize: 8, color: "#62758F" }}>
                Flr ${metrics.floor.toLocaleString("en-US", { maximumFractionDigits: 0 })} ({metrics.ddRoomPct}%)
              </span>
            </div>
            <div style={{ width: "100%", height: 4, background: "#0B0E14", overflow: "hidden" }}>
              <div style={{ height: "100%", width: `${metrics.ddRoomPct}%`, background: ddColor, transition: "width 0.2s ease" }} />
            </div>
          </div>

          {/* Bar 2: Daily Loss Limit (when enabled) */}
          {metrics.dailyCap > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 9, color: "#94a3b8" }}>
                <span>
                  <b style={{ color: "#cbd5e1", fontSize: 8 }}>DAILY LIMIT:</b>{" "}
                  Left <b style={{ color: dailyColor }}>${metrics.dailyRoom.toLocaleString("en-US", { maximumFractionDigits: 0 })}</b>
                  {" / "}
                  ${metrics.dailyCap.toLocaleString("en-US", { maximumFractionDigits: 0 })}
                </span>
                <span style={{ fontSize: 8, color: "#62758F" }}>
                  Used ${metrics.dailyUsedUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })} ({metrics.dailyRoomPct}%)
                </span>
              </div>
              <div style={{ width: "100%", height: 4, background: "#0B0E14", overflow: "hidden" }}>
                <div style={{ height: "100%", width: `${metrics.dailyRoomPct}%`, background: dailyColor, transition: "width 0.2s ease" }} />
              </div>
            </div>
          )}
        </div>

        {/* Expandable Inline Drawer: Quick $ RPT Presets + Scale + Simple DD Limits */}
        {drawerOpen && (
          <InlineAccountDrawer
            account={account}
            metrics={metrics}
            simpleMode={simpleMode}
            accHeat={accHeat}
            onModeSwitch={handleModeSwitch}
            onRptInputChange={handleRptInputChange}
            onQuickUpdateAccount={onQuickUpdateAccount}
          />
        )}
      </div>
    </div>
  );
}

function InlineAccountDrawer({
  account,
  metrics,
  simpleMode,
  accHeat,
  onModeSwitch,
  onRptInputChange,
  onQuickUpdateAccount,
}) {
  return (
    <div style={{ padding: "6px 7px", background: "#0B0E14", border: "1px solid #00D2FF55", display: "flex", flexDirection: "column", gap: 6, fontSize: 9 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 3, flexWrap: "wrap" }}>
          <span style={{ fontSize: 8, color: "#62758F", fontWeight: 700 }}>QUICK $:</span>
          {QUICK_RPT_DOLLARS.map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => {
                onModeSwitch("flat_dollar");
                onRptInputChange(String(v));
              }}
              style={{
                padding: "2px 5px", fontSize: 8, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                background: simpleMode === "flat_dollar" && Number(account.customRiskValue) === v ? "#00F090" : "#18202F",
                color: simpleMode === "flat_dollar" && Number(account.customRiskValue) === v ? "#0B0E14" : "#cbd5e1",
                border: "1px solid #232F42",
              }}
            >
              ${v}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
          {[0.5, 1, 1.5, 2].map((h) => (
            <button
              key={h}
              type="button"
              onClick={() => onQuickUpdateAccount?.(account.accountKey, { riskMultiplier: h, customQtyOverride: null })}
              style={{
                padding: "2px 4px", fontSize: 8, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                background: accHeat === h ? "#00D2FF" : "#18202F",
                color: accHeat === h ? "#0B0E14" : "#94a3b8",
                border: "1px solid #232F42",
              }}
            >
              {h}x
            </button>
          ))}
          {account.platform === "NT8" && (
            <button
              type="button"
              onClick={() => onQuickUpdateAccount?.(account.accountKey, { contractPreference: account.contractPreference === "MINI" ? "MICRO" : "MINI", customQtyOverride: null })}
              style={{ padding: "2px 5px", background: "#18202F", border: "1px solid #c084fc66", color: "#c084fc", fontSize: 8, fontWeight: 800, cursor: "pointer", fontFamily: "inherit" }}
            >
              {account.contractPreference === "MINI" ? "MINI" : "MICRO"}
            </button>
          )}
        </div>
      </div>

      {/* Direct Editable DD Limits (No prop templates needed) */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 5, paddingTop: 4, borderTop: "1px solid #18202F" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 7, color: "#94a3b8" }}>DD TYPE</span>
          <select
            value={account.customDdType || metrics.ddType}
            onChange={(e) => onQuickUpdateAccount?.(account.accountKey, { customDdType: e.target.value })}
            style={{ height: 20, padding: "0 3px", background: "#111722", border: "1px solid #232F42", color: "#F59E0B", fontSize: 8, fontFamily: "inherit" }}
          >
            <option value="static">Static DD</option>
            <option value="trailing_intraday">Trailing Intraday</option>
            <option value="trailing_eod">Trailing EOD</option>
          </select>
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 7, color: "#94a3b8" }}>MAX DD ($)</span>
          <input
            type="number"
            placeholder={String(metrics.ddMax)}
            value={account.customMaxDdUsd ?? ""}
            onChange={(e) => onQuickUpdateAccount?.(account.accountKey, { customMaxDdUsd: e.target.value === "" ? null : Number(e.target.value) })}
            style={{ height: 20, padding: "0 4px", background: "#111722", border: "1px solid #232F42", color: "#FF3B69", fontSize: 9, fontFamily: "inherit" }}
          />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 7, color: "#94a3b8" }}>DAILY LIMIT ($)</span>
          <input
            type="number"
            placeholder={metrics.dailyCap > 0 ? String(metrics.dailyCap) : "0 (Off)"}
            value={account.customDailyLimitUsd ?? ""}
            onChange={(e) => onQuickUpdateAccount?.(account.accountKey, { customDailyLimitUsd: e.target.value === "" ? null : Number(e.target.value) })}
            style={{ height: 20, padding: "0 4px", background: "#111722", border: "1px solid #232F42", color: "#00D2FF", fontSize: 9, fontFamily: "inherit" }}
          />
        </label>
      </div>
    </div>
  );
}
