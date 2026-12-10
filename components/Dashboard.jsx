"use client";

import "@/lib/clientDeduplicator";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Toaster, toast as sonnerToast } from "sonner";
import TopBar from "./TopBar";
import ChartPanel from "./ChartPanel";
import Watchlist from "./Watchlist";
import AlertsPanel from "./AlertsPanel";
import SymbolPalette from "./SymbolPalette";
import TimeframePalette from "./TimeframePalette";
import AlertDialog from "./AlertDialog";
import ChecklistPanel from "./ChecklistPanel";
import SaveLayoutModal from "./SaveLayoutModal";
import { CheckSquare, Maximize2, Minimize2, Play, Pause, SkipBack, SkipForward, Square, ArrowUp, ArrowDown, Flag, LayoutGrid, X, Zap, Activity } from "lucide-react";
import BiasPanel from "./BiasPanel";
import MiniBiasHeader from "./MiniBiasHeader";
import ChartSettingsModal from "./ChartSettingsModal";
import CorrelatedPairsModal from "./CorrelatedPairsModal";
import CurrencyStrengthMeter from "./CurrencyStrengthMeter";
import AutonomousLiveHUD from "./autonomous/AutonomousLiveHUD";
import MultiAccountPanel from "./terminal/MultiAccountPanel";
import LoopController from "./LoopController";
import { useChartSettings } from "../lib/chartSettings";
import { LAYOUT_CONFIG } from "../lib/layouts";
import { sanitizeDrawings } from "../lib/draw/core.js";
import { canonOf } from "../lib/autonomous/symbols.js";
import { toCanonicalSymbol } from "../lib/symbols/mapping.js";
import { hydrateTemplatesFromServer } from "../lib/draw/templates.js";
import { getTradingDayKey, getTradingDateString } from "../lib/time.js";

// Strip un-anchored (pre-time-model) drawings from a stored {symbol:[...]} blob
// so loading an old layout can't reintroduce drawings that won't place on TF.
function sanitizeDrawingsBlob(str) {
  try {
    const all = JSON.parse(str || "{}");
    for (const k of Object.keys(all)) {
      if (k.includes(":")) { delete all[k]; continue; } // legacy per-TF keys
      all[k] = sanitizeDrawings(all[k]);
    }
    return JSON.stringify(all);
  } catch { return "{}"; }
}

