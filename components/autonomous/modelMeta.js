// Model Metadata Registry & Dynamic Resolution Engine
// Exports normalized styling, badges, and metadata for TradeSpace's Retail Trap Entry Models
// with safe display fallbacks for historical closed records.

import { getEetDayOfWeek, isDeadZone } from "../../lib/time.js";
import { isTradingPermittedNow } from "../../lib/autonomous/timeslots.js";

export const MODEL_META_REGISTRY = {
  retail_trap_inducement: {
    id: "retail_trap_inducement",
    badge: "S/R Trap",
    name: "Retail Trap: S/R & EQH/EQL Sweep",
    short: "S/R Trap",
    color: "#eab308",
    bg: "rgba(234, 179, 8, 0.14)",
    border: "rgba(234, 179, 8, 0.35)",
    icon: "🧲",
    description: "M5/M15 EQH/EQL Bait → Pin Bounce → Counter-Displacement FVG Proximal (55% TP1+BE, 25% TP2, 20% Runner)",
  },
  retail_trap_trendline: {
    id: "retail_trap_trendline",
    badge: "Trendline Trap",
    name: "Retail Trap: Trendline Liquidity",
    short: "Trendline Trap",
    color: "#38bdf8",
    bg: "rgba(56, 189, 248, 0.14)",
    border: "rgba(56, 189, 248, 0.35)",
    icon: "📐",
    description: "Macro-Aligned 3+ Touch Trendline Bait → Retail Bounce Stops → Counter-Displacement FVG Proximal (55% TP1+BE, 25% TP2, 20% Runner)",
  },
  retail_trap_breakout: {
    id: "retail_trap_breakout",
    badge: "Breakout Trap",
    name: "Retail Trap: Breakout & Session Fakeout",
    short: "Breakout Trap",
    color: "#f97316",
    bg: "rgba(249, 115, 22, 0.14)",
    border: "rgba(249, 115, 22, 0.35)",
    icon: "⚡",
    description: "Breakout Close Beyond EQH/EQL → Counter-Displacement Snap-Back Inside Range (55% TP1+BE, 25% TP2, 20% Runner)",
  },
  retail_trap_shallow_pda: {
    id: "retail_trap_shallow_pda",
    badge: "Inducement Trap",
    name: "Retail Trap: Shallow FVG Inducement",
    short: "Inducement Trap",
    color: "#2dd4bf",
    bg: "rgba(45, 212, 191, 0.14)",
    border: "rgba(45, 212, 191, 0.35)",
    icon: "🎯",
    description: "Shallow FVG Bait Ahead of HTF POI / Flow → Counter-Displacement FVG Proximal (55% TP1+BE, 25% TP2, 20% Runner)",
  },
  // Recommended 3-Asset Multi-Timeframe Portfolio (XAUUSD v2 + BTCUSD v1 + Bidirectional NAS100)
  xau_h1_3bar_pb: {
    id: "xau_h1_3bar_pb",
    asset: "XAUUSD",
    tf: "H1",
    hold: "Multi-day",
    badge: "XG1 · XAU H1 PB",
    name: "XAU H1 3-Bar Pullback",
    short: "XAU H1 PB",
    color: "#f59e0b",
    bg: "rgba(245, 158, 11, 0.14)",
    border: "rgba(245, 158, 11, 0.35)",
    icon: "🥇",
    defaultEnabled: true,
    description: "XAUUSD D1+H4 trend aligned H1 3-bar pullback reclaim (08:00-19:00 EET · 40/30/30 @ 1.5/2.5/4.0R)",
  },
  xau_h4_don10_bo: {
    id: "xau_h4_don10_bo",
    asset: "XAUUSD",
    tf: "H1",
    hold: "Multi-day",
    badge: "XG2 · XAU DON10",
    name: "XAU H4 Donchian-10 Breakout",
    short: "XAU Don10",
    color: "#fbbf24",
    bg: "rgba(251, 191, 36, 0.14)",
    border: "rgba(251, 191, 36, 0.35)",
    icon: "🥇",
    defaultEnabled: true,
    description: "XAUUSD H1 displacement close outside prior 10 closed H4 bars in D1 trend (40/30/30 @ 1.5/2.5/4.0R)",
  },
  xau_comex_1545_wide: {
    id: "xau_comex_1545_wide",
    asset: "XAUUSD",
    tf: "M15",
    hold: "Multi-day",
    badge: "XG3 · COMEX 15:45",
    name: "XAU COMEX 15:45 Continuation",
    short: "COMEX 15:45",
    color: "#f59e0b",
    bg: "rgba(245, 158, 11, 0.14)",
    border: "rgba(245, 158, 11, 0.35)",
    icon: "🔔",
    defaultEnabled: true,
    description: "XAUUSD 15:45 EET COMEX open M15 continuation in D1 trend (0.65x D1 ATR SL · 1.5/2.5/4.0R)",
  },
  xau_d1_rsi2_long: {
    id: "xau_d1_rsi2_long",
    asset: "XAUUSD",
    tf: "H1",
    hold: "Multi-day",
    badge: "XG4 · XAU RSI2 (Long)",
    name: "XAU D1 RSI(2) Pullback Long",
    short: "XAU RSI2",
    color: "#fde047",
    bg: "rgba(253, 224, 71, 0.14)",
    border: "rgba(253, 224, 71, 0.35)",
    icon: "📈",
    defaultEnabled: true,
    description: "XAUUSD 09:00 EET long entry when above D1 EMA50 and D1 RSI(2) < 15 (Long Only · 1.5/2.5/4.0R)",
  },
  xau_h1_don10_bull_br22: {
    id: "xau_h1_don10_bull_br22",
    asset: "XAUUSD",
    tf: "H1",
    hold: "Multi-day",
    badge: "XG5 · XAU DON10 BR (Long)",
    name: "XAU H1 Donchian-10 Breakout (2.2R)",
    short: "XAU Don10 BR",
    color: "#34d399",
    bg: "rgba(52, 211, 153, 0.14)",
    border: "rgba(52, 211, 153, 0.35)",
    icon: "🚀",
    defaultEnabled: true,
    description: "XAUUSD 09:00-20:00 EET fresh H1 Donchian-10 close breakout in D1 EMA20>EMA50 bull regime (0.65x D1 ATR SL · Pure 2.2R Bracket)",
  },
  btc_struct_grind_disp: {
    id: "btc_struct_grind_disp",
    asset: "BTCUSD",
    tf: "M15",
    hold: "Intraday (22:45 EET)",
    badge: "BT1 · BTC Grind",
    name: "BTC Grind → Displacement",
    short: "BTC Grind",
    color: "#38bdf8",
    bg: "rgba(56, 189, 248, 0.14)",
    border: "rgba(56, 189, 248, 0.35)",
    icon: "₿",
    defaultEnabled: false,
    description: "BTCUSD structural compression breakout displacement inside killzones (22:45 EET EOD · 1.5/2.5/4.0R)",
  },
  btc_d1_nr4_bo_wkdy: {
    id: "btc_d1_nr4_bo_wkdy",
    asset: "BTCUSD",
    tf: "M15",
    hold: "Multi-day",
    badge: "BT2 · BTC NR4",
    name: "BTC D1 NR4 PDH/PDL Breakout",
    short: "BTC NR4",
    color: "#0ea5e9",
    bg: "rgba(14, 165, 233, 0.14)",
    border: "rgba(14, 165, 233, 0.35)",
    icon: "₿",
    defaultEnabled: false,
    description: "BTCUSD narrowest 4-day daily range expansion breaking PDH/PDL on M15 displacement (Mon-Fri · 1.5/2.5/4.0R)",
  },
  btc_h1_sqz_bo_d1: {
    id: "btc_h1_sqz_bo_d1",
    asset: "BTCUSD",
    tf: "H1",
    hold: "Multi-day",
    badge: "BT3 · BTC Sqz (Long)",
    name: "BTC H1 BB Squeeze Breakout",
    short: "BTC Squeeze",
    color: "#22d3ee",
    bg: "rgba(34, 211, 238, 0.14)",
    border: "rgba(34, 211, 238, 0.35)",
    icon: "🚀",
    defaultEnabled: false,
    description: "BTCUSD bottom-quartile H1 BB squeeze upside breakout in D1 uptrend (Long Only · 1.5/2.5/4.0R)",
  },
  btc_1700_ny_cont_d1: {
    id: "btc_1700_ny_cont_d1",
    asset: "BTCUSD",
    tf: "M15",
    hold: "Multi-day",
    badge: "BT4 · BTC 17:00 (Long)",
    name: "BTC 17:00 NY Open Cont",
    short: "BTC 17:00",
    color: "#67e8f9",
    bg: "rgba(103, 232, 249, 0.14)",
    border: "rgba(103, 232, 249, 0.35)",
    icon: "⚡",
    defaultEnabled: false,
    description: "BTCUSD 17:00 EET NY cash open M15 bullish displacement in D1 uptrend (Long Only · 1.5/2.5/4.0R)",
  },
  ix_1800_3bar_pb_mtf: {
    id: "ix_1800_3bar_pb_mtf",
    asset: "NAS100",
    tf: "M15",
    hold: "Multi-day",
    badge: "IX1 · NAS 18:00 PB",
    name: "NAS100 18:00-21:30 3-Bar PB",
    short: "NAS 18:00",
    color: "#a78bfa",
    bg: "rgba(167, 139, 250, 0.14)",
    border: "rgba(167, 139, 250, 0.35)",
    icon: "📊",
    defaultEnabled: false,
    description: "NAS100 D1+H1 aligned M15 bidirectional 3-bar pullback reclaim in prime NY window (1.5/2.5/4.0R)",
  },
  ix_1700_struct_rev: {
    id: "ix_1700_struct_rev",
    asset: "NAS100",
    tf: "M15",
    hold: "Intraday (22:45 EET)",
    badge: "IX2 · NAS 17:00 MSS",
    name: "NAS100 17:00 Sweep MSS",
    short: "NAS 17:00",
    color: "#c084fc",
    bg: "rgba(192, 132, 252, 0.14)",
    border: "rgba(192, 132, 252, 0.35)",
    icon: "🔄",
    defaultEnabled: false,
    description: "NAS100 Grade-A liquidity sweep + M15 MSS reversal during 17:00-18:00 EET NY open (22:45 EET EOD)",
  },
  // Modern Adaptive V2 (2024-2026 WFA Verified Intraday Futures/CFD Prop Suite)
  mod_sp_beta_fol_dj: {
    id: "mod_sp_beta_fol_dj",
    asset: "SP500",
    tf: "M5",
    hold: "Intraday (16:05 NY)",
    badge: "MV1 · SP BETA FOL",
    name: "SP500 Morning Beta-Spread Breakout",
    short: "SP Beta Fol",
    color: "#34d399",
    bg: "rgba(52, 211, 153, 0.14)",
    border: "rgba(52, 211, 153, 0.35)",
    icon: "⚡",
    defaultEnabled: true,
    description: "SP500 09:45-12:00 NY causal 20d RTH OLS spread vs DJ30 (0.26*ATR10 SL, 0.70R BE, 1.0R TP)",
  },
  mod_sp_beta_mr_dj: {
    id: "mod_sp_beta_mr_dj",
    asset: "SP500",
    tf: "M5",
    hold: "Intraday (16:05 NY)",
    badge: "MV2 · SP BETA MR",
    name: "SP500 Afternoon Beta-Spread Mean-Rev",
    short: "SP Beta MR",
    color: "#10b981",
    bg: "rgba(16, 185, 129, 0.14)",
    border: "rgba(16, 185, 129, 0.35)",
    icon: "🧲",
    defaultEnabled: true,
    description: "SP500 11:30-15:30 NY 30m 20d RTH OLS spread vs DJ30 snapback (0.28*ATR10 SL, 0.70R BE, 1.0R TP)",
  },
  mod_sp_narrow_or: {
    id: "mod_sp_narrow_or",
    asset: "SP500",
    tf: "M5",
    hold: "Intraday (16:05 NY)",
    badge: "MV3 · SP NOR",
    name: "SP500 Compressed OR30 Breakout",
    short: "SP Narrow OR",
    color: "#22c55e",
    bg: "rgba(34, 197, 94, 0.14)",
    border: "rgba(34, 197, 94, 0.35)",
    icon: "📐",
    defaultEnabled: true,
    description: "SP500 10:00-14:30 NY tight OR30 (<=0.78x med20) + ER30>=0.35 breakout (0.28*ATR10 SL, 1.0R Bracket)",
  },
  mod_dj_lag_sp: {
    id: "mod_dj_lag_sp",
    asset: "DJ30",
    tf: "M5",
    hold: "Intraday (16:05 NY)",
    badge: "MV4 · DJ LAG SP",
    name: "DJ30 Afternoon Catch-Up on SP500",
    short: "DJ Lag SP",
    color: "#60a5fa",
    bg: "rgba(96, 165, 250, 0.14)",
    border: "rgba(96, 165, 250, 0.35)",
    icon: "⚖️",
    defaultEnabled: true,
    description: "DJ30 11:30-15:30 NY 120m 20d RTH OLS spread catch-up vs SP500 (0.28*ATR10 SL, 0.70R BE, 1.0R TP)",
  },
  mod_dj_zgap_fade: {
    id: "mod_dj_zgap_fade",
    asset: "DJ30",
    tf: "M5",
    hold: "Intraday (16:05 NY)",
    badge: "MV5 · DJ ZGAP",
    name: "DJ30 Causal 20d Z-Gap Fade",
    short: "DJ Z-Gap",
    color: "#3b82f6",
    bg: "rgba(59, 130, 246, 0.14)",
    border: "rgba(59, 130, 246, 0.35)",
    icon: "🔄",
    defaultEnabled: true,
    description: "DJ30 09:40-10:25 NY 20d normalized gap fade + 3m ChOCH (0.24*ATR10 SL, 0.70R BE, 1.0R TP)",
  },
  mod_nas_moc_ztwap: {
    id: "mod_nas_moc_ztwap",
    asset: "NAS100",
    tf: "M5",
    hold: "Intraday (16:05 NY)",
    badge: "MV6 · NAS ZTWAP",
    name: "NAS100 Late-Day 20d ToD Z-TWAP Rev",
    short: "NAS Z-TWAP",
    color: "#818cf8",
    bg: "rgba(129, 140, 248, 0.14)",
    border: "rgba(129, 140, 248, 0.35)",
    icon: "📊",
    defaultEnabled: true,
    description: "NAS100 14:00-15:35 NY 20d same-clock RTH TWAP reversion + 3m ChOCH (0.26*ATR10 SL, 1.0R Bracket)",
  },
  mod_xau_tod_pmfix: {
    id: "mod_xau_tod_pmfix",
    asset: "XAUUSD",
    tf: "M5",
    hold: "Intraday (16:45 NY)",
    badge: "MV7 · XAU PMFIX",
    name: "XAUUSD Post-PM-Fix 20d ToD Mom",
    short: "XAU PM-Fix",
    color: "#fbbf24",
    bg: "rgba(251, 191, 36, 0.14)",
    border: "rgba(251, 191, 36, 0.35)",
    icon: "🥇",
    defaultEnabled: true,
    description: "XAUUSD 15:00-16:00 Lon 20d ToD 45m velocity + ER30>=0.34 + 3m ChOCH (0.28*ATR10 SL, 1.0R Bracket)",
  },
};

