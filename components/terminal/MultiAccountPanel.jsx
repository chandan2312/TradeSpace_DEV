"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Sliders,
  Shield,
  Scissors,
  XCircle,
  BookmarkCheck,
  Save,
  RotateCcw,
  Zap,
  AlertTriangle,
  Link2,
  TrendingUp,
  TrendingDown,
  X,
  Maximize2,
  Search,
  Layers,
  HeartPulse,
} from "lucide-react";
import AccountRiskCard from "./AccountRiskCard";
import RiskConfigModal from "./RiskConfigModal";
import UniversalFleetModal from "./UniversalFleetModal";
import { getInstrumentSpec } from "../../lib/execution/cfdFuturesMapper";
import { DEFAULT_PRESETS, RISK_MODELS, computeDynamicAccountTicket, detectPropAccountProfile } from "../../lib/execution/riskModels";
import { formatUtcHourLabel } from "../../lib/execution/structuralAnchors";

function buildDemoSpecs(nasMid, esMid, ymMid, xauMid, eurMid) {
  return {
    NAS100: { brokerSymbol: "US100.cash", tickSize: 0.01, dollarPerPointPerLot: 1.0, minLot: 0.1, lotStep: 0.1, maxLot: 100, bid: nasMid - 0.5, ask: nasMid + 0.5, mid: nasMid },
    SP500: { brokerSymbol: "US500.cash", tickSize: 0.01, dollarPerPointPerLot: 1.0, minLot: 0.1, lotStep: 0.1, maxLot: 100, bid: esMid - 0.25, ask: esMid + 0.25, mid: esMid },
    DJ30: { brokerSymbol: "US30.cash", tickSize: 0.1, dollarPerPointPerLot: 1.0, minLot: 0.1, lotStep: 0.1, maxLot: 100, bid: ymMid - 1, ask: ymMid + 1, mid: ymMid },
    XAUUSD: { brokerSymbol: "XAUUSD", tickSize: 0.01, dollarPerPointPerLot: 100.0, minLot: 0.01, lotStep: 0.01, maxLot: 50, bid: xauMid - 0.15, ask: xauMid + 0.15, mid: xauMid },
    EURUSD: { brokerSymbol: "EURUSD", tickSize: 0.00001, dollarPerPointPerLot: 100000.0, minLot: 0.01, lotStep: 0.01, maxLot: 100, bid: eurMid - 0.00005, ask: eurMid + 0.00005, mid: eurMid },
    MNQ: { brokerSymbol: "MNQ 06-26", tickSize: 0.25, dollarPerPointPerLot: 2.0, bid: nasMid + 188.25, ask: nasMid + 188.75, mid: nasMid + 188.5 },
    NQ: { brokerSymbol: "NQ 06-26", tickSize: 0.25, dollarPerPointPerLot: 20.0, bid: nasMid + 188.25, ask: nasMid + 188.75, mid: nasMid + 188.5 },
    MES: { brokerSymbol: "MES 06-26", tickSize: 0.25, dollarPerPointPerLot: 5.0, bid: esMid + 38.0, ask: esMid + 38.5, mid: esMid + 38.25 },
    MGC: { brokerSymbol: "MGC 06-26", tickSize: 0.1, dollarPerPointPerLot: 10.0, bid: xauMid + 24.4, ask: xauMid + 24.7, mid: xauMid + 24.55 },
  };
}

const DEMO_PREVIEW_ACCOUNTS = [
  { accountKey: "MT5:FTMO-100K-F1", platform: "MT5", accountId: "900411", accountName: "FTMO-100K-F1", brokerOrConnection: "FTMO-Server", accountType: "funded", templateId: "tpl-ftmo-100k", startBalance: 100000, balance: 104800, equity: 106250, highWaterEquity: 106250, selected: true, isOnline: true, pingMs: 11, positions: [], _quoteOffset: 3.5, _dppMult: 1 },
  { accountKey: "MT5:5ERS-100K-F2", platform: "MT5", accountId: "502188", accountName: "5ERS-100K-F2", brokerOrConnection: "The5ers-MT5", accountType: "funded", templateId: "tpl-5ers-100k", startBalance: 100000, balance: 102900, equity: 103150, highWaterEquity: 103150, selected: true, isOnline: true, pingMs: 13, positions: [], _quoteOffset: -2.0, _dppMult: 1 },
  { accountKey: "MT5:ICM-RAW-50K", platform: "MT5", accountId: "778312", accountName: "ICMARKETS-RAW-20PT", brokerOrConnection: "ICMarkets-Live04", accountType: "personal", templateId: "tpl-ftmo-100k", riskModelOverride: "flat_dollar", fixedRiskUsd: 500, startBalance: 50000, balance: 51400, equity: 51400, highWaterEquity: 51400, selected: true, isOnline: true, pingMs: 9, positions: [], _quoteOffset: -3.25, _dppMult: 10 },
  { accountKey: "MT5:BLUEBERRY-E1", platform: "MT5", accountId: "881904", accountName: "BLUEBERRY-50K-E1", brokerOrConnection: "BlueberryMarkets", accountType: "eval", templateId: "tpl-ftmo-100k", startBalance: 50000, balance: 50820, equity: 50820, highWaterEquity: 50820, selected: true, isOnline: true, pingMs: 15, positions: [], _quoteOffset: 1.75, _dppMult: 1 },
  { accountKey: "NT8:APEX-50K-01", platform: "NT8", accountId: "APEX-50K-01", accountName: "APEX-50K-01", brokerOrConnection: "Apex Rithmic", accountType: "funded", templateId: "tpl-apex-50k", contractPreference: "MICRO", startBalance: 50000, balance: 58000, equity: 58000, highWaterEquity: 58000, selected: true, isOnline: true, pingMs: 12, positions: [] },
  { accountKey: "NT8:APEX-50K-02", platform: "NT8", accountId: "APEX-50K-02", accountName: "APEX-50K-02", brokerOrConnection: "Apex Rithmic", accountType: "eval", templateId: "tpl-apex-50k", contractPreference: "MICRO", startBalance: 50000, balance: 52800, equity: 52800, highWaterEquity: 53200, selected: true, isOnline: true, pingMs: 14, positions: [] },
  { accountKey: "NT8:APEX-50K-03", platform: "NT8", accountId: "APEX-50K-03", accountName: "APEX-50K-03 (LOW DD)", brokerOrConnection: "Apex Rithmic", accountType: "eval", templateId: "tpl-apex-50k", contractPreference: "MICRO", startBalance: 50000, balance: 47850, equity: 47700, highWaterEquity: 50100, selected: true, isOnline: true, pingMs: 15, positions: [] },
  { accountKey: "NT8:APEX-100K-MINI", platform: "NT8", accountId: "APEX-100K-04", accountName: "APEX-100K-MINI", brokerOrConnection: "Apex Tradovate", accountType: "funded", templateId: "tpl-apex-100k", contractPreference: "MINI", startBalance: 100000, balance: 108500, equity: 108500, highWaterEquity: 108500, selected: true, isOnline: true, pingMs: 16, positions: [] },
  { accountKey: "NT8:TRADEIFY-50K-01", platform: "NT8", accountId: "TRADEIFY-50K-01", accountName: "TRADEIFY-50K-01", brokerOrConnection: "Tradeify", accountType: "eval", templateId: "tpl-tradeify-50k", contractPreference: "MICRO", startBalance: 50000, balance: 52580, equity: 52580, highWaterEquity: 52580, selected: true, isOnline: true, pingMs: 16, positions: [] },
  { accountKey: "NT8:TRADEIFY-50K-02", platform: "NT8", accountId: "TRADEIFY-50K-02", accountName: "TRADEIFY-50K-02", brokerOrConnection: "Tradeify", accountType: "funded", templateId: "tpl-tradeify-50k", contractPreference: "MICRO", startBalance: 50000, balance: 54200, equity: 54200, highWaterEquity: 54200, selected: true, isOnline: true, pingMs: 17, positions: [] },
  { accountKey: "NT8:TOPSTEP-150K-01", platform: "NT8", accountId: "TOPSTEP-150K-01", accountName: "TOPSTEP-150K-XFA", brokerOrConnection: "TopstepX", accountType: "funded", templateId: "tpl-topstep-50k", customMaxDdUsd: 4500, startBalance: 150000, balance: 155400, equity: 155400, highWaterEquity: 155400, contractPreference: "MICRO", selected: true, isOnline: true, pingMs: 18, positions: [] },
  { accountKey: "NT8:MFFU-50K-01", platform: "NT8", accountId: "MFFU-50K-01", accountName: "MFFU-50K-RAPID", brokerOrConnection: "MyFundedFutures", accountType: "eval", templateId: "tpl-mffu-50k", contractPreference: "MICRO", startBalance: 50000, balance: 51650, equity: 51650, highWaterEquity: 51650, selected: true, isOnline: true, pingMs: 14, positions: [] },
];

