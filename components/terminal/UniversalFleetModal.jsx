"use client";

import { useState } from "react";
import {
  X,
  Zap,
  AlertTriangle,
  Shield,
  Scissors,
  Sliders,
  Link2,
  TrendingUp,
  TrendingDown,
  Search,
  LayoutGrid,
  Table2,
  CheckSquare,
  Square,
  HeartPulse,
  BookmarkCheck,
  Clock,
} from "lucide-react";
import AccountRiskCard from "./AccountRiskCard";
import { RISK_MODELS } from "../../lib/execution/riskModels";
import { formatUtcHourLabel } from "../../lib/execution/structuralAnchors";

function fmtMoney(v, withSign = false) {
  const n = Number(v || 0);
  const abs = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n < 0) return `-$${abs}`;
  return (withSign && n > 0 ? "+$" : "$") + abs;
}

function fmtPx(p) {
  const n = Number(p || 0);
  if (!Number.isFinite(n) || n <= 0) return "-";
  if (n >= 100) return n.toFixed(2);
  if (n >= 10) return n.toFixed(2);
  return n.toFixed(5);
}

export default function UniversalFleetModal({
  symbol,
  livePrice,
  instSpec,
  rrSetup,
  effectiveSetup,
  entryMode,
  setEntryMode,
  priceSyncMode,
  setPriceSyncMode,
  anchorMode = "structural",
  setAnchorMode,
  globalHeatMultiplier = 1.0,
  setGlobalHeatMultiplier,
  activePreset,
  onQuickSwitchGlobalModel,
  onQuickUpdateAccount,
  presets,
  activePresetId,
  setActivePresetId,
  allTickets,
  filteredTickets,
  fleetStats,
  searchQuery,
  setSearchQuery,
  filterPlatform,
  setFilterPlatform,
  filterPhase,
  setFilterPhase,
  onToggleSelect,
  onBulkSelectVisible,
  onBulkSelectHealthy,
  onStepQty,
  onFleetManagement,
  onTransmitFleet,
  spawnOrSetRatioRR,
  openRiskConfig,
  busyAction,
  transmitDisabled,
  transmitLabel,
  onClose,
}) {
  const [viewMode, setViewMode] = useState("table"); // "grid" | "table"

  const counts = {
    all: allTickets.length,
    mt5: allTickets.filter((t) => t.account.platform === "MT5").length,
    nt8: allTickets.filter((t) => t.account.platform === "NT8").length,
    funded: allTickets.filter((t) => t.metrics.healthState === "funded_healthy" || t.account.accountType === "funded").length,
    eval: allTickets.filter((t) => t.account.accountType !== "funded" && t.metrics.healthState !== "funded_healthy").length,
    armed: allTickets.filter((t) => t.account.selected && t.qty > 0 && !t.blockedReason).length,
    live: allTickets.filter((t) => (t.account.positions?.length || 0) > 0).length,
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 210,
        background: "rgba(5, 8, 14, 0.88)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "10px",
        fontFamily: "var(--mono, 'JetBrains Mono', monospace)",
        color: "#E1E2EB",
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 1460,
          height: "94dvh",
          background: "#0B0E14",
          border: "1px solid #232F42",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxShadow: "0 20px 60px rgba(0,0,0,0.7)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 1. TOP COMMAND HEADER */}
        <div
          style={{
            padding: "10px 14px",
            background: "#111722",
            borderBottom: "1px solid #232F42",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 10,
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#00F090", boxShadow: "0 0 8px #00F090" }} />
            <span style={{ fontSize: 13, fontWeight: 900, letterSpacing: 0.5, color: "#F1F5F9" }}>
              UNIVERSAL MULTI-PLATFORM FLEET COCKPIT
            </span>
            <span style={{ padding: "2px 7px", fontSize: 10, fontWeight: 800, background: "rgba(0,210,255,0.12)", border: "1px solid rgba(0,210,255,0.3)", color: "#00D2FF" }}>
              CHART FEED: {instSpec.canon} @ {fmtPx(livePrice)}
            </span>
            <span style={{ padding: "2px 7px", fontSize: 10, fontWeight: 800, background: "rgba(0,240,144,0.12)", border: "1px solid rgba(0,240,144,0.35)", color: "#00F090" }}>
              {fleetStats.armedCount} / {allTickets.length} ARMED
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {/* Preset Quick Switch */}
            <div style={{ display: "flex", alignItems: "center", gap: 4, background: "#18202F", border: "1px solid #232F42", padding: "2px 6px", height: 28 }}>
              <BookmarkCheck size={12} color="#00F090" />
              <select
                value={activePresetId}
                onChange={(e) => setActivePresetId(e.target.value)}
                style={{ background: "transparent", border: "none", color: "#F1F5F9", fontSize: 10, fontFamily: "inherit", outline: "none" }}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id} style={{ background: "#111722" }}>{p.name}</option>
                ))}
              </select>
            </div>

            {/* Auto Quote Price Translation Toggle */}
            <button
              type="button"
              onClick={() => setPriceSyncMode((m) => (m === "auto" ? "manual" : "auto"))}
              style={{
                height: 28, padding: "0 9px", fontSize: 10, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                background: priceSyncMode === "auto" ? "rgba(0,210,255,0.14)" : "rgba(245,158,11,0.14)",
                border: `1px solid ${priceSyncMode === "auto" ? "#00D2FF" : "#F59E0B"}`,
                color: priceSyncMode === "auto" ? "#00D2FF" : "#F59E0B",
              }}
              title="Auto translates Chart CFD prices using each MT5/NT8 account's own live market quote delta"
            >
              {priceSyncMode === "auto" ? "PRICE SYNC: AUTO LIVE QUOTES" : "PRICE SYNC: MANUAL BASIS"}
            </button>

            {/* Structural Candle & Hourly Offset Mode Toggle */}
            {setAnchorMode && (
              <button
                type="button"
                onClick={() => setAnchorMode((m) => (m === "structural" ? "live_flat" : "structural"))}
                style={{
                  height: 28, padding: "0 9px", fontSize: 10, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                  background: anchorMode === "structural" ? "rgba(0,240,144,0.14)" : "#18202F",
                  border: `1px solid ${anchorMode === "structural" ? "#00F090" : "#232F42"}`,
                  color: anchorMode === "structural" ? "#00F090" : "#94a3b8",
                }}
                title="Match Chart Entry/SL/TP to exact broker candle High/Low/Open/Close + per-hour VPS offset ledger"
              >
                {anchorMode === "structural" ? "LEVELS: CANDLE H/L + HOURLY" : "LEVELS: FLAT LIVE OFFSET"}
              </button>
            )}

            {/* Grid vs Matrix Table vs Hourly Offsets Toggle */}
            <div style={{ display: "flex", border: "1px solid #232F42", background: "#18202F", height: 28 }}>
              <button
                type="button"
                onClick={() => setViewMode("table")}
                style={{
                  padding: "0 9px", border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 10, fontWeight: 800,
                  background: viewMode === "table" ? "#232F42" : "transparent",
                  color: viewMode === "table" ? "#00F090" : "#94a3b8",
                  display: "inline-flex", alignItems: "center", gap: 4,
                }}
              >
                <Table2 size={12} /> MATRIX
              </button>
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                style={{
                  padding: "0 9px", border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 10, fontWeight: 800,
                  background: viewMode === "grid" ? "#232F42" : "transparent",
                  color: viewMode === "grid" ? "#00F090" : "#94a3b8",
                  display: "inline-flex", alignItems: "center", gap: 4,
                }}
              >
                <LayoutGrid size={12} /> CARDS
              </button>
              <button
                type="button"
                onClick={() => setViewMode("offsets")}
                style={{
                  padding: "0 9px", border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 10, fontWeight: 800,
                  background: viewMode === "offsets" ? "#232F42" : "transparent",
                  color: viewMode === "offsets" ? "#00D2FF" : "#94a3b8",
                  display: "inline-flex", alignItems: "center", gap: 4,
                }}
                title="Inspect hourly VPS-vs-Account offsets across 24h UTC"
              >
                <Clock size={12} /> HOURLY OFFSETS
              </button>
            </div>

            <button
              type="button"
              onClick={openRiskConfig}
              style={{
                height: 28, padding: "0 10px", background: "#18202F", border: "1px solid #232F42",
                color: "#E1E2EB", fontSize: 10, fontWeight: 800, cursor: "pointer",
                display: "inline-flex", alignItems: "center", gap: 5, fontFamily: "inherit",
              }}
            >
              <Sliders size={12} color="#00D2FF" /> RISK MATRIX
            </button>

            <button
              type="button"
              onClick={onClose}
              style={{
                height: 28, width: 28, background: "#18202F", border: "1px solid #232F42",
                color: "#94a3b8", cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center",
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* 2. CHART RR SYNC + FAST BULK FILTER STRIP */}
        <div
          style={{
            padding: "8px 14px",
            background: "#111722",
            borderBottom: "1px solid #232F42",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            flexShrink: 0,
          }}
        >
          {/* Row A: Live RR Setup + Entry Type + Quick Actions */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 11 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 800, color: rrSetup.hasDrawing ? "#00D2FF" : "#F59E0B" }}>
                <Link2 size={13} color={rrSetup.hasDrawing ? "#00F090" : "#F59E0B"} />
                {rrSetup.hasDrawing ? `CHART RR ARMED (${effectiveSetup.side} · 1:${effectiveSetup.ratio.toFixed(2)}R)` : "NO RR BOX ON CHART"}
              </span>
              <span style={{ fontVariantNumeric: "tabular-nums" }}>
                Chart E <b style={{ color: "#F1F5F9" }}>{fmtPx(effectiveSetup.entryPrice)}</b>{" · "}
                SL <b style={{ color: "#FF3B69" }}>{fmtPx(effectiveSetup.slPrice)}</b>{" · "}
                TP <b style={{ color: "#00F090" }}>{fmtPx(effectiveSetup.tpPrice)}</b>{" · "}
                Stop <b style={{ color: "#cbd5e1" }}>{effectiveSetup.stopDist.toFixed(2)}p</b>
              </span>

              <div style={{ display: "flex", border: "1px solid #232F42", background: "#0B0E14" }}>
                <button
                  type="button"
                  onClick={() => setEntryMode("MARKET")}
                  style={{
                    padding: "3px 9px", fontSize: 10, fontWeight: 800, border: "none", cursor: "pointer", fontFamily: "inherit",
                    background: entryMode === "MARKET" ? "#00F090" : "transparent",
                    color: entryMode === "MARKET" ? "#0B0E14" : "#94a3b8",
                  }}
                >
                  MARKET
                </button>
                <button
                  type="button"
                  onClick={() => setEntryMode("LIMIT")}
                  style={{
                    padding: "3px 9px", fontSize: 10, fontWeight: 800, border: "none", cursor: "pointer", fontFamily: "inherit",
                    background: entryMode === "LIMIT" ? "#00D2FF" : "transparent",
                    color: entryMode === "LIMIT" ? "#0B0E14" : "#94a3b8",
                  }}
                >
                  LIMIT
                </button>
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => spawnOrSetRatioRR("spawn", { side: "BUY", ratio: 1.5, entryPrice: livePrice })}
                style={{ padding: "4px 8px", fontSize: 10, fontWeight: 800, background: "rgba(0,240,144,0.12)", border: "1px solid rgba(0,240,144,0.35)", color: "#00F090", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit" }}
              >
                <TrendingUp size={11} /> +Long RR
              </button>
              <button
                type="button"
                onClick={() => spawnOrSetRatioRR("spawn", { side: "SELL", ratio: 1.5, entryPrice: livePrice })}
                style={{ padding: "4px 8px", fontSize: 10, fontWeight: 800, background: "rgba(255,59,105,0.12)", border: "1px solid rgba(255,59,105,0.35)", color: "#FF3B69", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit" }}
              >
                <TrendingDown size={11} /> +Short RR
              </button>
              {rrSetup.hasDrawing && [1.5, 2, 3].map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => spawnOrSetRatioRR("update", { id: rrSetup.id, ratio: r })}
                  style={{
                    padding: "4px 7px", fontSize: 10, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                    background: Math.abs(effectiveSetup.ratio - r) < 0.08 ? "#232F42" : "#0B0E14",
                    border: "1px solid #232F42", color: "#cbd5e1",
                  }}
                >
                  {r}R
                </button>
              ))}
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => onFleetManagement("fleet_be_sl", null, filteredTickets.map((t) => t.account.accountKey))}
                style={{ padding: "4px 9px", fontSize: 10, fontWeight: 800, background: "#18202F", border: "1px solid #232F42", color: "#E1E2EB", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit" }}
              >
                <Shield size={11} color="#00F090" /> VISIBLE BE SL
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => onFleetManagement("fleet_partial_tp", null, filteredTickets.map((t) => t.account.accountKey))}
                style={{ padding: "4px 9px", fontSize: 10, fontWeight: 800, background: "#18202F", border: "1px solid #232F42", color: "#F59E0B", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit" }}
              >
                <Scissors size={11} /> VISIBLE &frac12; TP
              </button>
            </div>
          </div>

          {/* Structural Candle Match Strip + Global 1-Click Plan Switcher & Heat Scale */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", padding: "4px 8px", background: "#0B0E14", border: "1px solid #232F42", fontSize: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span style={{ color: "#00F090", fontWeight: 800, fontSize: 9 }}>GLOBAL MODEL:</span>
              {RISK_MODELS.map((rm) => {
                const active = activePreset?.riskModel === rm.id;
                return (
                  <button
                    key={rm.id}
                    type="button"
                    onClick={() => onQuickSwitchGlobalModel?.(rm.id)}
                    style={{
                      padding: "2px 6px", fontSize: 9, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                      background: active ? "rgba(0,240,144,0.16)" : "#18202F",
                      border: `1px solid ${active ? "#00F090" : "#232F42"}`,
                      color: active ? "#00F090" : "#94a3b8",
                    }}
                  >
                    {rm.short}
                  </button>
                );
              })}
            </div>

            {setGlobalHeatMultiplier && (
              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <span style={{ color: "#62758F", fontSize: 9, fontWeight: 800 }}>FLEET HEAT:</span>
                {[0.25, 0.5, 1.0, 1.5, 2.0].map((hm) => (
                  <button
                    key={hm}
                    type="button"
                    onClick={() => setGlobalHeatMultiplier(hm)}
                    style={{
                      padding: "2px 6px", fontSize: 9, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                      background: globalHeatMultiplier === hm ? "#00D2FF" : "#18202F",
                      color: globalHeatMultiplier === hm ? "#0B0E14" : "#cbd5e1",
                      border: `1px solid ${globalHeatMultiplier === hm ? "#00D2FF" : "#232F42"}`,
                    }}
                  >
                    {hm}x
                  </button>
                ))}
              </div>
            )}
          </div>

          {rrSetup.hasDrawing && rrSetup.structuralAnchors && (
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "4px 8px", background: "#0B0E14", border: "1px solid #232F42", fontSize: 10 }}>
              <span style={{ color: "#00D2FF", fontWeight: 800 }}>STRUCTURAL ANCHORS ({rrSetup.structuralAnchors.tf}):</span>
              {[
                { label: "ENTRY", a: rrSetup.structuralAnchors.entry, color: "#F1F5F9" },
                { label: "SL", a: rrSetup.structuralAnchors.sl, color: "#FF3B69" },
                { label: "TP", a: rrSetup.structuralAnchors.tp, color: "#00F090" },
              ].map(({ label, a, color }) => (
                <span key={label} style={{ color: "#94a3b8" }}>
                  <b style={{ color }}>{label}:</b>{" "}
                  {a?.matched
                    ? `${a.field} @ ${formatUtcHourLabel(a.timeUtc)} UTC (${a.padPts >= 0 ? "+" : ""}${a.padPts.toFixed(2)}p)`
                    : a?.timeUtc
                    ? `Gap / Live ${formatUtcHourLabel(a.timeUtc)} UTC`
                    : "RAW"}
                </span>
              ))}
            </div>
          )}

          {/* Row B: Fast Search + Cohort Filters + Bulk Arm Buttons */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 5, background: "#0B0E14", border: "1px solid #232F42", padding: "0 8px", height: 26 }}>
                <Search size={12} color="#62758F" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter account / broker / firm..."
                  style={{ background: "transparent", border: "none", color: "#F1F5F9", fontSize: 10, width: 175, outline: "none", fontFamily: "inherit" }}
                />
              </div>

              {[
                { id: "ALL", label: `ALL (${counts.all})` },
                { id: "MT5", label: `MT5 CFD (${counts.mt5})` },
                { id: "NT8", label: `NT8 FUT (${counts.nt8})` },
              ].map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setFilterPlatform(chip.id)}
                  style={{
                    height: 26, padding: "0 8px", fontSize: 9, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                    background: filterPlatform === chip.id ? "rgba(0,210,255,0.16)" : "#18202F",
                    border: `1px solid ${filterPlatform === chip.id ? "#00D2FF" : "#232F42"}`,
                    color: filterPlatform === chip.id ? "#00D2FF" : "#94a3b8",
                  }}
                >
                  {chip.label}
                </button>
              ))}

              {[
                { id: "ALL", label: "ALL PHASES" },
                { id: "FUNDED", label: `FUNDED (${counts.funded})` },
                { id: "EVAL", label: `EVAL (${counts.eval})` },
                { id: "ARMED", label: `ARMED (${counts.armed})` },
                { id: "LIVE", label: `OPEN POS (${counts.live})` },
              ].map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setFilterPhase(chip.id)}
                  style={{
                    height: 26, padding: "0 8px", fontSize: 9, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                    background: filterPhase === chip.id ? "rgba(0,240,144,0.14)" : "#18202F",
                    border: `1px solid ${filterPhase === chip.id ? "#00F090" : "#232F42"}`,
                    color: filterPhase === chip.id ? "#00F090" : "#94a3b8",
                  }}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
              <button
                type="button"
                onClick={() => onBulkSelectVisible(true)}
                style={{ height: 26, padding: "0 8px", fontSize: 9, fontWeight: 800, background: "rgba(0,240,144,0.12)", border: "1px solid rgba(0,240,144,0.35)", color: "#00F090", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit" }}
              >
                <CheckSquare size={11} /> ARM VISIBLE ({filteredTickets.length})
              </button>
              <button
                type="button"
                onClick={onBulkSelectHealthy}
                style={{ height: 26, padding: "0 8px", fontSize: 9, fontWeight: 800, background: "#18202F", border: "1px solid #00D2FF55", color: "#00D2FF", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit" }}
                title="Arm healthy visible accounts only & skip critical DD"
              >
                <HeartPulse size={11} /> ARM HEALTHY
              </button>
              <button
                type="button"
                onClick={() => onBulkSelectVisible(false)}
                style={{ height: 26, padding: "0 8px", fontSize: 9, fontWeight: 800, background: "#18202F", border: "1px solid #232F42", color: "#94a3b8", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit" }}
              >
                <Square size={11} /> BENCH VISIBLE
              </button>
            </div>
          </div>
        </div>

        {/* 3. MULTI-ACCOUNT EXECUTION BODY (GRID OR MATRIX TABLE) */}
        <div style={{ flex: 1, overflowY: "auto", padding: 12 }}>
          {filteredTickets.length === 0 ? (
            <div style={{ padding: 40, textAlign: "center", border: "1px dashed #232F42", color: "#94a3b8" }}>
              No accounts match your current filter.
            </div>
          ) : viewMode === "offsets" ? (
            <div style={{ overflowX: "auto", border: "1px solid #232F42", background: "#111722" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
                <thead>
                  <tr style={{ background: "#18202F", borderBottom: "1px solid #232F42", textAlign: "left", color: "#94a3b8", fontSize: 9 }}>
                    <th style={{ padding: "8px 8px" }}>ACCOUNT</th>
                    <th style={{ padding: "8px 8px" }}>NATIVE SYMBOL</th>
                    <th style={{ padding: "8px 8px" }}>LIVE OFFSET vs VPS</th>
                    <th style={{ padding: "8px 8px" }}>E / SL / TP APPLIED OFFSETS</th>
                    <th style={{ padding: "8px 8px" }}>RECENT UTC HOURLY CURVE (Account - VPS Feed)</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTickets.map((t) => {
                    const { account, execSpec } = t;
                    const symKey = Object.keys(account.hourlyOffsets || {}).find((k) =>
                      k === execSpec.symbol.split(" ")[0] || k === instSpec.canon
                    );
                    const ledger = symKey ? account.hourlyOffsets[symKey] : null;
                    const hours = Array.isArray(ledger?.recentHours) ? ledger.recentHours.slice(0, 8) : [];
                    return (
                      <tr key={account.accountKey} style={{ borderBottom: "1px solid rgba(35,47,66,0.65)" }}>
                        <td style={{ padding: "8px" }}>
                          <div style={{ fontWeight: 800, color: "#F1F5F9" }}>{account.accountName || account.accountId}</div>
                          <div style={{ fontSize: 9, color: "#62758F" }}>{account.platform} &bull; {account.brokerOrConnection}</div>
                        </td>
                        <td style={{ padding: "8px", fontWeight: 800, color: "#E1E2EB" }}>{execSpec.symbol}</td>
                        <td style={{ padding: "8px", color: "#00D2FF", fontWeight: 800 }}>
                          {execSpec.autoBasis >= 0 ? "+" : ""}{Number(execSpec.autoBasis || 0).toFixed(2)}p
                        </td>
                        <td style={{ padding: "8px", fontSize: 10 }}>
                          <span style={{ color: "#cbd5e1" }}>
                            E {execSpec.entryOffsetUsed >= 0 ? "+" : ""}{Number(execSpec.entryOffsetUsed || 0).toFixed(1)}p
                            {" · "}
                            SL {execSpec.slOffsetUsed >= 0 ? "+" : ""}{Number(execSpec.slOffsetUsed || 0).toFixed(1)}p
                            {" · "}
                            TP {execSpec.tpOffsetUsed >= 0 ? "+" : ""}{Number(execSpec.tpOffsetUsed || 0).toFixed(1)}p
                          </span>
                          <div style={{ fontSize: 9, color: "#62758F" }}>Source: {execSpec.offsetSource || execSpec.priceSource}</div>
                        </td>
                        <td style={{ padding: "8px" }}>
                          {hours.length > 0 ? (
                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                              {hours.map((h) => (
                                <span
                                  key={h.hourUtcSec}
                                  style={{ padding: "2px 6px", fontSize: 9, background: "#0B0E14", border: "1px solid #232F42", color: "#cbd5e1" }}
                                  title={`Min ${h.minOffset?.toFixed(2)} / Max ${h.maxOffset?.toFixed(2)} (${h.samples} samples)`}
                                >
                                  <b style={{ color: "#00F090" }}>{String(h.utcHour).padStart(2, "0")}h:</b>{" "}
                                  {h.avgOffset >= 0 ? "+" : ""}{h.avgOffset.toFixed(2)}p
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span style={{ fontSize: 9, color: "#62758F" }}>
                              Collecting hourly VPS offset samples as sync heartbeats run...
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : viewMode === "grid" ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(325px, 1fr))", gap: 10 }}>
              {filteredTickets.map((ticket) => (
                <AccountRiskCard
                  key={ticket.account.accountKey}
                  ticket={ticket}
                  currentPrice={effectiveSetup.entryPrice}
                  hasRrDrawing={rrSetup.hasDrawing}
                  globalPreset={activePreset}
                  onToggleSelect={onToggleSelect}
                  onStepQty={onStepQty}
                  onQuickUpdateAccount={onQuickUpdateAccount}
                  onAccountBeSl={(k) => onFleetManagement("account_be_sl", k)}
                  onAccountPartialTp={(k) => onFleetManagement("account_partial_tp", k)}
                  onAccountFlatten={(k) => onFleetManagement("account_flatten", k)}
                  busy={Boolean(busyAction)}
                />
              ))}
            </div>
          ) : (
            <div style={{ overflowX: "auto", border: "1px solid #232F42", background: "#111722" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
                <thead>
                  <tr style={{ background: "#18202F", borderBottom: "1px solid #232F42", textAlign: "left", color: "#94a3b8", fontSize: 9 }}>
                    <th style={{ padding: "8px 8px" }}>ARM</th>
                    <th style={{ padding: "8px 8px" }}>ACCOUNT / BROKER</th>
                    <th style={{ padding: "8px 8px" }}>PLAT / PHASE</th>
                    <th style={{ padding: "8px 8px" }}>INST &amp; LIVE QUOTE</th>
                    <th style={{ padding: "8px 8px" }}>TRANSLATED E / SL / TP</th>
                    <th style={{ padding: "8px 8px" }}>MODEL</th>
                    <th style={{ padding: "8px 8px" }}>QTY STEPPER</th>
                    <th style={{ padding: "8px 8px", textAlign: "right" }}>RISK $</th>
                    <th style={{ padding: "8px 8px", textAlign: "right" }}>DD ROOM</th>
                    <th style={{ padding: "8px 8px", textAlign: "right" }}>OPEN P&amp;L / CTRL</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTickets.map((t) => {
                    const { account, metrics, execSpec, effectiveModel, qty, dollarRisk, clamped, blockedReason } = t;
                    const selected = Boolean(account.selected);
                    const isCritical = metrics.healthState === "critical_dd" || blockedReason === "DD_SAFETY_CLAMP";
                    const isFunded = metrics.healthState === "funded_healthy";
                    const isNearPass = metrics.healthState === "near_pass";
                    const pos = Array.isArray(account.positions) && account.positions[0];
                    const openPnl = (account.positions || []).reduce((s, p) => s + Number(p.profit || 0), 0);
                    const modelLabel = RISK_MODELS.find((m) => m.id === effectiveModel)?.short || effectiveModel;

                    return (
                      <tr
                        key={account.accountKey}
                        style={{
                          borderBottom: "1px solid rgba(35,47,66,0.65)",
                          background: isCritical
                            ? "rgba(127,29,29,0.16)"
                            : !selected && !pos
                            ? "rgba(11,14,20,0.45)"
                            : "transparent",
                          opacity: !selected && !pos ? 0.6 : 1,
                        }}
                      >
                        <td style={{ padding: "7px 8px" }}>
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => onToggleSelect?.(account.accountKey)}
                            style={{ width: 14, height: 14, accentColor: "#00F090", cursor: "pointer" }}
                          />
                        </td>
                        <td style={{ padding: "7px 8px" }}>
                          <div style={{ fontWeight: 800, color: "#F1F5F9" }}>{account.accountName || account.accountId}</div>
                          <div style={{ fontSize: 9, color: "#62758F" }}>{account.brokerOrConnection}</div>
                        </td>
                        <td style={{ padding: "7px 8px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                            <span style={{ fontSize: 9, padding: "1px 4px", background: "#232F42", color: "#cbd5e1", fontWeight: 700 }}>
                              {account.platform}
                            </span>
                            <span
                              style={{
                                fontSize: 9, padding: "1px 4px", fontWeight: 800,
                                background: isFunded ? "rgba(0,240,144,0.14)" : isNearPass ? "rgba(245,158,11,0.16)" : "rgba(0,210,255,0.12)",
                                color: isFunded ? "#00F090" : isNearPass ? "#F59E0B" : "#00D2FF",
                              }}
                            >
                              {isFunded ? "FUNDED" : isNearPass ? `${metrics.targetPct}%` : "EVAL"}
                            </span>
                          </div>
                        </td>
                        <td style={{ padding: "7px 8px" }}>
                          <div style={{ fontWeight: 800, color: "#E1E2EB" }}>
                            {execSpec.symbol} <span style={{ fontSize: 9, color: "#62758F" }}>(${execSpec.dollarPerPoint}/pt)</span>
                          </div>
                          <div style={{ fontSize: 9, color: execSpec.accountQuote ? "#00D2FF" : "#62758F" }}>
                            {execSpec.accountQuote
                              ? `${fmtPx(execSpec.accountQuote)} (${execSpec.effectiveBasis >= 0 ? "+" : ""}${execSpec.effectiveBasis.toFixed(1)}p)`
                              : execSpec.effectiveBasis !== 0
                              ? `Manual ${execSpec.effectiveBasis >= 0 ? "+" : ""}${execSpec.effectiveBasis.toFixed(1)}p`
                              : "Chart Feed"}
                          </div>
                        </td>
                        <td style={{ padding: "7px 8px", fontSize: 10 }}>
                          {rrSetup.hasDrawing ? (
                            <div>
                              <span>
                                <b style={{ color: "#F1F5F9" }}>{fmtPx(execSpec.entryPrice)}</b>{" / "}
                                <span style={{ color: "#FF3B69" }}>{fmtPx(execSpec.slPrice)}</span>{" / "}
                                <span style={{ color: "#00F090" }}>{fmtPx(execSpec.tpPrice)}</span>
                              </span>
                              <div style={{ fontSize: 8, color: "#62758F" }}>
                                {execSpec.offsetSource === "hourly_exact" || execSpec.offsetSource === "hourly_tod"
                                  ? `Hourly E:${execSpec.entryOffsetUsed} SL:${execSpec.slOffsetUsed} TP:${execSpec.tpOffsetUsed}`
                                  : execSpec.priceSource}
                              </div>
                            </div>
                          ) : (
                            <span style={{ color: "#62758F" }}>Draw RR on chart</span>
                          )}
                        </td>
                        <td style={{ padding: "7px 8px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
                            <select
                              value={account.riskModelOverride || "inherit"}
                              onChange={(e) =>
                                onQuickUpdateAccount?.(account.accountKey, {
                                  riskModelOverride: e.target.value,
                                  customQtyOverride: null,
                                })
                              }
                              style={{
                                height: 22,
                                padding: "0 4px",
                                background: "#0B0E14",
                                border: `1px solid ${account.riskModelOverride && account.riskModelOverride !== "inherit" ? "#00D2FF66" : "#232F42"}`,
                                color: "#00D2FF",
                                fontSize: 9,
                                fontFamily: "inherit",
                                maxWidth: 105,
                              }}
                            >
                              <option value="inherit">Inherit ({RISK_MODELS.find((m) => m.id === activePreset?.riskModel)?.short || "Global"})</option>
                              {RISK_MODELS.map((rm) => (
                                <option key={rm.id} value={rm.id}>{rm.short}</option>
                              ))}
                            </select>
                            <input
                              type="number"
                              step="any"
                              placeholder={RISK_MODELS.find((m) => m.id === effectiveModel)?.unit || "Val"}
                              value={account.customRiskValue ?? ""}
                              onChange={(e) =>
                                onQuickUpdateAccount?.(account.accountKey, {
                                  customRiskValue: e.target.value === "" ? null : Number(e.target.value),
                                  customQtyOverride: null,
                                })
                              }
                              style={{
                                width: 48,
                                height: 22,
                                padding: "0 4px",
                                background: "#0B0E14",
                                border: "1px solid #232F42",
                                color: "#F1F5F9",
                                fontSize: 9,
                                fontFamily: "inherit",
                              }}
                              title={`Custom risk parameter (${RISK_MODELS.find((m) => m.id === effectiveModel)?.unit || ""})`}
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const cur = Number(account.riskMultiplier || 1);
                                const next = cur === 1 ? 0.5 : cur === 0.5 ? 2 : 1;
                                onQuickUpdateAccount?.(account.accountKey, { riskMultiplier: next, customQtyOverride: null });
                              }}
                              style={{
                                height: 22,
                                padding: "0 4px",
                                background: Number(account.riskMultiplier || 1) !== 1 ? "rgba(245,158,11,0.18)" : "#0B0E14",
                                border: "1px solid #232F42",
                                color: Number(account.riskMultiplier || 1) !== 1 ? "#F59E0B" : "#94a3b8",
                                fontSize: 9,
                                fontWeight: 800,
                                cursor: "pointer",
                                fontFamily: "inherit",
                              }}
                              title="Cycle account heat multiplier (1x -> 0.5x -> 2x)"
                            >
                              {Number(account.riskMultiplier || 1)}x
                            </button>
                          </div>
                        </td>
                        <td style={{ padding: "7px 8px" }}>
                          <div style={{ display: "inline-flex", alignItems: "center", border: "1px solid #232F42", background: "#0B0E14", height: 22 }}>
                            <button
                              type="button"
                              onClick={() => onStepQty?.(account.accountKey, qty, -execSpec.stepQty, execSpec.stepQty)}
                              style={{ width: 18, height: "100%", background: "none", border: "none", color: "#cbd5e1", cursor: "pointer", fontWeight: 800 }}
                            >
                              -
                            </button>
                            <span style={{ minWidth: 32, textAlign: "center", fontWeight: 800, color: qty > 0 ? "#00F090" : "#64748b" }}>
                              {qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => onStepQty?.(account.accountKey, qty, execSpec.stepQty, execSpec.stepQty)}
                              style={{ width: 18, height: "100%", background: "none", border: "none", color: "#cbd5e1", cursor: "pointer", fontWeight: 800 }}
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td style={{ padding: "7px 8px", textAlign: "right", fontWeight: 800, color: dollarRisk > 0 ? "#FF3B69" : "#64748b" }}>
                          -{fmtMoney(dollarRisk).replace(".00", "")}
                        </td>
                        <td style={{ padding: "7px 8px", textAlign: "right" }}>
                          <div style={{ fontWeight: 800, color: isCritical ? "#FF3B69" : "#00F090" }}>
                            ${metrics.ddRoom.toLocaleString("en-US", { maximumFractionDigits: 0 })}
                          </div>
                          <div style={{ fontSize: 8, color: metrics.ddType !== "static" && !metrics.trailingLocked ? "#F59E0B" : "#62758F" }}>
                            {clamped ? "CLAMPED" : metrics.ddType === "trailing_intraday" ? (metrics.trailingLocked ? "TRAIL LOCKED" : "TRAIL INT") : metrics.ddType === "trailing_eod" ? (metrics.trailingLocked ? "EOD LOCKED" : "TRAIL EOD") : "STATIC"}
                            {" · Flr $"}
                            {metrics.floor.toLocaleString("en-US", { maximumFractionDigits: 0 })}
                          </div>
                        </td>
                        <td style={{ padding: "7px 8px", textAlign: "right" }}>
                          {pos ? (
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                              <span style={{ fontWeight: 800, color: openPnl >= 0 ? "#00F090" : "#FF3B69", marginRight: 4 }}>
                                {fmtMoney(openPnl, true)}
                              </span>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => onFleetManagement("account_be_sl", account.accountKey)}
                                style={{ padding: "2px 5px", fontSize: 9, background: "#18202F", border: "1px solid #232F42", color: "#E1E2EB", cursor: "pointer" }}
                              >
                                BE
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => onFleetManagement("account_flatten", account.accountKey)}
                                style={{ padding: "2px 5px", fontSize: 9, background: "rgba(255,59,105,0.2)", border: "1px solid #FF3B6966", color: "#FF3B69", cursor: "pointer" }}
                              >
                                FLAT
                              </button>
                            </div>
                          ) : (
                            <span style={{ fontSize: 9, color: "#62758F" }}>READY</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* 4. PINNED MASTER EXECUTION FOOTER */}
        <div
          style={{
            padding: "10px 14px",
            background: "#111722",
            borderTop: "1px solid #232F42",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 12,
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", fontSize: 11 }}>
            <span>
              Armed Risk: <b style={{ color: "#FF3B69" }}>-{fmtMoney(fleetStats.totalRiskUsd)}</b>
            </span>
            <span>
              Potential Reward: <b style={{ color: "#00F090" }}>+{fmtMoney(fleetStats.totalRewardUsd)}</b>
            </span>
            <span>
              Open P&amp;L:{" "}
              <b style={{ color: fleetStats.openPnl >= 0 ? "#00F090" : "#FF3B69" }}>
                {fmtMoney(fleetStats.openPnl, true)} ({fleetStats.openPnlPct >= 0 ? "+" : ""}{fleetStats.openPnlPct.toFixed(2)}%)
              </b>
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button
              type="button"
              disabled={transmitDisabled}
              onClick={onTransmitFleet}
              style={{
                height: 38,
                padding: "0 20px",
                background: !rrSetup.hasDrawing ? "#1E293B" : effectiveSetup.side === "SELL" ? "#F59E0B" : "#00F090",
                color: !rrSetup.hasDrawing ? "#94A3B8" : "#0B0E14",
                border: !rrSetup.hasDrawing ? "1px solid #334155" : "none",
                fontWeight: 900,
                fontSize: 11,
                cursor: transmitDisabled ? "not-allowed" : "pointer",
                opacity: transmitDisabled ? 0.65 : 1,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontFamily: "inherit",
              }}
            >
              <Zap size={14} fill={!rrSetup.hasDrawing ? "none" : "#0B0E14"} />
              <span>{busyAction === "transmit" ? "TRANSMITTING..." : transmitLabel}</span>
            </button>

            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => onFleetManagement("flatten_all")}
              style={{
                height: 38,
                padding: "0 16px",
                background: "#FF3B69",
                color: "#FFFFFF",
                border: "none",
                fontWeight: 900,
                fontSize: 11,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontFamily: "inherit",
              }}
            >
              <AlertTriangle size={14} />
              <span>FLATTEN ALL ACTIVE</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