export const PORTFOLIO_MODEL_CARDS = Object.values(MODEL_META_REGISTRY).filter((m) =>
  ["XAUUSD", "SP500", "DJ30", "NAS100", "BTCUSD"].includes(m.asset)
);

/** Resolve portfolio model enablement honoring model defaults when config keys are absent. */
export function isUiPortfolioModelEnabled(modelOrId, config = {}) {
  const def = typeof modelOrId === "string" ? MODEL_META_REGISTRY[modelOrId] : modelOrId;
  const id = def?.id || modelOrId;
  if (!id) return false;
  if (config?.portfolioModels && id in config.portfolioModels) {
    return config.portfolioModels[id] !== false;
  }
  return def?.defaultEnabled !== false;
}

export const PORTFOLIO_MODEL_ID_SET = new Set(PORTFOLIO_MODEL_CARDS.map((m) => m.id));

export function isPortfolioRadarPair(pair, config = {}) {
  if (!pair) return false;
  if (config?.strategyProfile === "recommended_3asset") return true;
  if (Array.isArray(pair.modelStatuses) && pair.modelStatuses.length > 0) return true;
  if (String(pair.horizonLabel || "").includes("Portfolio")) return true;
  const mId = pair.entryModel?.id || pair.stagedLevel?.modelId || pair.modelId;
  return Boolean(mId && PORTFOLIO_MODEL_ID_SET.has(mId));
}

