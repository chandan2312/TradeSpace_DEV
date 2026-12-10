"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { Save, Repeat, Bell, BellPlus, Sidebar, LayoutGrid, Activity, ExternalLink, Power, Menu, X, Settings, Trash2, Wrench, BookOpen, Sun, Moon, Palette, Coffee, Compass, Zap, ChevronDown, Clock, Radar, Server } from "lucide-react";
import { LayoutIcon } from "../lib/layouts";
import IndicatorsMenu from "./IndicatorsMenu";
import { useChartSettings, switchTheme, THEME_PRESETS } from "../lib/chartSettings";
import { tradeRiskTelemetry, formatR } from "./autonomous/TradeTelemetry";
import SessionLedDot from "./autonomous/SessionLedDot";
import { getEetTime } from "../lib/time";

const TFS = ["M1", "M5", "M15", "M30", "H1", "H4", "D1"];
const TF_LABEL = { M1: "1m", M5: "5m", M15: "15m", M30: "30m", H1: "1h", H4: "4h", D1: "1D" };

const THEME_LIST = [
  { id: "dark", label: "Dark", icon: Moon, desc: "Classic dark mode" },
  { id: "light", label: "Light", icon: Sun, desc: "Clean light mode" },
  { id: "navyblue", label: "Navy", icon: Compass, desc: "Institutional navy" },
  { id: "creamy", label: "Creamy", icon: Coffee, desc: "Warm parchment" },
  { id: "midnight", label: "Midnight", icon: Moon, desc: "OLED Pitch Black" },
  { id: "matrix", label: "Matrix", icon: Zap, desc: "Terminal Phosphor" },
];

