"use client";

import { useState } from "react";
import { Sliders, X, Check, RotateCcw, Sparkles, Copy } from "lucide-react";
import { RISK_MODELS, PROP_TEMPLATES, calculateAccountPropMetrics } from "../../lib/execution/riskModels";

export default function RiskConfigModal({
  accounts = [],
  activePreset,
  basisOffset = 0,
  onChangeBasisOffset,
  onSaveGlobalPreset,
  onUpdateAccount,
  onBulkUpdateAccounts,
  onAutoDetectAccounts,
  onApplyModelToAll,
  onClose,
}) {
  const [model, setModel] = useState(activePreset?.riskModel || "room_fraction");
  const [roomPct, setRoomPct] = useState(activePreset?.roomFractionPct ?? 15);
  const [trailPrePct, setTrailPrePct] = useState(activePreset?.trailingPreLockPct ?? 10);
  const [staticDdPct, setStaticDdPct] = useState(activePreset?.staticDdPct ?? 10);
  const [flatDollar, setFlatDollar] = useState(activePreset?.flatDollar ?? 250);
  const [flatPercent, setFlatPercent] = useState(activePreset?.flatPercent ?? 0.5);
  const [critBuf, setCritBuf] = useState(activePreset?.criticalBufferUsd ?? 250);
  const [basisInput, setBasisInput] = useState(basisOffset);
  const [expandedCalKey, setExpandedCalKey] = useState(null);

  const applyGlobal = () => {
    onChangeBasisOffset?.(Number(basisInput || 0));
    onSaveGlobalPreset?.({
      ...activePreset,
      riskModel: model,
      roomFractionPct: Number(roomPct),
      trailingPreLockPct: Number(trailPrePct),
      staticDdPct: Number(staticDdPct),
      flatDollar: Number(flatDollar),
      flatPercent: Number(flatPercent),
      criticalBufferUsd: Number(critBuf),
    });
    onClose?.();
  };

  const handleCloneToPlatform = async (sourceAcc) => {
    const siblings = accounts.filter((a) => a.platform === sourceAcc.platform && a.accountKey !== sourceAcc.accountKey);
    if (!siblings.length || !onBulkUpdateAccounts) return;
    const patch = {
      templateId: sourceAcc.templateId,
      accountType: sourceAcc.accountType,
      riskModelOverride: sourceAcc.riskModelOverride || "inherit",
      customRiskValue: sourceAcc.customRiskValue ?? null,
      riskMultiplier: sourceAcc.riskMultiplier ?? 1.0,
      maxRiskUsdCap: sourceAcc.maxRiskUsdCap ?? null,
      contractPreference: sourceAcc.contractPreference || "MICRO",
      priceSyncMode: sourceAcc.priceSyncMode || "auto",
      customMaxDdUsd: sourceAcc.customMaxDdUsd ?? null,
      customDdType: sourceAcc.customDdType ?? null,
      customDailyLimitUsd: sourceAcc.customDailyLimitUsd ?? null,
      customProfitTargetUsd: sourceAcc.customProfitTargetUsd ?? null,
      customTrailLockTriggerUsd: sourceAcc.customTrailLockTriggerUsd ?? null,
    };
    await onBulkUpdateAccounts(siblings.map((s) => ({ accountKey: s.accountKey, patch })));
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 220,
        background: "rgba(5, 8, 14, 0.85)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 12,
        fontFamily: "var(--mono, 'JetBrains Mono', monospace)",
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 960,
          maxHeight: "92dvh",
          background: "#111722",
          border: "1px solid #232F42",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ padding: "12px 14px", borderBottom: "1px solid #232F42", background: "#0B0E14", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sliders size={15} color="#00D2FF" />
            <span style={{ fontSize: 13, fontWeight: 800, color: "#F1F5F9", letterSpacing: 0.4 }}>
              FLEET RISK ENGINE &amp; PROP CALIBRATION MATRIX
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer", padding: 4 }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: "auto", padding: 14, display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Global Strategy & CFD->Futures Basis */}
          <div style={{ padding: 12, background: "#18202F", border: "1px solid #232F42", display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 800, color: "#00F090" }}>GLOBAL DEFAULT RISK MODEL</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {onAutoDetectAccounts && (
                  <button
                    type="button"
                    onClick={() => onAutoDetectAccounts(null)}
                    style={{
                      padding: "4px 8px", fontSize: 10, fontWeight: 800, cursor: "pointer",
                      background: "rgba(0,240,144,0.12)", border: "1px solid rgba(0,240,144,0.35)", color: "#00F090",
                      display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit",
                    }}
                  >
                    <Sparkles size={11} /> Auto-Detect All Prop Accounts
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onApplyModelToAll?.(model)}
                  style={{
                    padding: "4px 8px", fontSize: 10, fontWeight: 700, cursor: "pointer",
                    background: "#111722", border: "1px solid #232F42", color: "#00D2FF", fontFamily: "inherit",
                  }}
                >
                  Reset All Accounts to Inherit Global
                </button>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))", gap: 8, fontSize: 11 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 9, color: "#94a3b8" }}>DEFAULT MODEL</span>
                <select
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  style={{ padding: "5px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#F1F5F9", fontFamily: "inherit", fontSize: 10 }}
                >
                  {RISK_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 9, color: "#94a3b8" }}>DD ROOM FRACTION (%)</span>
                <input
                  type="number"
                  step="1"
                  value={roomPct}
                  onChange={(e) => setRoomPct(e.target.value)}
                  style={{ padding: "5px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#00F090", fontFamily: "inherit", fontSize: 11 }}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 9, color: "#F59E0B" }}>TRAIL GUARD PRE-LOCK (%)</span>
                <input
                  type="number"
                  step="1"
                  value={trailPrePct}
                  onChange={(e) => setTrailPrePct(e.target.value)}
                  style={{ padding: "5px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#F59E0B", fontFamily: "inherit", fontSize: 11 }}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 9, color: "#00D2FF" }}>STATIC DD BUDGET (%)</span>
                <input
                  type="number"
                  step="1"
                  value={staticDdPct}
                  onChange={(e) => setStaticDdPct(e.target.value)}
                  style={{ padding: "5px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#00D2FF", fontFamily: "inherit", fontSize: 11 }}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 9, color: "#94a3b8" }}>FLAT ($) / BALANCE (%)</span>
                <div style={{ display: "flex", gap: 4 }}>
                  <input
                    type="number"
                    step="25"
                    value={flatDollar}
                    onChange={(e) => setFlatDollar(e.target.value)}
                    style={{ width: "55%", padding: "5px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#F1F5F9", fontFamily: "inherit", fontSize: 11 }}
                    title="Flat Dollar Risk ($)"
                  />
                  <input
                    type="number"
                    step="0.05"
                    value={flatPercent}
                    onChange={(e) => setFlatPercent(e.target.value)}
                    style={{ width: "45%", padding: "5px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#F1F5F9", fontFamily: "inherit", fontSize: 11 }}
                    title="Flat Balance %"
                  />
                </div>
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 9, color: "#FF3B69" }}>CRITICAL CLAMP ($)</span>
                <input
                  type="number"
                  step="50"
                  value={critBuf}
                  onChange={(e) => setCritBuf(e.target.value)}
                  style={{ padding: "5px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#FF3B69", fontFamily: "inherit", fontSize: 11 }}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 9, color: "#00D2FF" }}>MANUAL BASIS (PTS)</span>
                <input
                  type="number"
                  step="0.25"
                  value={basisInput}
                  onChange={(e) => setBasisInput(e.target.value)}
                  style={{ padding: "5px 6px", background: "#0B0E14", border: "1px solid #00D2FF55", color: "#00D2FF", fontFamily: "inherit", fontSize: 11 }}
                />
              </label>
            </div>
          </div>

          {/* Per-Account Rules Matrix */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 700, letterSpacing: 0.5 }}>
              CONNECTED ACCOUNTS ({accounts.length}) &bull; INDIVIDUAL RISK MODELS, PROP RULES &amp; DRAWDOWN CALIBRATION
            </div>

            {accounts.map((acc) => {
              const m = calculateAccountPropMetrics(acc);
              const calOpen = expandedCalKey === acc.accountKey;
              return (
                <div key={acc.accountKey} style={{ padding: 10, background: "#18202F", border: "1px solid #232F42", display: "flex", flexDirection: "column", gap: 8, fontSize: 11 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <input
                        type="checkbox"
                        checked={Boolean(acc.selected)}
                        onChange={() => onUpdateAccount?.(acc.accountKey, { selected: !acc.selected })}
                        style={{ accentColor: "#00F090", cursor: "pointer" }}
                      />
                      <span style={{ fontWeight: 800, color: "#F1F5F9" }}>{acc.accountName || acc.accountId}</span>
                      <span style={{ fontSize: 9, padding: "1px 5px", background: "#232F42", color: "#cbd5e1" }}>{acc.platform}</span>
                      <span style={{ fontSize: 9, color: "#62758F" }}>
                        DD Room: <b style={{ color: "#00F090" }}>${m.ddRoom.toFixed(0)}</b> | Flr: ${m.floor.toFixed(0)}
                        {m.trailingLocked ? " (LOCKED)" : m.ddType !== "static" ? ` (${m.ddType})` : ""}
                      </span>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {onAutoDetectAccounts && (
                        <button
                          type="button"
                          onClick={() => onAutoDetectAccounts(acc.accountKey)}
                          style={{ padding: "2px 6px", fontSize: 9, background: "#111722", border: "1px solid #00F09044", color: "#00F090", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 3, fontFamily: "inherit" }}
                          title="Auto-detect firm, balance tier & phase"
                        >
                          <Sparkles size={10} /> Detect
                        </button>
                      )}
                      {onBulkUpdateAccounts && (
                        <button
                          type="button"
                          onClick={() => handleCloneToPlatform(acc)}
                          style={{ padding: "2px 6px", fontSize: 9, background: "#111722", border: "1px solid #232F42", color: "#00D2FF", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 3, fontFamily: "inherit" }}
                          title={`Copy this account's prop template & risk setup to all ${acc.platform} accounts`}
                        >
                          <Copy size={10} /> Clone to {acc.platform}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setExpandedCalKey(calOpen ? null : acc.accountKey)}
                        style={{ padding: "2px 6px", fontSize: 9, background: calOpen ? "#232F42" : "#111722", border: "1px solid #232F42", color: "#cbd5e1", cursor: "pointer", fontFamily: "inherit" }}
                      >
                        {calOpen ? "Hide DD Calib" : "DD Calibration"}
                      </button>
                      {acc.customQtyOverride != null && (
                        <button
                          type="button"
                          onClick={() => onUpdateAccount?.(acc.accountKey, { customQtyOverride: null })}
                          style={{ padding: "2px 6px", fontSize: 9, background: "#111722", border: "1px solid #F59E0B55", color: "#F59E0B", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit" }}
                        >
                          <RotateCcw size={10} /> Clear Step ({typeof acc.customQtyOverride === "object" ? `${acc.customQtyOverride.qty} ${acc.customQtyOverride.symbol || ""}` : acc.customQtyOverride})
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Row 1: Firm Template, Phase, Model Override, Custom Value, Heat, Max Cap, Unit */}
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(125px, 1fr))", gap: 7 }}>
                    <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <span style={{ fontSize: 9, color: "#94a3b8" }}>PROP TEMPLATE</span>
                      <select
                        value={acc.templateId || (acc.platform === "NT8" ? "tpl-apex-50k" : "tpl-ftmo-100k")}
                        onChange={(e) => onUpdateAccount?.(acc.accountKey, { templateId: e.target.value, setupStatus: "verified" })}
                        style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#E1E2EB", fontFamily: "inherit", fontSize: 10 }}
                      >
                        {Object.values(PROP_TEMPLATES).map((tpl) => (
                          <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
                        ))}
                      </select>
                    </label>

                    <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <span style={{ fontSize: 9, color: "#94a3b8" }}>PHASE / TYPE</span>
                      <select
                        value={acc.accountType || "eval"}
                        onChange={(e) => onUpdateAccount?.(acc.accountKey, { accountType: e.target.value, setupStatus: "verified" })}
                        style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#E1E2EB", fontFamily: "inherit", fontSize: 10 }}
                      >
                        <option value="eval">Evaluation</option>
                        <option value="funded">Funded</option>
                        <option value="personal">Personal</option>
                      </select>
                    </label>

                    <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <span style={{ fontSize: 9, color: "#00D2FF" }}>RISK MODEL</span>
                      <select
                        value={acc.riskModelOverride || "inherit"}
                        onChange={(e) => onUpdateAccount?.(acc.accountKey, { riskModelOverride: e.target.value, customQtyOverride: null })}
                        style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#00D2FF", fontFamily: "inherit", fontSize: 10 }}
                      >
                        <option value="inherit">Inherit ({RISK_MODELS.find((r) => r.id === model)?.short || model})</option>
                        {RISK_MODELS.map((rm) => (
                          <option key={rm.id} value={rm.id}>{rm.short}</option>
                        ))}
                      </select>
                    </label>

                    <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <span style={{ fontSize: 9, color: "#00F090" }}>MODEL VALUE ($ / % / QTY)</span>
                      <input
                        type="number"
                        step="any"
                        placeholder="Auto"
                        value={acc.customRiskValue ?? ""}
                        onChange={(e) => onUpdateAccount?.(acc.accountKey, { customRiskValue: e.target.value === "" ? null : Number(e.target.value), customQtyOverride: null })}
                        style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#00F090", fontFamily: "inherit", fontSize: 10 }}
                      />
                    </label>

                    <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <span style={{ fontSize: 9, color: "#F59E0B" }}>SCALE (x) / CAP ($)</span>
                      <div style={{ display: "flex", gap: 4 }}>
                        <input
                          type="number"
                          step="0.25"
                          value={acc.riskMultiplier ?? 1}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { riskMultiplier: Number(e.target.value || 1), customQtyOverride: null })}
                          style={{ width: "45%", padding: "4px 5px", background: "#0B0E14", border: "1px solid #232F42", color: "#F59E0B", fontFamily: "inherit", fontSize: 10 }}
                          title="Heat scale multiplier (e.g. 0.5 or 2)"
                        />
                        <input
                          type="number"
                          step="50"
                          placeholder="No cap"
                          value={acc.maxRiskUsdCap ?? ""}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { maxRiskUsdCap: e.target.value === "" ? null : Number(e.target.value) })}
                          style={{ width: "55%", padding: "4px 5px", background: "#0B0E14", border: "1px solid #232F42", color: "#FF3B69", fontFamily: "inherit", fontSize: 10 }}
                          title="Max $ Risk hard cap per trade for this account"
                        />
                      </div>
                    </label>

                    {acc.platform === "NT8" ? (
                      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 9, color: "#94a3b8" }}>FUTURES UNIT</span>
                        <select
                          value={acc.contractPreference || "MICRO"}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { contractPreference: e.target.value })}
                          style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#c084fc", fontFamily: "inherit", fontSize: 10 }}
                        >
                          <option value="MICRO">Micro (MNQ / MES / MGC)</option>
                          <option value="MINI">E-Mini (NQ / ES / GC)</option>
                        </select>
                      </label>
                    ) : (
                      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 9, color: "#00D2FF" }}>PRICE SYNC</span>
                        <select
                          value={acc.priceSyncMode || "auto"}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { priceSyncMode: e.target.value })}
                          style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#00D2FF", fontFamily: "inherit", fontSize: 10 }}
                        >
                          <option value="auto">Auto Live Quote</option>
                          <option value="manual">Manual Basis</option>
                        </select>
                      </label>
                    )}
                  </div>

                  {/* Row 2 (Expandable): Prop Drawdown & High-Water Calibration */}
                  {calOpen && (
                    <div style={{ padding: 8, background: "#111722", border: "1px solid #232F42", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(115px, 1fr))", gap: 7 }}>
                      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 8, color: "#94a3b8" }}>START BALANCE ($)</span>
                        <input
                          type="number"
                          value={acc.startBalance ?? m.startBal}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { startBalance: Number(e.target.value) })}
                          style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#F1F5F9", fontFamily: "inherit", fontSize: 10 }}
                        />
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 8, color: "#94a3b8" }}>DD TYPE</span>
                        <select
                          value={acc.customDdType || m.ddType}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { customDdType: e.target.value })}
                          style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#F59E0B", fontFamily: "inherit", fontSize: 10 }}
                        >
                          <option value="static">Static DD</option>
                          <option value="trailing_intraday">Trailing Intraday</option>
                          <option value="trailing_eod">Trailing EOD</option>
                        </select>
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 8, color: "#94a3b8" }}>MAX DD LIMIT ($)</span>
                        <input
                          type="number"
                          placeholder={String(m.ddMax)}
                          value={acc.customMaxDdUsd ?? ""}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { customMaxDdUsd: e.target.value === "" ? null : Number(e.target.value) })}
                          style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#FF3B69", fontFamily: "inherit", fontSize: 10 }}
                        />
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 8, color: "#94a3b8" }}>TRAIL LOCK TRIG ($+)</span>
                        <input
                          type="number"
                          placeholder="Auto"
                          value={acc.customTrailLockTriggerUsd ?? ""}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { customTrailLockTriggerUsd: e.target.value === "" ? null : Number(e.target.value) })}
                          style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#00F090", fontFamily: "inherit", fontSize: 10 }}
                        />
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 8, color: "#94a3b8" }}>DAILY LOSS LIMIT ($)</span>
                        <input
                          type="number"
                          placeholder={m.dailyCap ? String(m.dailyCap) : "None"}
                          value={acc.customDailyLimitUsd ?? ""}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { customDailyLimitUsd: e.target.value === "" ? null : Number(e.target.value) })}
                          style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#F1F5F9", fontFamily: "inherit", fontSize: 10 }}
                        />
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 8, color: "#94a3b8" }}>PROFIT TARGET ($)</span>
                        <input
                          type="number"
                          placeholder={String(m.targetAmount)}
                          value={acc.customProfitTargetUsd ?? ""}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { customProfitTargetUsd: e.target.value === "" ? null : Number(e.target.value) })}
                          style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#00F090", fontFamily: "inherit", fontSize: 10 }}
                        />
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 8, color: "#94a3b8" }}>HIGH-WATER EQ ($)</span>
                        <input
                          type="number"
                          value={acc.highWaterEquity ?? m.highWaterEquity}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { highWaterEquity: Number(e.target.value) })}
                          style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#00D2FF", fontFamily: "inherit", fontSize: 10 }}
                        />
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 8, color: "#94a3b8" }}>DAY START BAL ($)</span>
                        <input
                          type="number"
                          value={acc.dayStartBalance ?? m.balance}
                          onChange={(e) => onUpdateAccount?.(acc.accountKey, { dayStartBalance: Number(e.target.value) })}
                          style={{ padding: "4px 6px", background: "#0B0E14", border: "1px solid #232F42", color: "#F1F5F9", fontFamily: "inherit", fontSize: 10 }}
                        />
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div style={{ padding: "10px 14px", borderTop: "1px solid #232F42", background: "#0B0E14", display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
          <button
            type="button"
            onClick={onClose}
            style={{ padding: "7px 14px", background: "#18202F", border: "1px solid #232F42", color: "#94a3b8", cursor: "pointer", fontFamily: "inherit", fontSize: 11, fontWeight: 700 }}
          >
            CANCEL
          </button>
          <button
            type="button"
            onClick={applyGlobal}
            style={{ padding: "7px 16px", background: "#00F090", border: "none", color: "#0B0E14", cursor: "pointer", fontFamily: "inherit", fontSize: 11, fontWeight: 800, display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <Check size={13} /> SAVE &amp; RECALCULATE
          </button>
        </div>
      </div>
    </div>
  );
}