export function isPortfolioTradeRecord(trade) {
  if (!trade) return false;
  const mId = trade.modelId || trade.entryModel?.id || trade.levelDetails?.modelId || trade.stagedLevel?.modelId;
  return Boolean(
    (mId && PORTFOLIO_MODEL_ID_SET.has(mId)) ||
    trade.respectCustomTargets ||
    trade.levelDetails?.respectCustomTargets ||
    trade.stagedLevel?.respectCustomTargets
  );
}

/**
 * Shared EET session check matching scanner/engine parity:
 * Portfolio 10-model assets trade Mon-Fri outside 00:00-02:00 EET Dead Zone
 * and must NEVER be flagged off-session by legacy RTH slot filters.
 */
export function evaluateRadarSessionAllowed(pair, config = {}, now = Date.now()) {
  if (isPortfolioRadarPair(pair, config)) {
    const dt = now instanceof Date ? now : new Date(now || Date.now());
    const dow = getEetDayOfWeek(dt);
    if (dow === 0 || dow === 6) {
      return {
        allowed: false,
        slotName: "WEEKEND",
        fullName: "Weekend Standby (Mon-Fri EET)",
        tooltip: "Weekend Standby: 10-Model Portfolio trades Mon-Fri EET.",
      };
    }
    if (isDeadZone(dt)) {
      return {
        allowed: false,
        slotName: "DEAD ZONE",
        fullName: "Daily Rollover Dead Zone (00:00 - 02:00 EET)",
        tooltip: "Daily Rollover Dead Zone (00:00 - 02:00 EET).",
      };
    }
    return {
      allowed: true,
      slotName: "PORTFOLIO 24H",
      fullName: "10-Model Fleet (Mon-Fri EET)",
      tooltip: "10-Model Fleet Active (Mon-Fri EET outside 00:00-02:00 rollover).",
    };
  }

  try {
    const live = isTradingPermittedNow(now ? new Date(now) : new Date(), config, pair?.symbol);
    const slotName = live.slot?.name || pair?.activeTimeSlot?.name || "Trading Session";
    return {
      allowed: Boolean(live.permitted),
      slotName: live.slot?.shortBadge || (live.permitted ? "ACTIVE" : "OFF"),
      fullName: slotName,
      tooltip: live.permitted
        ? `Allowed Trading Session: Active (${slotName}) — Order Execution Permitted`
        : `Outside Allowed Session: ${live.reason || "Outside Permitted Execution Hours"}`,
    };
  } catch {
    const allowed = !/OFF_SESSION|DEAD_ZONE|TIMING/.test(pair?.status || "");
    return {
      allowed,
      slotName: allowed ? "ACTIVE" : "OFF",
      fullName: "Trading Window",
      tooltip: allowed ? "In Allowed Trading Session" : "Outside Allowed Trading Session",
    };
  }
}