export default function TopBar({ 
  symbol, tf, setTf, tick, ticks, connected, onOpenPalette, onAddAlert, 
  onOpenAlerts, activeAlertCount, onOpenMarketBias, biasEnabled, onToggleBias,
  onOpenPip, isPipActive,
  layout, setLayout, syncOpts, setSyncOpts,
  watchlistOpen, setWatchlistOpen,
  savedLayouts, onLoadLayout, onOpenSaveLayout, onOpenLoop,
  indicators, setIndicators,
  loadedLayoutId, onUpdateLayout, onRenameLayout, onDeleteLayout,
  onOpenCorrelated, onOpenStrength,
  onOpenAutoCockpit, autoCockpitOpen, autonomousTrades = [],
  radarPairs = [], onOpenSettings,
  rightPanelMode, onToggleRiskPanel
}) {
  const digits = tick?.digits ?? 5;
  const [settings] = useChartSettings();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const activeTheme = mounted ? (settings.appTheme || "dark") : "dark";

  const [eetClock, setEetClock] = useState("");
  const [eetTz, setEetTz] = useState("EET");

  useEffect(() => {
    const tickClock = () => {
      const now = new Date();
      const { h, m, s, tz } = getEetTime(now);
      if (Number.isFinite(h)) {
        setEetClock(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`);
        setEetTz(tz || "EET");
      }
    };
    tickClock();
    const timer = setInterval(tickClock, 1000);
    return () => clearInterval(timer);
  }, []);

  const [showLayoutMenu, setShowLayoutMenu] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileTfOpen, setMobileTfOpen] = useState(false);
  const layoutMenuRef = useRef(null);
  const toolsMenuRef = useRef(null);
  const themeMenuRef = useRef(null);
  const mobileLayoutMenuRef = useRef(null);
  const mobileTfRef = useRef(null);

  useEffect(() => {
    const handleClick = (e) => {
      if (showLayoutMenu) {
        const clickedDesktop = layoutMenuRef.current && layoutMenuRef.current.contains(e.target);
        const clickedMobile = mobileLayoutMenuRef.current && mobileLayoutMenuRef.current.contains(e.target);
        if (!clickedDesktop && !clickedMobile) setShowLayoutMenu(false);
      }
      if (toolsMenuOpen) {
        const clickedTools = toolsMenuRef.current && toolsMenuRef.current.contains(e.target);
        if (!clickedTools) setToolsMenuOpen(false);
      }
      if (themeMenuOpen) {
        const clickedTheme = themeMenuRef.current && themeMenuRef.current.contains(e.target);
        if (!clickedTheme) setThemeMenuOpen(false);
      }
      if (mobileTfOpen) {
        const clickedMobileTf = mobileTfRef.current && mobileTfRef.current.contains(e.target);
        if (!clickedMobileTf) setMobileTfOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showLayoutMenu, toolsMenuOpen, themeMenuOpen, mobileTfOpen]);
  
  const [isCompactTf, setIsCompactTf] = useState(false);

  useEffect(() => {
    const checkCompact = () => {
      if (typeof window === "undefined") return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const isLandscape = window.matchMedia("(orientation: landscape)").matches || (w > h && w <= 1024);
      const isMobileLandscape = isLandscape && h <= 550;
      setIsCompactTf(w <= 1080 || isMobileLandscape || h <= 500);
    };
    checkCompact();
    window.addEventListener("resize", checkCompact);
    window.addEventListener("orientationchange", checkCompact);
    return () => {
      window.removeEventListener("resize", checkCompact);
      window.removeEventListener("orientationchange", checkCompact);
    };
  }, []);

  const toggleSync = (key) => setSyncOpts(prev => ({ ...prev, [key]: !prev[key] }));

  // Autonomous Trades Telemetry for TopBar status badge
  const activeAutoTrades = (autonomousTrades || []).filter((t) =>
    ["active", "managing", "closing", "open", "filling", "armed_fill", "pending"].includes(t.status)
  );
  const stagedAutoTrades = (autonomousTrades || []).filter((t) =>
    ["staged", "confirming", "armed"].includes(t.status)
  );

  const symbolStagedTrades = stagedAutoTrades.filter((t) => {
    if (!t || !symbol) return false;
    const sCanon = symbol.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    const tCanon = (t.symbol || t.tradeableSymbol || t.canonicalSymbol || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    return tCanon.includes(sCanon) || sCanon.includes(tCanon);
  });
  const symbolStagedCount = symbolStagedTrades.length;

  const symbolRadarPairs = (radarPairs || []).filter((p) => {
    if (!p || !symbol || p.dir === 0) return false;
    const sCanon = symbol.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    const pCanon = (p.symbol || p.tradeableSymbol || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    return pCanon.includes(sCanon) || sCanon.includes(pCanon);
  });
  const symbolRadarCount = symbolRadarPairs.length;

  // Cockpit badge should strictly display tradeDefault trades (not combine tradeProp & tradeDefault, which doubles R)
  const isPropTrade = (t) =>
    Boolean(
      t.isPropFirm ||
      t.managementLogic === "prop_firm_safe" ||
      t.legId === "prop_firm" ||
      t.legType === "prop_firm" ||
      /:MG2:|:PROP:|PROP_FIRM/i.test(String(t.brokerComment || ""))
    );
  const defaultActiveTrades = activeAutoTrades.filter((t) => !isPropTrade(t));
  // If tradeDefault trades exist, show only them; if only tradeProp trades exist, fallback to activeAutoTrades
  const displayAutoTrades = defaultActiveTrades.length > 0 ? defaultActiveTrades : activeAutoTrades;

  let autoNetR = 0;
  let hasAutoR = false;
  displayAutoTrades.forEach((t) => {
    if (t.status === "pending") return;
    const tel = tradeRiskTelemetry(t, ticks || {});
    const r = tel.actualR ?? tel.totalR ?? tel.priceR;
    if (r !== null && Number.isFinite(r)) {
      autoNetR += r;
      hasAutoR = true;
    }
  });
  const isAutoNetProfit = autoNetR >= 0;

  return (
    <header className="topbar-header" style={{
      display: "flex", alignItems: "center", gap: 8, padding: "0 12px",
      height: 40, minHeight: 40, maxHeight: 40,
      background: "var(--panel)", borderBottom: "1px solid var(--border)",
      flexWrap: "nowrap", position: "relative", zIndex: 100
    }}>
      <div className="logo-text hide-mobile" style={{ fontSize: 15, fontWeight: 700, letterSpacing: 0.2, whiteSpace: "nowrap", flexShrink: 0 }}>
        Trade<span style={{ opacity: 0.8, fontWeight: 500 }}>Space</span>
      </div>

      <button className="symbol-btn" onClick={onOpenPalette} title="Switch symbol (Ctrl+K or /)"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          fontWeight: 700,
          whiteSpace: "nowrap",
          flexShrink: 0,
          background: "var(--accent-soft, rgba(255, 255, 255, 0.08))",
          border: "1px solid var(--border-hi, rgba(255, 255, 255, 0.2))",
          color: "var(--text)",
          borderRadius: 6,
          padding: "4px 10px",
          transition: "all 0.15s ease"
        }}>
        <span style={{ opacity: 0.7 }}>⌕</span> {symbol}
        <SessionLedDot symbol={symbol} size={6.5} style={{ marginLeft: 2 }} />
      </button>

      <div style={{ position: "relative", flexShrink: 0 }}>
        <button 
          className="ghost" 
          onClick={() => setToolsMenuOpen(!toolsMenuOpen)} 
          title="Tools & Analytics" 
          aria-label="Tools & Analytics"
          style={{ 
            padding: "4px 8px", 
            fontSize: 12, 
            display: "flex", 
            alignItems: "center", 
            gap: 6, 
            flexShrink: 0,
            borderRadius: 6,
            background: toolsMenuOpen ? "var(--accent-soft, rgba(255, 255, 255, 0.12))" : "transparent",
            border: toolsMenuOpen ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.25))" : "1px solid transparent",
            color: toolsMenuOpen ? "var(--text)" : "var(--muted)",
            transition: "all 0.15s ease"
          }}
        >
          <Wrench size={14} />
        </button>

        {toolsMenuOpen && (
          <div ref={toolsMenuRef} style={{
            position: "absolute", top: "100%", left: 0, marginTop: 8,
            background: "var(--panel)", border: "1px solid var(--border)",
            borderRadius: 8, padding: 8, display: "flex", flexDirection: "column", gap: 4,
            boxShadow: "0 8px 24px rgba(0,0,0,0.5)", zIndex: 110, width: 220
          }}>
            <button className="dropdown-btn" onClick={() => { onOpenStrength?.(); setToolsMenuOpen(false); }}>
              <Activity size={14} /> Currency Strength Meter
            </button>
            <button className="dropdown-btn" onClick={() => { onOpenCorrelated?.(); setToolsMenuOpen(false); }}>
              <LayoutGrid size={14} /> Correlated Pairs
            </button>
            <button className="dropdown-btn" onClick={() => { onOpenMarketBias?.(); setToolsMenuOpen(false); }}>
              <Activity size={14} /> Master Market Bias
            </button>
            <Link href="/autonomous" className="dropdown-btn" onClick={() => setToolsMenuOpen(false)}>
              <Zap size={14} style={{ color: "var(--accent)" }} /> Autonomous
            </Link>
            <Link href="/autonomous?section=journal" className="dropdown-btn" onClick={() => setToolsMenuOpen(false)}>
              <BookOpen size={14} /> Journal
            </Link>
            <Link href="/autonomous?section=execution" className="dropdown-btn" onClick={() => setToolsMenuOpen(false)}>
              <Server size={14} style={{ color: "var(--accent)" }} /> Execution Hub
            </Link>
            <div style={{ height: 1, background: "var(--border)", margin: "4px 0" }} />
            <button 
              className="dropdown-btn" 
              onClick={() => { onToggleBias?.(); setToolsMenuOpen(false); }}
              style={{ color: biasEnabled ? "var(--green)" : "var(--muted)", fontWeight: 600 }}
            >
              <Power size={14} style={{ color: biasEnabled ? "var(--green)" : "var(--muted)" }} /> Bias Engine: {biasEnabled ? "ON" : "OFF"}
            </button>
          </div>
        )}
      </div>

      {/* Desktop Timeframe Buttons (Full 7 buttons on wide screens) */}
      <div className={`tf-container tf-full-group ${isCompactTf ? "hidden-tf" : ""}`} style={{ gap: 4, flexShrink: 0 }}>
        {TFS.map((t) => {
          const isActive = tf === t;
          return (
            <button
              key={t}
              onClick={() => setTf(t)}
              className="tf-btn"
              style={{
                padding: "4px 9px",
                fontSize: 12,
                fontWeight: isActive ? 700 : 500,
                whiteSpace: "nowrap",
                flexShrink: 0,
                borderRadius: 6,
                background: isActive ? "var(--accent-soft, rgba(255, 255, 255, 0.12))" : "transparent",
                border: isActive ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.28))" : "1px solid transparent",
                color: isActive ? "var(--text)" : "var(--muted)",
                transition: "all 0.15s ease",
              }}
            >
              {TF_LABEL[t]}
            </button>
          );
        })}
      </div>

      {/* Collapsed Timeframe Dropdown (Active on Mobile Portrait, Mobile Landscape, and Compact Viewports) */}
      <div className={`tf-dropdown-group ${isCompactTf ? "visible-tf" : ""}`} style={{ position: "relative", flexShrink: 0 }} ref={mobileTfRef}>
        <button
          className="ghost"
          onClick={() => setMobileTfOpen(!mobileTfOpen)}
          title="Select Timeframe"
          aria-label="Select Timeframe"
          style={{
            padding: "4px 8px",
            fontSize: 12,
            fontWeight: 700,
            display: "flex",
            alignItems: "center",
            gap: 4,
            borderRadius: 6,
            whiteSpace: "nowrap",
            flexShrink: 0,
            background: "var(--accent-soft, rgba(255, 255, 255, 0.12))",
            border: "1px solid var(--border-hi, rgba(255, 255, 255, 0.28))",
            color: "var(--text)",
            transition: "all 0.15s ease",
          }}
        >
          <span>{TF_LABEL[tf] || tf}</span>
          <ChevronDown size={12} />
        </button>

        {mobileTfOpen && (
          <>
            <div
              style={{ position: "fixed", inset: 0, zIndex: 120 }}
              onClick={() => setMobileTfOpen(false)}
            />
            <div
              style={{
                position: "absolute",
                top: "100%",
                left: 0,
                marginTop: 6,
                background: "var(--panel)",
                border: "1px solid var(--border-hi)",
                borderRadius: 8,
                boxShadow: "0 8px 24px rgba(0, 0, 0, 0.6)",
                zIndex: 130,
                display: "grid",
                gridTemplateColumns: "repeat(4, 1fr)",
                gap: 4,
                padding: 6,
                minWidth: 160,
              }}
            >
              {TFS.map((t) => {
                const isActive = tf === t;
                return (
                  <button
                    key={t}
                    onClick={() => {
                      setTf(t);
                      setMobileTfOpen(false);
                    }}
                    style={{
                      padding: "6px 8px",
                      fontSize: 12,
                      fontWeight: isActive ? 700 : 500,
                      borderRadius: 4,
                      textAlign: "center",
                      justifyContent: "center",
                      background: isActive ? "var(--accent-soft, rgba(255, 255, 255, 0.15))" : "transparent",
                      border: isActive ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.3))" : "1px solid transparent",
                      color: isActive ? "var(--text)" : "var(--muted)",
                      transition: "all 0.15s ease",
                    }}
                  >
                    {TF_LABEL[t]}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Mobile Top Controls: Quick Auto Cockpit Button + Hamburger Menu */}
      <div className="hide-desktop" style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
        {eetClock && (
          <span
            title={`Session Clock: ${eetClock} ${eetTz}`}
            style={{
              fontSize: 10,
              fontFamily: "monospace",
              fontWeight: 600,
              color: "var(--fg)",
              padding: "2px 6px",
              borderRadius: 5,
              border: "1px solid var(--border)",
              background: "rgba(255, 255, 255, 0.04)",
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              flexShrink: 0,
            }}
          >
            <Clock size={10} style={{ color: "var(--accent)" }} />
            <span>{eetClock}</span>
            <span style={{ fontSize: 8.5, color: "var(--accent)", fontWeight: 700 }}>{eetTz}</span>
          </span>
        )}
        <button
          className="ghost"
          onClick={onOpenAutoCockpit}
          title="Open Autonomous Cockpit"
          style={{
            padding: "4px 8px",
            fontSize: 11,
            fontWeight: 600,
            display: "flex",
            alignItems: "center",
            gap: 4,
            borderRadius: 6,
            border: displayAutoTrades.length > 0
              ? `1px solid ${isAutoNetProfit ? "rgba(38, 166, 154, 0.5)" : "rgba(239, 83, 80, 0.5)"}`
              : autoCockpitOpen
              ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.3))"
              : "1px solid var(--border)",
            background: displayAutoTrades.length > 0
              ? (isAutoNetProfit ? "rgba(38, 166, 154, 0.15)" : "rgba(239, 83, 80, 0.15)")
              : autoCockpitOpen
              ? "var(--accent-soft, rgba(255, 255, 255, 0.12))"
              : "transparent",
            color: displayAutoTrades.length > 0
              ? (isAutoNetProfit ? "var(--green)" : "var(--red)")
              : autoCockpitOpen
              ? "var(--text)"
              : "var(--muted)",
          }}
        >
          <Zap size={12} style={{ color: displayAutoTrades.length > 0 ? (isAutoNetProfit ? "var(--green)" : "var(--red)") : "var(--accent)" }} />
          <span>{displayAutoTrades.length > 0 ? `${displayAutoTrades.length}A` : "Auto"}</span>
          {displayAutoTrades.length > 0 && hasAutoR && (
            <span style={{ fontFamily: "monospace", fontSize: 10 }}>{formatR(autoNetR)}</span>
          )}
        </button>

        <button className="ghost" onClick={() => setMobileMenuOpen(!mobileMenuOpen)} style={{ padding: "4px 8px" }}>
          {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
        </button>
      </div>

      <div className="hide-mobile" style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
        <div style={{ position: "relative", borderLeft: "1px solid var(--border)", paddingLeft: 8, display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
        <button 
          className="ghost" 
          onClick={() => setShowLayoutMenu(!showLayoutMenu)} 
          title="Layout Settings"
          aria-label="Layout Settings"
          style={{ 
            padding: "4px 8px", 
            display: "flex", 
            alignItems: "center", 
            fontSize: 12, 
            flexShrink: 0,
            borderRadius: 6,
            background: showLayoutMenu ? "var(--accent-soft, rgba(255, 255, 255, 0.12))" : "transparent",
            border: showLayoutMenu ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.28))" : "1px solid transparent",
            color: showLayoutMenu ? "var(--text)" : "var(--muted)",
            transition: "all 0.15s ease",
          }}
        >
          <LayoutGrid size={14} />
        </button>
        {layout === "1" && (
          <button className="ghost" onClick={() => onOpenLoop?.()} title="Start Slideshow Loop" aria-label="Start Slideshow Loop" style={{ padding: "4px 8px", display: "flex", alignItems: "center", fontSize: 12, flexShrink: 0 }}>
            <Repeat size={14} />
          </button>
        )}

        {showLayoutMenu && (
          <div ref={layoutMenuRef} style={{
            position: "absolute", top: "100%", left: 0, marginTop: 4, zIndex: 100,
            background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 6,
            boxShadow: "0 4px 12px rgba(0,0,0,0.5)", padding: 12, width: 280,
            display: "flex", flexDirection: "column", gap: 12
          }}>
            <div>
              <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 8, textTransform: "uppercase", fontWeight: 600 }}>Grid</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {[
                  ["1"],
                  ["2v", "2h"],
                  ["3v", "3h", "3a", "3b", "3c", "3d"],
                  ["4", "4h", "4v", "4c", "4d"],
                  ["5a", "5b"],
                  ["6", "6h", "6v"],
                  ["8", "8v"]
                ].map((row, rIdx) => (
                  <div key={rIdx} style={{ display: "flex", gap: 8, alignItems: "center", borderBottom: rIdx < 6 ? "1px solid var(--border)" : "none", paddingBottom: rIdx < 6 ? 6 : 0 }}>
                    <div className="muted" style={{ width: 14, fontSize: 10, textAlign: "center", fontWeight: "bold" }}>{row[0].replace(/[^0-9]/g, '')}</div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", flex: 1 }}>
                      {row.map(l => (
                         <LayoutIcon key={l} layoutId={l} isActive={layout === l} onClick={() => setLayout(l)} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 4, textTransform: "uppercase", fontWeight: 600 }}>Sync Across Charts</div>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                {["symbol", "tf", "time", "crosshair"].map((k) => {
                  const active = Boolean(syncOpts[k]);
                  const label = k === "symbol" ? "SYM" : k === "tf" ? "TF" : k === "time" ? "TIME" : "CROSS";
                  return (
                    <button
                      key={k}
                      className="ghost"
                      onClick={() => toggleSync(k)}
                      style={{
                        padding: "3px 7px",
                        fontSize: 11,
                        fontWeight: active ? 700 : 500,
                        borderRadius: 4,
                        background: active ? "var(--accent-soft, rgba(255, 255, 255, 0.12))" : "transparent",
                        border: active ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.28))" : "1px solid transparent",
                        color: active ? "var(--text)" : "var(--muted)",
                        transition: "all 0.12s ease",
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ fontSize: 11, opacity: 0.6, textTransform: "uppercase", fontWeight: 600 }}>Saved Layouts</div>
                <div style={{ display: "flex", gap: 4 }}>
                  {loadedLayoutId && (
                    <button className="ghost" onClick={() => { onUpdateLayout(loadedLayoutId); setShowLayoutMenu(false); }} title="Save Current" style={{padding: "2px 6px", fontSize: 11}}>Save</button>
                  )}
                  <button className="ghost" onClick={() => { onOpenSaveLayout(); setShowLayoutMenu(false); }} title="Save As New" style={{padding: "2px 6px", fontSize: 11}}>Save As</button>
                </div>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 2, maxHeight: 150, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 4, padding: 4 }}>
                {savedLayouts && savedLayouts.length > 0 ? savedLayouts.map(l => (
                  <div key={l._id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "4px", background: l._id === loadedLayoutId ? "var(--accent-soft)" : "transparent", borderRadius: 4 }}>
                    <div onClick={() => { onLoadLayout(l._id); setShowLayoutMenu(false); }} style={{ cursor: "pointer", flex: 1, fontSize: 12, fontWeight: l._id === loadedLayoutId ? 700 : 400 }}>
                      {l.name}
                    </div>
                    <button className="ghost danger" onClick={(e) => { e.stopPropagation(); onDeleteLayout(l._id); }} style={{ padding: 4 }} title="Delete Layout">
                      <Trash2 size={12} />
                    </button>
                  </div>
                )) : (
                  <div className="muted" style={{ fontSize: 11, padding: 4, textAlign: "center" }}>No saved layouts</div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <IndicatorsMenu indicators={indicators} setIndicators={setIndicators} />

      {/* Desktop Taskbar: Auto Trades Indicator Toggle */}
      <button
        className="hide-mobile ghost"
        onClick={() => {
          setIndicators?.((prev) => ({ ...prev, autoTrades: prev?.autoTrades === false ? true : false }));
        }}
        title="Toggle Autonomous Trades Overlay on Chart (RR & Live P&L)"
        aria-label="Toggle Auto Trades Overlay"
        style={{
          padding: "4px 8px",
          fontSize: 12,
          display: "flex",
          alignItems: "center",
          fontWeight: 600,
          whiteSpace: "nowrap",
          flexShrink: 0,
          borderRadius: 6,
          background: indicators?.autoTrades !== false ? "rgba(34, 197, 94, 0.2)" : "transparent",
          border: indicators?.autoTrades !== false ? "1px solid rgba(34, 197, 94, 0.45)" : "1px solid transparent",
          color: indicators?.autoTrades !== false ? "#4ade80" : "var(--muted)",
          transition: "all 0.15s ease",
        }}
      >
        <Zap size={14} style={{ color: indicators?.autoTrades !== false ? "#4ade80" : "var(--muted)" }} />
      </button>

      {/* Desktop Taskbar: Staged Trades Indicator Toggle */}
      <button
        className="hide-mobile ghost"
        onClick={() => {
          setIndicators?.((prev) => ({ ...prev, stagedTrades: prev?.stagedTrades === false ? true : false }));
        }}
        title="Toggle Staged Setups Overlay on Chart (Pending RR & Targets)"
        aria-label="Toggle Staged Setups Overlay"
        style={{
          padding: "4px 8px",
          fontSize: 12,
          display: "flex",
          alignItems: "center",
          gap: 4,
          fontWeight: 600,
          whiteSpace: "nowrap",
          flexShrink: 0,
          borderRadius: 6,
          background: indicators?.stagedTrades !== false ? "rgba(245, 158, 11, 0.15)" : "transparent",
          border: indicators?.stagedTrades !== false ? "1px solid rgba(245, 158, 11, 0.45)" : "1px solid transparent",
          color: indicators?.stagedTrades !== false ? "#fbbf24" : "var(--muted)",
          transition: "all 0.15s ease",
        }}
      >
        <Clock size={14} style={{ color: indicators?.stagedTrades !== false ? "#fbbf24" : "var(--muted)" }} />
        {symbolStagedCount > 0 && (
          <span
            style={{
              fontSize: 10,
              padding: "1px 5px",
              borderRadius: 8,
              background: "#f59e0b",
              color: "#000",
              fontWeight: 800,
            }}
          >
            {symbolStagedCount}
          </span>
        )}
      </button>

      {/* Desktop Taskbar: Radar Ideas Indicator Toggle */}
      <button
        className="hide-mobile ghost"
        onClick={() => {
          setIndicators?.((prev) => ({ ...prev, radarTrades: prev?.radarTrades === false ? true : false }));
        }}
        title="Toggle Market Opportunity Radar Ideas Overlay on Chart (Violet & Orange RR Box)"
        aria-label="Toggle Radar Ideas Overlay"
        style={{
          padding: "4px 8px",
          fontSize: 12,
          display: "flex",
          alignItems: "center",
          gap: 4,
          fontWeight: 600,
          whiteSpace: "nowrap",
          flexShrink: 0,
          borderRadius: 6,
          background: indicators?.radarTrades !== false ? "rgba(168, 85, 247, 0.15)" : "transparent",
          border: indicators?.radarTrades !== false ? "1px solid rgba(168, 85, 247, 0.45)" : "1px solid transparent",
          color: indicators?.radarTrades !== false ? "var(--purple, #c084fc)" : "var(--muted)",
          transition: "all 0.15s ease",
        }}
      >
        <Radar size={14} style={{ color: indicators?.radarTrades !== false ? "#c084fc" : "var(--muted)" }} />
        {symbolRadarCount > 0 && (
          <span
            style={{
              fontSize: 10,
              padding: "1px 5px",
              borderRadius: 8,
              background: "#a855f7",
              color: "#ffffff",
              fontWeight: 800,
            }}
          >
            {symbolRadarCount}
          </span>
        )}
      </button>

      {/* Desktop Taskbar: Bias Engine & Market Brain Overlay Toggle */}
      <button
        className="hide-mobile ghost"
        onClick={() => {
          setIndicators?.((prev) => ({ ...prev, biasEngine: prev?.biasEngine === false ? true : false }));
        }}
        title="Toggle Bias Engine & Market Brain Overlay on Chart (Target DOL, EQ, OTE, Invalidation, FVGs)"
        aria-label="Toggle Bias Engine Overlay"
        style={{
          padding: "4px 8px",
          fontSize: 12,
          display: "flex",
          alignItems: "center",
          gap: 4,
          fontWeight: 600,
          whiteSpace: "nowrap",
          flexShrink: 0,
          borderRadius: 6,
          background: indicators?.biasEngine !== false ? "rgba(6, 182, 212, 0.15)" : "transparent",
          border: indicators?.biasEngine !== false ? "1px solid rgba(6, 182, 212, 0.45)" : "1px solid transparent",
          color: indicators?.biasEngine !== false ? "#22d3ee" : "var(--muted)",
          transition: "all 0.15s ease",
        }}
      >
        <Compass size={14} style={{ color: indicators?.biasEngine !== false ? "#22d3ee" : "var(--muted)" }} />
        <span>Bias</span>
      </button>

      <div style={{ position: "relative", flexShrink: 0 }} className="hide-mobile">
        <button
          className="ghost"
          onClick={() => setThemeMenuOpen(!themeMenuOpen)}
          title={`Theme: ${THEME_LIST.find(t => t.id === activeTheme)?.label || "Dark"}`}
          aria-label="Switch Theme"
          style={{ 
            padding: "4px 8px", 
            fontSize: 12, 
            display: "flex", 
            alignItems: "center", 
            flexShrink: 0,
            borderRadius: 6,
            background: themeMenuOpen ? "var(--accent-soft, rgba(255, 255, 255, 0.12))" : "transparent",
            border: themeMenuOpen ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.28))" : "1px solid transparent",
            color: themeMenuOpen ? "var(--text)" : "var(--muted)",
            transition: "all 0.15s ease",
          }}
        >
          {activeTheme === "light" ? <Sun size={14} /> :
           activeTheme === "navyblue" ? <Compass size={14} /> :
           activeTheme === "creamy" ? <Coffee size={14} /> :
           <Moon size={14} />}
        </button>

        {themeMenuOpen && (
          <div ref={themeMenuRef} style={{
            position: "absolute", top: "100%", left: 0, marginTop: 4,
            background: "var(--panel)", border: "1px solid var(--border)",
            borderRadius: 8, padding: 6, display: "flex", flexDirection: "column", gap: 4,
            boxShadow: "0 8px 24px rgba(0,0,0,0.5)", zIndex: 110, width: 170
          }}>
            <div style={{ fontSize: 10, opacity: 0.6, padding: "4px 8px", textTransform: "uppercase", fontWeight: 700 }}>Theme Mode</div>
            {THEME_LIST.map((t) => {
              const IconComp = t.icon;
              const isActive = activeTheme === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => { switchTheme(t.id); setThemeMenuOpen(false); }}
                  style={{
                    display: "flex", alignItems: "center", gap: 8, padding: "6px 8px",
                    background: isActive ? "var(--accent-soft)" : "transparent",
                    color: isActive ? "var(--accent)" : "var(--text)",
                    fontWeight: isActive ? 600 : 400,
                    borderRadius: 6, border: "none", cursor: "pointer", textAlign: "left", width: "100%",
                    fontSize: 12
                  }}
                >
                  <IconComp size={14} />
                  <span style={{ flex: 1 }}>{t.label}</span>
                  {isActive && <span style={{ fontSize: 11 }}>✓</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <button
        className="ghost hide-mobile"
        onClick={() => onOpenSettings?.("Broker Mapping")}
        title="Broker Symbol Mapping & Settings"
        aria-label="Broker Symbol Mapping & Settings"
        style={{ padding: "4px 8px", display: "flex", alignItems: "center", fontSize: 12, flexShrink: 0 }}
      >
        <Settings size={14} />
      </button>

      <div style={{ display: "flex", gap: 6, marginLeft: "auto", alignItems: "center", flexShrink: 0 }}>
        {/* Autonomous Live Cockpit Trigger */}
        <button
          className="ghost"
          onClick={onOpenAutoCockpit}
          title={`Autonomous Cockpit${displayAutoTrades.length > 0 ? ` (${displayAutoTrades.length} Active${hasAutoR ? ` · ${formatR(autoNetR)}` : ""})` : stagedAutoTrades.length > 0 ? ` (${stagedAutoTrades.length} Staged)` : " (Idle)"}`}
          aria-label="Toggle Autonomous Cockpit"
          style={{
            fontSize: 12,
            padding: "4px 8px",
            display: "flex",
            alignItems: "center",
            gap: 5,
            borderRadius: 6,
            border: displayAutoTrades.length > 0
              ? `1px solid ${isAutoNetProfit ? "rgba(38, 166, 154, 0.45)" : "rgba(239, 83, 80, 0.45)"}`
              : autoCockpitOpen
              ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.3))"
              : "1px solid var(--border)",
            background: displayAutoTrades.length > 0
              ? (isAutoNetProfit ? "rgba(38, 166, 154, 0.12)" : "rgba(239, 83, 80, 0.12)")
              : autoCockpitOpen
              ? "var(--accent-soft, rgba(255, 255, 255, 0.12))"
              : "transparent",
            color: displayAutoTrades.length > 0
              ? (isAutoNetProfit ? "var(--green)" : "var(--red)")
              : autoCockpitOpen
              ? "var(--text)"
              : "var(--fg)",
            fontWeight: 600,
            cursor: "pointer",
            whiteSpace: "nowrap",
            flexShrink: 0,
            transition: "all 0.15s ease",
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: displayAutoTrades.length > 0
                ? (isAutoNetProfit ? "var(--green)" : "var(--red)")
                : stagedAutoTrades.length > 0
                ? "var(--muted)"
                : "var(--muted)",
              boxShadow: displayAutoTrades.length > 0
                ? (isAutoNetProfit ? "0 0 6px var(--green)" : "0 0 6px var(--red)")
                : "none",
            }}
          />
          <Zap size={13} style={{ color: displayAutoTrades.length > 0 ? (isAutoNetProfit ? "var(--green)" : "var(--red)") : "var(--muted)" }} />
          {displayAutoTrades.length > 0 ? (
            <span style={{ fontFamily: "monospace", fontSize: 11 }}>
              {displayAutoTrades.length}A{hasAutoR ? ` · ${formatR(autoNetR)}` : ""}
            </span>
          ) : stagedAutoTrades.length > 0 ? (
            <span style={{ fontSize: 11, color: "var(--muted)" }}>{stagedAutoTrades.length}S</span>
          ) : null}
        </button>

        {layout === "1" && (
          <button 
            className="ghost" 
            onClick={() => onOpenPip?.()} 
            title={isPipActive ? "Floating Window Active" : "Pop out chart to floating window (PiP)"} 
            aria-label="Picture in Picture"
            style={{ fontSize: 12, padding: "4px 8px", display: "flex", alignItems: "center", color: isPipActive ? "var(--brand)" : "inherit", flexShrink: 0 }}
          >
            <ExternalLink size={14} />
          </button>
        )}
        <button className="ghost" onClick={() => onOpenAlerts?.()} title="View Alerts" aria-label="View Alerts" style={{ fontSize: 12, padding: "4px 8px", display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          <Bell size={14} />
          {activeAlertCount > 0 && (
            <span style={{ fontSize: 10, padding: "1px 5px", borderRadius: 8, background: "var(--bg-inverse)", color: "var(--text-inverse)", fontWeight: 700 }}>
              {activeAlertCount}
            </span>
          )}
        </button>
        <button onClick={() => onAddAlert?.()} title="Create alert at market price" aria-label="Create Alert" style={{ fontSize: 12, padding: "4px 8px", display: "flex", alignItems: "center", flexShrink: 0 }}>
          <BellPlus size={14} />
        </button>
        <button
          onClick={() => onToggleRiskPanel?.()}
          title="Multi-Account Risk Manager & Live Positions"
          aria-label="Risk Terminal"
          style={{
            fontSize: 11,
            fontWeight: 800,
            padding: "4px 9px",
            display: "flex",
            alignItems: "center",
            gap: 5,
            flexShrink: 0,
            borderRadius: 4,
            background: rightPanelMode === "risk" ? "rgba(0, 240, 144, 0.16)" : "transparent",
            border: rightPanelMode === "risk" ? "1px solid rgba(0, 240, 144, 0.45)" : "1px solid var(--border)",
            color: rightPanelMode === "risk" ? "#00F090" : "var(--fg)",
          }}
        >
          <Zap size={13} color={rightPanelMode === "risk" ? "#00F090" : "var(--accent)"} />
          <span className="hide-mobile">Risk &amp; Exec</span>
        </button>
        <button className="ghost hide-mobile" onClick={() => setWatchlistOpen(!watchlistOpen)} title={watchlistOpen ? "Hide Watchlist" : "Show Watchlist"} aria-label="Toggle Watchlist" style={{ fontSize: 12, padding: "4px 8px", display: "flex", alignItems: "center", flexShrink: 0 }}>
          <Sidebar size={14} />
        </button>
      </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        {eetClock && (
          <div
            className="hide-mobile"
            title={`Market Session Clock: ${eetClock} ${eetTz} (${eetTz === "EEST" ? "UTC+3 Summer" : "UTC+2 Winter"})\nEurope/Athens DST-synchronized to 17:00 NY Cash Close`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "3px 8px",
              borderRadius: 6,
              fontSize: 11,
              fontFamily: "monospace",
              fontWeight: 600,
              color: "var(--fg)",
              background: "rgba(255, 255, 255, 0.04)",
              border: "1px solid var(--border)",
              letterSpacing: "0.2px",
              flexShrink: 0,
              userSelect: "none",
            }}
          >
            <Clock size={12} style={{ color: "var(--accent)" }} />
            <span>{eetClock}</span>
            <span style={{ fontSize: 9, color: "var(--accent)", fontWeight: 700 }}>{eetTz}</span>
          </div>
        )}
        {tick && (
          <div className="num hide-mobile" style={{ fontSize: 15, fontWeight: 600 }}>
            <span className={tick.dir >= 0 ? "up" : "down"}>{Number(tick.bid).toFixed(digits)}</span>
          </div>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }} className="muted">
          <span style={{
            width: 8, height: 8, borderRadius: "50%",
            background: connected ? "var(--green)" : "var(--red)",
            animation: connected ? "none" : "pulse 1.2s infinite",
          }} />
          <span className="hide-mobile">{connected ? "live" : "reconnecting"}</span>
        </div>
      </div>

      {/* Mobile Dropdown Menu — Compact Institutional Row Tabs */}
      {mobileMenuOpen && (
        <div style={{
          position: "absolute", top: "100%", left: 0, right: 0, zIndex: 100,
          background: "var(--panel)", borderBottom: "1px solid var(--border-hi)",
          padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8,
          boxShadow: "0 8px 32px rgba(0,0,0,0.6)",
          maxHeight: "85vh", overflowY: "auto"
        }}>
          {/* Row 1: Core Navigation & Cockpit Tabs */}
          <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1fr 1fr", gap: 6 }}>
            <button
              className="ghost"
              onClick={() => { setMobileMenuOpen(false); onOpenAutoCockpit?.(); }}
              style={{
                fontSize: 11, padding: "6px 8px", display: "flex", alignItems: "center", gap: 5,
                borderRadius: 6, fontWeight: 700,
                background: displayAutoTrades.length > 0
                  ? (isAutoNetProfit ? "rgba(38, 166, 154, 0.15)" : "rgba(239, 83, 80, 0.15)")
                  : "var(--panel-2)",
                border: "1px solid var(--border)",
                color: displayAutoTrades.length > 0 ? (isAutoNetProfit ? "var(--green)" : "var(--red)") : "var(--text)",
              }}
            >
              <Zap size={13} style={{ color: "var(--accent)" }} />
              <span>Cockpit</span>
              {displayAutoTrades.length > 0 && <span style={{ marginLeft: "auto", fontSize: 9 }}>●</span>}
            </button>
            <Link
              href="/autonomous?section=journal"
              className="ghost"
              onClick={() => setMobileMenuOpen(false)}
              style={{
                fontSize: 11, padding: "6px 8px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                borderRadius: 6, textDecoration: "none", color: "var(--text)", background: "var(--panel-2)", border: "1px solid var(--border)"
              }}
            >
              <BookOpen size={12} /> <span>Journal</span>
            </Link>
            <Link
              href="/autonomous"
              className="ghost"
              onClick={() => setMobileMenuOpen(false)}
              style={{
                fontSize: 11, padding: "6px 8px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                borderRadius: 6, textDecoration: "none", color: "var(--text)", background: "var(--panel-2)", border: "1px solid var(--border)"
              }}
            >
              <Zap size={12} style={{ color: "var(--accent)" }} /> <span>Auto</span>
            </Link>
            <button
              className="ghost"
              onClick={onToggleBias}
              style={{
                fontSize: 11, padding: "6px 8px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                borderRadius: 6, fontWeight: 700,
                background: biasEnabled ? "rgba(0, 200, 83, 0.15)" : "var(--panel-2)",
                color: biasEnabled ? "var(--green)" : "var(--muted)",
                border: `1px solid ${biasEnabled ? "rgba(0, 200, 83, 0.3)" : "var(--border)"}`
              }}
            >
              <Power size={12} /> <span>{biasEnabled ? "ON" : "OFF"}</span>
            </button>
          </div>

          {/* Row 2: Analysis & Views Tabs */}
          <div style={{ display: "grid", gridTemplateColumns: layout === "1" ? "repeat(5, 1fr)" : "repeat(4, 1fr)", gap: 6 }}>
            <button
              className="ghost"
              onClick={() => setShowLayoutMenu(!showLayoutMenu)}
              style={{
                fontSize: 11, padding: "6px 4px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                borderRadius: 6,
                background: showLayoutMenu ? "var(--accent-soft, rgba(255, 255, 255, 0.12))" : "transparent",
                border: showLayoutMenu ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.28))" : "1px solid var(--border)",
                color: showLayoutMenu ? "var(--text)" : "var(--muted)",
              }}
            >
              <LayoutGrid size={12} /> <span>Grid</span>
            </button>
            <button
              className="ghost"
              onClick={() => { setMobileMenuOpen(false); onOpenCorrelated?.(); }}
              style={{
                fontSize: 11, padding: "6px 4px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                borderRadius: 6, border: "1px solid var(--border)", background: "var(--panel-2)"
              }}
            >
              <LayoutGrid size={12} color="var(--accent)" /> <span>Pairs</span>
            </button>
            <button
              className="ghost"
              onClick={() => { setMobileMenuOpen(false); onOpenStrength?.(); }}
              style={{
                fontSize: 11, padding: "6px 4px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                borderRadius: 6, border: "1px solid var(--border)", background: "var(--panel-2)"
              }}
            >
              <Activity size={12} /> <span>CSM</span>
            </button>
            <button
              className="ghost"
              onClick={() => { setMobileMenuOpen(false); onOpenMarketBias?.(); }}
              style={{
                fontSize: 11, padding: "6px 4px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                borderRadius: 6, border: "1px solid var(--border)", background: "var(--panel-2)"
              }}
            >
              <Compass size={12} /> <span>Bias</span>
            </button>
            {layout === "1" && (
              <button
                className="ghost"
                onClick={() => { setMobileMenuOpen(false); onOpenPip?.(); }}
                style={{
                  fontSize: 11, padding: "6px 4px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                  borderRadius: 6, border: "1px solid var(--border)", background: "var(--panel-2)", color: isPipActive ? "var(--brand)" : "inherit"
                }}
              >
                <ExternalLink size={12} /> <span>Pip</span>
              </button>
            )}
          </div>

          {/* Layout Configuration Sub-Menu */}
          {showLayoutMenu && (
            <div ref={mobileLayoutMenuRef} style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 6, padding: 8, display: "flex", flexDirection: "column", gap: 10 }}>
              <div>
                <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 6, textTransform: "uppercase", fontWeight: 700 }}>Grid Presets</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {[
                    ["1"],
                    ["2v", "2h"],
                    ["3v", "3h", "3a", "3b", "3c", "3d"],
                    ["4", "4h", "4v", "4c", "4d"],
                    ["5a", "5b"],
                    ["6", "6h", "6v"],
                    ["8", "8v"]
                  ].map((row, rIdx) => (
                    <div key={rIdx} style={{ display: "flex", gap: 8, alignItems: "center", borderBottom: rIdx < 6 ? "1px solid var(--border)" : "none", paddingBottom: rIdx < 6 ? 6 : 0 }}>
                      <div className="muted" style={{ width: 14, fontSize: 10, textAlign: "center", fontWeight: "bold" }}>{row[0].replace(/[^0-9]/g, '')}</div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", flex: 1 }}>
                        {row.map(l => (
                           <LayoutIcon 
                             key={l} 
                             layoutId={l} 
                             isActive={layout === l} 
                             onClick={() => { 
                               setLayout(l); 
                               setShowLayoutMenu(false); 
                               setMobileMenuOpen(false); 
                             }} 
                           />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div style={{ fontSize: 10, opacity: 0.6, marginBottom: 4, textTransform: "uppercase", fontWeight: 700 }}>Sync Options</div>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {["symbol", "tf", "time", "crosshair"].map((k) => {
                    const active = Boolean(syncOpts[k]);
                    const label = k === "symbol" ? "SYM" : k === "tf" ? "TF" : k === "time" ? "TIME" : "CROSS";
                    return (
                      <button
                        key={k}
                        className="ghost"
                        onClick={() => toggleSync(k)}
                        style={{
                          padding: "3px 6px",
                          fontSize: 10,
                          fontWeight: active ? 700 : 500,
                          borderRadius: 4,
                          background: active ? "var(--accent-soft, rgba(255, 255, 255, 0.12))" : "transparent",
                          border: active ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.28))" : "1px solid transparent",
                          color: active ? "var(--text)" : "var(--muted)",
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Row 3: Overlays & Indicators Segmented Chips */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, background: "var(--bg)", padding: "4px 6px", borderRadius: 6, border: "1px solid var(--border)" }}>
            <button
              onClick={() => setIndicators?.(p => ({ ...p, autoTrades: p?.autoTrades === false }))}
              style={{
                flex: 1, fontSize: 10, padding: "4px 6px", borderRadius: 4, fontWeight: 600,
                background: indicators?.autoTrades !== false ? "rgba(34, 197, 94, 0.2)" : "transparent",
                border: indicators?.autoTrades !== false ? "1px solid rgba(34, 197, 94, 0.45)" : "1px solid transparent",
                color: indicators?.autoTrades !== false ? "#4ade80" : "var(--muted)",
              }}
            >
              Auto {indicators?.autoTrades !== false ? "ON" : "OFF"}
            </button>
            <button
              onClick={() => setIndicators?.(p => ({ ...p, stagedTrades: p?.stagedTrades === false }))}
              style={{
                flex: 1, fontSize: 10, padding: "4px 6px", borderRadius: 4, fontWeight: 600,
                background: indicators?.stagedTrades !== false ? "rgba(245, 158, 11, 0.2)" : "transparent",
                border: indicators?.stagedTrades !== false ? "1px solid rgba(245, 158, 11, 0.45)" : "1px solid transparent",
                color: indicators?.stagedTrades !== false ? "#fbbf24" : "var(--muted)",
              }}
            >
              Staged {symbolStagedCount > 0 ? `(${symbolStagedCount})` : (indicators?.stagedTrades !== false ? "ON" : "OFF")}
            </button>
            <button
              onClick={() => setIndicators?.(p => ({ ...p, radarTrades: p?.radarTrades === false }))}
              style={{
                flex: 1, fontSize: 10, padding: "4px 6px", borderRadius: 4, fontWeight: 600,
                background: indicators?.radarTrades !== false ? "rgba(168, 85, 247, 0.2)" : "transparent",
                border: indicators?.radarTrades !== false ? "1px solid rgba(168, 85, 247, 0.45)" : "1px solid transparent",
                color: indicators?.radarTrades !== false ? "#c084fc" : "var(--muted)",
              }}
            >
              Radar {symbolRadarCount > 0 ? `(${symbolRadarCount})` : (indicators?.radarTrades !== false ? "ON" : "OFF")}
            </button>
            <button
              onClick={() => setIndicators?.(p => ({ ...p, biasEngine: p?.biasEngine === false }))}
              style={{
                flex: 1, fontSize: 10, padding: "4px 6px", borderRadius: 4, fontWeight: 600,
                background: indicators?.biasEngine !== false ? "rgba(6, 182, 212, 0.2)" : "transparent",
                border: indicators?.biasEngine !== false ? "1px solid rgba(6, 182, 212, 0.45)" : "1px solid transparent",
                color: indicators?.biasEngine !== false ? "#22d3ee" : "var(--muted)",
              }}
            >
              Bias {indicators?.biasEngine !== false ? "ON" : "OFF"}
            </button>
            <div style={{ flexShrink: 0 }}>
              <IndicatorsMenu indicators={indicators} setIndicators={setIndicators} />
            </div>
            {layout === "1" && (
              <button className="ghost" onClick={() => { onOpenLoop(); setMobileMenuOpen(false); }} title="Slideshow Loop" style={{ padding: "4px 6px", borderRadius: 4, fontSize: 10 }}>
                <Repeat size={12} />
              </button>
            )}
          </div>

          {/* Row 4: Theme Segmented Tabs & Panel Toggles */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, justifyContent: "space-between" }}>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", flex: 1 }}>
              {THEME_LIST.map((t) => {
                const isActive = activeTheme === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => switchTheme(t.id)}
                    style={{
                      fontSize: 10, padding: "4px 7px", borderRadius: 4, cursor: "pointer",
                      background: isActive ? "var(--accent)" : "var(--panel-2)",
                      color: isActive ? "#ffffff" : "var(--text-muted)",
                      border: `1px solid ${isActive ? "var(--accent)" : "var(--border)"}`,
                      fontWeight: isActive ? 700 : 500,
                    }}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
            <div style={{ display: "flex", gap: 4 }}>
              <button
                className="ghost"
                onClick={() => setWatchlistOpen(!watchlistOpen)}
                title="Watchlist"
                style={{
                  padding: "4px 8px",
                  borderRadius: 4,
                  background: watchlistOpen ? "var(--accent-soft, rgba(255, 255, 255, 0.12))" : "transparent",
                  border: watchlistOpen ? "1px solid var(--border-hi, rgba(255, 255, 255, 0.28))" : "1px solid transparent",
                  color: watchlistOpen ? "var(--text)" : "var(--muted)",
                }}
              >
                <Sidebar size={14} />
              </button>
              <button className="ghost" onClick={() => { setMobileMenuOpen(false); onOpenAlerts?.(); }} title="Alerts" style={{ padding: "4px 8px", borderRadius: 4 }}>
                <Bell size={14} />
              </button>
              <button className="ghost" onClick={() => { setMobileMenuOpen(false); onOpenSettings?.("Broker Mapping"); }} title="Broker Mapping & Settings" style={{ padding: "4px 8px", borderRadius: 4 }}>
                <Settings size={14} />
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