const api = async (path, opts) => {
  const res = await fetch(path, {
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  return res.json();
};

function playAlertSound() {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return;
  try {
    const ctx = new AudioContext();
    const beeps = 5;
    for (let i = 0; i < beeps; i++) {
      const time = ctx.currentTime + i * 1.0;
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = "sine";
      osc1.frequency.setValueAtTime(880, time);
      osc1.frequency.exponentialRampToValueAtTime(440, time + 0.1);
      gain1.gain.setValueAtTime(0, time);
      gain1.gain.linearRampToValueAtTime(0.5, time + 0.05);
      gain1.gain.exponentialRampToValueAtTime(0.01, time + 0.2);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(time);
      osc1.stop(time + 0.2);
    }
  } catch (e) {}
}

function showBrowserNotification(alert) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  new Notification(`TradeSpace Alert: ${alert.symbol}`, {
    body: `${alert.condition} ${alert.price} triggered @ ${alert.triggeredPrice}`,
  });
}

export default function Dashboard() {
  const [isHydrated, setIsHydrated] = useState(false);
  const [panes, setPanes] = useState([{ id: 1, symbol: "EURUSD", tf: "M5" }]);
  const [activePaneId, setActivePaneId] = useState(1);
  const [fullScreenPaneId, setFullScreenPaneId] = useState(null);
  const [preFullScreenPanes, setPreFullScreenPanes] = useState(null);
  const [layout, setLayout] = useState("1"); // "1", "2v", "2h", "4", "6", "8"
  const [gridFractions, setGridFractions] = useState({});
  const [isDragging, setIsDragging] = useState(false);
  const [syncOpts, setSyncOpts] = useState({ symbol: false, tf: false, time: false, crosshair: false });
  const [watchlistOpen, setWatchlistOpen] = useState(true);
  const [rightPanelMode, setRightPanelMode] = useState("watchlist"); // "watchlist" | "risk"
  const [mobileRiskOpen, setMobileRiskOpen] = useState(false);
  const [symbolFlags, setSymbolFlags] = useState({}); // { symbol: "red" | "blue" | "green" | "yellow" }
  const [indicators, setIndicators] = useState({ biasEngine: true, autoTrades: true, stagedTrades: true, radarTrades: true }); // { patternId: bool } — ƒx pattern toggles
  
  // Loop Mode State
  const [isLooping, setIsLooping] = useState(false);
  const [loopMenuOpen, setLoopMenuOpen] = useState(false);
  const [loopInterval, setLoopInterval] = useState(5000);
  const [loopColors, setLoopColors] = useState(["red"]);
  const [loopSource, setLoopSource] = useState("all_flags");

  const [alerts, setAlerts] = useState([]);
  const [alertsLoaded, setAlertsLoaded] = useState(false);
  const [autonomousTrades, setAutonomousTrades] = useState([]);
  const [radarPairs, setRadarPairs] = useState([]);
  const [autonomousState, setAutonomousState] = useState({
    config: null,
    brokerAccount: null,
    logs: [],
    isScanning: false,
    executionTrades: [],
    executionDiagnostics: null,
    allTimeSlots: [],
    allSymbolProfiles: {},
    allEntryModels: {},
    universe: [],
  });
  const [watchlists, setWatchlists] = useState([]);
  const [activeListId, setActiveListId] = useState(null);
  const watchlistsRef = useRef(watchlists);
  const activeListIdRef = useRef(activeListId);
  const [watchlistLayouts, setWatchlistLayouts] = useState({});
  const watchlistLayoutsRef = useRef({});
  const layoutStateRef = useRef({ panes, layout, activePaneId });

  useEffect(() => {
    watchlistsRef.current = watchlists;
    activeListIdRef.current = activeListId;
  }, [watchlists, activeListId]);
  
  useEffect(() => { 
    layoutStateRef.current = { panes, layout, activePaneId }; 
  }, [panes, layout, activePaneId]);
  const [ticks, setTicks] = useState({}); // SYM -> {bid, ask, digits, dir}
  const [connected, setConnected] = useState(false);
  const [palette, setPalette] = useState(null); // null | { type: "symbol"|"timeframe", mode?: "switch"|"add", query?: string }
  const [alertDraft, setAlertDraft] = useState(null); // {price} | null
  const [error, setError] = useState(null);
  const [alertsOpen, setAlertsOpen] = useState(false); // Global modal now
  const [marketBiasOpen, setMarketBiasOpen] = useState(false);
  const [correlatedOpen, setCorrelatedOpen] = useState(false);
  const [correlatedSymbols, setCorrelatedSymbols] = useState([]);
  const [strengthOpen, setStrengthOpen] = useState(false);
  const [autoCockpitOpen, setAutoCockpitOpen] = useState(false);
  const [biasEnabled, setBiasEnabled] = useState(false); // default off to save RAM on RDP
  const [savedLayouts, setSavedLayouts] = useState([]);
  const [loadedLayoutId, setLoadedLayoutId] = useState(null);
  const [saveLayoutOpen, setSaveLayoutOpen] = useState(false);
  const [activeNotesSymbol, setActiveNotesSymbol] = useState(null);
  const [notesPanelData, setNotesPanelData] = useState({ checklist: [], notes: "" });

  const wsRef = useRef(null);
  const symbolsRef = useRef([]); 
  const barsCache = useRef(new Map()); // `${sym}:${tf}` -> { bars, at }
  const toastTimer = useRef(null);
  const autonomousLoadingRef = useRef(false);

  const [syncedLogicalRange, setSyncedLogicalRange] = useState(null);
  const [syncedCrosshair, setSyncedCrosshair] = useState(null);
  const [chartSettingsOpen, setChartSettingsOpen] = useState(false);
  const [chartSettingsTab, setChartSettingsTab] = useState("Symbol");
  const [joinChainAlertId, setJoinChainAlertId] = useState(null);
  const [settings] = useChartSettings();

  // ---------- App Theme Sync ----------
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.body.setAttribute("data-theme", settings.appTheme || "dark");
    }
  }, [settings.appTheme]);

  // ---------- Dynamic Tab Title Sync ----------
  useEffect(() => {
    if (typeof document === "undefined") return;

    const getShortSymbol = (s) => {
      if (!s) return "";
      const clean = String(s).toUpperCase().trim();
      const map = {
        EURUSD: "EU", GBPUSD: "GU", USDJPY: "UJ", AUDUSD: "AU",
        USDCAD: "UC", USDCHF: "UF", NZDUSD: "NU", EURJPY: "EJ",
        GBPJPY: "GJ", EURGBP: "EG", AUDJPY: "AJ", CADJPY: "CJ",
        CHFJPY: "FJ", EURAUD: "EA", EURCAD: "EC", EURCHF: "EF",
        GBPAUD: "GA", GBPCAD: "GC", GBPCHF: "GF", AUDCAD: "AC",
        AUDCHF: "AF", AUDNZD: "AN", CADCHF: "CF", NZDJPY: "NJ",
        NZDCAD: "NC", NZDCHF: "NF", GBPNZD: "GN", EURNZD: "EN",
        XAUUSD: "GOLD", GOLD: "GOLD", XAGUSD: "SLV", SILVER: "SLV",
        US30: "US30", NAS100: "NAS", USTEC: "NAS", SPX500: "SPX",
        US500: "SPX", GER30: "DAX", GER40: "DAX", DAX: "DAX",
        BTCUSD: "BTC", BTCUSDT: "BTC", ETHUSD: "ETH", ETHUSDT: "ETH",
        SOLUSD: "SOL", SOLUSDT: "SOL", XRPUSD: "XRP"
      };
      if (map[clean]) return map[clean];
      if (clean.length === 6 && !clean.includes("USD") && !clean.includes("US")) {
        return clean.substring(0, 1) + clean.substring(3, 4);
      }
      return clean.length > 6 ? clean.substring(0, 4) : clean;
    };

    const TF_MAP = { M1: "1m", M5: "5m", M15: "15m", M30: "30m", H1: "1h", H4: "4h", D1: "1D" };
    const currentPanesSig = (panes || []).map(p => `${p.symbol}:${p.tf}`).join(",");
    const activeLayoutObj = savedLayouts?.find(l => {
      if (l._id !== loadedLayoutId) return false;
      if (l.layoutMode && l.layoutMode !== layout) return false;
      const lPanesSig = (l.panes || []).map(p => `${p.symbol}:${p.tf}`).join(",");
      return lPanesSig === currentPanesSig;
    });

    const titleParts = [];

    if (activeLayoutObj?.name) {
      titleParts.push(activeLayoutObj.name);
    }

    if (panes && panes.length > 0) {
      if (panes.length === 1 && panes[0]) {
        const symShort = getShortSymbol(panes[0].symbol);
        const tfStr = TF_MAP[panes[0].tf] || panes[0].tf || "";
        titleParts.push(`${symShort} ${tfStr}`.trim());
      } else {
        const uniqueShorts = [...new Set(panes.map(p => getShortSymbol(p.symbol)).filter(Boolean))];
        titleParts.push(uniqueShorts.join(", "));
      }
    }

    titleParts.push("TradeSpace");
    document.title = titleParts.filter(Boolean).join(" · ");
  }, [panes, layout, loadedLayoutId, savedLayouts]);

  // ---------- boot: restore prefs ----------
  useEffect(() => {
    const getTabItem = (key) => {
      try {
        let val = sessionStorage.getItem(key);
        if (!val) {
          val = localStorage.getItem(key);
          if (val) sessionStorage.setItem(key, val);
        }
        return val;
      } catch {
        return null;
      }
    };

    const syncFromStorage = () => {
      try {
        const p = getTabItem("ts_panes");
        if (p) {
          const parsed = JSON.parse(p);
          if (parsed.length) setPanes(parsed.map(x => ({ ...x, symbol: toCanonicalSymbol(x.symbol) })));
        }
        const l = getTabItem("ts_layout");
        if (l) setLayout(l);
        const gf = getTabItem("ts_grid_fractions");
        if (gf) setGridFractions(JSON.parse(gf));
        const s = getTabItem("ts_sync");
        if (s) setSyncOpts(JSON.parse(s));
        const w = localStorage.getItem("ts_watchlist_open");
        if (w) setWatchlistOpen(w === "true");
        const today = getTradingDateString(Date.now());
        const f = localStorage.getItem("ts_symbol_flags");
        const fDate = localStorage.getItem("ts_symbol_flags_date");
        if (f) {
          try {
            const parsed = JSON.parse(f);
            const storedDate = parsed?.tradingDate || fDate;
            const flagsObj = parsed?.flags && typeof parsed.flags === "object" ? parsed.flags : (parsed?.tradingDate ? {} : parsed);
            if (!storedDate || storedDate === today) {
              setSymbolFlags(flagsObj || {});
            } else {
              setSymbolFlags({});
              localStorage.setItem("ts_symbol_flags", JSON.stringify({}));
              localStorage.setItem("ts_symbol_flags_date", today);
            }
          } catch {}
        }
        const ind = localStorage.getItem("ts_indicators");
        if (ind) {
          const parsed = JSON.parse(ind);
          setIndicators(prev => ({ biasEngine: true, autoTrades: true, stagedTrades: true, radarTrades: true, ...parsed }));
        }
        const lid = getTabItem("ts_loaded_layout_id");
        if (lid) setLoadedLayoutId(lid);
        const be = localStorage.getItem("ts_bias_enabled");
        if (be !== null) setBiasEnabled(be === "true");

        const bc = localStorage.getItem("ts_bars_cache");
        if (bc) {
          try {
            const parsed = JSON.parse(bc);
            const now = Date.now();
            for (const [k, v] of Object.entries(parsed)) {
              // Institutional Freshness Gate: strictly discard persistent cache older than 3 minutes.
              // Never contaminate the chart with hours-old candles or cross-symbol price anomalies!
              if (v && v.at && (now - v.at < 180_000) && Array.isArray(v.bars) && v.bars.length > 0) {
                const first = v.bars[0]?.close;
                const last = v.bars[v.bars.length - 1]?.close;
                if (first > 0 && last > 0 && (last / first >= 0.2 && last / first <= 5.0)) {
                  barsCache.current.set(k, v);
                }
              }
            }
          } catch {}
        }
        
        const lsrc = localStorage.getItem("ts_loop_source");
        if (lsrc) setLoopSource(lsrc);
        const linter = localStorage.getItem("ts_loop_interval");
        if (linter) setLoopInterval(Number(linter));

        const wl = localStorage.getItem("ts_watchlist_layouts");
        if (wl) {
           const parsed = JSON.parse(wl);
           setWatchlistLayouts(parsed);
           watchlistLayoutsRef.current = parsed;
        }
      } catch {}
    };

    syncFromStorage();
    setIsHydrated(true);

    fetch("/api/settings").then(r => r.json()).then(d => {
      if (d.ok && d.settings) {
        if (d.settings.flags) {
          const today = getTradingDateString(Date.now());
          const storedDate = d.settings.flagsDate || d.settings.flags?.tradingDate;
          const flagsObj = d.settings.flags?.flags && typeof d.settings.flags.flags === "object"
            ? d.settings.flags.flags
            : (d.settings.flags?.tradingDate ? {} : d.settings.flags);
          if (!storedDate || storedDate === today) {
            setSymbolFlags(flagsObj || {});
            localStorage.setItem("ts_symbol_flags", JSON.stringify(flagsObj || {}));
            localStorage.setItem("ts_symbol_flags_date", today);
          } else {
            setSymbolFlags({});
            localStorage.setItem("ts_symbol_flags", JSON.stringify({}));
            localStorage.setItem("ts_symbol_flags_date", today);
            fetch("/api/settings", { method: "PATCH", body: JSON.stringify({ flags: {}, flagsDate: today }) }).catch(()=>{});
          }
        }
        if (d.settings.indicators) {
          setIndicators(prev => ({ biasEngine: true, autoTrades: true, stagedTrades: true, radarTrades: true, ...d.settings.indicators }));
          localStorage.setItem("ts_indicators", JSON.stringify({ biasEngine: true, autoTrades: true, stagedTrades: true, radarTrades: true, ...d.settings.indicators }));
        }
        if (typeof d.settings.biasEnabled === "boolean") {
          setBiasEnabled(d.settings.biasEnabled);
          localStorage.setItem("ts_bias_enabled", String(d.settings.biasEnabled));
        }
        if (d.settings.watchlistLayouts) {
          setWatchlistLayouts(d.settings.watchlistLayouts);
          watchlistLayoutsRef.current = d.settings.watchlistLayouts;
          localStorage.setItem("ts_watchlist_layouts", JSON.stringify(d.settings.watchlistLayouts));
        }
        if (d.settings.drawings) {
          const rawDrawings = typeof d.settings.drawings === "string" ? d.settings.drawings : JSON.stringify(d.settings.drawings);
          const cleaned = sanitizeDrawingsBlob(rawDrawings);
          if (cleaned !== localStorage.getItem("ts_drawings")) {
            localStorage.setItem("ts_drawings", cleaned);
            window.dispatchEvent(new Event("storage"));
            window.dispatchEvent(new CustomEvent("ts_drawings_sync"));
          }
        }
        if (d.settings.toolTemplates) {
          hydrateTemplatesFromServer(d.settings.toolTemplates);
        }
      }
    }).catch(console.error);

    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }
  }, []);

  // ---------- Auto-Sync Drawings on Focus/Tab Switch ----------
  const lastSyncDrawingsRef = useRef(0);
  useEffect(() => {
    const syncDrawingsFromBackend = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastSyncDrawingsRef.current < 15_000) return;
      lastSyncDrawingsRef.current = now;
      fetch("/api/settings")
        .then((r) => r.json())
        .then((d) => {
          if (d.ok && d.settings?.drawings) {
            const rawDrawings = typeof d.settings.drawings === "string" ? d.settings.drawings : JSON.stringify(d.settings.drawings);
            const cleaned = sanitizeDrawingsBlob(rawDrawings);
            if (cleaned !== localStorage.getItem("ts_drawings")) {
              localStorage.setItem("ts_drawings", cleaned);
              window.dispatchEvent(new Event("storage"));
              window.dispatchEvent(new CustomEvent("ts_drawings_sync"));
            }
          }
          if (d.ok && d.settings?.toolTemplates) {
            hydrateTemplatesFromServer(d.settings.toolTemplates);
          }
        })
        .catch(() => {});
    };

    window.addEventListener("focus", syncDrawingsFromBackend);
    document.addEventListener("visibilitychange", syncDrawingsFromBackend);
    return () => {
      window.removeEventListener("focus", syncDrawingsFromBackend);
      document.removeEventListener("visibilitychange", syncDrawingsFromBackend);
    };
  }, []);

  // ---------- App Theme Sync ----------
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.body.setAttribute("data-theme", settings.appTheme || "dark");
    }
  }, [settings.appTheme]);

  // Sync state to local/session storage
  // PiP State — null = closed, "mobile" = in-app float overlay, Window obj = Document PiP
  const [pipWindow, setPipWindow] = useState(null);
  const [pipPos, setPipPos] = useState({ x: 16, y: 80 }); // in-app float position
  const pipDragRef = useRef(null);

  const openPip = async () => {
    // If already open, close it
    if (pipWindow) {
      if (pipWindow === "mobile") {
        setPipWindow(null);
      } else if (pipWindow instanceof HTMLVideoElement) {
        if (document.pictureInPictureElement) {
          try { await document.exitPictureInPicture(); } catch {}
        }
        setPipWindow(null);
      } else if (pipWindow.close) {
        try { pipWindow.close(); } catch {}
        setPipWindow(null);
      }
      return;
    }

    // Desktop Document Picture-in-Picture API
    const isTouchDevice = typeof window !== "undefined" && (("ontouchstart" in window) || navigator.maxTouchPoints > 0);
    const hasPipApi = typeof window !== "undefined" && "documentPictureInPicture" in window;

    if (hasPipApi && !isTouchDevice) {
      try {
        const pip = await window.documentPictureInPicture.requestWindow({
          width: 1000,
          height: 700,
        });

        // Copy stylesheets
        [...document.styleSheets].forEach((styleSheet) => {
          try {
            const cssRules = [...styleSheet.cssRules].map((rule) => rule.cssText).join('');
            const style = document.createElement('style');
            style.textContent = cssRules;
            pip.document.head.appendChild(style);
          } catch (e) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.type = styleSheet.type;
            link.media = styleSheet.media;
            link.href = styleSheet.href;
            pip.document.head.appendChild(link);
          }
        });
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = '/index.css';
        pip.document.head.appendChild(link);

        pip.addEventListener("pagehide", () => setPipWindow(null));
        setPipWindow(pip);
        return;
      } catch (err) {
        console.error("Document PiP error:", err);
      }
    }

    // Mobile / Android Native Video Picture-in-Picture Fallback via Canvas Stream
    if (typeof document !== "undefined" && "pictureInPictureEnabled" in document && document.pictureInPictureEnabled) {
      const chartContainer = document.querySelector(".tv-lightweight-charts");
      if (chartContainer) {
        const canvases = Array.from(chartContainer.querySelectorAll("canvas"));
        if (canvases.length > 0) {
          const masterCanvas = document.createElement("canvas");
          const rect = chartContainer.getBoundingClientRect();
          const dpr = window.devicePixelRatio || 1;
          masterCanvas.width = rect.width * dpr;
          masterCanvas.height = rect.height * dpr;
          const ctx = masterCanvas.getContext("2d");
          ctx.scale(dpr, dpr);

          let rafId;
          const drawMaster = () => {
            // Fill background
            ctx.fillStyle = getComputedStyle(document.body).getPropertyValue("--bg") || "#0d1117";
            ctx.fillRect(0, 0, rect.width, rect.height);
            // Draw all chart canvases
            canvases.forEach(c => {
              const cRect = c.getBoundingClientRect();
              const x = cRect.left - rect.left;
              const y = cRect.top - rect.top;
              if (cRect.width > 0 && cRect.height > 0) {
                ctx.drawImage(c, x, y, cRect.width, cRect.height);
              }
            });
            rafId = requestAnimationFrame(drawMaster);
          };
          drawMaster();

          const stream = masterCanvas.captureStream(30);
          const video = document.createElement("video");
          video.srcObject = stream;
          video.muted = true;
          video.playsInline = true;

          video.onloadedmetadata = async () => {
            try {
              await video.play();
              
              if ("mediaSession" in navigator) {
                navigator.mediaSession.metadata = new window.MediaMetadata({
                  title: "TradeSpace Live Chart",
                  artist: "Auto-Scroll: ON (Play)",
                });

                navigator.mediaSession.setActionHandler('play', () => {
                  navigator.mediaSession.metadata.artist = "Auto-Scroll: ON (Play)";
                  video.play();
                  window.dispatchEvent(new CustomEvent("pip-action", { detail: "play" }));
                });
                
                navigator.mediaSession.setActionHandler('pause', () => {
                  navigator.mediaSession.metadata.artist = "Auto-Scroll: OFF (Paused)";
                  // keep video playing so stream doesn't freeze completely on Android
                  video.play();
                  window.dispatchEvent(new CustomEvent("pip-action", { detail: "pause" }));
                });
                
                navigator.mediaSession.setActionHandler('previoustrack', () => {
                  window.dispatchEvent(new CustomEvent("pip-action", { detail: "zoom-out" }));
                });
                
                navigator.mediaSession.setActionHandler('nexttrack', () => {
                  window.dispatchEvent(new CustomEvent("pip-action", { detail: "zoom-in" }));
                });
              }

              await video.requestPictureInPicture();
              setPipWindow(video);
            } catch (e) {
              console.error("Video PiP failed:", e);
              cancelAnimationFrame(rafId);
              // Fallback to in-app overlay if Native PiP is blocked
              setPipPos({ x: 16, y: 80 });
              setPipWindow("mobile");
            }
          };

          video.addEventListener("leavepictureinpicture", () => {
            cancelAnimationFrame(rafId);
            setPipWindow(null);
          });
          return;
        }
      }
    }

    // Absolute fallback: In-app floating overlay
    setPipPos({ x: 16, y: 80 });
    setPipWindow("mobile");
  };

  // Drag handler for mobile in-app floating overlay
  const onPipDragStart = useCallback((e) => {
    e.preventDefault();
    const startX = (e.touches ? e.touches[0].clientX : e.clientX) - pipPos.x;
    const startY = (e.touches ? e.touches[0].clientY : e.clientY) - pipPos.y;
    const onMove = (ev) => {
      const cx = ev.touches ? ev.touches[0].clientX : ev.clientX;
      const cy = ev.touches ? ev.touches[0].clientY : ev.clientY;
      const newX = Math.max(0, Math.min(window.innerWidth - 220, cx - startX));
      const newY = Math.max(0, Math.min(window.innerHeight - 200, cy - startY));
      setPipPos({ x: newX, y: newY });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onUp);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onUp);
  }, [pipPos.x, pipPos.y]);

  const saveTabItem = (key, value) => {
    try {
      sessionStorage.setItem(key, value);
      localStorage.setItem(key, value);
    } catch {}
  };

  useEffect(() => { if (isHydrated) saveTabItem("ts_panes", JSON.stringify(panes)); }, [panes, isHydrated]);
  useEffect(() => { if (isHydrated) saveTabItem("ts_layout", layout); }, [layout, isHydrated]);
  useEffect(() => { if (isHydrated) saveTabItem("ts_grid_fractions", JSON.stringify(gridFractions)); }, [gridFractions, isHydrated]);
  useEffect(() => { if (isHydrated) saveTabItem("ts_sync", JSON.stringify(syncOpts)); }, [syncOpts, isHydrated]);
  useEffect(() => { if (isHydrated) localStorage.setItem("ts_watchlist_open", String(watchlistOpen)); }, [watchlistOpen, isHydrated]);
  
  useEffect(() => { 
    if (isHydrated) {
      const today = getTradingDateString(Date.now());
      localStorage.setItem("ts_symbol_flags", JSON.stringify(symbolFlags)); 
      localStorage.setItem("ts_symbol_flags_date", today);
      fetch("/api/settings", { method: "PATCH", body: JSON.stringify({ flags: symbolFlags, flagsDate: today }) }).catch(()=>{});
    }
  }, [symbolFlags, isHydrated]);

  // Auto-reset symbol flags at day end (Europe/Athens midnight rollover / 5:00 PM New York)
  const lastFlagsDateRef = useRef(getTradingDateString(Date.now()));
  useEffect(() => {
    const checkFlagsDayRollover = () => {
      const today = getTradingDateString(Date.now());
      if (!today) return;
      if (today !== lastFlagsDateRef.current) {
        lastFlagsDateRef.current = today;
        setSymbolFlags((prev) => {
          if (!prev || Object.keys(prev).length === 0) return prev;
          console.log("[Flags] Trading day rollover to", today, "— resetting flags for the new day.");
          try {
            localStorage.setItem("ts_symbol_flags", JSON.stringify({}));
            localStorage.setItem("ts_symbol_flags_date", today);
            fetch("/api/settings", { method: "PATCH", body: JSON.stringify({ flags: {}, flagsDate: today }) }).catch(()=>{});
          } catch {}
          return {};
        });
      }
    };

    const interval = setInterval(checkFlagsDayRollover, 15000);
    window.addEventListener("focus", checkFlagsDayRollover);
    document.addEventListener("visibilitychange", checkFlagsDayRollover);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", checkFlagsDayRollover);
      document.removeEventListener("visibilitychange", checkFlagsDayRollover);
    };
  }, []);

  useEffect(() => { 
    if (isHydrated) {
      localStorage.setItem("ts_indicators", JSON.stringify(indicators)); 
      fetch("/api/settings", { method: "PATCH", body: JSON.stringify({ indicators }) }).catch(()=>{});
    }
  }, [indicators, isHydrated]);

  // Continuously sync current layout state to the active list profile
  useEffect(() => {
    if (!isHydrated || !activeListId) return;
    const stored = watchlistLayoutsRef.current[activeListId];
    const isSame = stored && 
                   JSON.stringify(stored.panes) === JSON.stringify(panes) && 
                   stored.layout === layout && 
                   stored.activePaneId === activePaneId;
    
    if (!isSame) {
      const currentLayout = { panes, layout, activePaneId };
      const nextLayouts = { ...watchlistLayoutsRef.current, [activeListId]: currentLayout };
      watchlistLayoutsRef.current = nextLayouts;
      setWatchlistLayouts(nextLayouts);
      localStorage.setItem("ts_watchlist_layouts", JSON.stringify(nextLayouts));
      
      clearTimeout(window._wlSyncTimer);
      window._wlSyncTimer = setTimeout(() => {
        fetch("/api/settings", { method: "PATCH", body: JSON.stringify({ watchlistLayouts: nextLayouts }) }).catch(()=>{});
      }, 2000);
    }
  }, [panes, layout, activePaneId, activeListId, isHydrated]);

  // ---------- Keyboard Shortcuts ----------
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.ctrlKey && (e.key === "f" || e.key === "F")) {
        e.preventDefault();
        toggleFullscreen(activePaneId);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activePaneId, fullScreenPaneId, panes, preFullScreenPanes]);

  // ---------- Loop Mode Logic ----------
  const loopSymbols = useMemo(() => {
    if (!loopSource || loopSource === "all_flags") {
      const flagged = Object.keys(symbolFlags).filter(sym => Boolean(symbolFlags[sym]));
      if (flagged.length > 0) return flagged;
      return watchlists[0]?.symbols || [];
    }
    if (loopSource.startsWith("flag:")) {
      const col = loopSource.replace("flag:", "");
      return Object.keys(symbolFlags).filter(sym => symbolFlags[sym] === col);
    }
    if (loopSource === "flags_multi") {
      return Object.keys(symbolFlags).filter(sym => loopColors.includes(symbolFlags[sym]));
    }
    if (loopSource.startsWith("wl:")) {
      const wlId = loopSource.replace("wl:", "");
      const wl = watchlists.find(w => w._id === wlId);
      return wl?.symbols || [];
    }
    if (loopSource === "all_wl") {
      const set = new Set();
      watchlists.forEach(w => (w.symbols || []).forEach(s => set.add(s)));
      return Array.from(set);
    }
    if (loopSource === "auto") {
      const set = new Set();
      (autonomousTrades || []).forEach(t => {
        const s = t.tradeableSymbol || t.symbol || t.canonicalSymbol;
        if (s) set.add(s);
      });
      return Array.from(set);
    }
    if (loopSource === "radar") {
      const set = new Set();
      (radarPairs || []).forEach(p => {
        const s = p.tradeableSymbol || p.symbol;
        if (s) set.add(s);
      });
      return Array.from(set);
    }
    return Object.keys(symbolFlags).filter(sym => loopColors.includes(symbolFlags[sym]));
  }, [loopSource, loopColors, symbolFlags, watchlists, autonomousTrades, radarPairs]);

  const handleLoopSourceChange = useCallback((newSource) => {
    setLoopSource(newSource);
    try { localStorage.setItem("ts_loop_source", newSource); } catch {}
    let nextSymbols = [];
    if (newSource.startsWith("wl:")) {
      const wl = watchlists.find(w => w._id === newSource.replace("wl:", ""));
      nextSymbols = wl?.symbols || [];
    } else if (newSource === "all_wl") {
      const set = new Set();
      watchlists.forEach(w => (w.symbols || []).forEach(s => set.add(s)));
      nextSymbols = Array.from(set);
    } else if (newSource === "auto") {
      const set = new Set();
      (autonomousTrades || []).forEach(t => {
        const s = t.tradeableSymbol || t.symbol || t.canonicalSymbol;
        if (s) set.add(s);
      });
      nextSymbols = Array.from(set);
    } else if (newSource === "radar") {
      const set = new Set();
      (radarPairs || []).forEach(p => {
        const s = p.tradeableSymbol || p.symbol;
        if (s) set.add(s);
      });
      nextSymbols = Array.from(set);
    } else if (newSource === "all_flags") {
      nextSymbols = Object.keys(symbolFlags).filter(sym => Boolean(symbolFlags[sym]));
    } else if (newSource.startsWith("flag:")) {
      const col = newSource.replace("flag:", "");
      nextSymbols = Object.keys(symbolFlags).filter(sym => symbolFlags[sym] === col);
    }
    if (nextSymbols.length > 0 && (!panes[0]?.symbol || !nextSymbols.includes(panes[0]?.symbol))) {
      setPanes(prev => [{ ...prev[0], symbol: nextSymbols[0] }]);
    }
  }, [watchlists, autonomousTrades, radarPairs, symbolFlags, panes]);

  const handleLoopIntervalChange = useCallback((newInterval) => {
    setLoopInterval(newInterval);
    try { localStorage.setItem("ts_loop_interval", String(newInterval)); } catch {}
  }, []);

  // Keyboard navigation when slideshow loop is open (Space = pause/play, Left/Right = prev/next, Esc = close)
  useEffect(() => {
    if (!loopMenuOpen || layout !== "1") return;
    const handleKeyDown = (e) => {
      if (e.defaultPrevented || (typeof window !== "undefined" && window.__ts_drawing_selected)) return;
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || e.target?.isContentEditable) return;

      if (e.code === "Space") {
        e.preventDefault();
        setIsLooping((prev) => !prev);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        loopPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        loopNext();
      } else if (e.key === "Escape") {
        e.preventDefault();
        setIsLooping(false);
        setLoopMenuOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [loopMenuOpen, layout, loopSymbols]);

  useEffect(() => {
    if (!isLooping || layout !== "1" || loopSymbols.length === 0) return;
    const interval = setInterval(() => {
      setPanes(prev => {
        const currentSym = prev[0].symbol;
        const currentIndex = loopSymbols.indexOf(currentSym);
        const nextIndex = (currentIndex + 1) % loopSymbols.length;
        return [{ ...prev[0], symbol: loopSymbols[nextIndex] }];
      });
    }, loopInterval);
    return () => clearInterval(interval);
  }, [isLooping, layout, loopSymbols, loopInterval]);

  const loopPrev = () => {
    if (loopSymbols.length === 0) return;
    setPanes(prev => {
      const currentSym = prev[0].symbol;
      const currentIndex = loopSymbols.indexOf(currentSym);
      const prevIndex = (currentIndex - 1 + loopSymbols.length) % loopSymbols.length;
      return [{ ...prev[0], symbol: loopSymbols[prevIndex] }];
    });
  };

  const loopNext = () => {
    if (loopSymbols.length === 0) return;
    setPanes(prev => {
      const currentSym = prev[0].symbol;
      const currentIndex = loopSymbols.indexOf(currentSym);
      const nextIndex = (currentIndex + 1) % loopSymbols.length;
      return [{ ...prev[0], symbol: loopSymbols[nextIndex] }];
    });
  };

  // ---------- WebSockets Subscriptions ----------
  useEffect(() => {
    const paneSymbols = panes.map(p => p.symbol).filter(Boolean);
    const autoSymbols = (autonomousTrades || []).map(t => t.symbol).filter(Boolean);
    const activeCorrelated = correlatedOpen ? correlatedSymbols : [];
    const chartList = [...new Set([...paneSymbols, ...activeCorrelated])];
    const unique = [...new Set([...chartList, ...autoSymbols])];
    symbolsRef.current = unique;
    if (wsRef.current?.readyState === 1) {
      wsRef.current.send(JSON.stringify({
        type: "subscribe",
        symbols: unique,
        chartSymbols: chartList,
      }));
    }
  }, [panes, autonomousTrades, correlatedOpen, correlatedSymbols]);

  const showToast = useCallback((text, type = "default") => {
    if (type === "success") sonnerToast.success(text);
    else if (type === "error") sonnerToast.error(text);
    else if (text.includes("🔔")) sonnerToast(text, { style: { background: "var(--panel)", border: "1px solid var(--accent)", color: "#fff", padding: "12px 16px", borderRadius: "12px", boxShadow: "0 8px 24px rgba(0,0,0,0.5)" } });
    else sonnerToast(text);
  }, []);


  const loadAlerts = useCallback(async () => {
    const data = await api("/api/alerts");
    if (data.ok) {
      const currentDayKey = getTradingDayKey(new Date());
      const filtered = (data.alerts || []).filter(a => {
        if (a.status === "triggered") {
          // Double removal: strictly show triggered alerts of date today only (Europe/Athens trading day)
          const alertDayKey = getTradingDayKey(a.triggeredAt || a.updatedAt || a.createdAt);
          return alertDayKey === currentDayKey;
        }
        return true;
      });
      setAlerts(filtered);
      setAlertsLoaded(true);
    }
  }, []);

  const loadWatchlists = useCallback(async () => {
    const data = await api("/api/watchlists");
    if (data.ok) {
      setWatchlists(data.watchlists);
      setActiveListId((prev) =>
        data.watchlists.some((w) => w._id === prev) ? prev : data.watchlists[0]?._id ?? null
      );
    }
  }, []);

  useEffect(() => {
    if (loadedLayoutId) localStorage.setItem("ts_loaded_layout_id", loadedLayoutId);
    else localStorage.removeItem("ts_loaded_layout_id");
  }, [loadedLayoutId]);
  const [biasData, setBiasData] = useState(null);
  const [biasLoading, setBiasLoading] = useState(false);

  const loadSavedLayouts = useCallback(async () => {
    const data = await api("/api/layouts");
    if (data.ok) {
      setSavedLayouts(data.layouts);
      // ONLY load default if no recent panes were restored (e.g. fresh start)
      if (!localStorage.getItem("ts_panes")) {
        const defId = localStorage.getItem("ts_default_layout_id");
        if (defId) {
          const l = data.layouts.find((x) => x._id === defId);
          if (l) {
            setLayout(l.layoutMode);
            setPanes(l.panes);
            if (l.gridFractions) setGridFractions(l.gridFractions);
            if (l.syncOpts) setSyncOpts(l.syncOpts);
            setActivePaneId(l.panes[0]?.id || 1);
            setLoadedLayoutId(defId);
          }
        }
      }
    }
  }, []);

  // bias engine scope: all symbols in all watchlists ∪ open panes
  const biasSymbols = useMemo(() => {
    let allSyms = panes.map(p => p.symbol);
    watchlists.forEach(w => {
      if (w.symbols) allSyms.push(...w.symbols);
    });
    return [...new Set(allSyms)].sort();
  }, [watchlists, panes]);

  const loadBias = useCallback(async () => {
    if (!biasEnabled || !biasSymbols.length) {
      setBiasData(null);
      return;
    }
    setBiasLoading(true);
    try {
      const data = await api(`/api/bias?symbols=${encodeURIComponent(biasSymbols.join(","))}`);
      if (data.ok) setBiasData(data);
    } catch {}
    setBiasLoading(false);
  }, [biasEnabled, biasSymbols.join(",")]);

  const lastAutoLoadTimeRef = useRef(0);
  const loadAutonomousTrades = useCallback(async (force = false) => {
    const now = Date.now();
    if (autonomousLoadingRef.current) return;
    if (!force && (now - lastAutoLoadTimeRef.current < 15_000)) return;
    lastAutoLoadTimeRef.current = now;
    autonomousLoadingRef.current = true;
    try {
      const autoRes = await api("/api/autonomous");
      if (autoRes?.ok) {
        setAutonomousState({
          config: autoRes.config || null,
          brokerAccount: autoRes.brokerAccount || null,
          logs: Array.isArray(autoRes.logs) ? autoRes.logs : [],
          isScanning: Boolean(autoRes.isScanning),
          executionTrades: Array.isArray(autoRes.executionTrades) ? autoRes.executionTrades : [],
          executionDiagnostics: autoRes.executionDiagnostics || null,
          allTimeSlots: Array.isArray(autoRes.allTimeSlots) ? autoRes.allTimeSlots : [],
          allSymbolProfiles: autoRes.allSymbolProfiles || {},
          allEntryModels: autoRes.allEntryModels || {},
          universe: Array.isArray(autoRes.allWatchlistSymbols) ? autoRes.allWatchlistSymbols : (autoRes.universe || []),
        });
      }
      const autoList = autoRes?.ok ? [
        ...(Array.isArray(autoRes.activeTrades) ? autoRes.activeTrades : []),
        ...(Array.isArray(autoRes.stagedTrades) ? autoRes.stagedTrades : []),
        ...(Array.isArray(autoRes.executionTrades) ? autoRes.executionTrades : []),
        ...(Array.isArray(autoRes.recentClosed) ? autoRes.recentClosed : []),
      ] : [];
      const rawList = autoList.filter((t) =>
        !["invalidated", "cancelled", "expired", "dismissed"].includes(t.status) &&
        (
          ["staged", "armed", "confirming", "placing", "pending"].includes(t.status) ||
          Boolean(t.filledAt) ||
          Boolean(t.filledPrice) ||
          Boolean(t.entryTime) ||
          Boolean(t.closeTime) ||
          ["active", "managing", "closing", "closed_tp", "closed_sl", "closed_be", "closed"].includes(t.status)
        )
      );
      const seen = new Set();
      const deduped = [];
      for (const t of rawList) {
        const id = String(t._id || t.id || t.ticket || `${t.symbol}:${t.createdAt || t.entryTime}`);
        if (!seen.has(id)) {
          seen.add(id);
          deduped.push(t);
        }
      }
      setAutonomousTrades(deduped);
      if (autoRes?.ok && Array.isArray(autoRes.leaderboard?.rankedPairs)) {
        setRadarPairs(autoRes.leaderboard.rankedPairs);
      }
    } catch {} finally {
      autonomousLoadingRef.current = false;
    }
  }, []);

  useEffect(() => {
    loadAlerts();
    loadWatchlists();
    loadSavedLayouts();
    loadAutonomousTrades(true);
    const iv = setInterval(loadAutonomousTrades, 60000);
    const alertIv = setInterval(loadAlerts, 60000);
    return () => {
      clearInterval(iv);
      clearInterval(alertIv);
    };
  }, [loadAlerts, loadWatchlists, loadSavedLayouts, loadAutonomousTrades]);

  useEffect(() => {
    loadBias();
    const t = setInterval(loadBias, 300000);
    return () => clearInterval(t);
  }, [loadBias]);

  // ---------- websocket connect ----------
  useEffect(() => {
    let dead = false;
    let sock;
    let pingTimer;
    let lastMessageTime = Date.now();
    const connect = () => {
      if (dead) return;
      sock = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      wsRef.current = sock;
      sock.onopen = () => {
        setConnected(true);
        lastMessageTime = Date.now();
        const activeSymbols = symbolsRef.current || [];
        const chartSymbols = panes.map(p => p.symbol).filter(Boolean);
        sock.send(JSON.stringify({
          type: "subscribe",
          symbols: activeSymbols,
          chartSymbols: chartSymbols,
        }));
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("ts_ws_reconnected"));
        }
        clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (sock.readyState === WebSocket.OPEN) {
            const now = Date.now();
            // Client-side zombie connection watchdog:
            // If no message/pong received for 30s across proxy/tunnel, close and force clean reconnect
            if (now - lastMessageTime > 30000) {
              console.warn("[Dashboard WS] Silent zombie connection detected (>30s silence), reconnecting...");
              try { sock.close(); } catch {}
              return;
            }
            try { sock.send(JSON.stringify({ type: "ping" })); } catch {}
          }
        }, 10000);
      };
      sock.onclose = () => {
        clearInterval(pingTimer);
        setConnected(false);
        if (!dead) setTimeout(connect, 2000);
      };
      sock.onerror = () => {
        try { sock.close(); } catch {}
      };
      sock.onmessage = (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        lastMessageTime = Date.now();
        if (msg.type === "pong") return;
        if (msg.type === "ticks") {
          setTicks((prev) => {
            const nextTicks = { ...prev };
            const now = Date.now();
            for (const [sym, t] of Object.entries(msg.ticks || {})) {
              if (!t || typeof t !== "object") continue;
              const old = prev[sym] || prev[sym.toUpperCase()];
              const tickObj = {
                ...t,
                receivedAt: now,
                dir: old ? Math.sign(t.bid - old.bid) || old.dir || 0 : 0,
              };
              nextTicks[sym] = tickObj;
              const upper = sym.toUpperCase();
              nextTicks[upper] = tickObj;
              const canon = toCanonicalSymbol(sym);
              if (canon) nextTicks[canon] = tickObj;
              const stripped = upper.replace(/\.[a-zA-Z0-9]+$/i, "");
              if (stripped !== upper) {
                nextTicks[stripped] = tickObj;
              }
            }
            return nextTicks;
          });
        }
        if (msg.type === "alerts_changed") loadAlerts();
        if (msg.type === "watchlists_changed") {
          loadWatchlists();
          loadAutonomousTrades();
        }
        if (msg.type === "autonomous_changed") loadAutonomousTrades();
        if (msg.type === "execution_update" && typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("ts_execution_update", { detail: msg }));
        }
        if (msg.type === "alert_triggered") {
          loadAlerts();
          
          // Only notify if the symbol is in the active watchlist
          const activeList = watchlistsRef.current.find(w => w._id === activeListIdRef.current);
          const inWatchlist = activeList?.symbols?.includes(msg.alert.symbol);
          
          if (inWatchlist) {
            showToast(`🔔 ${msg.alert.symbol} ${msg.alert.condition} ${msg.alert.price} triggered @ ${msg.alert.triggeredPrice}`);
            playAlertSound();
            showBrowserNotification(msg.alert);
          }
        }
      };
    };
    connect();

    const handleVisibility = () => {
      if (document.visibilityState === "visible" && !dead) {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          connect();
        }
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("online", handleVisibility);

    return () => {
      dead = true;
      clearInterval(pingTimer);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("online", handleVisibility);
      sock?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- Multi-Pane Logic ----------
  const activePane = panes.find(p => p.id === activePaneId) || panes[0];
  const symbol = activePane.symbol;
  const tf = activePane.tf;

  const handleSetSyncOpts = useCallback((updater) => {
    setSyncOpts((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      // If symbol sync was just enabled, immediately sync all panes to activePane.symbol
      if (!prev?.symbol && next?.symbol && activePane?.symbol) {
        setPanes((pList) => pList.map((p) => ({ ...p, symbol: activePane.symbol })));
      }
      // If timeframe sync was just enabled, immediately sync all panes to activePane.tf
      if (!prev?.tf && next?.tf && activePane?.tf) {
        setPanes((pList) => pList.map((p) => ({ ...p, tf: activePane.tf })));
      }
      return next;
    });
  }, [activePane?.symbol, activePane?.tf]);

  const changeSymbol = (newSym) => {
    if (fullScreenPaneId) {
      setPanes(prev => prev.map(p => p.id === fullScreenPaneId ? { ...p, symbol: newSym } : p));
    } else if (syncOpts.symbol) {
      setPanes(prev => prev.map(p => ({ ...p, symbol: newSym })));
    } else if (layout === "1") {
      setPanes(prev => prev.map(p => p.id === activePaneId ? { ...p, symbol: newSym } : p));
    } else {
      const existingPane = panes.find(p => p.symbol === newSym);
      if (existingPane) {
        setActivePaneId(existingPane.id);
        setTimeout(() => {
          document.getElementById(`pane-${existingPane.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 50);
      } else {
        setPanes(prev => prev.map(p => p.id === activePaneId ? { ...p, symbol: newSym } : p));
      }
    }
  };

  const changeTf = (newTf) => {
    if (fullScreenPaneId) {
      setPanes(prev => prev.map(p => p.id === fullScreenPaneId ? { ...p, tf: newTf } : p));
    } else if (syncOpts.tf) {
      setPanes(prev => prev.map(p => ({ ...p, tf: newTf })));
    } else {
      setPanes(prev => prev.map(p => p.id === activePaneId ? { ...p, tf: newTf } : p));
    }
  };

  const handleNavUp = () => {
    const idx = panes.findIndex(p => p.id === activePaneId);
    if (idx > 0) {
      const nextId = panes[idx - 1].id;
      setActivePaneId(nextId);
      setTimeout(() => {
        document.getElementById(`pane-${nextId}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 10);
    }
  };

  const handleNavDown = () => {
    const idx = panes.findIndex(p => p.id === activePaneId);
    if (idx < panes.length - 1) {
      const nextId = panes[idx + 1].id;
      setActivePaneId(nextId);
      setTimeout(() => {
        document.getElementById(`pane-${nextId}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 10);
    }
  };

  const handleDoubleJump = (sym) => {
    // Double clicking a watchlist item focuses that pane if it exists, without toggling fullscreen
    const pane = panes.find(p => p.symbol === sym);
    if (pane && pane.id !== activePaneId) {
      setActivePaneId(pane.id);
    }
  };

  const toggleFullscreen = (id) => {
    const isDocFs = Boolean(
      typeof document !== "undefined" &&
      (document.fullscreenElement || document.webkitFullscreenElement)
    );

    if (fullScreenPaneId || isDocFs) {
      if (preFullScreenPanes) {
        const currentFsPane = panes.find(p => p.id === fullScreenPaneId);
        if (currentFsPane) {
          setPanes(preFullScreenPanes.map(p => p.id === fullScreenPaneId ? { ...p, symbol: currentFsPane.symbol, tf: currentFsPane.tf } : p));
        } else {
          setPanes(preFullScreenPanes);
        }
      }
      setFullScreenPaneId(null);
      setPreFullScreenPanes(null);
      try {
        if (isDocFs) {
          if (document.exitFullscreen) document.exitFullscreen();
          else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        }
      } catch (err) {}
    } else {
      setPreFullScreenPanes(panes);
      setFullScreenPaneId(id);
      setActivePaneId(id);
      try {
        const el = document.getElementById(`pane-${id}`);
        // If single chart mode or mobile: trigger HTML5 browser fullscreen
        if (el && (typeof window !== "undefined" && (window.innerWidth <= 768 || panes.length === 1 || layout === "1"))) {
          if (el.requestFullscreen) el.requestFullscreen();
          else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
        }
      } catch (err) {}
    }
  };

  useEffect(() => {
    const handleFsChange = () => {
      if (!document.fullscreenElement && !document.webkitFullscreenElement) {
        if (fullScreenPaneId && (typeof window !== "undefined" && (window.innerWidth <= 768 || panes.length === 1 || layout === "1"))) {
          setFullScreenPaneId(null);
          setPreFullScreenPanes(null);
        }
      }
    };
    document.addEventListener("fullscreenchange", handleFsChange);
    document.addEventListener("webkitfullscreenchange", handleFsChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFsChange);
      document.removeEventListener("webkitfullscreenchange", handleFsChange);
    };
  }, [fullScreenPaneId, panes.length, layout]);

  const handlePaneClick = (e, paneId) => {
    // If the click originated inside an active popup, modal dialog, or overlay backdrop, ignore it completely
    if (e?.target?.closest && e.target.closest('.modal-backdrop, .modal-dialog, .drawing-settings-overlay, .drawing-settings-dialog, [role="dialog"], .portal-root')) {
      return;
    }

    if (activePaneId !== paneId) {
      setActivePaneId(paneId);
    }
  };

  const changeLayout = (newLayout) => {
    const required = LAYOUT_CONFIG[newLayout]?.count || 1;

    setPanes(prev => {
      const next = [...prev];
      while (next.length < required) {
        next.push({ id: Math.max(0, ...next.map(p => p.id)) + 1, symbol: next[0].symbol, tf: next[0].tf });
      }
      return next.slice(0, required);
    });
    setLayout(newLayout);
    if (fullScreenPaneId) toggleFullscreen(fullScreenPaneId);
  };

  const saveLayout = async ({ name, includeSync }) => {
    const data = await api("/api/layouts", {
      method: "POST",
      body: JSON.stringify({
        name,
        layoutMode: layout,
        panes,
        gridFractions,
        syncOpts: includeSync ? syncOpts : undefined,
        drawings: localStorage.getItem("ts_drawings") || "{}"
      })
    });
    if (data.ok) {
      setSavedLayouts(data.layouts);
      const newlyCreated = data.layouts[data.layouts.length - 1];
      if (newlyCreated) setLoadedLayoutId(newlyCreated._id);
      showToast("Layout saved");
    } else {
      showToast("Failed to save layout");
    }
    setSaveLayoutOpen(false);
  };

  const onLoadLayout = (id) => {
    const l = savedLayouts.find(x => x._id === id);
    if (!l) return;
    if (fullScreenPaneId) toggleFullscreen(fullScreenPaneId);
    setLayout(l.layoutMode);
    setPanes(l.panes);
    if (l.gridFractions) setGridFractions(l.gridFractions);
    if (l.syncOpts) setSyncOpts(l.syncOpts);
    if (l.drawings) {
      localStorage.setItem("ts_drawings", sanitizeDrawingsBlob(l.drawings));
      window.dispatchEvent(new Event("storage"));
    }
    setActivePaneId(l.panes[0]?.id || 1);
    setLoadedLayoutId(id);
    showToast(`Loaded layout: ${l.name}`);
  };

  const updateLayout = async (id) => {
    const data = await api(`/api/layouts/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ layoutMode: layout, panes, gridFractions, syncOpts, drawings: localStorage.getItem("ts_drawings") || "{}" })
    });
    if (data.ok) {
      setSavedLayouts(data.layouts);
      showToast("Layout updated");
    } else {
      showToast("Update failed");
    }
  };

  const deleteLayout = async (id) => {
    if (!window.confirm("Delete this layout?")) return;
    const data = await api(`/api/layouts/${id}`, { method: "DELETE" });
    if (data.ok) {
      setSavedLayouts(data.layouts);
      if (loadedLayoutId === id) setLoadedLayoutId(null);
      showToast("Layout deleted");
    }
  };

  const renameLayout = async (id, currentName) => {
    const newName = window.prompt("New name for layout:", currentName);
    if (!newName || newName.trim() === currentName) return;
    const data = await api(`/api/layouts/${id}`, { method: "PATCH", body: JSON.stringify({ name: newName.trim() }) });
    if (data.ok) {
      setSavedLayouts(data.layouts);
      showToast("Layout renamed");
    }
  };

  const openNotesPanel = async (symbol) => {
    setActiveNotesSymbol(symbol);
    const data = await api(`/api/symbols/${encodeURIComponent(symbol)}/notes`);
    if (data.ok) setNotesPanelData({ checklist: data.checklist || [], notes: data.notes || "" });
  };

  const handleGridify = (symbols, chosenLayout, newSyncOpts, chosenTf) => {
    if (!symbols || !symbols.length) return;
    const count = Math.min(symbols.length, 8);
    let newLayout = chosenLayout;
    if (!newLayout) {
      if (count === 2) newLayout = "2h";
      else if (count === 3) newLayout = "3v";
      else if (count === 4) newLayout = "4";
      else if (count === 5) newLayout = "5a";
      else if (count === 6) newLayout = "6";
      else if (count === 7 || count === 8) newLayout = "8";
      else newLayout = "1";
    }

    if (newSyncOpts) {
      setSyncOpts(newSyncOpts);
    }

    const required = LAYOUT_CONFIG[newLayout]?.count || count;

    const currentTf = chosenTf || panes.find(p => p.id === activePaneId)?.tf || "M15";

    setPanes(() => {
      const next = [];
      for (let i = 0; i < required; i++) {
        next.push({
          id: i + 1,
          symbol: symbols[i] || symbols[0],
          tf: currentTf
        });
      }
      return next;
    });
    setLayout(newLayout);
    setActivePaneId(1);
    if (fullScreenPaneId) toggleFullscreen(fullScreenPaneId);
  };

  const handleWatchlistChange = (newListId) => {
    // 1. Force save current layout to outgoing listId immediately just in case
    if (activeListIdRef.current) {
      const currentLayout = layoutStateRef.current;
      const nextLayouts = { ...watchlistLayoutsRef.current, [activeListIdRef.current]: currentLayout };
      watchlistLayoutsRef.current = nextLayouts;
      setWatchlistLayouts(nextLayouts);
      localStorage.setItem("ts_watchlist_layouts", JSON.stringify(nextLayouts));
    }

    // 2. Load new layout for incoming listId if it exists
    const saved = watchlistLayoutsRef.current[newListId];
    if (saved) {
      if (saved.panes) setPanes(saved.panes);
      if (saved.layout) setLayout(saved.layout);
      if (saved.activePaneId) setActivePaneId(saved.activePaneId);
      setFullScreenPaneId(null);
    }
    setActiveListId(newListId);
  };

  const saveNotesPanel = async ({ checklist, notes }) => {
    if (!activeNotesSymbol) return;
    await api(`/api/symbols/${encodeURIComponent(activeNotesSymbol)}/notes`, { method: "PUT", body: JSON.stringify({ checklist, notes }) });
  };

  // ---------- alert actions ----------
  const createAlert = useCallback(async (draft) => {
    const data = await api("/api/alerts", { method: "POST", body: JSON.stringify(draft) });
    if (data.ok) {
      showToast(`Alert set: ${draft.symbol} ${draft.condition} ${draft.price}`);
      loadAlerts();
    } else {
      showToast(`Failed: ${data.error}`);
    }
    setAlertDraft(null);
  }, [loadAlerts, showToast]);

  const addAlertLayer = useCallback(async (id, price) => {
    const target = alerts.find(a => a._id === id);
    if (!target) return;
    
    let chainId = target.chainId;
    let newOrder = 2;

    // If it's a standalone alert, promote it to Chain Order 1 first
    if (!chainId) {
      const symbolAlerts = alerts.filter(a => a.symbol === target.symbol && a.chainId);
      const existingIds = new Set(symbolAlerts.map(a => a.chainId));
      let nextChar = 'A';
      for (let i = 0; i < 26; i++) {
         const char = String.fromCharCode(65 + i);
         if (!existingIds.has(char)) { nextChar = char; break; }
      }
      chainId = nextChar;
      await api(`/api/alerts/${id}`, { method: "PATCH", body: JSON.stringify({ chainId, chainOrder: 1 }) });
    } else {
      // Find the highest order in this chain to append
      const chainNodes = alerts.filter(a => a.chainId === chainId);
      newOrder = Math.max(...chainNodes.map(n => n.chainOrder)) + 1;
    }

    const currentPrice = ticks[target.symbol]?.bid;
    let cond = "cross";
    if (Number.isFinite(currentPrice)) {
       cond = price > currentPrice ? "above" : "below";
    }

    const data = await api("/api/alerts", { 
       method: "POST", 
       body: JSON.stringify({ 
         symbol: target.symbol, 
         price, 
         condition: cond, 
         chainId, 
         chainOrder: newOrder,
         status: "pending_chain" 
       }) 
    });

    if (data.ok) {
      showToast(`Added link ${chainId}${newOrder}`);
      loadAlerts();
    } else {
      showToast(`Failed to add link: ${data.error}`);
    }
  }, [alerts, ticks, loadAlerts, showToast]);

  const createChainAlert = useCallback(async (id) => {
    const target = alerts.find(a => a._id === id);
    if (!target) return;
    const symbolAlerts = alerts.filter(a => a.symbol === target.symbol && a.chainId);
    const existingIds = new Set(symbolAlerts.map(a => a.chainId));
    let nextChar = 'A';
    for (let i = 0; i < 26; i++) {
       const char = String.fromCharCode(65 + i);
       if (!existingIds.has(char)) { nextChar = char; break; }
    }
    const data = await api(`/api/alerts/${id}`, { method: "PATCH", body: JSON.stringify({ chainId: nextChar, chainOrder: 1 }) });
    if (data.ok) loadAlerts();
  }, [alerts, loadAlerts]);

  const joinChainAlert = useCallback((id) => {
    setJoinChainAlertId(id);
  }, []);

  const deleteAlert = useCallback(async (id, deleteChain = false) => {
    await api(`/api/alerts/${id}${deleteChain ? '?deleteChain=true' : ''}`, { method: "DELETE" });
    loadAlerts();
  }, [loadAlerts]);

  const rearmAlert = useCallback(async (id) => {
    await api(`/api/alerts/${id}`, { method: "PATCH", body: JSON.stringify({ status: "active" }) });
    loadAlerts();
  }, [loadAlerts]);

  const rateAlert = useCallback(async (id, rating) => {
    await api(`/api/alerts/${id}`, { method: "PATCH", body: JSON.stringify({ rating }) });
    loadAlerts();
  }, [loadAlerts]);

  const moveAlert = useCallback(async (id, price) => {
    setAlerts((prev) => prev.map((a) => (a._id === id ? { ...a, price } : a)));
    const data = await api(`/api/alerts/${id}`, { method: "PATCH", body: JSON.stringify({ price }) });
    if (!data.ok) showToast("Move failed — reverting");
    loadAlerts();
  }, [loadAlerts, showToast]);

  // ---------- auto-alerts from pattern detectors (e.g. AMD) ----------
  // Deduped by a tag embedded in the note: once per symbol/day/side, across
  // panes, timeframes, reloads (existing alerts are checked) and this session.
  const alertsRef = useRef([]);
  useEffect(() => { alertsRef.current = alerts; }, [alerts]);
  const autoAlertTags = useRef(new Set());

  const handleAutoAlert = useCallback(async (sug) => {
    const tag = sug.tag || `[AMD:${sug.symbol}:${sug.tagPart}]`;
    const price = Number(sug.price.toFixed(6));
    const existing = alertsRef.current.find((a) => a.note && a.note.includes(tag));
    if (existing) {
      if (Math.abs(existing.price - price) > 0.000001) {
        await api(`/api/alerts/${existing._id}`, {
          method: "PATCH",
          body: JSON.stringify({ price, status: "active" }),
        });
        loadAlerts();
      }
      return;
    }
    if (autoAlertTags.current.has(tag)) return;
    autoAlertTags.current.add(tag);
    const note = `${sug.noteBase} ${tag}`.slice(0, 200);
    const body = { symbol: sug.symbol, price, condition: sug.condition || "cross", note };
    if (sug.rating !== undefined) body.rating = sug.rating;
    const data = await api("/api/alerts", {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (data.ok) {
      if (sug.toast === null) { /* suppress */ }
      else if (sug.toast) showToast(sug.toast);
      else showToast(`🤖 Auto-alert: ${sug.symbol} ${body.condition} ${price}`);
      loadAlerts();
    }
  }, [loadAlerts, showToast]);

  const deleteAlertsBySymbol = useCallback(async (sym, filter = "all") => {
    const data = await api(`/api/alerts?symbol=${encodeURIComponent(sym)}&filter=${encodeURIComponent(filter)}`, {
      method: "DELETE",
    });
    if (data.ok) {
      showToast(`Deleted ${filter === "all" ? "all" : filter} alerts for ${sym}`);
      loadAlerts();
    }
  }, [loadAlerts, showToast]);

  // ---------- watchlist actions ----------
  const createWatchlist = useCallback(async (name, symbols = []) => {
    const data = await api("/api/watchlists", { method: "POST", body: JSON.stringify({ name, symbols }) });
    if (data.ok) {
      setWatchlists(data.watchlists);
      const created = data.watchlists[data.watchlists.length - 1];
      if (created) setActiveListId(created._id);
    }
  }, []);

  const renameWatchlist = useCallback(async (id, name) => {
    const data = await api(`/api/watchlists/${id}`, { method: "PATCH", body: JSON.stringify({ name }) });
    if (data.ok) setWatchlists(data.watchlists);
  }, []);

  const deleteWatchlist = useCallback(async (id) => {
    const data = await api(`/api/watchlists/${id}`, { method: "DELETE" });
    if (data.ok) {
      setWatchlists(data.watchlists);
      setActiveListId((prev) => (prev === id ? data.watchlists[0]?._id ?? null : prev));
    }
  }, []);

  const addSymbolToList = useCallback(async (listId, sym) => {
    const data = await api(`/api/watchlists/${listId}/symbols`, { method: "POST", body: JSON.stringify({ symbol: sym }) });
    if (data.ok) {
      setWatchlists(data.watchlists);
      showToast(`Added ${sym}`);
      loadAutonomousTrades();
    }
  }, [showToast, loadAutonomousTrades]);

  const removeSymbolFromList = useCallback(async (listId, sym) => {
    const data = await api(`/api/watchlists/${listId}/symbols/${encodeURIComponent(sym)}`, { method: "DELETE" });
    if (data.ok) {
      setWatchlists(data.watchlists);
      loadAutonomousTrades();
    }
  }, [loadAutonomousTrades]);

  const reorderWatchlist = useCallback(async (listId, newSymbols) => {
    if (typeof listId === "string" && listId.startsWith("flag-")) {
      const color = listId.replace("flag-", "");
      if (Array.isArray(newSymbols) && newSymbols.length === 0) {
        setSymbolFlags((prev) => {
          const next = { ...prev };
          for (const [sym, col] of Object.entries(next)) {
            if (col === color) delete next[sym];
          }
          return next;
        });
      }
      return;
    }
    setWatchlists((prev) =>
      prev.map((w) => (w._id === listId ? { ...w, symbols: newSymbols } : w))
    );
    const data = await api(`/api/watchlists/${listId}/reorder`, {
      method: "POST",
      body: JSON.stringify({ symbols: newSymbols }),
    });
    if (data && data.ok && data.watchlists) {
      setWatchlists(data.watchlists);
    }
  }, []);

  // ---------- keyboard: typing to search ----------
  useEffect(() => {
    const onKey = (e) => {
      // Ignore if typing in input, select, textarea
      if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
      if (document.activeElement?.isContentEditable) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette({ type: "symbol", mode: "switch", query: "" });
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        setPalette({ type: "symbol", mode: "switch", query: "" });
        return;
      }

      // If user presses a letter without modifiers, open symbol search
      if (/^[a-zA-Z]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setPalette({ type: "symbol", mode: "switch", query: e.key });
        return;
      }

      // If user presses a number or comma without modifiers, open timeframe search
      if (/^[0-9,]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setPalette({ type: "timeframe", query: e.key === "," ? "" : e.key });
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---------- render helpers ----------
  const getFractions = () => {
    const config = LAYOUT_CONFIG[layout] || LAYOUT_CONFIG["1"];
    let layoutFracs = gridFractions[layout];
    if (!layoutFracs || !layoutFracs.cols || layoutFracs.cols.length !== config.cols || layoutFracs.rows.length !== config.rows) {
      layoutFracs = {
        cols: new Array(config.cols).fill(100 / config.cols),
        rows: new Array(config.rows).fill(100 / config.rows),
      };
    }
    return layoutFracs;
  };
  const fracs = getFractions();

  let gridStyle = { 
    flex: 1, display: "grid", gap: "1px", background: "var(--border)", minHeight: 0,
    transition: isDragging ? "none" : "grid-template-columns 0.2s, grid-template-rows 0.2s"
  };
  
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const handleResize = () => {
      if (typeof window === "undefined") return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      setIsMobile(w <= 768 || (h <= 550 && w <= 1080));
    };
    handleResize();
    const delayed = () => {
      handleResize();
      setTimeout(handleResize, 80);
      setTimeout(handleResize, 250);
    };
    window.addEventListener("resize", delayed);
    window.addEventListener("orientationchange", delayed);
    screen?.orientation?.addEventListener?.("change", delayed);
    return () => {
      window.removeEventListener("resize", delayed);
      window.removeEventListener("orientationchange", delayed);
      screen?.orientation?.removeEventListener?.("change", delayed);
    };
  }, []);

  if (fullScreenPaneId || isMobile) {
    gridStyle.gridTemplateColumns = "100%";
    gridStyle.gridTemplateRows = "100%";
  } else {
    gridStyle.gridTemplateColumns = fracs.cols.map(f => `${f}%`).join(" ");
    gridStyle.gridTemplateRows = fracs.rows.map(f => `${f}%`).join(" ");
  }

  // Define splitters
  const onDragStart = (e, type, index) => {
    e.preventDefault();
    setIsDragging(true);
    const startPos = type === "cols" ? e.clientX : e.clientY;
    
    const startFracLeft = fracs[type][index];
    const startFracRight = fracs[type][index + 1];
    
    const container = e.target.parentElement;
    const size = type === "cols" ? container.clientWidth : container.clientHeight;

    const onMove = (ev) => {
      const delta = type === "cols" ? ev.clientX - startPos : ev.clientY - startPos;
      const deltaFrac = (delta / size) * 100;
      
      let newLeft = startFracLeft + deltaFrac;
      let newRight = startFracRight - deltaFrac;
      
      if (newLeft < 5) {
        newLeft = 5;
        newRight = startFracLeft + startFracRight - 5;
      } else if (newRight < 5) {
        newRight = 5;
        newLeft = startFracLeft + startFracRight - 5;
      }

      setGridFractions(prev => {
        const config = LAYOUT_CONFIG[layout] || LAYOUT_CONFIG["1"];
        const prevLayoutFracs = prev[layout] || {
           cols: new Array(config.cols).fill(100 / config.cols),
           rows: new Array(config.rows).fill(100 / config.rows),
        };
        const newArr = [...prevLayoutFracs[type]];
        newArr[index] = newLeft;
        newArr[index + 1] = newRight;
        
        return { ...prev, [layout]: { ...prevLayoutFracs, [type]: newArr } };
      });
    };

    const onUp = () => {
      setIsDragging(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <div className="dashboard-root" style={{ display: "flex", flexDirection: "column" }}>
      <TopBar
        symbol={symbol}
        tf={tf}
        setTf={changeTf}
        tick={ticks[symbol]}
        connected={connected}
        onOpenPalette={() => setPalette({ type: "symbol", mode: "switch", query: "" })}
        onAddAlert={() => setAlertDraft({ price: ticks[symbol]?.bid ?? "" })}
        onOpenAlerts={() => setAlertsOpen(true)}
        onOpenMarketBias={() => setMarketBiasOpen(true)}
        biasEnabled={biasEnabled}
        onToggleBias={() => {
          const next = !biasEnabled;
          setBiasEnabled(next);
          localStorage.setItem("ts_bias_enabled", next);
          fetch("/api/settings", { method: "PATCH", body: JSON.stringify({ biasEnabled: next }) }).catch(()=>{});
        }}
        activeAlertCount={alerts.filter((a) => a.status === "active").length}
        onOpenPip={openPip}
        isPipActive={!!pipWindow}
        layout={layout}
        setLayout={changeLayout}
        syncOpts={syncOpts}
        setSyncOpts={handleSetSyncOpts}
        watchlistOpen={watchlistOpen}
        setWatchlistOpen={setWatchlistOpen}
        savedLayouts={savedLayouts}
        onLoadLayout={onLoadLayout}
        onOpenSaveLayout={() => setSaveLayoutOpen(true)}
        onOpenLoop={() => { if (layout !== "1") changeLayout("1"); setLoopMenuOpen(true); setIsLooping(true); }}
        indicators={indicators}
        setIndicators={setIndicators}
        loadedLayoutId={loadedLayoutId}
        onUpdateLayout={updateLayout}
        onRenameLayout={renameLayout}
        onDeleteLayout={deleteLayout}
        onOpenCorrelated={() => setCorrelatedOpen(true)}
        onOpenStrength={() => setStrengthOpen(true)}
        onOpenSettings={(tab) => { setChartSettingsTab(tab || "Symbol"); setChartSettingsOpen(true); }}
        onOpenAutoCockpit={() => setAutoCockpitOpen((prev) => !prev)}
        autoCockpitOpen={autoCockpitOpen}
        autonomousTrades={autonomousTrades}
        radarPairs={radarPairs}
        ticks={ticks}
        rightPanelMode={rightPanelMode}
        onToggleRiskPanel={() => {
          const isMob = typeof window !== "undefined" && window.innerWidth <= 768;
          if (isMob) {
            setMobileRiskOpen((v) => !v);
            return;
          }
          if (!watchlistOpen) {
            setWatchlistOpen(true);
            setRightPanelMode("risk");
          } else {
            setRightPanelMode((m) => (m === "risk" ? "watchlist" : "risk"));
          }
        }}
      />
      <div className="layout-row" style={{position: "relative"}}>
        {activeNotesSymbol && (
          <ChecklistPanel 
            symbol={activeNotesSymbol} 
            items={notesPanelData.checklist} 
            notes={notesPanelData.notes} 
            onSave={saveNotesPanel} 
            onClose={() => setActiveNotesSymbol(null)} 
          />
        )}

        {(() => {
          const gridNode = (
            <div className={`responsive-chart-grid ${layout === "1" || fullScreenPaneId ? "single-chart" : ""}`} style={{ ...gridStyle, height: pipWindow ? "100vh" : gridStyle.height }}>
              {panes.map((pane, idx) => {
                const isHiddenByFullscreen = fullScreenPaneId && pane.id !== fullScreenPaneId;
                const symBias = biasData?.symbols?.find((s) => s.symbol === pane.symbol);
                const catBias = biasData?.categories?.find((c) => c.members.includes(pane.symbol));
                
                const layoutConfig = LAYOUT_CONFIG[layout];
                let spanStyle = {};
                if (!isMobile && !fullScreenPaneId && layoutConfig?.spans && layoutConfig.spans[idx]) {
                  const [cStart, rStart, cEnd, rEnd] = layoutConfig.spans[idx];
                  spanStyle = {
                    gridColumn: `${cStart} / span ${cEnd - cStart}`,
                    gridRow: `${rStart} / span ${rEnd - rStart}`
                  };
                }

                return (
                  <div 
                    id={`pane-${pane.id}`}
                    key={pane.id} 
                    onClick={(e) => handlePaneClick(e, pane.id)}
                    style={{
                      position: "relative",
                      display: isHiddenByFullscreen ? "none" : "flex",
                      flexDirection: "column",
                      minWidth: 0,
                      minHeight: 0,
                      background: "var(--bg)",
                      boxShadow: (panes.length > 1 && activePaneId === pane.id && !fullScreenPaneId) ? "inset 0 0 0 2px var(--accent)" : "none",
                      zIndex: activePaneId === pane.id ? 2 : 1,
                      ...spanStyle
                    }}
                  >
                    {/* Minimal Floating Loop Controller (Centered at Top) */}
                    {loopMenuOpen && layout === "1" && (
                      <LoopController
                        isLooping={isLooping}
                        onTogglePlay={() => setIsLooping(!isLooping)}
                        onPrev={loopPrev}
                        onNext={loopNext}
                        onClose={() => {
                          setIsLooping(false);
                          setLoopMenuOpen(false);
                        }}
                        loopInterval={loopInterval}
                        onChangeInterval={handleLoopIntervalChange}
                        currentSymbol={pane.symbol}
                        loopSymbols={loopSymbols}
                        watchlists={watchlists}
                        symbolFlags={symbolFlags}
                        autonomousTrades={autonomousTrades}
                        radarPairs={radarPairs}
                        loopSource={loopSource}
                        onChangeSource={handleLoopSourceChange}
                        loopColors={loopColors}
                        onToggleColor={(color) => {
                          setLoopColors((prev) =>
                            prev.includes(color)
                              ? prev.length > 1
                                ? prev.filter((c) => c !== color)
                                : prev
                              : [...prev, color]
                          );
                        }}
                      />
                    )}

                    {/* Standard Top-Left Pane Controls (Fullscreen, Symbol TF Tag, Correlated Pairs) */}
                    <div style={{ position: "absolute", top: 8, left: 12, zIndex: 10, display: "flex", gap: 6, alignItems: "center" }}>
                      {(panes.length > 1 || fullScreenPaneId || isMobile || layout === "1") && (
                        <button className="ghost" onClick={(e) => { e.stopPropagation(); toggleFullscreen(pane.id); }} title={fullScreenPaneId ? "Exit Fullscreen (Ctrl+F)" : "Fullscreen (Ctrl+F)"} style={{ padding: "4px", background: "var(--panel)", border: "1px solid var(--border)", display: "flex", alignItems: "center" }}>
                          {fullScreenPaneId ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                        </button>
                      )}
                      {panes.length > 1 && !fullScreenPaneId && (
                        <div style={{ fontSize: 14, fontWeight: 700, pointerEvents: "none", opacity: 0.8, textShadow: "0 1px 4px var(--bg)", display: "flex", alignItems: "center", gap: 6 }}>
                          {pane.symbol} <span style={{fontSize: 11, fontWeight: 500, opacity: 0.7}}>{pane.tf}</span>
                        </div>
                      )}
                      <button className="ghost" onClick={() => { setActivePaneId(pane.id); setCorrelatedOpen(true); }} title="View Correlated Pairs" style={{ padding: "4px 6px", background: "var(--panel)", border: "1px solid var(--border)", display: "flex", alignItems: "center", fontSize: 12 }}>
                        <LayoutGrid size={14} color="var(--accent)" />
                      </button>
                    </div>
                    <ChartPanel
                      paneId={pane.id}
                      symbol={pane.symbol}
                      tf={pane.tf}
                      tick={ticks[pane.symbol] || (pane.symbol ? ticks[pane.symbol.toUpperCase()] : null) || (pane.symbol ? ticks[canonOf(pane.symbol)] : null)}
                      alerts={alerts.filter(a => a.symbol === pane.symbol && (a.status === "active" || a.status === "triggered" || a.status === "pending_chain"))}
                      barsCache={barsCache}
                      autonomousTrades={autonomousTrades.filter(t => {
                        if (!t || !pane.symbol) return false;
                        const paneCanon = canonOf(pane.symbol);
                        const c = (s) => s && canonOf(s) === paneCanon;
                        return c(t.symbol) || c(t.tradeableSymbol) || c(t.canonicalSymbol);
                      })}
                      radarPairs={radarPairs.filter(p => {
                        if (!p || !pane.symbol) return false;
                        const paneCanon = canonOf(pane.symbol);
                        const c = (s) => s && canonOf(s) === paneCanon;
                        return c(p.symbol) || c(p.tradeableSymbol);
                      })}
                      onAddAlert={(price) => { setActivePaneId(pane.id); setAlertDraft({ price }); }}
                      onAddAlertLayer={addAlertLayer}
                      onDeleteAlert={deleteAlert}
                      onDeleteAlertsBySymbol={deleteAlertsBySymbol}
                      onMoveAlert={moveAlert}
                      onRearmAlert={rearmAlert}
                      onRateAlert={rateAlert}
                      onCreateChainAlert={createChainAlert}
                      onJoinChainAlert={joinChainAlert}
                      indicators={indicators}
                      onToggleIndicator={(id) => setIndicators((prev) => ({ ...prev, [id]: prev?.[id] === false ? true : false }))}
                      onAutoAlert={alertsLoaded ? handleAutoAlert : null}
                      onOpenSettings={(tab) => { setChartSettingsTab(tab || "Symbol"); setChartSettingsOpen(true); }}
                      isActive={activePaneId === pane.id}
                      // sync logic
                      syncOpts={fullScreenPaneId ? {} : syncOpts}
                      paneId={pane.id}
                      syncedLogicalRange={syncedLogicalRange}
                      setSyncedLogicalRange={setSyncedLogicalRange}
                      syncedCrosshair={syncedCrosshair}
                      setSyncedCrosshair={setSyncedCrosshair}
                      biasData={biasData}
                      isLooping={Boolean(isLooping && layout === "1")}
                    />
                  </div>
                );
              })}

              {/* Grid Splitters */}
              {!fullScreenPaneId && fracs.cols.map((_, i) => {
                if (i === fracs.cols.length - 1) return null;
                const leftOffset = fracs.cols.slice(0, i + 1).reduce((sum, f) => sum + f, 0);
                return (
                  <div 
                    key={`col-split-${i}`}
                    className="hide-mobile"
                    onMouseDown={(e) => onDragStart(e, "cols", i)}
                    style={{
                      position: "absolute", top: 0, left: `calc(${leftOffset}% - 3px)`, width: 6, height: "100%",
                      cursor: "col-resize", zIndex: 5, background: isDragging ? "var(--brand)" : "transparent"
                    }}
                  />
                );
              })}
              {!fullScreenPaneId && fracs.rows.map((_, i) => {
                if (i === fracs.rows.length - 1) return null;
                const topOffset = fracs.rows.slice(0, i + 1).reduce((sum, f) => sum + f, 0);
                return (
                  <div 
                    key={`row-split-${i}`}
                    className="hide-mobile"
                    onMouseDown={(e) => onDragStart(e, "rows", i)}
                    style={{
                      position: "absolute", left: 0, top: `calc(${topOffset}% - 3px)`, height: 6, width: "100%",
                      cursor: "row-resize", zIndex: 5, background: isDragging ? "var(--brand)" : "transparent"
                    }}
                  />
                );
              })}
            </div>
          );
          
          if (pipWindow === "mobile") {
            return (
              <>
                <div style={{ display: "none" }}>{/* placeholder */}</div>
                <div 
                  style={{
                    position: "fixed", top: pipPos.y, left: pipPos.x, width: 280, height: 260,
                    zIndex: 99999, background: "var(--bg)", border: "1px solid var(--border)",
                    boxShadow: "0 8px 32px rgba(0,0,0,0.5)", borderRadius: 8, overflow: "hidden",
                    display: "flex", flexDirection: "column"
                  }}
                >
                  <div 
                    ref={pipDragRef}
                    onPointerDown={onPipDragStart}
                    style={{ background: "var(--panel)", height: 28, flexShrink: 0, cursor: "move", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 8px" }}
                  >
                    <span style={{ fontSize: 11, fontWeight: "bold" }}>Floating Chart</span>
                    <button className="ghost" onClick={openPip} style={{ padding: 4, display: "flex", alignItems: "center", justifyContent: "center" }}><X size={14} /></button>
                  </div>
                  <div style={{ flex: 1, position: "relative" }}>
                    {gridNode}
                  </div>
                </div>
              </>
            );
          }
          return pipWindow ? createPortal(gridNode, pipWindow.document.body) : gridNode;
        })()}
        {watchlistOpen && (
          <aside className={`sidebar ${rightPanelMode === "risk" ? "sidebar-risk" : ""}`}>
            <div id="mobile-drawing-portal"></div>

            {/* Compact Right-Sidebar Switcher: Watchlist vs Risk & Exec Terminal (Desktop) */}
            <div
              className="hide-on-mobile"
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                borderBottom: "1px solid var(--border)",
                background: "#0B0E14",
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                onClick={() => setRightPanelMode("watchlist")}
                style={{
                  padding: "6px 4px",
                  fontSize: 10,
                  fontWeight: 800,
                  border: "none",
                  borderBottom: rightPanelMode === "watchlist" ? "2px solid var(--accent)" : "2px solid transparent",
                  background: rightPanelMode === "watchlist" ? "rgba(255,255,255,0.04)" : "transparent",
                  color: rightPanelMode === "watchlist" ? "#F1F5F9" : "#62758F",
                  cursor: "pointer",
                  fontFamily: "var(--mono, monospace)",
                }}
              >
                WATCHLIST
              </button>
              <button
                type="button"
                onClick={() => setRightPanelMode("risk")}
                style={{
                  padding: "6px 4px",
                  fontSize: 10,
                  fontWeight: 800,
                  border: "none",
                  borderBottom: rightPanelMode === "risk" ? "2px solid #00F090" : "2px solid transparent",
                  background: rightPanelMode === "risk" ? "rgba(0,240,144,0.08)" : "transparent",
                  color: rightPanelMode === "risk" ? "#00F090" : "#62758F",
                  cursor: "pointer",
                  fontFamily: "var(--mono, monospace)",
                }}
              >
                RISK &amp; POS
              </button>
            </div>

            {rightPanelMode === "risk" ? (
              <div className="risk-desktop-only" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
                <MultiAccountPanel symbol={symbol} tick={ticks[symbol]} />
              </div>
            ) : null}

            <div
              className={rightPanelMode === "risk" ? "watchlist-hidden-on-desktop-risk" : ""}
              style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
            >
              <Watchlist
                watchlists={watchlists}
                activeListId={activeListId}
                setActiveListId={handleWatchlistChange}
                symbol={symbol}
                setSymbol={changeSymbol}
                ticks={ticks}
                alerts={alerts}
                onCreate={createWatchlist}
                onRename={renameWatchlist}
                onDelete={deleteWatchlist}
                onAddSymbol={() => setPalette({ type: "symbol", mode: "add", query: "" })}
                onRemoveSymbol={removeSymbolFromList}
                onReorder={reorderWatchlist}
                symbolFlags={symbolFlags}
                setSymbolFlags={setSymbolFlags}
                onNavUp={layout !== "1" ? handleNavUp : null}
                onNavDown={layout !== "1" ? handleNavDown : null}
                onGridify={handleGridify}
                onDoubleJump={handleDoubleJump}
                biasData={biasData}
                onSelectAutoList={() => {
                  if (layout !== "1") {
                    setLayout("1");
                    setPanes((prev) => [prev.find((p) => p.id === activePaneId) || prev[0]]);
                    setGridFractions({ col: 50, row: 50 });
                  }
                }}
              />
            </div>
          </aside>
        )}

        {/* Mobile Full-Screen Slide-Up Drawer for Multi-Account Risk & Positions */}
        {mobileRiskOpen && (
          <div className="risk-mobile-drawer mobile-open">
            <MultiAccountPanel
              symbol={symbol}
              tick={ticks[symbol]}
              onCloseMobile={() => setMobileRiskOpen(false)}
            />
          </div>
        )}
      </div>

      <div className={`alerts-wrap ${alertsOpen ? "mobile-open" : ""}`} style={alertsOpen ? {display: 'block'} : {display: 'none'}}>
        <AlertsPanel
          alerts={alerts}
          symbol={symbol}
          setSymbol={changeSymbol}
          onDelete={deleteAlert}
          onDeleteBySymbol={deleteAlertsBySymbol}
          onRearm={rearmAlert}
          onCloseMobile={() => setAlertsOpen(false)}
        />
      </div>

      {palette?.type === "symbol" && (
        <SymbolPalette
          mode={palette.mode}
          initialQuery={palette.query || ""}
          onClose={() => setPalette(null)}
          onPick={(sym) => {
            if (palette.mode === "add" && activeListId) addSymbolToList(activeListId, sym);
            else if (palette.mode === "switch") changeSymbol(sym);
            setPalette(null);
          }}
          onAddToList={(sym) => addSymbolToList(activeListId, sym)}
        />
      )}

      {palette?.type === "timeframe" && (
        <TimeframePalette
          initialQuery={palette.query || ""}
          onClose={() => setPalette(null)}
          onPick={(tfId) => {
            changeTf(tfId);
            setPalette(null);
          }}
        />
      )}

      {alertDraft && (
        <AlertDialog
          symbol={alertDraft.symbol || symbol}
          draft={alertDraft}
          marketPrice={ticks[alertDraft.symbol || symbol]?.bid}
          onCancel={() => setAlertDraft(null)}
          onSave={createAlert}
        />
      )}

      {saveLayoutOpen && (
        <SaveLayoutModal
          onCancel={() => setSaveLayoutOpen(false)}
          onSave={saveLayout}
        />
      )}

      {marketBiasOpen && (
        <BiasPanel
          enabled={true}
          symbols={biasSymbols}
          biasData={biasData}
          onBiasLoaded={(newData) => setBiasData(newData)}
          onJump={(s) => { setMarketBiasOpen(false); changeSymbol(s); }}
          onClose={() => setMarketBiasOpen(false)}
          onOpenCorrelated={() => { setMarketBiasOpen(false); setCorrelatedOpen(true); }}
        />
      )}

      {chartSettingsOpen && (
        <ChartSettingsModal onClose={() => setChartSettingsOpen(false)} initialTab={chartSettingsTab} />
      )}

      {correlatedOpen && (
        <CorrelatedPairsModal
          symbol={panes.find(p => p.id === activePaneId)?.symbol || Object.keys(symbolFlags)[0] || "EURUSD"}
          indicators={indicators}
          alerts={alerts}
          ticks={ticks}
          biasData={biasData}
          onVisibleSymbolsChange={setCorrelatedSymbols}
          onAddAlert={(sym, price) => setAlertDraft({ symbol: sym, price })}
          onAddAlertLayer={addAlertLayer}
          onDeleteAlert={deleteAlert}
          onDeleteAlertsBySymbol={deleteAlertsBySymbol}
          onMoveAlert={moveAlert}
          onRearmAlert={rearmAlert}
          onRateAlert={rateAlert}
          onCreateChainAlert={createChainAlert}
          onJoinChainAlert={joinChainAlert}
          onClose={() => setCorrelatedOpen(false)}
        />
      )}

      {strengthOpen && (
        <div style={{ position: "fixed", inset: 0, zIndex: 110, display: "flex", justifyContent: "center", alignItems: "center", background: "rgba(0,0,0,0.5)" }}>
          <div style={{ position: "absolute", inset: 0 }} onClick={() => setStrengthOpen(false)} />
          <div style={{ position: "relative", zIndex: 111, width: 400, maxWidth: "90vw" }}>
            <CurrencyStrengthMeter 
              allowedSymbols={watchlists.find(w => w._id === activeListId)?.symbols || []}
              biasData={biasData}
              onSelectSuggested={(sym) => {
                setLayout("1");
                setPanes([{ id: 1, symbol: sym, tf: panes[0]?.tf || "H1" }]);
                setActivePaneId(1);
                setStrengthOpen(false);
              }}
            />
          </div>
        </div>
      )}


      {joinChainAlertId && (
        <JoinChainModal
          alerts={alerts}
          targetId={joinChainAlertId}
          onClose={() => setJoinChainAlertId(null)}
          onJoin={async (chainId, order) => {
            const data = await api(`/api/alerts/${joinChainAlertId}`, { method: "PATCH", body: JSON.stringify({ chainId, chainOrder: order }) });
            if (data.ok) loadAlerts();
            setJoinChainAlertId(null);
          }}
        />
      )}

      {/* Live Autonomous Trades Slide-Over Drawer / Bottom Sheet */}
      <AutonomousLiveHUD
        trades={autonomousTrades}
        ticks={ticks}
        radarPairs={radarPairs}
        logs={autonomousState.logs}
        config={autonomousState.config}
        brokerAccount={autonomousState.brokerAccount}
        executionTrades={autonomousState.executionTrades}
        diagnostics={autonomousState.executionDiagnostics}
        allTimeSlots={autonomousState.allTimeSlots}
        allSymbolProfiles={autonomousState.allSymbolProfiles}
        allEntryModels={autonomousState.allEntryModels}
        universe={autonomousState.universe}
        isScanning={autonomousState.isScanning}
        onRefresh={loadAutonomousTrades}
        isOpen={autoCockpitOpen}
        onClose={() => setAutoCockpitOpen(false)}
      />
      <Toaster position="bottom-right" richColors expand={true} theme="dark" toastOptions={{ style: { background: "var(--panel)", border: "1px solid var(--border)", color: "var(--fg)", fontSize: "14px" } }} />
    </div>
  );
}

function JoinChainModal({ alerts, targetId, onClose, onJoin }) {
  const targetAlert = alerts.find(a => a._id === targetId);
  if (!targetAlert) return null;

  const symbolAlerts = alerts.filter(a => a.symbol === targetAlert.symbol && a.chainId);
  const chains = {};
  for (const a of symbolAlerts) {
    if (!chains[a.chainId]) chains[a.chainId] = [];
    chains[a.chainId].push(a);
  }
  Object.values(chains).forEach(arr => arr.sort((a,b) => a.chainOrder - b.chainOrder));
  
  const [selectedChain, setSelectedChain] = useState(Object.keys(chains)[0] || null);

  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 9999, background: "rgba(0,0,0,0.5)",
      display: "flex", alignItems: "center", justifyContent: "center"
    }} onClick={onClose}>
      <div style={{
        background: "var(--panel)", padding: 24, borderRadius: 12, border: "1px solid var(--border)",
        width: 340, boxShadow: "0 20px 40px rgba(0,0,0,0.5)"
      }} onClick={e => e.stopPropagation()}>
        <h3 style={{ marginTop: 0, marginBottom: 16 }}>Join Chain Group</h3>
        
        {Object.keys(chains).length === 0 ? (
           <p style={{ color: "var(--text-muted)", fontSize: 14 }}>No active chains for {targetAlert.symbol}.</p>
        ) : (
           <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
             <select 
                value={selectedChain} 
                onChange={(e) => setSelectedChain(e.target.value)}
                style={{ padding: "8px 12px", background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6 }}
             >
                {Object.keys(chains).map(c => <option key={c} value={c}>Chain {c}</option>)}
             </select>

             {selectedChain && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 300, overflowY: "auto" }}>
                  <label style={{ fontSize: 13, color: "var(--text-muted)" }}>Select Position to Insert:</label>
                  {chains[selectedChain].map((a) => (
                    <button 
                       key={a._id}
                       onClick={() => onJoin(selectedChain, a.chainOrder)}
                       style={{ 
                         textAlign: "left", padding: "8px 12px", background: "var(--accent-soft)", 
                         border: "1px solid var(--border)", borderRadius: 6, cursor: "pointer", color: "var(--text)",
                         transition: "background 0.2s"
                       }}
                       onMouseEnter={e => e.currentTarget.style.background = "var(--accent)"}
                       onMouseLeave={e => e.currentTarget.style.background = "var(--accent-soft)"}
                    >
                       Insert at {a.chainOrder} (Pushes {a.chainOrder} down)
                    </button>
                  ))}
                  <button 
                     onClick={() => onJoin(selectedChain, chains[selectedChain].length + 1)}
                     style={{ 
                       textAlign: "left", padding: "8px 12px", background: "var(--orange)", 
                       border: "none", borderRadius: 6, cursor: "pointer", color: "#1a1206", fontWeight: "bold"
                     }}
                  >
                     Append to End (Position {chains[selectedChain].length + 1})
                  </button>
                </div>
             )}
           </div>
        )}
      </div>
    </div>
  );
}