export function resolveModelMeta(input) {
  if (!input) {
    return {
      id: "unknown",
      badge: "Retail Trap",
      name: "Retail Trap Engine",
      short: "Trap",
      color: "var(--muted)",
      bg: "rgba(255, 255, 255, 0.05)",
      border: "rgba(255, 255, 255, 0.12)",
      icon: "🧲",
      description: "Autonomous Retail Trap Entry Model",
    };
  }

  let raw = "";
  if (typeof input === "string") {
    raw = input;
  } else if (typeof input === "object") {
    raw =
      input.modelId ||
      input.entryModel?.id ||
      input.levelDetails?.modelId ||
      input.stagedLevel?.modelId ||
      input.primaryTrade?.modelId ||
      input.modelBadge ||
      input.entryModel?.badge ||
      input.modelName ||
      input.entryModel?.name ||
      input.levelDetails?.modelName ||
      input.stagedLevel?.modelName ||
      input.model ||
      input.type ||
      "";
  }

  if (MODEL_META_REGISTRY[raw]) return MODEL_META_REGISTRY[raw];
  const s = String(raw).toLowerCase().trim();
  if (MODEL_META_REGISTRY[s]) return MODEL_META_REGISTRY[s];

  if (s.includes("trendline")) return MODEL_META_REGISTRY.retail_trap_trendline;
  if (s.includes("breakout")) return MODEL_META_REGISTRY.retail_trap_breakout;
  if (s.includes("shallow")) return MODEL_META_REGISTRY.retail_trap_shallow_pda;
  if (s.includes("inducement")) return MODEL_META_REGISTRY.retail_trap_inducement;

  // Safe historical display fallback for archived closed trades from legacy models
  if (s && s !== "scanning") {
    return {
      id: s,
      badge: String(raw).replace(/_/g, " ").toUpperCase(),
      name: String(raw).replace(/_/g, " "),
      short: String(raw).slice(0, 14),
      color: "var(--muted)",
      bg: "rgba(255, 255, 255, 0.06)",
      border: "rgba(255, 255, 255, 0.14)",
      icon: "📦",
      description: "Archived Entry Model Trade",
    };
  }

  return {
    id: "scanning",
    badge: "Scanning Traps",
    name: "Scanning Retail Bait & HTF Flow",
    short: "Scanning",
    color: "var(--muted)",
    bg: "rgba(255, 255, 255, 0.05)",
    border: "rgba(255, 255, 255, 0.12)",
    icon: "🔍",
    description: "Evaluating retail trap sweeps & institutional displacement levels",
  };
}