function fmtMoney(v, withSign = false) {
  const n = Number(v || 0);
  const abs = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n < 0) return `-$${abs}`;
  return (withSign && n > 0 ? "+$" : "$") + abs;
}

function fmtPx(p) {
  const n = Number(p || 0);
  if (!Number.isFinite(n) || n <= 0) return "-";
  if (n >= 1000) return n.toFixed(2);
  if (n >= 10) return n.toFixed(2);
  return n.toFixed(5);
}

export default function MultiAccountPanel({ symbol, tick, onCloseMobile }) {
  const [accounts, setAccounts] = useState([]);
  const [presets, setPresets] = useState(DEFAULT_PRESETS);
  const [activePresetId, setActivePresetId] = useState(DEFAULT_PRESETS[0].id);
  const [entryMode, setEntryMode] = useState("LIMIT"); // "MARKET" | "LIMIT"
  const [basisOffset, setBasisOffset] = useState(0);
  const [globalHeatMultiplier, setGlobalHeatMultiplier] = useState(1.0); // 0.25 | 0.5 | 1 | 1.5 | 2
  const [priceSyncMode, setPriceSyncMode] = useState("auto"); // "auto" | "manual"
  const [anchorMode, setAnchorMode] = useState("structural"); // "structural" (Candle H/L + Hourly Offsets) | "live_flat"
  const [cardDensity, setCardDensity] = useState("cards"); // "cards" | "dense"
  const [searchQuery, setSearchQuery] = useState("");
  const [filterPlatform, setFilterPlatform] = useState("ALL"); // "ALL" | "MT5" | "NT8"
  const [filterPhase, setFilterPhase] = useState("ALL"); // "ALL" | "FUNDED" | "EVAL" | "ARMED" | "LIVE"
  const [universalOpen, setUniversalOpen] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [demoAccounts, setDemoAccounts] = useState(DEMO_PREVIEW_ACCOUNTS);
  const [riskModalOpen, setRiskModalOpen] = useState(false);
  const [busyAction, setBusyAction] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);

  // Synced live from active chart's RR drawing tool (long-position / short-position)
  const [rrSetup, setRrSetup] = useState({
    hasDrawing: false,
    id: null,
    tf: "M5",
    side: "BUY",
    entryPrice: 0,
    slPrice: 0,
    tpPrice: 0,
    ratio: 1.5,
    structuralAnchors: null,
  });

  const livePrice = Number(tick?.bid || tick?.ask || tick?.last || 0);
  const instSpec = useMemo(() => getInstrumentSpec(symbol), [symbol]);

  const showNotice = useCallback((type, text) => {
    setToastMsg({ type, text });
    setTimeout(() => setToastMsg(null), 4000);
  }, []);

  // Load connected execution accounts + presets from /api/execution
  const fetchExecutionState = useCallback(async () => {
    try {
      const res = await fetch("/api/execution", { cache: "no-store" });
      const data = await res.json();
      if (data?.ok) {
        setAccounts(data.accounts || []);
        if (data.presetState?.presets?.length) {
          setPresets(data.presetState.presets);
        }
        if (data.presetState?.activePresetId) {
          setActivePresetId(data.presetState.activePresetId);
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    fetchExecutionState();
    const onWsUpdate = () => fetchExecutionState();
    if (typeof window !== "undefined") {
      window.addEventListener("ts_execution_update", onWsUpdate);
    }
    const iv = setInterval(fetchExecutionState, 3500);
    return () => {
      clearInterval(iv);
      if (typeof window !== "undefined") window.removeEventListener("ts_execution_update", onWsUpdate);
    };
  }, [fetchExecutionState]);

  // Listen for live RR Drawing geometry updates from ChartPanel / useDrawings
  useEffect(() => {
    const applySync = (d) => {
      if (!d) return;
      if (d.hasDrawing) {
        setRrSetup({
          hasDrawing: true,
          id: d.id,
          tf: d.tf || "M5",
          side: d.side || "BUY",
          entryPrice: Number(d.entryPrice || 0),
          slPrice: Number(d.slPrice || 0),
          tpPrice: Number(d.tpPrice || 0),
          stopDist: Number(d.stopDist || 0),
          profitDist: Number(d.profitDist || 0),
          ratio: Number(d.ratio || 1.5),
          structuralAnchors: d.structuralAnchors || null,
          isSelected: Boolean(d.isSelected),
        });
      } else {
        setRrSetup((prev) => ({ ...prev, hasDrawing: false, id: null, structuralAnchors: null }));
      }
    };
    const onSync = (ev) => applySync(ev?.detail);
    if (typeof window !== "undefined") {
      if (window.__TS_LAST_RR_SYNC__ && (!window.__TS_LAST_RR_SYNC__.symbol || window.__TS_LAST_RR_SYNC__.symbol === symbol)) {
        applySync(window.__TS_LAST_RR_SYNC__);
      }
      window.addEventListener("ts_rr_drawing_sync", onSync);
      window.dispatchEvent(new CustomEvent("ts_rr_action", { detail: { action: "request_sync" } }));
      return () => window.removeEventListener("ts_rr_drawing_sync", onSync);
    }
  }, [symbol]);

  const activePreset = useMemo(
    () => presets.find((p) => p.id === activePresetId) || presets[0] || DEFAULT_PRESETS[0],
    [presets, activePresetId]
  );

  // Derive fallback prices if user hasn't drawn an RR tool yet so sizing previews smoothly
  const effectiveSetup = useMemo(() => {
    if (rrSetup.hasDrawing && rrSetup.entryPrice > 0 && rrSetup.slPrice > 0) {
      const ePx = entryMode === "MARKET" && livePrice > 0 ? livePrice : rrSetup.entryPrice;
      const dist = Math.abs(rrSetup.entryPrice - rrSetup.slPrice);
      const tpDist = Math.abs(rrSetup.tpPrice - rrSetup.entryPrice);
      const isShort = rrSetup.side === "SELL";
      const sPx = entryMode === "MARKET" && livePrice > 0 ? (isShort ? ePx + dist : ePx - dist) : rrSetup.slPrice;
      const tPx = entryMode === "MARKET" && livePrice > 0 ? (isShort ? ePx - tpDist : ePx + tpDist) : rrSetup.tpPrice;
      return {
        side: rrSetup.side,
        entryPrice: ePx,
        slPrice: sPx,
        tpPrice: tPx,
        stopDist: dist,
        ratio: rrSetup.ratio || (dist > 0 ? tpDist / dist : 1.5),
      };
    }
    const basePx = livePrice > 0 ? livePrice : 25000;
    const stopDist = basePx * 0.002;
    const ratio = 1.5;
    return {
      side: "BUY",
      entryPrice: basePx,
      slPrice: basePx - stopDist,
      tpPrice: basePx + stopDist * ratio,
      stopDist,
      ratio,
    };
  }, [rrSetup, entryMode, livePrice]);

  const effectiveAccounts = useMemo(() => {
    if (demoMode && accounts.length === 0) {
      const refNas = instSpec.canon === "NAS100" && livePrice > 0 ? livePrice : 25100;
      const refEs = instSpec.canon === "SP500" && livePrice > 0 ? livePrice : 6050;
      const refYm = instSpec.canon === "DJ30" && livePrice > 0 ? livePrice : 44200;
      const refXau = instSpec.canon === "XAUUSD" && livePrice > 0 ? livePrice : 2700;
      const refEur = instSpec.canon === "EURUSD" && livePrice > 0 ? livePrice : 1.085;
      return demoAccounts.map((acc) => {
        const specs = buildDemoSpecs(
          refNas + (acc._quoteOffset || 0),
          refEs + (acc._quoteOffset ? acc._quoteOffset * 0.25 : 0),
          refYm + (acc._quoteOffset ? acc._quoteOffset * 1.5 : 0),
          refXau + (acc._quoteOffset ? acc._quoteOffset * 0.1 : 0),
          refEur
        );
        if (acc._dppMult && acc._dppMult !== 1) {
          specs.NAS100.dollarPerPointPerLot = acc._dppMult;
        }
        const curH = new Date().getUTCHours();
        const nowHourSec = Math.floor(Date.now() / 3600000) * 3600;
        const baseOfs = acc.platform === "NT8" ? 188.5 : (acc._quoteOffset || 0);
        const mkHours = () => [0, 1, 2, 3, 4].map((d) => {
          const hs = nowHourSec - d * 3600;
          const uh = new Date(hs * 1000).getUTCHours();
          const drift = acc.platform === "NT8" ? -(d * 0.85) : -(d * 0.15);
          const v = Number((baseOfs + drift).toFixed(2));
          return { hourUtcSec: hs, utcHour: uh, avgOffset: v, minOffset: v - 0.5, maxOffset: v + 0.5, samples: 120 };
        });
        const symK = acc.platform === "NT8" ? (acc.contractPreference === "MINI" ? "NQ" : "MNQ") : instSpec.canon;
        const recent = mkHours();
        const byHourUtc = Object.fromEntries(recent.map((r) => [String(r.hourUtcSec), r.avgOffset]));
        const byUtcHourOfDay = Object.fromEntries(recent.map((r) => [String(r.utcHour), r.avgOffset]));
        return {
          ...acc,
          symbolSpecs: specs,
          hourlyOffsets: {
            [symK]: { byHourUtc, byUtcHourOfDay, lastOffset: baseOfs, recentHours: recent },
          },
          _demoCurHour: curH,
        };
      });
    }
    return accounts;
  }, [demoMode, accounts, demoAccounts, instSpec.canon, livePrice]);

  // Dynamic Ticket Calculations across all accounts
  const computedTickets = useMemo(() => {
    return effectiveAccounts.map((acc) =>
      computeDynamicAccountTicket({
        account: acc,
        globalPreset: activePreset,
        cfdSymbol: symbol,
        entryPrice: effectiveSetup.entryPrice,
        slPrice: effectiveSetup.slPrice,
        tpPrice: effectiveSetup.tpPrice,
        basisOffset,
        chartLivePrice: livePrice,
        priceSyncMode,
        structuralAnchors: rrSetup.hasDrawing ? rrSetup.structuralAnchors : null,
        anchorMode,
        globalHeatMultiplier,
      })
    );
  }, [effectiveAccounts, activePreset, symbol, effectiveSetup, basisOffset, livePrice, priceSyncMode, rrSetup.hasDrawing, rrSetup.structuralAnchors, anchorMode, globalHeatMultiplier]);

  const filteredTickets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return computedTickets.filter((t) => {
      const acc = t.account;
      if (filterPlatform !== "ALL" && acc.platform !== filterPlatform) return false;
      if (filterPhase === "FUNDED" && t.metrics.healthState !== "funded_healthy" && acc.accountType !== "funded") return false;
      if (filterPhase === "EVAL" && (acc.accountType === "funded" || t.metrics.healthState === "funded_healthy")) return false;
      if (filterPhase === "ARMED" && (!acc.selected || t.qty <= 0 || t.blockedReason)) return false;
      if (filterPhase === "LIVE" && !(acc.positions?.length > 0)) return false;
      if (q) {
        const hay = `${acc.accountName || ""} ${acc.accountId || ""} ${acc.brokerOrConnection || ""} ${acc.groupTag || ""} ${t.execSpec.symbol || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [computedTickets, searchQuery, filterPlatform, filterPhase]);

  // Fleet aggregates (live open positions + pre-trade selected tickets)
  const fleetStats = useMemo(() => {
    let openFuturesQty = 0;
    let openCfdLots = 0;
    let openPnl = 0;
    let openEqBase = 0;
    let openNetSide = 0;
    let totalOpenPos = 0;

    let armedCount = 0;
    let totalTransmitContracts = 0;
    let totalTransmitLots = 0;
    let totalRiskUsd = 0;
    let totalRewardUsd = 0;

    for (const t of computedTickets) {
      const acc = t.account;
      const posList = Array.isArray(acc.positions) ? acc.positions : [];
      if (posList.length > 0) {
        openEqBase += Number(acc.balance || 50000);
        for (const p of posList) {
          totalOpenPos++;
          openPnl += Number(p.profit || 0);
          const dir = String(p.side || "").toUpperCase() === "SELL" ? -1 : 1;
          openNetSide += dir;
          if (acc.platform === "NT8") openFuturesQty += Number(p.volume || 0);
          else openCfdLots += Number(p.volume || 0);
        }
      }
      if (acc.selected) {
        if (t.qty > 0) {
          armedCount++;
          totalRiskUsd += t.dollarRisk;
          totalRewardUsd += t.dollarReward;
          if (t.execSpec.isFutures) totalTransmitContracts += t.qty;
          else totalTransmitLots += t.qty;
        }
      }
    }

    const openPnlPct = openEqBase > 0 ? (openPnl / openEqBase) * 100 : 0;
    return {
      openFuturesQty,
      openCfdLots: Number(openCfdLots.toFixed(2)),
      openPnl,
      openPnlPct,
      openNetSide,
      totalOpenPos,
      armedCount,
      totalTransmitContracts,
      totalTransmitLots: Number(totalTransmitLots.toFixed(2)),
      totalRiskUsd,
      totalRewardUsd,
    };
  }, [computedTickets]);

  const mutateExecution = async (payload) => {
    if (demoMode && accounts.length === 0) {
      showNotice("info", "Demo preview active. Attach local MT5 EA or NT8 AddOn to execute live.");
      return null;
    }
    const res = await fetch("/api/execution", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) throw new Error(data.error || "Execution request failed");
    await fetchExecutionState();
    return data;
  };

  const handleToggleSelect = async (accountKey) => {
    if (demoMode && accounts.length === 0) {
      setDemoAccounts((prev) => prev.map((a) => (a.accountKey === accountKey ? { ...a, selected: !a.selected } : a)));
      return;
    }
    const target = accounts.find((a) => a.accountKey === accountKey);
    if (!target) return;
    setAccounts((prev) => prev.map((a) => (a.accountKey === accountKey ? { ...a, selected: !a.selected } : a)));
    await mutateExecution({ action: "update_account", accountKey, patch: { selected: !target.selected } }).catch((e) =>
      showNotice("error", e.message)
    );
  };

  const handleBulkSelectVisible = async (nextVal) => {
    const visibleKeys = new Set(filteredTickets.map((t) => t.account.accountKey));
    if (visibleKeys.size === 0) return;
    if (demoMode && accounts.length === 0) {
      setDemoAccounts((prev) => prev.map((a) => (visibleKeys.has(a.accountKey) ? { ...a, selected: nextVal } : a)));
      return;
    }
    setAccounts((prev) => prev.map((a) => (visibleKeys.has(a.accountKey) ? { ...a, selected: nextVal } : a)));
    await mutateExecution({
      action: "bulk_update_accounts",
      updates: [...visibleKeys].map((accountKey) => ({ accountKey, patch: { selected: nextVal } })),
    }).catch((e) => showNotice("error", e.message));
  };

  const handleBulkSelectHealthy = async () => {
    const updatesMap = new Map();
    for (const t of filteredTickets) {
      const healthy = t.metrics.healthState !== "critical_dd" && !t.blockedReason;
      updatesMap.set(t.account.accountKey, healthy);
    }
    if (demoMode && accounts.length === 0) {
      setDemoAccounts((prev) =>
        prev.map((a) => (updatesMap.has(a.accountKey) ? { ...a, selected: updatesMap.get(a.accountKey) } : a))
      );
      showNotice("success", "Armed healthy visible accounts only (skipped critical DD)");
      return;
    }
    setAccounts((prev) =>
      prev.map((a) => (updatesMap.has(a.accountKey) ? { ...a, selected: updatesMap.get(a.accountKey) } : a))
    );
    await mutateExecution({
      action: "bulk_update_accounts",
      updates: [...updatesMap.entries()].map(([accountKey, selected]) => ({ accountKey, patch: { selected } })),
    }).catch((e) => showNotice("error", e.message));
    showNotice("success", "Armed healthy visible accounts (critical DD skipped)");
  };

  const handleToggleAllSelect = async () => {
    const anyUnselected = filteredTickets.some((t) => !t.account.selected);
    await handleBulkSelectVisible(anyUnselected);
  };

  const handleStepQty = async (accountKey, curQty, delta, step) => {
    const decimals = step < 1 ? 2 : 0;
    const next = Number(Math.max(0, Math.min(100, curQty + delta)).toFixed(decimals));
    const overrideObj = { symbol: instSpec.canon, qty: next };
    if (demoMode && accounts.length === 0) {
      setDemoAccounts((prev) =>
        prev.map((a) => (a.accountKey === accountKey ? { ...a, customQtyOverride: overrideObj } : a))
      );
      return;
    }
    setAccounts((prev) =>
      prev.map((a) => (a.accountKey === accountKey ? { ...a, customQtyOverride: overrideObj } : a))
    );
    await mutateExecution({
      action: "update_account",
      accountKey,
      patch: { customQtyOverride: overrideObj },
    }).catch((e) => showNotice("error", e.message));
  };

  const handleTransmitFleet = async () => {
    if (!rrSetup.hasDrawing) {
      showNotice("error", "Draw an RR box or click + LONG / + SHORT RR before transmitting.");
      return;
    }
    if (demoMode && accounts.length === 0) {
      showNotice("error", "Demo mode cannot transmit real orders. Start local MT5 EA or NT8 Bridge first.");
      return;
    }
    const eligibleOrders = computedTickets
      .filter((t) => t.account.selected && t.qty > 0 && !t.blockedReason)
      .map((t) => {
        const useFixedUsd = !t.execSpec.isFutures && !t.hasManualOverride && t.dollarRisk > 0;
        const sa = anchorMode === "structural" ? rrSetup.structuralAnchors : null;
        return {
          targetAccountKey: t.account.accountKey,
          platform: t.account.platform,
          canonicalSymbol: instSpec.canon,
          symbol: t.execSpec.symbol,
          mappedSymbol: t.execSpec.symbol,
          side: effectiveSetup.side,
          orderType: entryMode,
          entryPrice: t.execSpec.entryPrice,
          slPrice: t.execSpec.slPrice,
          tpPrice: t.execSpec.tpPrice,
          slDist: t.execSpec.slDist,
          tpDist: t.execSpec.tpDist,
          anchorTf: sa?.tf || rrSetup.tf || "M5",
          eTime: entryMode === "LIMIT" && sa?.entry?.matched ? sa.entry.timeUtc : 0,
          eField: entryMode === "LIMIT" && sa?.entry?.matched ? sa.entry.field : "RAW",
          ePad: entryMode === "LIMIT" && sa?.entry?.matched ? sa.entry.padPts : 0,
          sTime: entryMode === "LIMIT" && sa?.sl?.matched ? sa.sl.timeUtc : 0,
          sField: entryMode === "LIMIT" && sa?.sl?.matched ? sa.sl.field : "RAW",
          sPad: entryMode === "LIMIT" && sa?.sl?.matched ? sa.sl.padPts : 0,
          tTime: entryMode === "LIMIT" && sa?.tp?.matched ? sa.tp.timeUtc : 0,
          tField: entryMode === "LIMIT" && sa?.tp?.matched ? sa.tp.field : "RAW",
          tPad: entryMode === "LIMIT" && sa?.tp?.matched ? sa.tp.padPts : 0,
          sizingMode: useFixedUsd ? "FIXED_USD" : "FIXED_SIZE",
          fixedRiskUsd: Number(t.dollarRisk.toFixed(2)),
          qty: t.qty,
          contractPreference: t.account.contractPreference || "MICRO",
        };
      });

    if (!eligibleOrders.length) {
      showNotice("error", "No armed accounts with valid size to transmit.");
      return;
    }
    setBusyAction("transmit");
    try {
      const res = await mutateExecution({ action: "transmit_fleet", orders: eligibleOrders });
      showNotice("success", `Transmitted ${entryMode} ${effectiveSetup.side} to ${res.dispatchedCount} account(s)`);
    } catch (e) {
      showNotice("error", e.message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleFleetManagement = async (action, accountKey = null, accountKeys = null) => {
    if (action === "flatten_all" && typeof window !== "undefined") {
      if (!window.confirm("EMERGENCY FLATTEN all active positions & pending orders across connected accounts?")) return;
    }
    setBusyAction(action);
    try {
      const res = await mutateExecution({
        action,
        ...(accountKey ? { accountKey } : {}),
        ...(Array.isArray(accountKeys) && accountKeys.length ? { accountKeys } : {}),
      });
      if (res) showNotice("success", `Dispatched ${action.replace(/_/g, " ").toUpperCase()} (${res.dispatchedCount ?? 1})`);
    } catch (e) {
      showNotice("error", e.message);
    } finally {
      setBusyAction(null);
    }
  };

  const spawnOrSetRatioRR = (actionType, payload) => {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent("ts_rr_action", { detail: { action: actionType, ...payload } }));
  };

  const handleSavePreset = async (updatedPreset) => {
    const nextPresets = presets.map((p) => (p.id === updatedPreset.id ? updatedPreset : p));
    setPresets(nextPresets);
    setActivePresetId(updatedPreset.id);
    if (!(demoMode && accounts.length === 0)) {
      await mutateExecution({ action: "save_preset", activePresetId: updatedPreset.id, presets: nextPresets }).catch(() => {});
    }
    showNotice("success", `Preset "${updatedPreset.name}" saved & recalculated`);
  };

  const handleResetRiskOverrides = async () => {
    setGlobalHeatMultiplier(1.0);
    if (demoMode && accounts.length === 0) {
      setDemoAccounts((prev) =>
        prev.map((a) => ({
          ...a,
          riskModelOverride: "inherit",
          customRiskValue: null,
          riskMultiplier: 1.0,
          customQtyOverride: null,
        }))
      );
      showNotice("success", "Reset all demo overrides & heat scale to automatic model");
      return;
    }
    await mutateExecution({
      action: "bulk_update_accounts",
      updates: accounts.map((a) => ({
        accountKey: a.accountKey,
        patch: { riskModelOverride: "inherit", customRiskValue: null, riskMultiplier: 1.0, customQtyOverride: null },
      })),
    }).catch((e) => showNotice("error", e.message));
    showNotice("success", "Reset all account risk overrides & steppers to global preset");
  };

  const handleQuickUpdateAccount = useCallback(
    async (accountKey, patch) => {
      if (demoMode && accounts.length === 0) {
        setDemoAccounts((prev) => prev.map((a) => (a.accountKey === accountKey ? { ...a, ...patch } : a)));
        return;
      }
      setAccounts((prev) => prev.map((a) => (a.accountKey === accountKey ? { ...a, ...patch } : a)));
      await mutateExecution({ action: "update_account", accountKey, patch }).catch((e) =>
        showNotice("error", e.message)
      );
    },
    [demoMode, accounts.length, showNotice]
  );

  const handleQuickSwitchGlobalModel = useCallback(
    (modelId, paramVal = null) => {
      setPresets((prev) =>
        prev.map((p) => {
          if (p.id !== activePresetId) return p;
          const next = { ...p, riskModel: modelId };
          if (paramVal !== null && Number.isFinite(Number(paramVal))) {
            const v = Number(paramVal);
            if (modelId === "room_fraction") next.roomFractionPct = v;
            else if (modelId === "trailing_guard") next.trailingPreLockPct = v;
            else if (modelId === "static_dd_pct") next.staticDdPct = v;
            else if (modelId === "flat_dollar") next.flatDollar = v;
            else if (modelId === "flat_percent") next.flatPercent = v;
          }
          return next;
        })
      );
    },
    [activePresetId]
  );

  const handleAutoDetectAccounts = async (targetKey = null) => {
    if (demoMode && accounts.length === 0) {
      setDemoAccounts((prev) =>
        prev.map((a) => {
          if (targetKey && a.accountKey !== targetKey) return a;
          const prof = detectPropAccountProfile(a);
          return {
            ...a,
            templateId: prof.templateId,
            accountType: prof.accountType,
            firm: prof.firm,
            roleLabel: prof.roleLabel,
            startBalance: prof.startBalance,
          };
        })
      );
      showNotice("success", "Auto-detected prop firm rules & tiers across demo fleet");
      return;
    }
    try {
      const res = await mutateExecution({
        action: targetKey ? "auto_detect_account" : "auto_detect_all",
        ...(targetKey ? { accountKey: targetKey } : {}),
      });
      if (res) showNotice("success", `Auto-detected ${res.detectedCount || 1} prop profile(s)`);
    } catch (e) {
      showNotice("error", e.message);
    }
  };

  const transmitDisabled = Boolean(busyAction) || fleetStats.armedCount === 0 || !rrSetup.hasDrawing;

  const transmitLabel = useMemo(() => {
    if (!rrSetup.hasDrawing) return "DRAW OR +LONG/+SHORT RR TO ARM";
    const parts = [];
    if (fleetStats.totalTransmitContracts > 0) parts.push(`${fleetStats.totalTransmitContracts} ${instSpec.micro.symbol}`);
    if (fleetStats.totalTransmitLots > 0) parts.push(`${fleetStats.totalTransmitLots} Lots`);
    const qtyStr = parts.length ? parts.join(" + ") : "0 Qty";
    return `TRANSMIT (${qtyStr} · ${fleetStats.armedCount})`;
  }, [fleetStats, instSpec, rrSetup.hasDrawing]);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        background: "#111722",
        color: "#E1E2EB",
        fontFamily: "var(--mono, 'JetBrains Mono', monospace)",
        fontSize: 11,
      }}
    >
      {/* 1. TOP HEADER & FLEET SUMMARY */}
      <div style={{ padding: "8px 10px", borderBottom: "1px solid #232F42", background: "#0B0E14", display: "flex", flexDirection: "column", gap: 8, flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: "#00F090", boxShadow: "0 0 8px #00F090", flexShrink: 0 }} />
            <span style={{ fontWeight: 800, fontSize: 11, letterSpacing: 0.4, color: "#F1F5F9", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              MULTI-ACCOUNT TICKET &amp; POSITIONS
            </span>
            <span style={{ padding: "1px 5px", background: "rgba(0,240,144,0.14)", border: "1px solid rgba(0,240,144,0.35)", color: "#00F090", fontSize: 9, fontWeight: 800, flexShrink: 0 }}>
              {fleetStats.armedCount} ARMED
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => setUniversalOpen(true)}
              style={{
                height: 24, padding: "0 7px", background: "rgba(0,210,255,0.12)", border: "1px solid rgba(0,210,255,0.4)",
                color: "#00D2FF", fontSize: 9, fontWeight: 800, cursor: "pointer",
                display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit",
              }}
              title="Open Fullscreen Universal Multi-Account Matrix Cockpit"
            >
              <Maximize2 size={10} />
              <span>FLEET</span>
            </button>
            <button
              type="button"
              onClick={() => setRiskModalOpen(true)}
              style={{
                height: 24, padding: "0 7px", background: "#18202F", border: "1px solid #232F42",
                color: "#E1E2EB", fontSize: 9, fontWeight: 700, cursor: "pointer",
                display: "inline-flex", alignItems: "center", gap: 4, fontFamily: "inherit",
              }}
              title="Open Fleet Risk Models, Prop Rules & Basis Config"
            >
              <Sliders size={10} color="#00D2FF" />
              <span>Config</span>
            </button>
            {onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                style={{ height: 24, width: 24, background: "#18202F", border: "1px solid #232F42", color: "#94a3b8", cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center" }}
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Fleet Open Exposure & Live P&L Card */}
        <div style={{ padding: 8, background: "#18202F", border: "1px solid #232F42", display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 10 }}>
            <span style={{ color: "#94a3b8", fontWeight: 700 }}>FLEET EXPOSURE</span>
            <span style={{ fontWeight: 800, color: "#F1F5F9" }}>
              {fleetStats.totalOpenPos === 0 ? (
                <span style={{ color: "#62758F" }}>FLAT (0 POSITIONS)</span>
              ) : (
                <>
                  {fleetStats.openNetSide >= 0 ? "LONG" : "SHORT"}{" "}
                  {fleetStats.openFuturesQty > 0 ? `${fleetStats.openFuturesQty} ${instSpec.micro.symbol}` : ""}
                  {fleetStats.openFuturesQty > 0 && fleetStats.openCfdLots > 0 ? " · " : ""}
                  {fleetStats.openCfdLots > 0 ? `${fleetStats.openCfdLots} Lots` : ""}
                </>
              )}
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingTop: 4, borderTop: "1px solid rgba(35,47,66,0.6)" }}>
            <span style={{ fontSize: 10, color: "#94a3b8" }}>FLEET OPEN P&amp;L</span>
            <span style={{ fontSize: 15, fontWeight: 800, color: fleetStats.openPnl >= 0 ? "#00F090" : "#FF3B69", fontVariantNumeric: "tabular-nums" }}>
              {fmtMoney(fleetStats.openPnl, true)}
              <span style={{ fontSize: 10, marginLeft: 4 }}>({fleetStats.openPnlPct >= 0 ? "+" : ""}{fleetStats.openPnlPct.toFixed(2)}%)</span>
            </span>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 5, paddingTop: 2 }}>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => handleFleetManagement("fleet_be_sl")}
              style={{
                padding: "5px 4px", background: "#111722", border: "1px solid #232F42", color: "#E1E2EB",
                fontSize: 9, fontWeight: 800, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 4, fontFamily: "inherit",
              }}
              title="Move all active fleet SLs to Breakeven"
            >
              <Shield size={10} color="#00F090" /> FLEET BE SL
            </button>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => handleFleetManagement("fleet_partial_tp")}
              style={{
                padding: "5px 4px", background: "#111722", border: "1px solid #232F42", color: "#E1E2EB",
                fontSize: 9, fontWeight: 800, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 4, fontFamily: "inherit",
              }}
              title="Book 50% partial across active fleet positions"
            >
              <Scissors size={10} color="#F59E0B" /> FLEET &frac12; TP
            </button>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => handleFleetManagement("flatten_all")}
              style={{
                padding: "5px 4px", background: "rgba(255,59,105,0.14)", border: "1px solid rgba(255,59,105,0.4)", color: "#FF3B69",
                fontSize: 9, fontWeight: 800, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 4, fontFamily: "inherit",
              }}
              title="Emergency close all positions & pending limits"
            >
              <XCircle size={10} /> FLATTEN ALL
            </button>
          </div>
        </div>

        {/* Preset Strip */}
        <div style={{ padding: "6px 8px", background: "#18202F", border: "1px solid #232F42", display: "flex", flexDirection: "column", gap: 5 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <BookmarkCheck size={12} color="#00F090" style={{ flexShrink: 0 }} />
            <select
              value={activePresetId}
              onChange={(e) => setActivePresetId(e.target.value)}
              style={{ flex: 1, minWidth: 0, height: 22, padding: "0 4px", background: "#111722", border: "1px solid #232F42", color: "#F1F5F9", fontSize: 10, fontFamily: "inherit" }}
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => handleSavePreset(activePreset)}
              style={{ height: 22, padding: "0 6px", background: "#111722", border: "1px solid #232F42", color: "#00F090", fontSize: 9, fontWeight: 800, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 3, fontFamily: "inherit" }}
              title="Save current preset settings"
            >
              <Save size={10} /> SAVE
            </button>
            <button
              type="button"
              onClick={handleResetRiskOverrides}
              style={{ height: 22, padding: "0 6px", background: "#111722", border: "1px solid #232F42", color: "#cbd5e1", fontSize: 9, fontWeight: 800, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 3, fontFamily: "inherit" }}
              title="Clear all manual +/- step overrides"
            >
              <RotateCcw size={10} color="#00D2FF" /> RESET
            </button>
          </div>

          {/* 1-Click Global Risk Model Switcher + Fleet Heat Scale Bar */}
          <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 3, borderTop: "1px solid rgba(35,47,66,0.5)" }}>
            <div style={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
              {RISK_MODELS.map((rm) => {
                const isActive = activePreset?.riskModel === rm.id;
                return (
                  <button
                    key={rm.id}
                    type="button"
                    onClick={() => handleQuickSwitchGlobalModel(rm.id)}
                    style={{
                      padding: "2px 5px",
                      fontSize: 8,
                      fontWeight: 800,
                      cursor: "pointer",
                      fontFamily: "inherit",
                      background: isActive ? "rgba(0,240,144,0.16)" : "#111722",
                      border: `1px solid ${isActive ? "#00F090" : "#232F42"}`,
                      color: isActive ? "#00F090" : "#94a3b8",
                    }}
                    title={`Switch global default to ${rm.label}`}
                  >
                    {rm.short}
                  </button>
                );
              })}
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, fontSize: 9 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
                <span style={{ color: "#62758F", fontSize: 8, fontWeight: 700 }}>HEAT:</span>
                {[0.25, 0.5, 1.0, 1.5, 2.0].map((hm) => (
                  <button
                    key={hm}
                    type="button"
                    onClick={() => setGlobalHeatMultiplier(hm)}
                    style={{
                      padding: "1px 5px",
                      fontSize: 8,
                      fontWeight: 800,
                      cursor: "pointer",
                      fontFamily: "inherit",
                      background: globalHeatMultiplier === hm ? "#00D2FF" : "#111722",
                      color: globalHeatMultiplier === hm ? "#0B0E14" : "#cbd5e1",
                      border: `1px solid ${globalHeatMultiplier === hm ? "#00D2FF" : "#232F42"}`,
                    }}
                    title={`Instant fleet risk multiplier (${hm}x)`}
                  >
                    {hm}x
                  </button>
                ))}
              </div>

              <span style={{ padding: "1px 5px", background: "rgba(0,240,144,0.1)", color: "#00F090", border: "1px solid rgba(0,240,144,0.25)", fontWeight: 800 }}>
                1 : {effectiveSetup.ratio.toFixed(2)}R
              </span>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 9, color: "#94a3b8" }}>
            <span>
              Feed: <b style={{ color: "#F1F5F9" }}>{instSpec.canon}</b> &rarr;{" "}
              <b style={{ color: "#00D2FF" }}>{instSpec.micro.symbol}</b> (${instSpec.micro.pointValue}/pt)
              {basisOffset !== 0 ? ` +${basisOffset}` : ""}
            </span>
          </div>
        </div>

        {/* Live RR Tool Sync & Entry Controls */}
        <div style={{ padding: "6px 8px", background: "#18202F", border: rrSetup.hasDrawing ? "1px solid rgba(0,210,255,0.45)" : "1px solid #232F42", display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
              <Link2 size={11} color={rrSetup.hasDrawing ? "#00F090" : "#62758F"} />
              <span style={{ fontSize: 9, fontWeight: 800, color: rrSetup.hasDrawing ? "#00D2FF" : "#94a3b8" }}>
                {rrSetup.hasDrawing ? `SYNCED CHART RR (${effectiveSetup.side})` : "NO RR BOX SELECTED"}
              </span>
            </div>

            {/* MKT / LMT Mode Switch */}
            <div style={{ display: "flex", border: "1px solid #232F42", background: "#0B0E14" }}>
              <button
                type="button"
                onClick={() => setEntryMode("MARKET")}
                style={{
                  padding: "2px 7px", fontSize: 9, fontWeight: 800, border: "none", cursor: "pointer", fontFamily: "inherit",
                  background: entryMode === "MARKET" ? "#00F090" : "transparent",
                  color: entryMode === "MARKET" ? "#0B0E14" : "#94a3b8",
                }}
              >
                MKT
              </button>
              <button
                type="button"
                onClick={() => setEntryMode("LIMIT")}
                style={{
                  padding: "2px 7px", fontSize: 9, fontWeight: 800, border: "none", cursor: "pointer", fontFamily: "inherit",
                  background: entryMode === "LIMIT" ? "#00D2FF" : "transparent",
                  color: entryMode === "LIMIT" ? "#0B0E14" : "#94a3b8",
                }}
              >
                LMT
              </button>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 10, fontVariantNumeric: "tabular-nums" }}>
            <span>E: <b style={{ color: "#F1F5F9" }}>{fmtPx(effectiveSetup.entryPrice)}</b></span>
            <span>SL: <b style={{ color: "#FF3B69" }}>{fmtPx(effectiveSetup.slPrice)}</b></span>
            <span>TP: <b style={{ color: "#00F090" }}>{fmtPx(effectiveSetup.tpPrice)}</b></span>
          </div>

          {rrSetup.hasDrawing && rrSetup.structuralAnchors && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4, flexWrap: "wrap", fontSize: 8, color: "#94a3b8", padding: "3px 5px", background: "#0B0E14", border: "1px solid rgba(35,47,66,0.75)" }}>
              <span>
                <b style={{ color: "#00D2FF" }}>{anchorMode === "structural" ? "STRUCTURAL H/L" : "LIVE OFFSET"}</b>
                {rrSetup.structuralAnchors.sl?.matched
                  ? ` · SL ${rrSetup.structuralAnchors.sl.tf} ${rrSetup.structuralAnchors.sl.field} ${formatUtcHourLabel(rrSetup.structuralAnchors.sl.timeUtc)}`
                  : ""}
                {rrSetup.structuralAnchors.tp?.matched
                  ? ` · TP ${rrSetup.structuralAnchors.tp.field} ${formatUtcHourLabel(rrSetup.structuralAnchors.tp.timeUtc)}`
                  : ""}
              </span>
              <button
                type="button"
                onClick={() => setAnchorMode((m) => (m === "structural" ? "live_flat" : "structural"))}
                style={{ padding: "1px 4px", fontSize: 8, fontWeight: 800, background: "#18202F", border: "1px solid #232F42", color: anchorMode === "structural" ? "#00F090" : "#cbd5e1", cursor: "pointer", fontFamily: "inherit" }}
                title="Switch between Structural Candle H/L + Hourly Offsets vs Uniform Live Offset"
              >
                {anchorMode === "structural" ? "CANDLE H/L" : "FLAT LIVE"}
              </button>
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
            <div style={{ display: "flex", gap: 4 }}>
              <button
                type="button"
                onClick={() => spawnOrSetRatioRR("spawn", { side: "BUY", ratio: 1.5, entryPrice: livePrice })}
                style={{ padding: "2px 6px", fontSize: 9, fontWeight: 800, background: "rgba(0,240,144,0.12)", border: "1px solid rgba(0,240,144,0.35)", color: "#00F090", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 3, fontFamily: "inherit" }}
              >
                <TrendingUp size={10} /> +Long RR
              </button>
              <button
                type="button"
                onClick={() => spawnOrSetRatioRR("spawn", { side: "SELL", ratio: 1.5, entryPrice: livePrice })}
                style={{ padding: "2px 6px", fontSize: 9, fontWeight: 800, background: "rgba(255,59,105,0.12)", border: "1px solid rgba(255,59,105,0.35)", color: "#FF3B69", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 3, fontFamily: "inherit" }}
              >
                <TrendingDown size={10} /> +Short RR
              </button>
            </div>

            {rrSetup.hasDrawing && (
              <div style={{ display: "flex", gap: 3 }}>
                {[1.5, 2, 3].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => spawnOrSetRatioRR("update", { id: rrSetup.id, ratio: r })}
                    style={{
                      padding: "2px 5px", fontSize: 9, fontWeight: 700, cursor: "pointer", fontFamily: "inherit",
                      background: Math.abs(effectiveSetup.ratio - r) < 0.08 ? "#232F42" : "#0B0E14",
                      border: "1px solid #232F42", color: "#cbd5e1",
                    }}
                  >
                    {r}R
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Compact Dozen-Account Search, Platform Filter & Bulk Selection Bar */}
        <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 2 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 4, background: "#18202F", border: "1px solid #232F42", padding: "0 6px", height: 22 }}>
              <Search size={10} color="#62758F" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search accounts..."
                style={{ flex: 1, minWidth: 0, background: "transparent", border: "none", color: "#F1F5F9", fontSize: 9, outline: "none", fontFamily: "inherit" }}
              />
            </div>

            <button
              type="button"
              onClick={() => setPriceSyncMode((m) => (m === "auto" ? "manual" : "auto"))}
              style={{
                height: 22, padding: "0 6px", fontSize: 8, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                background: priceSyncMode === "auto" ? "rgba(0,210,255,0.12)" : "rgba(245,158,11,0.14)",
                border: `1px solid ${priceSyncMode === "auto" ? "#00D2FF55" : "#F59E0B66"}`,
                color: priceSyncMode === "auto" ? "#00D2FF" : "#F59E0B",
                flexShrink: 0,
              }}
              title="Auto translates chart prices using each MT5/NT8 account's own synced quote"
            >
              {priceSyncMode === "auto" ? "AUTO QUOTE" : "MAN BASIS"}
            </button>

            <button
              type="button"
              onClick={() => setCardDensity((d) => (d === "dense" ? "cards" : "dense"))}
              style={{
                height: 22, padding: "0 6px", fontSize: 8, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                background: cardDensity === "dense" ? "#232F42" : "#18202F",
                border: "1px solid #232F42",
                color: cardDensity === "dense" ? "#00F090" : "#94a3b8",
                display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0,
              }}
              title="Toggle dense rows for 12+ accounts"
            >
              <Layers size={9} />
              {cardDensity === "dense" ? "ROWS" : "CARDS"}
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
              {["ALL", "MT5", "NT8"].map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setFilterPlatform(p)}
                  style={{
                    padding: "1px 5px", fontSize: 8, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                    background: filterPlatform === p ? "rgba(0,210,255,0.16)" : "#18202F",
                    border: `1px solid ${filterPlatform === p ? "#00D2FF" : "#232F42"}`,
                    color: filterPlatform === p ? "#00D2FF" : "#94a3b8",
                  }}
                >
                  {p}
                </button>
              ))}
              {["ALL", "FUNDED", "EVAL"].map((ph) => (
                <button
                  key={ph}
                  type="button"
                  onClick={() => setFilterPhase(ph)}
                  style={{
                    padding: "1px 5px", fontSize: 8, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                    background: filterPhase === ph && ph !== "ALL" ? "rgba(0,240,144,0.14)" : "#18202F",
                    border: `1px solid ${filterPhase === ph && ph !== "ALL" ? "#00F090" : "#232F42"}`,
                    color: filterPhase === ph && ph !== "ALL" ? "#00F090" : "#62758F",
                  }}
                >
                  {ph === "ALL" ? "ANY" : ph}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleBulkSelectHealthy}
              style={{
                padding: "1px 5px", fontSize: 8, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                background: "#18202F", border: "1px solid #00F09044", color: "#00F090",
                display: "inline-flex", alignItems: "center", gap: 3,
              }}
              title="Arm all healthy visible accounts & skip critical DD"
            >
              <HeartPulse size={9} /> SAFE ARM
            </button>
          </div>
        </div>

        {/* Select/Unselect Bar + Pre-Trade Risk/Reward Totals */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 9, color: "#94a3b8", paddingTop: 2 }}>
          <button
            type="button"
            onClick={handleToggleAllSelect}
            style={{ background: "none", border: "none", color: "#00D2FF", fontSize: 9, fontWeight: 800, cursor: "pointer", padding: 0, fontFamily: "inherit" }}
          >
            {filteredTickets.length > 0 && filteredTickets.every((t) => t.account.selected)
              ? `☐ Bench Visible (${filteredTickets.length})`
              : `☑ Arm Visible (${filteredTickets.length})`}
          </button>
          <div>
            Risk: <b style={{ color: "#FF3B69" }}>-{fmtMoney(fleetStats.totalRiskUsd).replace(".00", "")}</b>{" "}
            <span style={{ color: "#232F42" }}>|</span>{" "}
            Reward: <b style={{ color: "#00F090" }}>+{fmtMoney(fleetStats.totalRewardUsd).replace(".00", "")}</b>
          </div>
        </div>

        {toastMsg && (
          <div
            style={{
              padding: "5px 8px",
              fontSize: 10,
              fontWeight: 700,
              background: toastMsg.type === "error" ? "rgba(255,59,105,0.16)" : toastMsg.type === "success" ? "rgba(0,240,144,0.16)" : "rgba(0,210,255,0.16)",
              border: `1px solid ${toastMsg.type === "error" ? "#FF3B69" : toastMsg.type === "success" ? "#00F090" : "#00D2FF"}`,
              color: toastMsg.type === "error" ? "#FF3B69" : toastMsg.type === "success" ? "#00F090" : "#00D2FF",
            }}
          >
            {toastMsg.text}
          </div>
        )}
      </div>

      {/* 2. SCROLLABLE ACCOUNT RISK & LIVE POSITION CARDS */}
      <div style={{ flex: 1, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 8 }}>
        {computedTickets.length === 0 ? (
          <div style={{ padding: 20, border: "1px dashed #232F42", textAlign: "center", display: "flex", flexDirection: "column", gap: 10, alignItems: "center" }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: "#F1F5F9" }}>No Local MT5 / NT8 Bridges Online</div>
            <div style={{ fontSize: 10, color: "#94a3b8", lineHeight: 1.5 }}>
              Attach <code>TradeSpace_MT5_Bridge.mq5</code> or compile <code>TradeSpace_NT8_Bridge.cs</code> to auto-register accounts, or preview the fleet sizing UI right now:
            </div>
            <button
              type="button"
              onClick={() => setDemoMode(true)}
              style={{
                padding: "6px 12px", background: "#18202F", border: "1px solid #00D2FF", color: "#00D2FF",
                fontSize: 10, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
              }}
            >
              LOAD DEMO FLEET PREVIEW
            </button>
          </div>
        ) : (
          <>
            {demoMode && accounts.length === 0 && (
              <div style={{ padding: "4px 8px", background: "rgba(245,158,11,0.15)", border: "1px solid rgba(245,158,11,0.4)", color: "#F59E0B", fontSize: 9, fontWeight: 800, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>DEMO FLEET PREVIEW (NOT LIVE)</span>
                <button type="button" onClick={() => setDemoMode(false)} style={{ background: "none", border: "none", color: "#F59E0B", cursor: "pointer", fontSize: 9, textDecoration: "underline", fontFamily: "inherit" }}>
                  Exit
                </button>
              </div>
            )}

            {filteredTickets.length === 0 ? (
              <div style={{ padding: 14, border: "1px dashed #232F42", textAlign: "center", fontSize: 10, color: "#94a3b8" }}>
                No accounts match filter ({computedTickets.length} connected).
              </div>
            ) : (
              filteredTickets.map((ticket) => (
                <AccountRiskCard
                  key={ticket.account.accountKey}
                  ticket={ticket}
                  currentPrice={effectiveSetup.entryPrice}
                  hasRrDrawing={rrSetup.hasDrawing}
                  compact={cardDensity === "dense"}
                  globalPreset={activePreset}
                  onToggleSelect={handleToggleSelect}
                  onStepQty={handleStepQty}
                  onQuickUpdateAccount={handleQuickUpdateAccount}
                  onAccountBeSl={(k) => handleFleetManagement("account_be_sl", k)}
                  onAccountPartialTp={(k) => handleFleetManagement("account_partial_tp", k)}
                  onAccountFlatten={(k) => handleFleetManagement("account_flatten", k)}
                  busy={Boolean(busyAction)}
                />
              ))
            )}
          </>
        )}
      </div>

      {/* 3. PINNED BOTTOM ACTION STRIP */}
      <div style={{ padding: "8px 10px", borderTop: "1px solid #232F42", background: "#0B0E14", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, flexShrink: 0 }}>
        <button
          type="button"
          disabled={transmitDisabled}
          onClick={handleTransmitFleet}
          style={{
            height: 40,
            background: !rrSetup.hasDrawing ? "#1E293B" : effectiveSetup.side === "SELL" ? "#F59E0B" : "#00F090",
            color: !rrSetup.hasDrawing ? "#94A3B8" : "#0B0E14",
            border: !rrSetup.hasDrawing ? "1px solid #334155" : "none",
            fontWeight: 900,
            fontSize: !rrSetup.hasDrawing ? 9 : 10,
            cursor: transmitDisabled ? "not-allowed" : "pointer",
            opacity: fleetStats.armedCount === 0 || !rrSetup.hasDrawing ? 0.65 : 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 5,
            fontFamily: "inherit",
            boxShadow: !transmitDisabled ? "0 0 12px rgba(0,240,144,0.2)" : "none",
          }}
          title={!rrSetup.hasDrawing ? "Draw a Risk/Reward box on the chart or use + LONG / + SHORT RR first" : "Transmit fleet orders"}
        >
          <Zap size={13} fill={!rrSetup.hasDrawing ? "none" : "#0B0E14"} />
          <span>{busyAction === "transmit" ? "TRANSMITTING..." : transmitLabel}</span>
        </button>

        <button
          type="button"
          disabled={Boolean(busyAction)}
          onClick={() => handleFleetManagement("flatten_all")}
          style={{
            height: 40,
            background: "#FF3B69",
            color: "#FFFFFF",
            border: "none",
            fontWeight: 900,
            fontSize: 10,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 5,
            fontFamily: "inherit",
            boxShadow: "0 0 12px rgba(255,59,105,0.22)",
          }}
        >
          <AlertTriangle size={13} />
          <span>FLATTEN ALL ACTIVE</span>
        </button>
      </div>

      {/* Expanded Universal Fleet Execution Cockpit */}
      {universalOpen && (
        <UniversalFleetModal
          symbol={symbol}
          livePrice={livePrice}
          instSpec={instSpec}
          rrSetup={rrSetup}
          effectiveSetup={effectiveSetup}
          entryMode={entryMode}
          setEntryMode={setEntryMode}
          priceSyncMode={priceSyncMode}
          setPriceSyncMode={setPriceSyncMode}
          anchorMode={anchorMode}
          setAnchorMode={setAnchorMode}
          globalHeatMultiplier={globalHeatMultiplier}
          setGlobalHeatMultiplier={setGlobalHeatMultiplier}
          activePreset={activePreset}
          onQuickSwitchGlobalModel={handleQuickSwitchGlobalModel}
          onQuickUpdateAccount={handleQuickUpdateAccount}
          presets={presets}
          activePresetId={activePresetId}
          setActivePresetId={setActivePresetId}
          allTickets={computedTickets}
          filteredTickets={filteredTickets}
          fleetStats={fleetStats}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          filterPlatform={filterPlatform}
          setFilterPlatform={setFilterPlatform}
          filterPhase={filterPhase}
          setFilterPhase={setFilterPhase}
          onToggleSelect={handleToggleSelect}
          onBulkSelectVisible={handleBulkSelectVisible}
          onBulkSelectHealthy={handleBulkSelectHealthy}
          onStepQty={handleStepQty}
          onFleetManagement={handleFleetManagement}
          onTransmitFleet={handleTransmitFleet}
          spawnOrSetRatioRR={spawnOrSetRatioRR}
          openRiskConfig={() => setRiskModalOpen(true)}
          busyAction={busyAction}
          transmitDisabled={transmitDisabled}
          transmitLabel={transmitLabel}
          onClose={() => setUniversalOpen(false)}
        />
      )}

      {/* Risk Config Modal */}
      {riskModalOpen && (
        <RiskConfigModal
          accounts={effectiveAccounts}
          activePreset={activePreset}
          basisOffset={basisOffset}
          onChangeBasisOffset={setBasisOffset}
          onSaveGlobalPreset={handleSavePreset}
          onUpdateAccount={handleQuickUpdateAccount}
          onBulkUpdateAccounts={async (updates) => {
            if (demoMode && accounts.length === 0) {
              const map = new Map(updates.map((u) => [u.accountKey, u.patch]));
              setDemoAccounts((prev) => prev.map((a) => (map.has(a.accountKey) ? { ...a, ...map.get(a.accountKey) } : a)));
            } else {
              await mutateExecution({ action: "bulk_update_accounts", updates }).catch((e) => showNotice("error", e.message));
            }
          }}
          onAutoDetectAccounts={handleAutoDetectAccounts}
          onApplyModelToAll={async () => {
            await handleResetRiskOverrides();
          }}
          onClose={() => setRiskModalOpen(false)}
        />
      )}
    </div>
  );
}
