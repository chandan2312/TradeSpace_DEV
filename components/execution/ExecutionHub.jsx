"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Server,
  ShieldAlert,
  RefreshCw,
  CheckCircle2,
  Copy,
  Check,
  Power,
  Send,
  Trash2,
  Terminal,
  Activity,
  Sliders,
} from "lucide-react";

const ASSET_OPTIONS = [
  { id: "all", label: "All Assets" },
  { id: "index", label: "Indices" },
  { id: "metal", label: "Metals" },
  { id: "fx_major", label: "FX Majors" },
  { id: "crypto", label: "Crypto" },
];

const HORIZON_OPTIONS = [
  { id: "all", label: "All Horizons" },
  { id: "day", label: "Day (4H-15M)" },
  { id: "swing", label: "Swing (1D-1H)" },
  { id: "scalp", label: "Scalp (30M-5M)" },
];

function fmtUsd(v) {
  const n = Number(v || 0);
  return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function ExecutionHub() {
  const [accounts, setAccounts] = useState([]);
  const [commands, setCommands] = useState([]);
  const [settings, setSettings] = useState({ fanOutAutonomousLive: true, fanOutPaperToTestAccounts: false });
  const [bridgeToken, setBridgeToken] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState(null);
  const [copiedField, setCopiedField] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [editingKey, setEditingKey] = useState(null);
  const [showGuide, setShowGuide] = useState(false);

  const serverOrigin = typeof window !== "undefined" ? window.location.origin : "https://YOUR-VPS-URL";

  const loadState = useCallback(async () => {
    try {
      const res = await fetch("/api/execution", { cache: "no-store" });
      const data = await res.json();
      if (data?.ok) {
        setAccounts(data.accounts || []);
        setCommands(data.commands || []);
        if (data.settings) setSettings(data.settings);
        if (data.bridgeToken) setBridgeToken(data.bridgeToken);
      }
    } catch (err) {
      setFeedback({ type: "error", text: err.message || "Failed to load execution state" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadState();
    const iv = setInterval(loadState, 4000);
    return () => clearInterval(iv);
  }, [loadState]);

  const postAction = async (payload, key = "global") => {
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await fetch("/api/execution", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new Error(data.error || "Action failed");
      await loadState();
      return data;
    } catch (err) {
      setFeedback({ type: "error", text: err.message });
      return null;
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopy = (label, val) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(val);
      setCopiedField(label);
      setTimeout(() => setCopiedField(null), 2000);
    }
  };

  const summary = useMemo(() => {
    const online = accounts.filter((a) => a.isOnline).length;
    const enabled = accounts.filter((a) => a.enabled).length;
    const mt5Count = accounts.filter((a) => a.platform === "MT5").length;
    const nt8Count = accounts.filter((a) => a.platform === "NT8").length;
    const totalEquity = accounts.reduce((s, a) => s + Number(a.equity || a.balance || 0), 0);
    const totalFloating = accounts.reduce((s, a) => s + Number(a.floatingPnl || 0), 0);
    return { online, enabled, mt5Count, nt8Count, totalEquity, totalFloating };
  }, [accounts]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Header & Global Controls */}
      <section
        style={{
          background: "var(--panel)",
          border: "1px solid var(--border)",
          borderRadius: 12,
          padding: 16,
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Server size={18} style={{ color: "var(--accent)" }} />
            <div>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
                Multi-Account Local Execution Hub (MT5 EA & NinjaTrader 8)
              </h2>
              <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
                Local Windows terminals connect outbound to this VPS endpoint — keeping residential IPs intact while receiving real-time Limit, SL/TP & Partial commands.
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button
              onClick={() => setShowGuide((v) => !v)}
              style={{
                display: "inline-flex", alignItems: "center", gap: 6,
                padding: "6px 10px", borderRadius: 7, fontSize: 11, fontWeight: 700,
                background: "rgba(56, 189, 248, 0.12)", border: "1px solid rgba(56, 189, 248, 0.3)",
                color: "var(--accent)", cursor: "pointer",
              }}
            >
              <Terminal size={13} />
              {showGuide ? "Hide Bridge Setup" : "Setup EA / NT8 Scripts"}
            </button>

            <button
              onClick={loadState}
              style={{
                display: "inline-flex", alignItems: "center", gap: 6,
                padding: "6px 10px", borderRadius: 7, fontSize: 11, fontWeight: 700,
                background: "rgba(255,255,255,0.05)", border: "1px solid var(--border)",
                color: "var(--fg)", cursor: "pointer",
              }}
            >
              <RefreshCw size={12} />
              Refresh
            </button>

            <button
              onClick={async () => {
                if (typeof window !== "undefined" && !window.confirm("Send EMERGENCY FLATTEN_ALL to all connected accounts?")) return;
                const res = await postAction({ action: "flatten_all" }, "flatten_all");
                if (res?.ok) setFeedback({ type: "success", text: `Flatten queued for ${res.dispatchedCount} account(s)` });
              }}
              disabled={busyKey === "flatten_all" || accounts.length === 0}
              style={{
                display: "inline-flex", alignItems: "center", gap: 6,
                padding: "6px 12px", borderRadius: 7, fontSize: 11, fontWeight: 800,
                background: "rgba(239, 68, 68, 0.15)", border: "1px solid rgba(239, 68, 68, 0.45)",
                color: "var(--red)", cursor: "pointer", opacity: accounts.length === 0 ? 0.5 : 1,
              }}
            >
              <ShieldAlert size={13} />
              FLATTEN ALL
            </button>
          </div>
        </div>

        {/* Summary Metrics & Global Fan-Out Toggles */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
            gap: 10,
          }}
        >
          <div style={{ padding: "10px 12px", borderRadius: 8, background: "rgba(255,255,255,0.025)", border: "1px solid var(--border)" }}>
            <div style={{ fontSize: 10, color: "var(--muted)", fontWeight: 700, textTransform: "uppercase" }}>Connected Nodes</div>
            <div style={{ fontSize: 18, fontWeight: 800, marginTop: 4 }}>
              {summary.online} <span style={{ fontSize: 11, color: "var(--muted)", fontWeight: 600 }}>/ {accounts.length} Online</span>
            </div>
            <div style={{ fontSize: 10, color: "var(--muted)", marginTop: 2 }}>
              {summary.mt5Count} MT5 · {summary.nt8Count} NT8
            </div>
          </div>

          <div style={{ padding: "10px 12px", borderRadius: 8, background: "rgba(255,255,255,0.025)", border: "1px solid var(--border)" }}>
            <div style={{ fontSize: 10, color: "var(--muted)", fontWeight: 700, textTransform: "uppercase" }}>Combined Equity</div>
            <div style={{ fontSize: 18, fontWeight: 800, marginTop: 4 }}>{fmtUsd(summary.totalEquity)}</div>
            <div style={{ fontSize: 10, color: summary.totalFloating >= 0 ? "var(--green)" : "var(--red)", marginTop: 2 }}>
              Floating: {summary.totalFloating >= 0 ? "+" : ""}{fmtUsd(summary.totalFloating)}
            </div>
          </div>

          <div style={{ padding: "10px 12px", borderRadius: 8, background: "rgba(255,255,255,0.025)", border: "1px solid var(--border)", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
            <div style={{ fontSize: 10, color: "var(--muted)", fontWeight: 700, textTransform: "uppercase" }}>Autonomous Live Fan-Out</div>
            <button
              onClick={() => postAction({ action: "update_settings", settings: { fanOutAutonomousLive: !settings.fanOutAutonomousLive } }, "toggle_live")}
              style={{
                marginTop: 6, padding: "6px 10px", borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: "pointer",
                border: settings.fanOutAutonomousLive ? "1px solid rgba(34,197,94,0.4)" : "1px solid var(--border)",
                background: settings.fanOutAutonomousLive ? "rgba(34,197,94,0.14)" : "rgba(255,255,255,0.04)",
                color: settings.fanOutAutonomousLive ? "var(--green)" : "var(--muted)",
                textAlign: "left", display: "flex", alignItems: "center", justifyContent: "space-between",
              }}
            >
              <span>{settings.fanOutAutonomousLive ? "ACTIVE (Live Orders Mirror)" : "PAUSED"}</span>
              <Power size={12} />
            </button>
          </div>

          <div style={{ padding: "10px 12px", borderRadius: 8, background: "rgba(255,255,255,0.025)", border: "1px solid var(--border)", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
            <div style={{ fontSize: 10, color: "var(--muted)", fontWeight: 700, textTransform: "uppercase" }}>Paper Mode Forwarding</div>
            <button
              onClick={() => postAction({ action: "update_settings", settings: { fanOutPaperToTestAccounts: !settings.fanOutPaperToTestAccounts } }, "toggle_paper")}
              style={{
                marginTop: 6, padding: "6px 10px", borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: "pointer",
                border: settings.fanOutPaperToTestAccounts ? "1px solid rgba(251,191,36,0.45)" : "1px solid var(--border)",
                background: settings.fanOutPaperToTestAccounts ? "rgba(251,191,36,0.14)" : "rgba(255,255,255,0.04)",
                color: settings.fanOutPaperToTestAccounts ? "var(--orange)" : "var(--muted)",
                textAlign: "left", display: "flex", alignItems: "center", justifyContent: "space-between",
              }}
            >
              <span>{settings.fanOutPaperToTestAccounts ? "FORWARDING PAPER SIGNALS" : "LIVE TRADES ONLY"}</span>
              <Activity size={12} />
            </button>
          </div>
        </div>

        {/* Credentials Strip */}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", fontSize: 11, padding: "8px 12px", borderRadius: 8, background: "rgba(0,0,0,0.2)", border: "1px solid var(--border)" }}>
          <span style={{ color: "var(--muted)", fontWeight: 700 }}>VPS URL:</span>
          <code style={{ color: "var(--accent)", fontFamily: "monospace" }}>{serverOrigin}</code>
          <button
            onClick={() => handleCopy("url", serverOrigin)}
            style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer", padding: 2 }}
            title="Copy VPS URL"
          >
            {copiedField === "url" ? <Check size={12} style={{ color: "var(--green)" }} /> : <Copy size={12} />}
          </button>

          <span style={{ color: "var(--border)" }}>|</span>

          <span style={{ color: "var(--muted)", fontWeight: 700 }}>Bridge Token:</span>
          <code style={{ color: "var(--fg)", fontFamily: "monospace" }}>{bridgeToken || "..."}</code>
          <button
            onClick={() => handleCopy("token", bridgeToken)}
            style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer", padding: 2 }}
            title="Copy Bridge Token"
          >
            {copiedField === "token" ? <Check size={12} style={{ color: "var(--green)" }} /> : <Copy size={12} />}
          </button>
        </div>

        {feedback && (
          <div
            style={{
              padding: "8px 12px", borderRadius: 8, fontSize: 12, fontWeight: 600,
              background: feedback.type === "error" ? "rgba(239,68,68,0.12)" : "rgba(34,197,94,0.12)",
              border: feedback.type === "error" ? "1px solid rgba(239,68,68,0.35)" : "1px solid rgba(34,197,94,0.35)",
              color: feedback.type === "error" ? "var(--red)" : "var(--green)",
            }}
          >
            {feedback.text}
          </div>
        )}
      </section>

      {/* Setup Guide Drawer */}
      {showGuide && (
        <section style={{ background: "var(--panel)", border: "1px solid rgba(56,189,248,0.35)", borderRadius: 12, padding: 16 }}>
          <h3 style={{ margin: "0 0 10px 0", fontSize: 13, fontWeight: 700, color: "var(--accent)" }}>
            Quick Connect Guide (Local Windows PC &rarr; VPS Server)
          </h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 14, fontSize: 12, lineHeight: 1.5 }}>
            <div style={{ padding: 12, borderRadius: 8, background: "rgba(255,255,255,0.02)", border: "1px solid var(--border)" }}>
              <div style={{ fontWeight: 800, marginBottom: 6 }}>1. MetaTrader 5 EA (All Local MT5 Logins)</div>
              <ol style={{ margin: 0, paddingLeft: 18, color: "var(--muted)" }}>
                <li>Open <code>scripts/bridges/TradeSpace_MT5_Bridge.mq5</code> in MetaEditor &rarr; Press <strong>F7</strong> to compile.</li>
                <li>In MT5: <strong>Tools &rarr; Options &rarr; Expert Advisors</strong> &rarr; Check <em>Allow WebRequest for listed URL</em> and add <code>{serverOrigin}</code>.</li>
                <li>Drag the EA onto any 1 chart per MT5 terminal, paste the VPS URL + Bridge Token above. The account appears here automatically within 3 seconds.</li>
              </ol>
            </div>
            <div style={{ padding: 12, borderRadius: 8, background: "rgba(255,255,255,0.02)", border: "1px solid var(--border)" }}>
              <div style={{ fontWeight: 800, marginBottom: 6 }}>2. NinjaTrader 8 AddOn (All Connected Futures Logins)</div>
              <ol style={{ margin: 0, paddingLeft: 18, color: "var(--muted)" }}>
                <li>Copy <code>scripts/bridges/TradeSpace_NT8_Bridge.cs</code> into <code>Documents\NinjaTrader 8\bin\Custom\AddOns\</code>.</li>
                <li>Update <code>SERVER_URL</code> &amp; <code>BRIDGE_TOKEN</code> at top of the file.</li>
                <li>In NT8 Control Center: <strong>Tools &rarr; Edit NinjaScript &rarr; AddOn</strong> &rarr; Press <strong>F5</strong> to compile, then restart NT8. All logged-in accounts appear automatically!</li>
              </ol>
            </div>
          </div>
        </section>
      )}

      {/* Connected Accounts Grid */}
      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(330px, 1fr))", gap: 14 }}>
        {loading && accounts.length === 0 ? (
          <div style={{ padding: 24, textAlign: "center", color: "var(--muted)", background: "var(--panel)", borderRadius: 12, border: "1px solid var(--border)" }}>
            Loading connected execution accounts...
          </div>
        ) : accounts.length === 0 ? (
          <div style={{ gridColumn: "1 / -1", padding: 28, textAlign: "center", background: "var(--panel)", borderRadius: 12, border: "1px dashed var(--border)" }}>
            <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 6 }}>No Local MT5 or NT8 Bridges Connected Yet</div>
            <div style={{ fontSize: 12, color: "var(--muted)", maxWidth: 560, margin: "0 auto" }}>
              Attach <code>TradeSpace_MT5_Bridge.mq5</code> to any local MT5 terminal or compile <code>TradeSpace_NT8_Bridge.cs</code> in NinjaTrader 8. Connected accounts auto-register here in real time.
            </div>
          </div>
        ) : (
          accounts.map((acc) => {
            const isEditing = editingKey === acc.accountKey;
            const platColor = acc.platform === "NT8" ? "#a855f7" : "#38bdf8";
            return (
              <div
                key={acc.accountKey}
                style={{
                  background: "var(--panel)",
                  border: acc.enabled ? "1px solid rgba(34,197,94,0.35)" : "1px solid var(--border)",
                  borderRadius: 12,
                  padding: 14,
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                {/* Account Header */}
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 10, fontWeight: 800, padding: "2px 6px", borderRadius: 4, background: `${platColor}22`, color: platColor, border: `1px solid ${platColor}55` }}>
                        {acc.platform}
                      </span>
                      {acc.hasLiveSocket && (
                        <span style={{ fontSize: 9, fontWeight: 800, padding: "2px 5px", borderRadius: 4, background: "rgba(34,197,94,0.16)", color: "var(--green)", border: "1px solid rgba(34,197,94,0.4)" }}>
                          WS PUSH
                        </span>
                      )}
                      <span style={{ fontSize: 14, fontWeight: 800, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{acc.accountName || acc.accountId}</span>
                      <span
                        style={{
                          width: 8, height: 8, borderRadius: "50%",
                          background: acc.isOnline ? "var(--green)" : "var(--red)",
                          boxShadow: acc.isOnline ? "0 0 8px var(--green)" : "none",
                        }}
                        title={acc.isOnline ? `Online (${acc.pingMs}ms)` : `Offline (${acc.heartbeatAgeSec ?? "?"}s ago)`}
                      />
                    </div>
                    <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 3 }}>
                      ID: <code>{acc.accountId}</code> · {acc.brokerOrConnection} · {acc.isOnline ? `${acc.pingMs}ms` : `Last seen ${acc.heartbeatAgeSec ?? "?"}s ago`}
                    </div>
                  </div>

                  <button
                    onClick={() => postAction({ action: "update_account", accountKey: acc.accountKey, patch: { enabled: !acc.enabled } }, acc.accountKey)}
                    disabled={busyKey === acc.accountKey}
                    style={{
                      padding: "5px 10px", borderRadius: 7, fontSize: 11, fontWeight: 800, cursor: "pointer",
                      border: acc.enabled ? "1px solid rgba(34,197,94,0.45)" : "1px solid var(--border)",
                      background: acc.enabled ? "rgba(34,197,94,0.16)" : "rgba(255,255,255,0.04)",
                      color: acc.enabled ? "var(--green)" : "var(--muted)",
                    }}
                  >
                    {acc.enabled ? "ENABLED" : "PAUSED"}
                  </button>
                </div>

                {/* Balance & Open Stats */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, padding: "8px 10px", borderRadius: 8, background: "rgba(255,255,255,0.02)" }}>
                  <div>
                    <div style={{ fontSize: 10, color: "var(--muted)" }}>Equity</div>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{fmtUsd(acc.equity)}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: "var(--muted)" }}>Floating P&amp;L</div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: (acc.floatingPnl || 0) >= 0 ? "var(--green)" : "var(--red)" }}>
                      {(acc.floatingPnl || 0) >= 0 ? "+" : ""}{fmtUsd(acc.floatingPnl)}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: "var(--muted)" }}>Pos / Orders</div>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{acc.openPositionsCount || 0} / {acc.pendingOrdersCount || 0}</div>
                  </div>
                </div>

                {/* Routing Tags Summary */}
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", fontSize: 10 }}>
                  <span style={{ padding: "2px 7px", borderRadius: 4, background: "rgba(255,255,255,0.05)", color: "var(--fg)" }}>
                    {acc.sizingMode === "FIXED_USD" ? `Risk: $${acc.fixedRiskUsd}` : acc.sizingMode === "FIXED_SIZE" ? `Fixed: ${acc.fixedSize}` : `Risk: ${acc.riskPct}%`}
                  </span>
                  {acc.platform === "NT8" && (
                    <span style={{ padding: "2px 7px", borderRadius: 4, background: "rgba(168,85,247,0.12)", color: "#c084fc" }}>
                      {acc.contractPreference || "MICRO"} Futures
                    </span>
                  )}
                  <span style={{ padding: "2px 7px", borderRadius: 4, background: "rgba(255,255,255,0.05)", color: "var(--muted)" }}>
                    Assets: {(acc.allowedAssets || ["all"]).join(", ")}
                  </span>
                  <span style={{ padding: "2px 7px", borderRadius: 4, background: "rgba(255,255,255,0.05)", color: "var(--muted)" }}>
                    MaxPos: {acc.maxPositions || 3}
                  </span>
                </div>

                {/* Inline Config Editor */}
                {isEditing && (
                  <AccountConfigEditor
                    account={acc}
                    onSave={async (patch) => {
                      await postAction({ action: "update_account", accountKey: acc.accountKey, patch }, acc.accountKey);
                      setEditingKey(null);
                    }}
                    onCancel={() => setEditingKey(null)}
                  />
                )}

                {/* Card Actions */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, paddingTop: 4, borderTop: "1px solid var(--border)" }}>
                  <button
                    onClick={() => setEditingKey(isEditing ? null : acc.accountKey)}
                    style={{
                      display: "inline-flex", alignItems: "center", gap: 5,
                      padding: "5px 9px", borderRadius: 6, fontSize: 11, fontWeight: 600,
                      background: "rgba(255,255,255,0.05)", border: "1px solid var(--border)", color: "var(--fg)", cursor: "pointer",
                    }}
                  >
                    <Sliders size={12} /> Configure Risk &amp; Routing
                  </button>

                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      onClick={async () => {
                        if (typeof window !== "undefined" && !window.confirm(`Send a small TEST BUY order on ${acc.accountName || acc.accountId}?`)) return;
                        const res = await postAction({ action: "test_order", accountKey: acc.accountKey, symbol: "NAS100", side: "BUY" }, acc.accountKey);
                        if (res?.ok) setFeedback({ type: "success", text: `Queued test BUY ping for ${acc.accountId}` });
                      }}
                      style={{
                        display: "inline-flex", alignItems: "center", gap: 4,
                        padding: "5px 8px", borderRadius: 6, fontSize: 11, fontWeight: 600,
                        background: "rgba(56,189,248,0.12)", border: "1px solid rgba(56,189,248,0.3)", color: "var(--accent)", cursor: "pointer",
                      }}
                      title="Send 0.01 lot / 1 micro test BUY order"
                    >
                      <Send size={11} /> Test
                    </button>

                    {!acc.isOnline && (
                      <button
                        onClick={() => postAction({ action: "delete_account", accountKey: acc.accountKey }, acc.accountKey)}
                        style={{
                          padding: "5px 7px", borderRadius: 6, background: "rgba(239,68,68,0.1)",
                          border: "1px solid rgba(239,68,68,0.3)", color: "var(--red)", cursor: "pointer",
                        }}
                        title="Remove offline account"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </section>

      {/* Live Command Dispatch Audit Log */}
      <section style={{ background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 12, padding: 16 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
          <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>
            Live Execution Dispatch Queue &amp; Fill Acknowledgements ({commands.length})
          </h3>
        </div>

        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
            <thead>
              <tr style={{ textAlign: "left", color: "var(--muted)", borderBottom: "1px solid var(--border)" }}>
                <th style={{ padding: "6px 8px" }}>Time</th>
                <th style={{ padding: "6px 8px" }}>Account</th>
                <th style={{ padding: "6px 8px" }}>Action</th>
                <th style={{ padding: "6px 8px" }}>Symbol</th>
                <th style={{ padding: "6px 8px" }}>Entry / SL / TP</th>
                <th style={{ padding: "6px 8px" }}>Status</th>
                <th style={{ padding: "6px 8px" }}>Ticket / Fill</th>
                <th style={{ padding: "6px 8px" }}>Latency</th>
              </tr>
            </thead>
            <tbody>
              {commands.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: 16, textAlign: "center", color: "var(--muted)" }}>
                    No bridge commands dispatched yet.
                  </td>
                </tr>
              ) : (
                commands.map((cmd) => {
                  const stColor =
                    cmd.status === "acked" ? "var(--green)"
                    : cmd.status === "failed" ? "var(--red)"
                    : cmd.status === "dispatched" ? "var(--accent)"
                    : "var(--muted)";
                  return (
                    <tr key={cmd._id || cmd.requestId} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                      <td style={{ padding: "6px 8px", whiteSpace: "nowrap", color: "var(--muted)" }}>
                        {cmd.createdAt ? new Date(cmd.createdAt).toLocaleTimeString() : ""}
                      </td>
                      <td style={{ padding: "6px 8px", fontWeight: 700 }}>{cmd.targetAccountKey}</td>
                      <td style={{ padding: "6px 8px" }}>
                        <span style={{ fontWeight: 700 }}>{cmd.action}</span> {cmd.side}
                      </td>
                      <td style={{ padding: "6px 8px" }}>
                        {cmd.symbol}{cmd.mappedSymbol && cmd.mappedSymbol !== cmd.symbol ? ` -> ${cmd.mappedSymbol}` : ""}
                      </td>
                      <td style={{ padding: "6px 8px", fontFamily: "monospace" }}>
                        {cmd.entryPrice || "-"} / {cmd.slPrice || "-"} / {cmd.tpPrice || "-"}
                      </td>
                      <td style={{ padding: "6px 8px", fontWeight: 800, color: stColor }}>
                        {String(cmd.status || "").toUpperCase()}
                        {cmd.error ? <div style={{ fontSize: 10, fontWeight: 400 }}>{cmd.error}</div> : null}
                      </td>
                      <td style={{ padding: "6px 8px", fontFamily: "monospace" }}>
                        {cmd.brokerTicket ? `#${cmd.brokerTicket}` : "-"}
                        {cmd.fillPrice ? ` @ ${cmd.fillPrice}` : ""}
                      </td>
                      <td style={{ padding: "6px 8px", color: "var(--muted)" }}>
                        {cmd.latencyMs ? `${cmd.latencyMs}ms` : "-"}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function AccountConfigEditor({ account, onSave, onCancel }) {
  const [roleLabel, setRoleLabel] = useState(account.roleLabel || "");
  const [sizingMode, setSizingMode] = useState(account.sizingMode || "RISK_PCT");
  const [riskPct, setRiskPct] = useState(account.riskPct ?? 0.5);
  const [fixedRiskUsd, setFixedRiskUsd] = useState(account.fixedRiskUsd ?? 200);
  const [fixedSize, setFixedSize] = useState(account.fixedSize ?? 0.1);
  const [contractPreference, setContractPreference] = useState(account.contractPreference || "MICRO");
  const [maxPositions, setMaxPositions] = useState(account.maxPositions ?? 3);
  const [allowedAssets, setAllowedAssets] = useState(account.allowedAssets || ["all"]);
  const [allowedHorizons, setAllowedHorizons] = useState(account.allowedHorizons || ["all"]);

  const toggleItem = (list, setList, id) => {
    if (id === "all") { setList(["all"]); return; }
    const cleaned = list.filter((x) => x !== "all");
    const next = cleaned.includes(id) ? cleaned.filter((x) => x !== id) : [...cleaned, id];
    setList(next.length ? next : ["all"]);
  };

  return (
    <div style={{ padding: 10, borderRadius: 8, background: "rgba(0,0,0,0.28)", border: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 8, fontSize: 11 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ color: "var(--muted)" }}>Label</span>
          <input value={roleLabel} onChange={(e) => setRoleLabel(e.target.value)} style={{ padding: "4px 6px", borderRadius: 5, background: "var(--bg)", border: "1px solid var(--border)", color: "var(--fg)" }} />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ color: "var(--muted)" }}>Sizing Mode</span>
          <select value={sizingMode} onChange={(e) => setSizingMode(e.target.value)} style={{ padding: "4px 6px", borderRadius: 5, background: "var(--bg)", border: "1px solid var(--border)", color: "var(--fg)" }}>
            <option value="RISK_PCT">% Risk per Trade</option>
            <option value="FIXED_USD">Fixed $ Risk</option>
            <option value="FIXED_SIZE">Fixed Lots / Contracts</option>
          </select>
        </label>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        {sizingMode === "RISK_PCT" && (
          <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ color: "var(--muted)" }}>Risk %</span>
            <input type="number" step="0.05" value={riskPct} onChange={(e) => setRiskPct(e.target.value)} style={{ padding: "4px 6px", borderRadius: 5, background: "var(--bg)", border: "1px solid var(--border)", color: "var(--fg)" }} />
          </label>
        )}
        {sizingMode === "FIXED_USD" && (
          <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ color: "var(--muted)" }}>Risk USD ($)</span>
            <input type="number" step="25" value={fixedRiskUsd} onChange={(e) => setFixedRiskUsd(e.target.value)} style={{ padding: "4px 6px", borderRadius: 5, background: "var(--bg)", border: "1px solid var(--border)", color: "var(--fg)" }} />
          </label>
        )}
        {sizingMode === "FIXED_SIZE" && (
          <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ color: "var(--muted)" }}>Fixed Lots/Qty</span>
            <input type="number" step="0.01" value={fixedSize} onChange={(e) => setFixedSize(e.target.value)} style={{ padding: "4px 6px", borderRadius: 5, background: "var(--bg)", border: "1px solid var(--border)", color: "var(--fg)" }} />
          </label>
        )}

        <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ color: "var(--muted)" }}>Max Open Positions</span>
          <input type="number" min="1" max="20" value={maxPositions} onChange={(e) => setMaxPositions(e.target.value)} style={{ padding: "4px 6px", borderRadius: 5, background: "var(--bg)", border: "1px solid var(--border)", color: "var(--fg)" }} />
        </label>
      </div>

      {account.platform === "NT8" && (
        <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ color: "var(--muted)" }}>Futures Contract Preference</span>
          <select value={contractPreference} onChange={(e) => setContractPreference(e.target.value)} style={{ padding: "4px 6px", borderRadius: 5, background: "var(--bg)", border: "1px solid var(--border)", color: "var(--fg)" }}>
            <option value="MICRO">Micro Futures (MNQ / MES / MYM / MGC)</option>
            <option value="MINI">Standard E-Mini (NQ / ES / YM / GC)</option>
          </select>
        </label>
      )}

      <div>
        <div style={{ color: "var(--muted)", marginBottom: 4 }}>Allowed Assets</div>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {ASSET_OPTIONS.map((opt) => {
            const active = allowedAssets.includes(opt.id);
            return (
              <button key={opt.id} type="button" onClick={() => toggleItem(allowedAssets, setAllowedAssets, opt.id)}
                style={{
                  padding: "3px 7px", borderRadius: 4, fontSize: 10, cursor: "pointer",
                  border: active ? "1px solid var(--accent)" : "1px solid var(--border)",
                  background: active ? "rgba(41,98,255,0.2)" : "transparent",
                  color: active ? "#fff" : "var(--muted)",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div style={{ color: "var(--muted)", marginBottom: 4 }}>Allowed Horizons</div>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {HORIZON_OPTIONS.map((opt) => {
            const active = allowedHorizons.includes(opt.id);
            return (
              <button key={opt.id} type="button" onClick={() => toggleItem(allowedHorizons, setAllowedHorizons, opt.id)}
                style={{
                  padding: "3px 7px", borderRadius: 4, fontSize: 10, cursor: "pointer",
                  border: active ? "1px solid var(--accent)" : "1px solid var(--border)",
                  background: active ? "rgba(41,98,255,0.2)" : "transparent",
                  color: active ? "#fff" : "var(--muted)",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 4 }}>
        <button type="button" onClick={onCancel} style={{ padding: "4px 10px", borderRadius: 5, border: "1px solid var(--border)", background: "transparent", color: "var(--muted)", cursor: "pointer" }}>
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onSave({ roleLabel, sizingMode, riskPct, fixedRiskUsd, fixedSize, contractPreference, maxPositions, allowedAssets, allowedHorizons })}
          style={{ padding: "4px 12px", borderRadius: 5, border: "none", background: "var(--accent)", color: "#fff", fontWeight: 700, cursor: "pointer" }}
        >
          Save Rules
        </button>
      </div>
    </div>
  );
}
