// Durable broker operations are claimed before dispatch. Ticks never retry a write.
import { ObjectId } from "mongodb";
import { randomUUID } from "node:crypto";
import { broadcast } from "../realtime.js";
import { sendTelegram } from "../telegram.js";
import { getFrames } from "../bias/data.js";
import { computeSymbolBias, aggregate } from "../bias/engine.js";
import { getMarketContext, SMT_PAIRS } from "../bias/context.js";
import { getNews } from "../bias/news.js";
import { confirmSetups } from "../bias/group.js";
import { bridge } from "../bridge.js";
import * as store from "./store.js";
import * as scanner from "./scanner.js";
import * as broker from "./mt5.js";
import { getMainWatchlistSymbols, isSymbolInMainWatchlist } from "./watchlist.js";
import { isTradingPermittedNow, getStartOfTradingDay, getAdaptiveScheduleWindow } from "./timeslots.js";
import { calculateRiskSize, dailyRiskGovernor, planPartialVolumes, floorVolume, calculateEffectiveGroupRisk, calculatePartitionedDailyPnl, calculatePartitionedDailyR } from "./risk.js";
import {
  entryQuote,
  exitQuote,
  initialTradeRisk,
  markToMarket,
  partialExitLedger,
  breakevenPrice,
  confirmedTrailPrice,
  validateTargetLadder,
  calculateOptimalRiskFreeLevel,
  calculateRiskFreeStop,
  evaluatePropFirmSafeAction,
  calculatePropFirmTp,
  resolveDynamicPropFirmTarget,
  resolveCascadingDefaultTarget,
  planFractionalVolumes,
  determineTerminalStatus,
} from "./management.js";
import { resolveCopierRouting } from "./magicEncoder.js";
import { fanOutTradeCommand, getExecutionSettings } from "../execution/bridgeStore.js";
import { calculateSpreadFriction, extractSpreadPrice, isSpreadAcceptable } from "./friction.js";
import { evaluateMilestoneRedecision } from "./redecision.js";
import { validatePreEntrySetup } from "./preEntryValidation.js";
import { calculateAssetNoiseFloor, resolveHorizonProfile } from "./slEngine.js";
import { canonOf } from "./symbols.js";
import { isPortfolioModelId } from "./portfolioModels.js";
import { brokerTimestampToUtcSec, getEetDayOfWeek, getEetTime, isDeadZone } from "../time.js";

const g = globalThis;
const oid = (id) => (ObjectId.isValid(id) && String(new ObjectId(id)) === String(id)) ? new ObjectId(id) : id;
const event = (type, note, now) => ({ type, note, time: new Date(now) });
const toMs = (v) => {
  if (typeof v === "number") return v;
  if (v instanceof Date) return v.getTime();
  if (v && typeof v.getTime === "function") return v.getTime();
  return Number(v) || Date.now();
};

export function getSetupFingerprint(symbol, dir, level, modelId = null, tf = null) {
  if (!symbol || !level) return null;
  const quantize = (price) => Number(price) ? (Math.round(Number(price) * 1000) / 1000).toFixed(3) : "0";
  return `${symbol.toUpperCase()}:${dir}:${(tf || level.tf || "15M").toUpperCase()}:${modelId || level.modelId || level.type || "DEFAULT"}:${quantize(level.entry)}:${quantize(level.sl)}:${quantize(level.tp)}`;
}
export async function getExhaustedTodayFingerprints(tradesCol, todayStart) {
  const trades = await tradesCol.find({
    status: { $in: ["closed_tp", "closed_sl", "closed_be"] },
    fingerprint: { $exists: true, $ne: null },
    $or: [{ closedAt: { $gte: new Date(todayStart) } }, { updatedAt: { $gte: new Date(todayStart) } }],
  }).toArray();
  const set = new Set();
  for (const t of trades) {
    if (t.fingerprint) {
      set.add(t.fingerprint);
      if (t.fingerprint.endsWith("_prop")) {
        set.add(t.fingerprint.replace(/_prop$/, ""));
      }
    }
  }
  return set;
}

export function sanitizeScannedPair(pair) {
  if (!pair) return pair;
  const { snapshot, brain, ranges, primeSetups, stagedLevel, entryModel, ...rest } = pair;
  const leanBrain = brain ? {
    conviction: brain.conviction,
    convictionBreakdown: brain.convictionBreakdown || pair.convictionBreakdown || null,
    primaryDrag: brain.primaryDrag || pair.primaryDrag || null,
    bias: brain.bias,
    biasLabel: brain.biasLabel,
    htfLiquidity: brain.htfLiquidity ? {
      drawOnLiquidity: brain.htfLiquidity.drawOnLiquidity,
    } : null,
    targetDOL: brain.targetDOL,
    dealingRange: pair.dealingRange || brain.dealingRange || null,
    summary: brain.summary,
    verdict: brain.verdict,
    narrative: brain.narrative,
    action: brain.action,
  } : null;

  let leanStagedLevel = null;
  if (stagedLevel) {
    const { allCandidates, candidateDetails, ...stagedRest } = stagedLevel;
    leanStagedLevel = stagedRest;
  }

  let leanEntryModel = null;
  if (entryModel) {
    const { allCandidates, candidateDetails, ...modelRest } = entryModel;
    leanEntryModel = modelRest;
  }

  return {
    ...rest,
    stagedLevel: leanStagedLevel,
    entryModel: leanEntryModel,
    brain: leanBrain,
  };
}

/**
 * Unified Lifecycle Phase 1: Computes institutional bias ONLY for in-session symbols
 * and their required SMT correlation partners from the watchlist.
 *
 * Out-of-session symbols are marked as clean OFF_SESSION stubs without fetching
 * bars from MT5 or running heavy math, reducing CPU load by ~80%.
 *
 * Pre-computed biases are stored in global g._tsSharedBiasCache (for BiasPanel / /api/bias)
 * and returned as a Map to be reused directly by Phase 2 (autonomous scan).
 */
export async function computeLifecycleBias(watchlist = [], cfg = {}, nowMs = Date.now(), framesProvider = null) {
  if (
    cfg?.strategyProfile === "recommended_3asset" &&
    cfg?.usePortfolioModels !== false &&
    typeof cfg?.computeBias !== "function"
  ) {
    return new Map();
  }
  const getFramesFn = framesProvider || cfg?.getFrames || getFrames;
  const universe = new Set((watchlist || []).map(canonOf));
  for (const s of cfg.universe || []) universe.add(canonOf(s));

  const bypassSessionFilter = cfg.enforceSymbolSessions === false || cfg.forceAllSymbols === true;
  const inSessionSymbols = new Set();

  for (const canon of universe) {
    if (bypassSessionFilter) {
      inSessionSymbols.add(canon);
    } else {
      const check = isTradingPermittedNow(new Date(nowMs), cfg, canon);
      if (check.permitted) {
        inSessionSymbols.add(canon);
      }
    }
  }

  // Find required SMT correlated partners for in-session symbols
  const correlatedPartnersNeeded = new Set();
  for (const inSessionCanon of inSessionSymbols) {
    for (const partner of SMT_PAIRS[inSessionCanon] || []) {
      correlatedPartnersNeeded.add(canonOf(partner));
    }
  }

  // Active symbols that qualify for heavy data fetching and bias calculation
  const activeSymbols = new Set([
    ...inSessionSymbols,
    ...[...correlatedPartnersNeeded].filter((s) => universe.has(s)),
  ]);

  if (!activeSymbols.size) {
    return new Map();
  }

  const [news, ctx] = cfg.isReplay
    ? [[], { risk: null, source: "replay_offline" }]
    : await Promise.all([
        getNews(cfg).catch(() => []),
        getMarketContext({ ...cfg, isReplay: cfg.isReplay }).catch(() => ({ risk: null })),
      ]);

  // Paced sequential chunking (chunk size 2, 60ms pause) to avoid lock contention
  const framesMap = {};
  const activeList = Array.from(activeSymbols);
  const CHUNK_SIZE = 2;

  for (let i = 0; i < activeList.length; i += CHUNK_SIZE) {
    const chunk = activeList.slice(i, i + CHUNK_SIZE);
    await Promise.all(
      chunk.map(async (canon) => {
        try {
          const frames = await getFramesFn(canon);
          if (frames?.M15 || frames?.H1 || frames?.H4) {
            framesMap[canon] = frames;
          }
        } catch {}
      })
    );
    if (!cfg.isReplay && i + CHUNK_SIZE < activeList.length) {
      await new Promise((r) => setTimeout(r, 60));
    }
  }

  // Lazily fetch missing SMT partners needed for group confirmation (up to 4)
  const haveFrames = new Set(Object.keys(framesMap));
  const missingSmt = new Set();
  for (const sym of haveFrames) {
    for (const p of SMT_PAIRS[sym] || []) {
      const pCanon = canonOf(p);
      if (!haveFrames.has(pCanon)) missingSmt.add(pCanon);
    }
  }
  for (const p of Array.from(missingSmt).slice(0, 4)) {
    try {
      const frames = await getFramesFn(p);
      if (frames?.M15) framesMap[p] = frames;
    } catch {}
  }

  const biasMap = new Map();
  const biasResults = [];

  // 1. Calculate full bias for active in-session / correlated symbols
  for (const sym of activeList) {
    if (!framesMap[sym]) continue;
    try {
      const b = computeSymbolBias(sym, framesMap[sym], {
        news,
        risk: ctx.risk,
        partnerFrames: framesMap,
      });
      biasMap.set(sym, b);
      biasResults.push(b);
    } catch (err) {
      console.warn(`[computeLifecycleBias] error on ${sym}:`, err.message);
    }
  }

  // 2. Off-session symbols: generate lightweight off-session entries (0 MT5 requests, 0 heavy math)
  for (const canon of universe) {
    if (activeSymbols.has(canon)) continue;
    const check = isTradingPermittedNow(new Date(nowMs), cfg, canon);
    const offSessionEntry = {
      symbol: canon,
      canonical: canon,
      score: 0,
      verdict: "OFF_SESSION",
      phase: "off_session",
      action: "STAND_ASIDE",
      isOffSession: true,
      session: check.slot?.name || "Off-Session",
      reason: check.reason || "Outside active trading hours.",
      drives: [],
      dampeners: [{ tag: "OFF_SESSION", text: check.reason || "Outside active hours" }],
      pillars: { htf: 0, intraday: 0, liquidity: 0, context: 0 },
    };
    biasResults.push(offSessionEntry);
  }

  // Run group pass and category/currency aggregation
  await confirmSetups(biasResults.filter((r) => !r.isOffSession), framesMap, { isReplay: cfg.isReplay, getFrames: getFramesFn }).catch(() => {});
  const { categories, currencyStrength } = aggregate(biasResults);

  const fullBiasPayload = {
    ok: true,
    at: Date.now(),
    session: biasResults.find((r) => !r.isOffSession)?.session || null,
    risk: ctx.risk,
    symbols: biasResults,
    categories,
    currencyStrength,
  };

  // Cache globally for BiasPanel and /api/bias
  g._tsSharedBiasCache = {
    at: Date.now(),
    data: fullBiasPayload,
    biasMap,
  };

  return biasMap;
}

// Ports make database, time, quotes, context and broker writes testable offline.
export function createAutonomousEngine(overrides = {}) {
  const isReplay = Boolean(overrides.isReplay);
  const hasCustomDb = Boolean(overrides.autonomousCols);
  const defaultFanOutExecution = (isReplay || hasCustomDb)
    ? async () => ({ ok: true, skipped: true })
    : async (action, trade, extra = {}, cfg = {}) => {
        try {
          const settings = await getExecutionSettings();
          if (trade?.isLive || cfg?.liveTrading) {
            if (!settings.fanOutAutonomousLive) return { ok: true, skipped: true };
          } else {
            if (!settings.fanOutPaperToTestAccounts) return { ok: true, skipped: true };
          }
          return await fanOutTradeCommand(action, trade, extra);
        } catch (err) {
          console.warn("[fanOutExecution]", err.message);
          return { ok: false, error: err.message };
        }
      };
  const replayBrokerStubs = isReplay ? {
    autonomousBridge: async () => ({ ok: false, error: "offline_replay_no_bridge" }),
    bridge: async () => ({ ok: false, error: "offline_replay_no_bridge" }),
    getMT5State: async () => ({ ok: true, account: { balance: 50000, equity: 50000, margin: 0, free_margin: 50000, login: 123456 }, positions: [], orders: [] }),
    getMT5Account: async () => ({ ok: true, account: { balance: 50000, equity: 50000, margin: 0, free_margin: 50000, login: 123456 } }),
    getMT5Positions: async () => ({ ok: true, positions: [] }),
    getMT5Orders: async () => ({ ok: true, orders: [] }),
    getMT5History: async () => ({ ok: true, history: [] }),
    getMT5Ticks: async () => ({ ok: true, ticks: {} }),
    executeMT5Order: async () => ({ ok: true, ticket: Math.floor(Math.random() * 1000000) }),
    modifyMT5Order: async () => ({ ok: true }),
    closeMT5Position: async () => ({ ok: true }),
    cancelMT5Order: async () => ({ ok: true }),
    getMT5LossPerLot: async ({ symbol, dir, entryPrice, slPrice }) => {
      try {
        const symRes = await p.getMT5Symbol(symbol);
        const sym = symRes?.symbol;
        const size = Number(sym?.trade_tick_size || sym?.point || 0.01);
        const value = Number(sym?.trade_tick_value_loss || sym?.trade_tick_value || 1.0);
        if (size > 0 && value > 0 && Number(entryPrice) > 0 && Number(slPrice) > 0) {
          const lossPerLot = Math.abs(Number(entryPrice) - Number(slPrice)) / size * value;
          return { ok: true, lossPerLot };
        }
      } catch {}
      return { ok: false, error: "loss_per_lot_calc_failed" };
    },
  } : {};
  const p = { ...store, ...broker, bridge, getFrames, fanOutExecution: defaultFanOutExecution, ...replayBrokerStubs, scanUniverse: (...args) => scanner.scanUniverse(...args), revalidateTradeIdea: (...args) => scanner.revalidateTradeIdea(...args), validatePreEntrySetup: (...args) => validatePreEntrySetup(...args), getMainWatchlistSymbols, isTradingPermittedNow, getStartOfTradingDay, broadcast, sendTelegram, now: Date.now, id: randomUUID, ...overrides };
  let pendingTicks = {}, tickRun = null, scanRun = false, brokerRead = null, snapshot = null, snapshotAt = 0;
  const orphanCleanupThrottle = new Map();
  let work = Promise.resolve();
  let pendingTasks = 0;
  const serialize = (fn) => {
    pendingTasks++;
    const next = work.then(fn);
    work = next.catch(() => {}).finally(() => {
      pendingTasks--;
      if (pendingTasks === 0) work = Promise.resolve();
    });
    return next;
  };
  const validationCache = new Map(), microCache = new Map(), specCache = new Map();
  const changed = () => {
    if (typeof g._tsInvalidateAutonomousRouteCache === "function") {
      try { g._tsInvalidateAutonomousRouteCache(); } catch {}
    }
    p.broadcast({ type: "autonomous_changed" });
  };
  const notifyDedup = new Map();
  const notify = (cfg, text, dedupKey = null) => {
    if (!cfg?.telegram || !text) return;
    const key = dedupKey || text;
    const now = p.now();
    const lastSent = notifyDedup.get(key);
    if (lastSent && now - lastSent < 30_000) return; // 30s sibling & repeat deduplication
    notifyDedup.set(key, now);
    if (notifyDedup.size > 200) {
      for (const [k, t] of notifyDedup.entries()) {
        if (now - t > 60_000) notifyDedup.delete(k);
      }
    }
    p.sendTelegram(text).catch(() => {});
  };
  const cols = () => p.autonomousCols();

  let cachedOpen = null;
  let lastOpenTime = 0;
  const OPEN_CACHE_TTL = 2500; // 2.5s hot cache prevents 500ms Atlas query barrage

  const invalidateOpenCache = () => {
    cachedOpen = null;
    lastOpenTime = 0;
  };

  const findOpen = async (forceRefresh = false) => {
    const now = p.now();
    if (!forceRefresh && cachedOpen && (now - lastOpenTime < OPEN_CACHE_TTL)) {
      return cachedOpen;
    }
    const { tradesCol } = await cols();
    cachedOpen = await tradesCol.find({ status: { $in: store.OPEN_STATES } }).toArray();
    lastOpenTime = now;
    return cachedOpen;
  };
  const liveIntent = (trade, cfg) => Boolean(trade.isLive || cfg.liveTrading);
  const strategyConfig = (cfg, extraOptions = {}) => ({
    ...cfg,
    ...extraOptions,
    now: p.now(),
    mainWatchlistSymbols: extraOptions.mainWatchlistSymbols || cfg.mainWatchlistSymbols || cfg.universe || [],
    getFrames: (symbol, options) => p.getFrames(symbol, {
      ...options,
      forceRefresh: options?.forceRefresh === true || extraOptions.forceRefresh === true,
      timestampSemantics: cfg.timestampSemantics || "BROKER_NAIVE",
      fetchRates: async (sym, timeframe, count) => {
        if (cfg.isReplay || extraOptions.isReplay) {
          return { ok: false, message: "replay_mode_offline_only" };
        }
        try {
          const res = await p.autonomousBridge("POST", "/rates", { sym, timeframe, count }, { timeoutMs: 12_000 });
          if ((res?.ok && res.bars?.length) || res?.circuitOpen) return res;
        } catch {}
        return p.bridge("POST", "/rates", { sym, timeframe, count }, { timeoutMs: 12_000 });
      }
    })
  });

  async function update(trade, fields, note) {
    invalidateOpenCache();
    const { tradesCol } = await cols();
    const result = await tradesCol.updateOne({ _id: trade._id, status: trade.status }, { $set: { ...fields, updatedAt: new Date(p.now()) }, ...(note ? { $push: { events: note } } : {}) });
    if (result.modifiedCount) {
      Object.assign(trade, fields);
      if (note || Object.keys(fields).some((key) => !["currentPrice", "unrealizedR", "unrealizedPnl", "idealR", "actualR", "actualPnl", "floatingR", "priceR", "brokerVolume", "ticket"].includes(key))) changed();
      if (note) await p.logEvent(note.type, `${trade.symbol}: ${note.note}`, { tradeId: String(trade._id), symbol: trade.symbol });
    }
    return result.modifiedCount > 0;
  }
  async function terminal(trade, status, reason, extra = {}) {
    // Safety guarantee: If a live pending limit order is terminated, immediately cancel the resting order on MT5
    const ticketToCancel = trade.orderTicket || trade.ticket;
    if (trade.isLive && ticketToCancel && ["pending", "placing", "cancelling", "armed"].includes(trade.status)) {
      p.cancelMT5Order({
        orderTicket: Number(ticketToCancel),
        requestId: p.id(),
        accountLogin: trade.brokerAccountLogin,
      }).catch((err) => console.error(`[terminal] Failed to cancel MT5 resting order #${ticketToCancel}:`, err.message));
    }

    const risk = initialTradeRisk(trade);
    const exitPrice = extra.exitPrice || trade.exitPrice || trade.currentPrice || (status === "closed_tp" ? trade.tpPrice : trade.slPrice);
    const idealR = extra.idealR !== undefined
      ? extra.idealR
      : (risk.distance > 0 && exitPrice !== null
        ? Number(((trade.dir * (Number(exitPrice) - risk.entry)) / risk.distance).toFixed(2))
        : null);
    const actualR = extra.actualR !== undefined
      ? extra.actualR
      : (typeof extra.realizedR === "number"
        ? extra.realizedR
        : (typeof trade.realizedR === "number" ? trade.realizedR : idealR));
    const ok = await update(trade, { ...extra, idealR, actualR, status, closedAt: new Date(p.now()), closeReason: reason, operation: null }, event(status.toUpperCase(), reason, p.now()));
    if (ok) {
      invalidateOpenCache();
      p.invalidateMetricsCache?.();
      await p.releaseTradeCapacity(trade._id);
      const cfg = await p.getConfig();
      const r = typeof actualR === "number" ? actualR : typeof extra.realizedR === "number" ? extra.realizedR : typeof trade.realizedR === "number" ? trade.realizedR : null;
      const rText = r !== null ? `${r >= 0 ? "+" : ""}${r.toFixed(2)}R` : "";
      const pxText = exitPrice ? `@ ${exitPrice}` : "";

      let msg = null;
      if (status === "closed_tp") {
        msg = [`🏆 <b>${trade.symbol}</b>`, "TP HIT", pxText, rText].filter(Boolean).join(" | ");
      } else if (status === "closed_sl") {
        msg = [`🛑 <b>${trade.symbol}</b>`, "SL HIT", pxText, rText || (trade.isBreakeven ? "0.00R" : "-1.00R")].filter(Boolean).join(" | ");
      } else if (status === "closed_be") {
        msg = [`🛡 <b>${trade.symbol}</b>`, "BE EXIT", pxText, rText || "0.00R"].filter(Boolean).join(" | ");
      }
      if (msg) {
        notify(cfg, msg, `${trade.groupId || trade.symbol}:EXIT`);
      }
    }
  }

  function getStagedMaxAgeMs(trade, cfg = {}) {
    return (cfg.dayStagedExpiryHours ?? 24) * 3600_000; // 24 hours for day trade
  }

  function getPendingExpiryMs(trade, cfg = {}) {
    return (cfg.pendingExpiryMinutes ?? 180) * 60_000; // 180 mins default for day trade limits
  }

  async function refreshBrokerState(force = false) {
    if (brokerRead) return brokerRead;
    const cfg = await p.getConfig();
    if (!force && snapshot && p.now() - snapshotAt < cfg.brokerPollMs) return snapshot;
    brokerRead = (async () => {
      let state = await p.getMT5State({ days: 7 });
      if (!state?.ok) {
        const acc = await p.getMT5Account().catch(() => null);
        if (acc?.ok && acc.account) {
          const [posRes, ordRes] = await Promise.all([
            p.getMT5Positions().catch(() => ({ positions: [] })),
            p.getMT5Orders().catch(() => ({ orders: [] })),
          ]);
          state = {
            ok: true,
            account: acc.account,
            positions: Array.isArray(posRes?.positions) ? posRes.positions : [],
            orders: Array.isArray(ordRes?.orders) ? ordRes.orders : [],
            history: [],
            order_history: [],
            requests: [],
            dailyPnl: Number(acc.account.profit || 0),
            dayStartEquity: Number(acc.account.balance),
            brokerDayStart: Math.floor(toMs(p.getStartOfTradingDay(new Date(p.now()))) / 1000),
            at: Math.floor(p.now() / 1000),
          };
        }
      }
      if (state?.ok) { snapshot = state; snapshotAt = p.now(); }
      return state?.ok ? snapshot : null;
    })();
    try { return await brokerRead; } finally { brokerRead = null; }
  }

  async function legacySpec(trade, cfg) {
    if (trade.symbolSpec) return;
    let spec = cfg.paperSymbolSpecs?.[trade.symbol] || cfg.paperSymbolSpecs?.[trade.canonicalSymbol];
    if (!spec) {
      const hit = specCache.get(trade.symbol);
      if (hit && p.now() - hit.at < 60000) spec = hit.spec;
      else {
        const result = await p.getMT5Symbol(trade.symbol);
        spec = result?.ok ? result.symbol : null;
        specCache.set(trade.symbol, { at: p.now(), spec });
      }
    }
    if (spec) await update(trade, { symbolSpec: spec });
  }

  async function guard(trade, cfg, { cached = false, sizedRisk = 0 } = {}) {
    const vetoes = [];
    let capacityRiskLimit = null;
    if (![1, -1].includes(trade.dir) || !(trade.entryPrice > 0) || !(trade.slPrice > 0) || !(trade.dir * (trade.entryPrice - (trade.initialSlPrice ?? trade.slPrice)) > 0) || !validateTargetLadder(trade)) vetoes.push({ code: "STRUCTURAL_RISK", reason: "Invalid initial stop/direction/target ladder" });
    if (!cfg.enabled) vetoes.push({ code: "MASTER_PAUSED", reason: "Autonomous master switch is paused" });
    if (trade.isLive && !cfg.liveTrading) vetoes.push({ code: "LIVE_PAUSED", reason: "Live execution switch is paused" });
    if (trade.executionMode !== cfg.executionMode) vetoes.push({ code: "MODE_CHANGED", reason: "Execution mode changed; re-stage the idea" });
    if (cfg.allowedDirections === "long_only" && trade.dir === -1) vetoes.push({ code: "DIRECTION_FILTER", reason: "Autonomous trading restricted to Longs Only by user setting" });
    if (cfg.allowedDirections === "short_only" && trade.dir === 1) vetoes.push({ code: "DIRECTION_FILTER", reason: "Autonomous trading restricted to Shorts Only by user setting" });
    if (!(cfg.riskPerTradePct > 0)) vetoes.push({ code: "ZERO_RISK", reason: "Risk budget is zero" });
    const tradeHorizon = String(trade.horizon || trade.scenario?.id || "day").toLowerCase();
    if (tradeHorizon === "scalp" || tradeHorizon === "swing") {
      vetoes.push({ code: "HORIZON_DISABLED", reason: "Only Day Trade horizon (4H-15M) is active in TradeSpace." });
    }
    const isDayDisabled = cfg.enabledHorizons && cfg.enabledHorizons.day === false;
    if ((tradeHorizon === "day" || tradeHorizon === "day_trade") && isDayDisabled) {
      vetoes.push({ code: "HORIZON_DISABLED", reason: "Day Trade horizon (4H-15M) is disabled in settings." });
    }
    const watchlist = await p.getMainWatchlistSymbols();
    const tradeSym = trade.canonicalSymbol || trade.symbol;
    if ((cfg.blacklist || []).some((s) => canonOf(s) === canonOf(tradeSym))) {
      vetoes.push({ code: "BLACKLISTED", reason: `Trade symbol ${tradeSym} is blacklisted in autonomous configuration.` });
    }
    if (![trade.symbol, trade.canonicalSymbol].some((s) => s && isSymbolInMainWatchlist(s, watchlist))) vetoes.push({ code: "WATCHLIST", reason: "Symbol removed from Main Watchlist" });
    const isPortfolioTrade = Boolean(
      trade.levelDetails?.respectCustomTargets ||
      trade.stagedLevel?.respectCustomTargets ||
      isPortfolioModelId(trade.modelId || trade.entryModel?.id)
    );
    const session = isPortfolioTrade
      ? (() => {
          const dow = getEetDayOfWeek(p.now());
          if (dow === 0 || dow === 6) return { permitted: false, reason: "Weekend Market Close: Portfolio entries paused Sat-Sun EET." };
          if (isDeadZone(p.now())) return { permitted: false, reason: "Daily Rollover Dead Zone (00:00 - 02:00 EET)." };
          return { permitted: true };
        })()
      : p.isTradingPermittedNow(new Date(p.now()), cfg, tradeSym);
    if (!session.permitted) vetoes.push({ code: "SESSION", reason: session.reason });
    const key = String(trade._id), hit = validationCache.get(key);
    const bucket900 = Math.floor(p.now() / 900_000);
    const slotKey = `${session.permitted}:${session.isDeadZone}:${session.slot?.id || "none"}`;
    const tradeRev = `${trade.status}:${trade.updatedAt ? new Date(trade.updatedAt).getTime() : 0}`;
    const replayCacheHit = Boolean(
      cached &&
      (p.isReplay || cfg.isReplay) &&
      hit &&
      hit.bucket900 === bucket900 &&
      hit.slotKey === slotKey &&
      hit.tradeRev === tradeRev
    );
    let context = (replayCacheHit || (cached && hit && p.now() - hit.at < cfg.entryValidationMs)) ? hit.context : null;
    if (!context) {
      try { context = await p.revalidateTradeIdea(trade, strategyConfig(cfg), new Date(p.now())); }
      catch (err) { context = { permitted: false, vetoes: [{ code: "CONTEXT_UNAVAILABLE", reason: err.message }] }; }
      validationCache.set(key, { at: p.now(), bucket900, slotKey, tradeRev, context });
    }
    if (!context.permitted) vetoes.push(...(context.vetoes?.length ? context.vetoes : [{ code: "CONTEXT", reason: "HTF thesis not permitted" }]));
    const all = await findOpen();
    const reserved = all.filter((t) => store.RESERVED_STATES.includes(t.status) && String(t._id) !== key);
    const reservedGroups = new Set();
    let reservedSetupCount = 0;
    for (const t of reserved) {
      if (t.groupId) {
        if (!reservedGroups.has(t.groupId)) {
          reservedGroups.add(t.groupId);
          if (!trade.groupId || trade.groupId !== t.groupId) {
            reservedSetupCount++;
          }
        }
      } else {
        reservedSetupCount++;
      }
    }
    const maxConcurrent = cfg.maxConcurrentTrades ?? 10;
    if (reservedSetupCount >= maxConcurrent) vetoes.push({ code: "CAPACITY", reason: "Reserved concurrent trade capacity is full" });
    const live = liveIntent(trade, cfg);
    const isPlacedOrActive = Boolean(trade.filledAt || store.ACTIVE_STATES.includes(trade.status) || (trade.status === "pending" && (trade.orderTicket || trade.ticket)));
    const freshnessBudget = Number(cfg.accountFreshnessMs) > 0 ? Number(cfg.accountFreshnessMs) : 60000;
    if (live && !isPlacedOrActive && (!snapshot || p.now() - snapshotAt > freshnessBudget)) {
      await refreshBrokerState(true);
    } else if (!snapshot) {
      await refreshBrokerState();
    }
    if (live && !isPlacedOrActive && trade.brokerAccountLogin && String(trade.brokerAccountLogin) !== String(snapshot?.account?.login)) vetoes.push({ code: "ACCOUNT_CHANGED", reason: "Remote broker account changed after arming" });
    if (live && !isPlacedOrActive && (!snapshot?.account || p.now() - snapshotAt > freshnessBudget)) vetoes.push({ code: "ACCOUNT_STALE", reason: "Fresh remote account equity unavailable" });
    const paperClosed = live ? [] : await (await cols()).tradesCol.find({ isLive: false, status: { $in: store.TERMINAL_STATES } }).toArray();
    const brokerEquity = Number(snapshot?.account?.equity ?? snapshot?.account?.balance);
    const baseCapital = (brokerEquity > 0)
      ? brokerEquity
      : (Number(cfg.accountSize) > 0 ? Number(cfg.accountSize) : 25000);
    const calculatedEquity = live
      ? baseCapital
      : baseCapital + [...paperClosed, ...all.filter((t) => !t.isLive)].reduce((s, t) => s + Number(t.realizedPnl || 0) + (store.ACTIVE_STATES.includes(t.status) ? Number(t.unrealizedPnl || 0) : 0), 0);
    const equity = (calculatedEquity > 0) ? calculatedEquity : (cfg.enforceDollarRiskCaps === false ? baseCapital : 0);
    if (equity > 0) {
      if (cfg.enforceDollarRiskCaps === true) {
        if (trade.initialRiskUsd > equity * cfg.riskPerTradePct / 100 + 1e-8) vetoes.push({ code: "RISK_CHANGED", reason: "Reserved position risk exceeds the current equity risk budget" });
      }
      const start = live && Number(snapshot?.brokerDayStart) > 0 ? new Date(snapshot.brokerDayStart * 1000) : p.getStartOfTradingDay(new Date(p.now()));
      const dayKey = `${live ? snapshot?.account?.login || "live" : "paper"}:${new Date(start).toISOString()}`;
      const daily = await (await cols()).tradesCol.find({ closedAt: { $gte: new Date(start) }, isLive: live }).toArray();

      if (cfg.enforceDollarRiskCaps === true) {
        let pnl;
        if (cfg.partitionedCopierRisk !== false) {
          if (live) {
            if (daily.length > 0) {
              pnl = calculatePartitionedDailyPnl(daily, start);
            } else if (Number.isFinite(snapshot?.dailyPnl)) {
              pnl = snapshot.dailyPnl / 2;
            } else {
              pnl = 0;
            }
          } else {
            const paperTrades = [...paperClosed, ...all.filter((t) => !t.isLive)];
            pnl = calculatePartitionedDailyPnl(paperTrades, start);
          }
        } else {
          const paperDayPnl = [...paperClosed, ...all.filter((t) => !t.isLive)].reduce((sum, t) => sum + (t.partialExits?.length ? t.partialExits.filter((e) => new Date(e.time).getTime() >= new Date(start).getTime()).reduce((total, e) => total + Number(e.pnl || 0), 0) : new Date(t.closedAt).getTime() >= new Date(start).getTime() ? Number(t.realizedPnl || 0) : 0), 0);
          pnl = live && Number.isFinite(snapshot?.dailyPnl) ? snapshot.dailyPnl : live ? daily.reduce((sum, t) => sum + Number(t.realizedPnl || 0), 0) : paperDayPnl;
        }

        const startEquity = await p.getDailyBaseline(dayKey, live && Number(snapshot.dayStartEquity) > 0 ? snapshot.dayStartEquity : equity - pnl);
        const relevantReserved = reserved.filter((t) => (Boolean(t.isLive) === live || (!t.isLive && liveIntent(t, cfg) === live)) && String(t._id) !== key);
        const candidateRisk = sizedRisk || equity * cfg.riskPerTradePct / 100;

        let reservedRisk;
        let risk;
        if (cfg.partitionedCopierRisk !== false) {
          const groupRiskCalc = calculateEffectiveGroupRisk(relevantReserved, { ...trade, initialRiskUsd: candidateRisk });
          reservedRisk = groupRiskCalc.reservedRisk;
          risk = groupRiskCalc.incrementalRisk;
        } else {
          reservedRisk = relevantReserved.reduce((sum, t) => sum + Number(t.initialRiskUsd || t.riskUsd || 0), 0);
          risk = candidateRisk;
        }

        const governor = dailyRiskGovernor({ startEquity, equity, realizedPnl: pnl, maxDailyLossPct: cfg.maxDailyLossPct, reservedRisk, newRisk: risk, partitioned: cfg.partitionedCopierRisk !== false });
        capacityRiskLimit = Math.max(0, governor.limit - governor.drawdown);
        if (!governor.permitted) vetoes.push({ code: "DAILY_DRAWDOWN", reason: governor.reason });
      } else {
        // Pure R-measurement architecture: Dollar caps disabled for demo sender
        capacityRiskLimit = null;
        if (Number.isFinite(cfg.maxDailyLossR) && cfg.maxDailyLossR > 0) {
          const relevantTrades = live ? daily : [...paperClosed, ...all.filter((t) => !t.isLive)];
          const dailyR = calculatePartitionedDailyR(relevantTrades, start);
          if (dailyR <= -cfg.maxDailyLossR) {
            vetoes.push({ code: "DAILY_DRAWDOWN_R", reason: `Daily loss limit of -${cfg.maxDailyLossR}R reached (current: ${dailyR.toFixed(2)}R)` });
          }
        }
      }
    } else vetoes.push({ code: "EQUITY", reason: "Equity is unavailable" });
    return { permitted: vetoes.length === 0, vetoes, equity, brain: context.brain, capacityRiskLimit };
  }

  async function size(trade, cfg, equity) {
    const live = liveIntent(trade, cfg);
    let spec = cfg.paperSymbolSpecs?.[trade.symbol] || cfg.paperSymbolSpecs?.[trade.canonicalSymbol];
    let lossPerLot;
    if (live || !spec) {
      const result = await p.getMT5Symbol(trade.symbol);
      if (!result?.ok) return { lotSize: 0, reason: result?.error || "Broker specification unavailable" };
      spec = result.symbol;
      if (!(spec.trade_tick_value_loss > 0 && spec.trade_tick_size > 0)) {
        const calc = await p.getMT5LossPerLot({ symbol: trade.symbol, dir: trade.dir, entryPrice: trade.entryPrice, slPrice: trade.initialSlPrice ?? trade.slPrice });
        if (calc?.ok) lossPerLot = calc.lossPerLot;
      }
    }
    const allowMinLotFallback = cfg?.enforceDollarRiskCaps === false || cfg?.allowMinLotFallback === true;
    const result = calculateRiskSize({
      equity,
      riskPct: cfg.riskPerTradePct,
      entryPrice: trade.entryPrice,
      slPrice: trade.initialSlPrice ?? trade.slPrice,
      symInfo: spec,
      lossPerLot,
      requirePartials: trade.requirePartials === true,
      allowMinLotFallback,
    });
    return { ...result, spec };
  }

  async function arm(trade, cfg) {
    await refreshBrokerState();
    const check = await guard(trade, cfg);
    if (!check.permitted) { await update(trade, { vetoes: check.vetoes }); return { ok: false, error: check.vetoes.map((v) => v.reason).join(" · "), vetoes: check.vetoes }; }
    let frames = null;
    if (p.getFrames) {
      frames = await p.getFrames(trade.symbol).catch(() => null);
    }
    const preEntry = await p.validatePreEntrySetup({
      trade,
      frames: frames || {},
      currentPrice: trade.currentPrice,
      config: cfg,
      now: new Date(p.now()),
    });
    if (!preEntry.ok) {
      const err = preEntry.vetoes?.[0]?.reason || "Pre-entry thesis invalidated before arming";
      await update(trade, { vetoes: preEntry.vetoes });
      return { ok: false, error: err, vetoes: preEntry.vetoes, preEntry };
    }
    const sizing = await size(trade, cfg, check.equity);
    if (!(sizing.lotSize > 0)) { await update(trade, { sizingError: sizing.reason }); return { ok: false, error: sizing.reason }; }
    if (!await p.reserveTradeCapacity(trade, { ...cfg, capacityRiskLimit: check.capacityRiskLimit }, sizing.riskUsd)) return { ok: false, error: "Concurrent/symbol/daily-risk capacity already reserved" };
    const initialRiskDistance = trade.initialRiskDistance ?? Math.abs(Number(trade.entryPrice) - Number(trade.initialSlPrice ?? trade.slPrice));
    const ok = await update(trade, { status: "armed", isLive: liveIntent(trade, cfg), lotSize: sizing.lotSize, riskUsd: sizing.riskUsd, initialSlPrice: trade.initialSlPrice ?? trade.slPrice, initialRiskDistance, initialRiskUsd: sizing.riskUsd, initialVolume: sizing.lotSize, remainingVolume: sizing.lotSize, remainingFraction: 1, partialExits: [], partialVolumes: sizing.allocations, symbolSpec: sizing.spec, brokerAccountLogin: liveIntent(trade, cfg) ? snapshot?.account?.login : null, accountCurrency: liveIntent(trade, cfg) ? snapshot?.account?.currency : sizing.spec?.account_currency || "USD", vetoes: [], expiresAt: new Date(p.now() + getPendingExpiryMs(trade, cfg)) }, event("ARMED", "Entry thesis and risk revalidated; capacity reserved", p.now()));
    if (!ok) {
      const latest = await (await cols()).tradesCol.findOne({ _id: trade._id });
      if (latest && store.TERMINAL_STATES.includes(latest.status)) await p.releaseTradeCapacity(trade._id);
    }
    return { ok };
  }

  async function claim(trade, kind, payload, status = trade.status, explicit = false) {
    const { tradesCol } = await cols();
    const requestId = p.id();
    const operation = { kind, requestId, state: "submitted", payload, baselineVolume: trade.remainingVolume ?? trade.brokerVolume ?? trade.lotSize, createdAt: new Date(p.now()) };
    const filter = { _id: trade._id, status: trade.status, $or: [{ operation: { $exists: false } }, { operation: null }, ...(explicit ? [{ "operation.state": "failed" }, { "operation.state": "unknown" }] : [])] };
    const result = await tradesCol.updateOne(filter, { $set: { status, operation, brokerStatus: `${kind}_requested`, updatedAt: new Date(p.now()) } });
    if (!result.modifiedCount) return null;
    Object.assign(trade, { status, operation });
    changed();
    return operation;
  }
  async function resultOf(trade, res) {
    const { tradesCol } = await cols();
    const state = res?.ok ? "acknowledged" : res?.ambiguous ? "unknown" : "failed";
    const operation = { ...trade.operation, state, response: res };
    // Clear in-flight operation on failure so trade management and retries are never deadlocked
    const nextOp = state === "failed" ? null : operation;
    await tradesCol.updateOne(
      { _id: trade._id, "operation.requestId": operation.requestId },
      {
        $set: {
          operation: nextOp,
          ...(state === "failed" ? { lastFailedOperation: operation } : {}),
          brokerStatus: state === "unknown" ? "reconciliation_required" : state === "failed" ? "rejected" : `${operation.kind}_acknowledged`,
          updatedAt: new Date(p.now()),
        },
      }
    );
    trade.operation = nextOp;
    if (state === "failed") trade.lastFailedOperation = operation;
    changed();
  }

  async function place(trade, cfg, tick) {
    if (trade.operation) return;
    const price = entryQuote(trade.dir, tick);
    if (!price) return;
    const orderType = trade.orderType || trade.levelDetails?.entryOrderType || "limit";
    const isResting = orderType === "market" ? false : (trade.dir === 1 ? trade.entryPrice < price : trade.entryPrice > price);
    if (liveIntent(trade, cfg)) await refreshBrokerState();
    const check = await guard(trade, cfg, { cached: true });
    if (!check.permitted) {
      const isTransientVeto = check.vetoes.every((v) =>
        ["SESSION", "TIMING", "DEAD_ZONE", "MASTER_PAUSED", "LIVE_PAUSED", "ACCOUNT_STALE", "ACCOUNT_CHANGED", "CAPACITY", "ZERO_RISK", "TARGET_RUNWAY_EXHAUSTED", "ENTRY_TOO_DISTANT"].includes(v.code)
      );
      if (!isTransientVeto) {
        await terminal(trade, "invalidated", check.vetoes.map((v) => v.reason).join(" · "), { vetoes: check.vetoes });
      }
      return;
    }
    let frames = null;
    if (p.getFrames) {
      frames = await p.getFrames(trade.symbol).catch(() => null);
    }
    const preEntry = await p.validatePreEntrySetup({
      trade,
      frames: frames || {},
      currentPrice: price,
      config: cfg,
      now: new Date(p.now()),
    });
    if (!preEntry.ok) {
      if (cfg.isReplay) {
        console.log(`[place preEntry blocked] ${trade.symbol} ${trade.dir === 1 ? 'BUY' : 'SELL'}:`, preEntry.vetoes?.map(v => `${v.code}: ${v.reason}`));
      }
      const isTransientPreEntry = preEntry.vetoes?.every((v) =>
        ["DEAD_ZONE_RESTRICTION", "TIME_SLOT_UNAVAILABLE", "ADVERSE_FREIGHT_TRAIN", "TARGET_RUNWAY_EXHAUSTED", "ENTRY_TOO_DISTANT"].includes(v.code)
      );
      if (isTransientPreEntry) {
        return;
      }
      const err = preEntry.vetoes?.[0]?.reason || "Pre-entry thesis invalidated before order placement";
      await terminal(trade, "invalidated", err, { vetoes: preEntry.vetoes, preEntry });
      return;
    }
    if (cfg.isReplay && !isResting) {
      console.log(`[place !isResting] ${trade.symbol} entry=${trade.entryPrice} price=${price} dir=${trade.dir}`);
    }
    const effectiveExpiresAt = trade.expiresAt && new Date(trade.expiresAt).getTime() > p.now()
      ? trade.expiresAt
      : new Date(p.now() + getPendingExpiryMs(trade, cfg));
    if (liveIntent(trade, cfg)) {
      const sizing = await size(trade, cfg, check.equity);
      if (!(sizing.lotSize > 0)) { await terminal(trade, "invalidated", sizing.reason); return; }
      if (!await p.reserveTradeCapacity(trade, { ...cfg, capacityRiskLimit: check.capacityRiskLimit }, sizing.riskUsd)) return;
      const routing = resolveCopierRouting(trade, cfg.copierProfiles);
      const computedMagic = trade.magicNumber || routing.magicNumber;
      const computedComment = (trade.brokerComment || routing.comment || `TS:${String(trade._id)}`).slice(0, 31);
      if (!await update(trade, { isLive: true, lotSize: sizing.lotSize, initialVolume: sizing.lotSize, remainingVolume: sizing.lotSize, initialRiskUsd: sizing.riskUsd, riskUsd: sizing.riskUsd, partialVolumes: sizing.allocations, symbolSpec: sizing.spec, brokerComment: computedComment, magicNumber: computedMagic, eligibleAccounts: routing.eligibleAccounts, copierRouting: routing, expiresAt: effectiveExpiresAt })) return;
      const orderType = isResting ? "limit" : "market";
      const brokerSl = trade.brokerLevels?.sl || trade.initialSlPrice || trade.slPrice;
      const brokerTp = trade.brokerLevels?.tp || trade.targets?.at(-1)?.price || trade.tpPrice;
      const brokerEntry = isResting ? (trade.brokerLevels?.entry || trade.entryPrice) : price;
      const payload = { symbol: trade.symbol, action: trade.dir === 1 ? "buy" : "sell", volume: trade.lotSize, sl: brokerSl, tp: brokerTp, entryPrice: brokerEntry, orderType, expiresAt: effectiveExpiresAt, comment: computedComment, magic: computedMagic, accountLogin: trade.brokerAccountLogin };
      const op = await claim(trade, "place", payload, "placing");
      if (!op) return;
      let res = await p.executeMT5Order({ ...payload, requestId: op.requestId });
      if (!res.ok && String(res.error || res.message || "").toLowerCase().includes("invalid expiration")) {
        res = await p.executeMT5Order({ ...payload, expiresAt: undefined, requestId: p.id() });
      }
      if (!res.ok && (res.status === "bad-limit" || String(res.error || res.message || "").toLowerCase().includes("bad-limit") || String(res.error || res.message || "").toLowerCase().includes("limit must rest"))) {
        // Price crossed resting limit during transit; verify that remaining risk to SL is safe before market conversion
        const currentMktPrice = Number(price);
        const slVal = Number(brokerSl);
        const remainingRiskDist = Number.isFinite(currentMktPrice) && Number.isFinite(slVal) ? Math.abs(currentMktPrice - slVal) : 0;
        const horizon = resolveHorizonProfile(trade.scenario, cfg);
        const noiseFloor = calculateAssetNoiseFloor(trade.symbol, trade.units?.category || "index", horizon, trade.units || {});
        const initRiskDist = Number(trade.initialRiskDistance || 0);
        const minAllowedRisk = initRiskDist > 0
          ? Math.min(Math.max(noiseFloor * 0.5, initRiskDist * 0.5), initRiskDist * 0.85)
          : noiseFloor * 0.8;

        if (remainingRiskDist < minAllowedRisk) {
          await terminal(trade, "invalidated", `Market crossed limit toward SL during transit (remaining risk: ${remainingRiskDist.toFixed(2)} < min required: ${minAllowedRisk.toFixed(2)}); aborted market conversion to prevent suicidal fill`);
          return;
        }
        res = await p.executeMT5Order({ ...payload, orderType: "market", requestId: p.id() });
      }
      await resultOf(trade, res);
      if (res.ok && res.status === "order-filled") {
        await confirmFill(trade, res.price || price, res.volume || sizing.lotSize, { ticket: res.dealTicket || res.ticket, positionId: res.positionId });
        p.fanOutExecution("PLACE_MARKET", trade, { entryPrice: res.price || price, slPrice: brokerSl, tpPrice: brokerTp }, cfg).catch(() => {});
      } else if (res.ok) {
        await update(trade, { status: "pending", orderTicket: res.orderTicket || res.ticket, brokerStatus: "pending_limit", expiresAt: effectiveExpiresAt });
        p.fanOutExecution(orderType === "market" ? "PLACE_MARKET" : "PLACE_LIMIT", trade, { entryPrice: brokerEntry, slPrice: brokerSl, tpPrice: brokerTp }, cfg).catch(() => {});
        const dirText = trade.dir === 1 ? "BUY LIMIT" : "SELL LIMIT";
        const targetRR = trade.targetRR ? `${Number(trade.targetRR).toFixed(2)}R` : "";
        const tpText = brokerTp ? `TP ${brokerTp}` : "";
        const slText = brokerSl ? `SL ${brokerSl}` : "";
        const ticketText = res.orderTicket || res.ticket ? `#${res.orderTicket || res.ticket}` : "";
        const placeMsg = [`⏳ <b>${trade.symbol}</b>`, `${dirText} @ ${brokerEntry}`, slText, tpText, targetRR, ticketText].filter(Boolean).join(" | ");
        notify(cfg, placeMsg, `${trade._id}:LIMIT_PLACED`);
      } else if (!res.ambiguous) {
        await terminal(trade, "invalidated", res.error || res.message || "Broker rejected order", { brokerStatus: "rejected" });
      }
    } else {
      const sizing = await size(trade, cfg, check.equity);
      const lotSize = sizing?.lotSize > 0 ? sizing.lotSize : 1.0;
      const riskUsd = sizing?.riskUsd || check.equity * (cfg.riskPerTradePct || 1) / 100;
      await update(trade, {
        lotSize,
        initialVolume: lotSize,
        remainingVolume: lotSize,
        initialRiskUsd: riskUsd,
        riskUsd,
        symbolSpec: sizing?.spec || trade.symbolSpec,
      });
      if (!isResting) {
        const fillPx = (orderType === "market" && !cfg.exactRestingFills && !p.isReplay) ? price : trade.entryPrice;
        await confirmFill(trade, fillPx, lotSize);
        p.fanOutExecution("PLACE_MARKET", trade, { entryPrice: fillPx, slPrice: trade.initialSlPrice ?? trade.slPrice, tpPrice: trade.tpPrice }, cfg).catch(() => {});
        return;
      }
      await update(trade, { status: "pending", brokerStatus: "paper_limit", expiresAt: effectiveExpiresAt }, event("PAPER_LIMIT", "Simulated resting limit placed", p.now()));
      p.fanOutExecution("PLACE_LIMIT", trade, { entryPrice: trade.entryPrice, slPrice: trade.initialSlPrice ?? trade.slPrice, tpPrice: trade.tpPrice }, cfg).catch(() => {});
      const dirText = trade.dir === 1 ? "BUY LIMIT (Paper)" : "SELL LIMIT (Paper)";
      const targetRR = trade.targetRR ? `${Number(trade.targetRR).toFixed(2)}R` : "";
      const tpText = trade.tpPrice ? `TP ${trade.tpPrice}` : "";
      const slText = trade.initialSlPrice ? `SL ${trade.initialSlPrice}` : "";
      const placeMsg = [`⏳ <b>${trade.symbol}</b>`, `${dirText} @ ${trade.entryPrice}`, slText, tpText, targetRR].filter(Boolean).join(" | ");
      notify(cfg, placeMsg, `${trade._id}:PAPER_LIMIT_PLACED`);
    }
  }

  async function cancel(trade, reason, explicit = false, cancelSiblings = true) {
    if (trade.status === "cancelling") explicit = true;
    if (cancelSiblings && trade.groupId) {
      try {
        const { tradesCol } = await cols();
        const siblings = await tradesCol.find({
          groupId: trade.groupId,
          _id: { $ne: trade._id },
          status: { $in: ["pending", "staged", "armed", "placing"] }
        }).toArray();
        for (const sib of siblings) {
          await cancel(sib, reason, explicit, false);
        }
      } catch (_) {}
    }
    if (!trade.isLive) {
      await terminal(trade, "cancelled", reason);
      p.fanOutExecution("CANCEL_ORDER", trade, {}, {}).catch(() => {});
      return { ok: true };
    }
    const ticketToCancel = trade.orderTicket || trade.ticket;
    if (!ticketToCancel) {
      await terminal(trade, "cancelled", reason, { brokerStatus: "cancelled" });
      p.fanOutExecution("CANCEL_ORDER", trade, {}, {}).catch(() => {});
      return { ok: true };
    }
    // An acknowledged placement is a settled lease for order management.
    if (trade.operation?.kind === "place" && trade.operation.state === "acknowledged") await update(trade, { operation: null });
    const op = await claim(trade, "cancel", { orderTicket: ticketToCancel, reason }, "cancelling", explicit);
    if (!op && !explicit) return { ok: false, pending: true, error: "Broker operation awaiting reconciliation" };
    const res = await p.cancelMT5Order({ orderTicket: ticketToCancel, requestId: op?.requestId || p.id(), accountLogin: trade.brokerAccountLogin });
    if (op) await resultOf(trade, res);
    const errMsg = String(res?.error || res?.message || "").toLowerCase();
    const isOrderNotFound = errMsg.includes("order not found") || errMsg.includes("not found") || errMsg.includes("invalid ticket") || errMsg.includes("unknown order") || errMsg.includes("order absent") || errMsg.includes("absent") || errMsg.includes("10013") || errMsg.includes("404");
    // /cancel success proves removal, and order not found on broker confirms order is already dead.
    if ((res.ok && (res.status === "cancelled" || res.status === "order-cancelled")) || isOrderNotFound) {
      await terminal(trade, "cancelled", isOrderNotFound ? "Order confirmed removed from broker" : reason, { brokerStatus: "cancelled" });
      p.fanOutExecution("CANCEL_ORDER", trade, {}, {}).catch(() => {});
      const cfg = await p.getConfig().catch(() => null);
      if (cfg?.telegram) {
        notify(cfg, `🚫 <b>${trade.symbol}</b> | LIMIT CANCELLED | ${reason}`, `${trade.groupId || trade._id}:LIMIT_CANCELLED`);
      }
      return { ok: true };
    }
    return { ...res, pending: !res.ok };
  }

  async function confirmFill(trade, filledPrice, volume, extra = {}) {
    if (!(filledPrice > 0 && volume > 0)) return false;
    const initialSlPrice = trade.initialSlPrice ?? trade.slPrice;
    const fillSlDist = Math.abs(filledPrice - initialSlPrice);
    const plannedDist = Number(trade.initialRiskDistance || fillSlDist);
    // Preserve planned unit risk when a passive limit fills favorably closer to SL so SL slippage never distorts R-multiples.
    const distance = Math.max(fillSlDist, plannedDist);
    const volScale = trade.initialVolume > 0 ? volume / trade.initialVolume : 1;
    const monetaryRisk = plannedDist > 0 ? (trade.initialRiskUsd * (distance / plannedDist) * volScale) : trade.initialRiskUsd;
    const partialVolumes = trade.targets?.length >= 2 ? planPartialVolumes(volume, trade.symbolSpec, trade.targets) : null;
    const fractionalVolumes = planFractionalVolumes(volume, trade.symbolSpec);
    const ok = await update(trade, { ...extra, status: "active", filledAt: new Date(p.now()), filledPrice, initialSlPrice, initialRiskDistance: distance, initialRiskUsd: monetaryRisk, initialVolume: volume, remainingVolume: volume, remainingFraction: 1, brokerVolume: volume, lotSize: volume, partialVolumes, fractionalVolumes, entryVetoPending: false, vetoes: [], fillAllocationInvalid: trade.targets?.length === 3 && !trade.usePartialExits && !partialVolumes, fillRiskInvalid: !(trade.dir * (filledPrice - initialSlPrice) > 0), operation: null, brokerStatus: trade.isLive ? "position_confirmed" : "paper_filled" }, event("FILLED", `Confirmed fill @ ${filledPrice} · ${volume} volume`, p.now()));
    if (ok) {
      const cfg = await p.getConfig();
      const dir = trade.dir === 1 ? "BUY" : "SELL";
      const targetRR = trade.targetRR ? `${Number(trade.targetRR).toFixed(2)}R` : "";
      const tpText = trade.tpPrice ? `TP ${trade.tpPrice}` : "";
      const slText = initialSlPrice ? `SL ${initialSlPrice}` : "";
      const msg = [`⚡ <b>${trade.symbol}</b>`, `${dir} @ ${filledPrice}`, slText, tpText, targetRR].filter(Boolean).join(" | ");
      notify(cfg, msg, `${trade.ticket || trade.orderTicket || trade._id}:FILL`);
    }
    return ok;
  }

  async function exit(trade, cfg, id, price, volume, reason, explicit = false) {
    const exitFraction = trade.remainingVolume > 0 ? Math.min(1, volume / trade.remainingVolume) : 1;
    const fanOutAction = exitFraction >= 0.99 ? "CLOSE_POSITION" : "PARTIAL_CLOSE";
    if (!trade.isLive) {
      const ledger = partialExitLedger(trade, { id, price, volume, time: new Date(p.now()) });
      if (!ledger) return { ok: false, error: "Invalid partial quantity" };
      await update(trade, { ...ledger, status: ledger.remainingVolume > 0 ? "managing" : trade.status, ...(id === "tp1" || id === "tp1_fraction" ? { tp1Done: true } : id === "tp2" ? { tp2Done: true } : {}) }, event("PARTIAL_EXIT", `${id}: ${volume} @ ${price}`, p.now()));
      p.fanOutExecution(fanOutAction, trade, { closeFraction: exitFraction, stepKey: id }, cfg).catch(() => {});
      if (!ledger.remainingVolume) {
        const termStatus = determineTerminalStatus(trade, ledger.realizedR, reason);
        await terminal(trade, termStatus, reason, { ...ledger, exitPrice: price });
      }
      return { ok: true };
    }
    const op = await claim(trade, "close", { id, volume, reason }, volume >= trade.remainingVolume ? "closing" : trade.status, explicit);
    if (!op) return { ok: false, pending: true, error: "Position operation awaiting reconciliation" };
    const res = await p.closeMT5Position({ ticket: trade.ticket, volume, requestId: op.requestId, accountLogin: trade.brokerAccountLogin });
    await resultOf(trade, res);
    if (res?.ok) {
      p.fanOutExecution(fanOutAction, trade, { closeFraction: exitFraction, stepKey: id }, cfg).catch(() => {});
    }
    if (res?.ok && volume < trade.remainingVolume) {
      const dealTicket = res.dealTicket || res.ticket || res.order;
      const ledger = partialExitLedger(trade, { id, price, volume, dealTicket, time: new Date(p.now()) });
      const remVol = Math.max(0, Number((trade.remainingVolume - volume).toFixed(8)));
      const baseFields = {
        remainingVolume: remVol,
        remainingFraction: trade.initialVolume > 0 ? remVol / trade.initialVolume : (remVol > 0 ? 0.6 : 0),
        status: "managing",
        operation: null,
        brokerStatus: "partial_confirmed",
        ...(id === "tp1" || id === "tp1_fraction" ? { tp1Done: true } : id === "tp2" ? { tp2Done: true } : {}),
      };
      await update(trade, { ...(ledger || {}), ...baseFields }, event("PARTIAL_EXIT", `${id}: ${volume} @ ${price} confirmed by MT5`, p.now()));
    }
    return { ...res, pending: true };
  }

  async function modify(trade, sl, kind) {
    if (!(sl > 0)) return;
    const nowTime = new Date(p.now());
    const targetTp = trade.targets?.at(-1)?.price || trade.tpPrice;
    if (!trade.isLive) {
      await update(trade, { slPrice: sl, slUpdatedAt: nowTime, status: "managing", ...(kind === "breakeven" ? { isBreakeven: true } : kind === "reduced_risk_half" ? { isHalfRisk: true, slHalfMoved: true } : { isTrailing: true }) }, event(kind.toUpperCase(), `Confirmed SL @ ${sl}`, p.now()));
      p.fanOutExecution("MODIFY_POSITION", trade, { slPrice: sl, tpPrice: targetTp, stepKey: `${kind}_${sl}` }, {}).catch(() => {});
    } else {
      const op = await claim(trade, "modify", { sl, kind });
      if (!op) return;
      const res = await p.modifyMT5Order({ ticket: trade.ticket, sl, tp: targetTp, requestId: op.requestId, accountLogin: trade.brokerAccountLogin });
      await resultOf(trade, res);
      if (res?.ok) {
        await update(trade, {
          slPrice: sl,
          slUpdatedAt: nowTime,
          status: "managing",
          operation: null,
          brokerStatus: "sl_modified",
          ...(kind === "breakeven" ? { isBreakeven: true } : kind === "reduced_risk_half" ? { isHalfRisk: true, slHalfMoved: true } : { isTrailing: true }),
        }, event(kind.toUpperCase(), `Confirmed MT5 SL @ ${sl}`, p.now()));
        p.fanOutExecution("MODIFY_POSITION", trade, { slPrice: sl, tpPrice: targetTp, stepKey: `${kind}_${sl}` }, {}).catch(() => {});
      } else {
        return;
      }
    }
    const cfg = await p.getConfig();
    if (kind === "breakeven") {
      notify(cfg, `🛡 <b>${trade.symbol}</b> | BREAKEVEN @ ${sl} | Risk-Free`, `${trade.groupId || trade.symbol}:BE`);
    } else if (kind === "reduced_risk_half") {
      notify(cfg, `🛡 <b>${trade.symbol}</b> | RISK REDUCED 50% @ ${sl} (-0.5R remaining)`, `${trade.groupId || trade.symbol}:HALF_RISK_${sl}`);
    } else if (kind === "trailing") {
      notify(cfg, `🎯 <b>${trade.symbol}</b> | TRAIL SL @ ${sl}`, `${trade.groupId || trade.symbol}:TRAIL_${sl}`);
    }
  }

  async function reconcile(trade, cfg, state) {
    if (trade.brokerAccountLogin && String(trade.brokerAccountLogin) !== String(state.account?.login)) {
      await update(trade, { brokerStatus: "account_mismatch" });
      return;
    }
    const rec = p.reconcileBrokerSnapshot(trade, state);
    if (!rec.known) return;

    // Safety audit: Check if an active trade has an assigned ticket that belongs to a DIFFERENT symbol on the broker
    if (trade.ticket && Array.isArray(state.positions)) {
      const foreignPos = state.positions.find((p) => String(p.ticket) === String(trade.ticket) && canonOf(p.symbol) !== canonOf(trade.symbol));
      if (foreignPos) {
        await p.logEvent("CROSS_SYMBOL_CORRUPTION_DETECTED", `Position ticket ${trade.ticket} belongs to ${foreignPos.symbol}, not ${trade.symbol}`, { tradeId: String(trade._id), ticket: trade.ticket });
        await terminal(trade, "cancelled", `Position ticket ${trade.ticket} belongs to ${foreignPos.symbol}, not ${trade.symbol}`, { brokerStatus: "cross_symbol_corrupted" });
        return;
      }
    }

    if (rec.orderTicket && !trade.orderTicket) await update(trade, { orderTicket: rec.orderTicket });
    if (!trade.filledAt && rec.pending && (rec.position || rec.entries?.length)) {
      // Finalize initial risk only once all entry deals are known. A partially
      // filled limit's remainder is cancelled, never allowed to enlarge a
      // position whose original-volume ledger has already been frozen.
      await update(trade, { status: "confirming", ticket: rec.position?.ticket || trade.ticket, positionId: rec.positionId, entryVetoPending: false, vetoes: [] });
      if (trade.operation?.kind === "place") await update(trade, { operation: null });
      if (!trade.operation) {
        const op = await claim(trade, "cancel_remainder", { orderTicket: rec.pending.ticket });
        if (op) await resultOf(trade, await p.cancelMT5Order({ orderTicket: rec.pending.ticket, requestId: op.requestId, accountLogin: trade.brokerAccountLogin }));
      }
      return;
    }
    if (rec.position && !trade.filledAt) {
      // Extra safety check: position symbol must match trade symbol
      if (rec.position.symbol && canonOf(rec.position.symbol) !== canonOf(trade.symbol)) {
        await p.logEvent("RECONCILE_SYMBOL_MISMATCH", `Blocked cross-symbol fill: broker pos ${rec.position.symbol} (${rec.position.ticket}) != trade ${trade.symbol}`, { tradeId: String(trade._id), posTicket: rec.position.ticket });
        return;
      }
      const volume = rec.entries?.reduce((sum, d) => sum + Number(d.volume), 0) || Number(rec.position.volume);
      const price = rec.entries?.length ? rec.entries.reduce((sum, d) => sum + Number(d.volume) * Number(d.price), 0) / volume : Number(rec.position.price_open);
      const openingCosts = rec.entries.reduce((sum, d) => sum + Number(d.commission || 0) + Number(d.swap || 0) + Number(d.fee || 0), 0);
      if (await confirmFill(trade, price, volume, { ticket: rec.position.ticket, positionId: rec.positionId, openingCosts })) {
        if (trade.fillRiskInvalid) await exit(trade, cfg, "risk_invalidation", 0, trade.remainingVolume, "Fill price breached initial stop loss geometry");
      }
    } else if (!trade.filledAt && rec.entries?.length) {
      const volume = rec.entries.reduce((sum, d) => sum + Number(d.volume), 0);
      const price = rec.entries.reduce((sum, d) => sum + Number(d.volume) * Number(d.price), 0) / volume;
      const openingCosts = rec.entries.reduce((sum, d) => sum + Number(d.commission || 0) + Number(d.swap || 0) + Number(d.fee || 0), 0);
      await confirmFill(trade, price, volume, { positionId: rec.positionId, ticket: rec.position?.ticket || trade.ticket, openingCosts });
    }
    if (trade.filledAt) {
      await legacySpec(trade, cfg);
      // Bootstrap legacy positions' original risk once; preserve their single target.
      const risk = initialTradeRisk(trade);
      if (!trade.initialRiskDistance) await update(trade, { initialSlPrice: risk.sl, initialRiskDistance: risk.distance, initialRiskUsd: risk.riskUsd, initialVolume: risk.volume, remainingVolume: trade.remainingVolume ?? risk.volume, remainingFraction: trade.remainingFraction ?? 1 });
      for (const deal of rec.exits || []) {
        const op = trade.operation;
        const operationResponse = op?.response || rec.request?.response;
        const requestedId = op?.kind === "close" && (!operationResponse?.dealTicket || String(operationResponse.dealTicket) === String(deal.ticket)) ? op.payload.id : null;
        const ledger = partialExitLedger(trade, { id: requestedId || "broker_exit", dealTicket: deal.ticket, price: Number(deal.price), volume: Number(deal.volume), pnl: Number(deal.profit || 0) + Number(deal.swap || 0) + Number(deal.commission || 0) + Number(deal.fee || 0), time: new Date(Number(deal.time) * 1000) });
        if (ledger) await update(trade, ledger, event("BROKER_EXIT", `${deal.volume} @ ${deal.price} confirmed by deal ${deal.ticket}`, p.now()));
      }
      if (rec.closed && trade.remainingVolume <= 1e-8) {
        const termStatus = determineTerminalStatus(trade, trade.realizedR, trade.operation?.payload?.reason || "Broker close confirmed by exit deals");
        await terminal(trade, termStatus, trade.operation?.payload?.reason || "Broker close confirmed by exit deals", { exitPrice: rec.exits.at(-1)?.price, brokerStatus: "closed_confirmed", realizedR: trade.realizedR });
        return;
      }
      const op = trade.operation;
      if (op?.kind === "close") {
        const closedVolume = (op.baselineVolume || 0) - trade.remainingVolume;
        if (closedVolume >= op.payload.volume - 1e-8 && closedVolume > 0 && rec.position && Math.abs(Number(rec.position.volume) - trade.remainingVolume) < 1e-8) {
          await update(trade, { status: "managing", operation: null, brokerStatus: "partial_confirmed", ...(op.payload.id === "tp1" || op.payload.id === "tp1_fraction" ? { tp1Done: true } : op.payload.id === "tp2" ? { tp2Done: true } : {}) });
        }
      } else if (op?.kind === "cancel_remainder" && !rec.pending && op.state !== "failed") {
        await update(trade, { operation: null, brokerStatus: "remainder_cancelled" });
      } else if (op?.kind === "modify" && op.state !== "failed" && rec.position) {
        const point = Number(trade.symbolSpec?.point) || Math.pow(10, -(Number(trade.symbolSpec?.digits) || 5));
        if (Math.abs(Number(rec.position.sl) - op.payload.sl) <= point * 1.5) {
          await update(trade, { slPrice: Number(rec.position.sl), status: "managing", operation: null, brokerStatus: "sl_confirmed", ...(op.payload.kind === "breakeven" ? { isBreakeven: true } : op.payload.kind === "reduced_risk_half" ? { isHalfRisk: true, slHalfMoved: true } : op.payload.kind === "risk_free" ? { isRiskFree: true } : { isTrailing: true }) });
        }
      }
      if (rec.position) {
        trade.absentPositionPollCount = 0;
        await update(trade, { ticket: rec.position.ticket, brokerVolume: Number(rec.position.volume) });
      } else if (trade.isLive && !rec.position && !rec.exits?.length && Array.isArray(state.positions)) {
        // Live position is missing from broker positions and has zero exits in history
        const absentCount = (trade.absentPositionPollCount || 0) + 1;
        trade.absentPositionPollCount = absentCount;
        if (absentCount >= 10) {
          await terminal(trade, "cancelled", "Live position no longer found on broker across 10 consecutive poll cycles (50s) and has no recorded exit deals", { brokerStatus: "position_absent" });
          return;
        }
      } else {
        trade.absentPositionPollCount = 0;
      }
    } else if (!trade.filledAt) {
      if (!rec.pending && rec.orderHistory && [2, 5, 6].includes(Number(rec.orderHistory.state))) {
        await terminal(trade, Number(rec.orderHistory.state) === 6 ? "expired" : "cancelled", "Broker pending order terminal state confirmed", { brokerStatus: "order_terminal_confirmed" });
      } else if (["cancelling", "reconciling"].includes(trade.status) && !rec.pending && !rec.position && !rec.entries?.length) {
        // Pending order was requested to cancel and broker state confirms order is absent from open orders and no position was opened
        await terminal(trade, "cancelled", trade.operation?.payload?.reason || trade.closeReason || "Broker confirmed pending order removal during reconciliation", { brokerStatus: "cancelled" });
      } else if (["cancelling", "reconciling"].includes(trade.status) && rec.pending) {
        // Pending order cancel was requested, but MT5 snapshot confirms the limit order is still resting on broker.
        // Retry cancellation immediately to prevent orphaned risk.
        const ticketToCancel = rec.pending.ticket || trade.orderTicket || trade.ticket;
        const op = trade.operation?.kind === "cancel" ? trade.operation : await claim(trade, "cancel", { orderTicket: ticketToCancel, reason: trade.closeReason || "Reconciliation pending cancel retry" }, "cancelling");
        const res = await p.cancelMT5Order({ orderTicket: ticketToCancel, requestId: op?.requestId || p.id(), accountLogin: trade.brokerAccountLogin });
        if (op) await resultOf(trade, res);
        const errMsg = String(res?.error || res?.message || "").toLowerCase();
        const isOrderNotFound = errMsg.includes("order not found") || errMsg.includes("not found") || errMsg.includes("invalid ticket") || errMsg.includes("unknown order") || errMsg.includes("10013") || errMsg.includes("404");
        if ((res?.ok && res?.status === "cancelled") || isOrderNotFound) {
          await terminal(trade, "cancelled", isOrderNotFound ? "Order confirmed removed from broker" : (trade.closeReason || "Broker confirmed pending order removal on retry"), { brokerStatus: "cancelled" });
        }
      } else if (trade.status === "pending" && (trade.orderTicket || trade.ticket) && !rec.pending && !rec.position && !rec.entries?.length && Array.isArray(state.orders)) {
        // Pending limit was absent from broker orders: confirm across multiple poll cycles (30s) or via explicit terminal order history
        const absentCount = (trade.absentPollCount || 0) + 1;
        trade.absentPollCount = absentCount;
        const isHistoryTerminal = rec.orderHistory && [2, 5, 6].includes(Number(rec.orderHistory.state));
        if (absentCount >= 6 || isHistoryTerminal) {
          const termStatus = (rec.orderHistory && Number(rec.orderHistory.state) === 6) ? "expired" : "cancelled";
          const termReason = isHistoryTerminal ? `Broker history confirmed order state ${rec.orderHistory.state}` : "Pending order confirmed absent from broker across consecutive polls";
          await terminal(trade, termStatus, termReason, { brokerStatus: "order_absent" });
        }
      } else if (rec.pending) {
        trade.absentPollCount = 0;
        if (["placing", "reconciling"].includes(trade.status)) {
          await update(trade, { status: "pending", orderTicket: rec.pending.ticket, operation: null, brokerStatus: "pending_limit" });
        }
      }
    }
    // Durable remote journal can conclusively report a rejected operation after timeout.
    if (trade.operation && rec.request?.state === "finished" && rec.request.response?.ok === false && !rec.request.response.ambiguous) {
      await resultOf(trade, rec.request.response);
      if (trade.operation.kind === "place") await terminal(trade, "invalidated", rec.request.response.message || "Order rejected", { brokerStatus: "rejected" });
    }
  }

  async function executeMilestoneRedecision(trade, price, beSl, cfg, tick) {
    if (trade.redecisionDone) return;
    try {
      let frames = null;
      if (p.getFrames) {
        frames = await p.getFrames(trade.symbol).catch(() => null);
      }
      const redecision = await evaluateMilestoneRedecision({
        trade,
        currentPrice: price,
        frames: frames || {},
        ticks: tick ? { [trade.symbol]: tick } : {},
      });

      if (!redecision?.ok) return;

      const patch = {
        redecisionDone: true,
        redecisionAction: redecision.action,
        redecisionScore: redecision.score,
        redecisionConfidence: redecision.confidence,
        redecisionReason: redecision.reason,
        redecisionPillars: redecision.pillars,
        redecisionHorizon: redecision.horizon,
        redecisionHorizonTag: redecision.horizonTag,
        redecisionOldTp: trade.tpPrice,
        redecisionNewTp: redecision.newTpPrice,
        redecisionOldRR: trade.targetRR,
        redecisionNewRR: redecision.newTargetRR,
        redecisionAt: new Date(p.now()),
      };

      // 1. Action: CLOSE_FULL_NOW (Emergency or structural shift exit)
      if (redecision.action === "CLOSE_FULL_NOW") {
        await update(trade, patch, event("REDECISION_CLOSE", redecision.reason, p.now()));
        notify(cfg, `🚨 <b>${trade.symbol}</b> | REDECISION [${redecision.horizonTag || "DAY"}]: CLOSE FULL @ 50% | ${redecision.reason}`, `${trade.groupId || trade.symbol}:REDECISION_CLOSE`);
        await exit(trade, cfg, "redecision_close", price, trade.remainingVolume, redecision.reason);
        return redecision;
      }

      // 2. Action: REDUCE_TP or EXPAND_TP (Target recalibration)
      if (redecision.action === "REDUCE_TP" || redecision.action === "EXPAND_TP") {
        const newTp = redecision.newTpPrice;
        const newRR = redecision.newTargetRR;
        patch.tpPrice = newTp;
        patch.targetRR = newRR;

        if (Array.isArray(trade.targets) && trade.targets.length > 0) {
          const updatedTargets = [...trade.targets];
          const lastIdx = updatedTargets.length - 1;
          updatedTargets[lastIdx] = { ...updatedTargets[lastIdx], price: newTp };
          patch.targets = updatedTargets;
        }

        if (beSl) {
          patch.slPrice = beSl;
          patch.isBreakeven = true;
        }

        await update(trade, patch, event("REDECISION_TARGET", `${redecision.action} [${redecision.horizonTag || "DAY"}]: ${newRR}R @ ${newTp} (${redecision.reason})`, p.now()));
        notify(cfg, `🎯 <b>${trade.symbol}</b> | REDECISION [${redecision.horizonTag || "DAY"}]: ${redecision.action} -> ${newRR}R @ ${newTp} | ${redecision.reason}`, `${trade.groupId || trade.symbol}:REDECISION_TARGET`);

        // Synchronize target modification AND Breakeven to MT5 broker
        if (trade.isLive && trade.ticket && store.ACTIVE_STATES.includes(trade.status)) {
          try {
            await p.modifyMT5Order({
              ticket: trade.ticket,
              sl: beSl || trade.slPrice,
              tp: newTp,
              requestId: p.id(),
              accountLogin: trade.brokerAccountLogin,
            });
          } catch (err) {
            console.error(`Failed to update MT5 TP on redecision for ${trade.symbol}:`, err.message);
          }
        }
        return redecision;
      }

      // 3. Action: HOLD_FULL_TP (Conviction hold)
      if (beSl) {
        patch.slPrice = beSl;
        patch.isBreakeven = true;
      }
      await update(trade, patch, event("REDECISION_HOLD", redecision.reason, p.now()));
      notify(cfg, `💎 <b>${trade.symbol}</b> | REDECISION [${redecision.horizonTag || "DAY"}]: HOLD FULL TP | ${redecision.reason}`, `${trade.groupId || trade.symbol}:REDECISION_HOLD`);

      // Synchronize Breakeven SL to MT5 broker on HOLD_FULL_TP
      if (trade.isLive && trade.ticket && store.ACTIVE_STATES.includes(trade.status)) {
        try {
          await p.modifyMT5Order({
            ticket: trade.ticket,
            sl: beSl || trade.slPrice,
            tp: trade.tpPrice,
            requestId: p.id(),
            accountLogin: trade.brokerAccountLogin,
          });
        } catch (err) {
          console.error(`Failed to update MT5 SL to Breakeven on HOLD_FULL_TP for ${trade.symbol}:`, err.message);
        }
      }
      return redecision;
    } catch (err) {
      console.error(`Milestone redecision failed for ${trade.symbol}:`, err);
      await update(trade, { redecisionDone: true, redecisionError: err.message });
      return null;
    }
  }

  async function manage(trade, cfg, tick) {
    const price = exitQuote(trade.dir, tick);
    if (!price) return;
    if (!trade.initialRiskDistance) {
      const risk = initialTradeRisk(trade);
      await update(trade, { initialSlPrice: risk.sl, initialRiskDistance: risk.distance, initialRiskUsd: risk.riskUsd, initialVolume: risk.volume, remainingVolume: trade.remainingVolume ?? risk.volume, remainingFraction: trade.remainingFraction ?? 1 });
    }
    const mark = markToMarket(trade, price);
    const currentPeak = Number(trade.peakPrice || price);
    const peakPrice = trade.dir === 1 ? Math.max(currentPeak, price) : Math.min(currentPeak, price);
    const peakR = Math.max(Number(trade.peakR || 0), Number(mark.idealR ?? mark.unrealizedR ?? 0));
    const currentTrough = Number(trade.troughPrice || price);
    const troughPrice = trade.dir === 1 ? Math.min(currentTrough, price) : Math.max(currentTrough, price);
    const maxDrawdownR = Math.min(Number(trade.maxDrawdownR ?? 0), Number(mark.idealR ?? mark.unrealizedR ?? 0));
    await update(trade, { currentPrice: price, peakPrice, peakR, troughPrice, maxDrawdownR, ...mark });
    if (trade.operation && trade.operation.state !== "failed" && trade.operation.state !== "rejected") return;
    if (trade.isLive && (!snapshot || p.now() - snapshotAt > cfg.accountFreshnessMs)) return;
    if (trade.isLive && trade.brokerAccountLogin && String(trade.brokerAccountLogin) !== String(snapshot?.account?.login)) { await update(trade, { brokerStatus: "account_mismatch" }); return; }
    if (trade.fillRiskInvalid) { await exit(trade, cfg, "risk_invalidation", price, trade.remainingVolume, "Fill price breached initial stop loss geometry"); return; }
    const effectiveSl = (!trade.isBreakeven && !trade.slHalfMoved && trade.brokerLevels?.sl)
      ? trade.brokerLevels.sl
      : (trade.slPrice ?? trade.initialSlPrice);
    const stop = trade.dir === 1 ? price <= effectiveSl : price >= effectiveSl;
    if (stop) { await exit(trade, cfg, "stop", price, trade.remainingVolume, "Stop price reached"); return; }
    const hit = (target) => trade.dir === 1 ? price >= target : price <= target;

    let micro = microCache.get(trade.symbol);
    if (!micro || p.now() - micro.at >= cfg.trailingPollMs) {
      const result = await p.getMT5MicroBars(trade.symbol);
      let isFeedBrokerTime = false;
      if (result?.bars?.length) {
        const latestRawMs = result.bars[result.bars.length - 1].t < 1e11
          ? result.bars[result.bars.length - 1].t * 1000
          : result.bars[result.bars.length - 1].t;
        if (latestRawMs > p.now() + 60_000) {
          isFeedBrokerTime = true;
        }
      }
      const bars = result?.ok ? result.bars?.map((b) => {
        const rawSec = b.t > 1e11 ? Math.floor(b.t / 1000) : Math.floor(b.t);
        const utcSec = isFeedBrokerTime ? brokerTimestampToUtcSec(b.t) : rawSec;
        const time = Number.isFinite(utcSec) ? utcSec : rawSec;
        return { time, open: b.o, high: b.h, low: b.l, close: b.c };
      }) : [];
      micro = { at: p.now(), bars };
      microCache.set(trade.symbol, micro);
    }

    // Synthetic candle-wick stop simulation is strictly for simulated paper trades (!trade.isLive).
    // For live broker trades, MT5 server natively holds and executes the resting Stop Loss with 0ms latency.
    if (!trade.isLive && micro?.bars?.length && effectiveSl > 0) {
      const fillTimeSec = trade.filledAt ? Math.floor(new Date(trade.filledAt).getTime() / 1000) : 0;
      let slEffectiveFromSec = fillTimeSec;
      if (trade.slUpdatedAt) {
        slEffectiveFromSec = Math.floor(new Date(trade.slUpdatedAt).getTime() / 1000);
      } else if (Array.isArray(trade.events)) {
        const lastSlEvent = [...trade.events].reverse().find((e) =>
          e.type === "REDUCED_RISK_HALF" || e.type === "BREAKEVEN" || e.type === "TRAILING" || (e.note && String(e.note).includes("SL @"))
        );
        if (lastSlEvent?.time) {
          slEffectiveFromSec = Math.floor(new Date(lastSlEvent.time).getTime() / 1000);
        }
      }
      const evalStartSec = Math.max(fillTimeSec, slEffectiveFromSec);

      const breachedBar = micro.bars.find((b) => {
        if (!b || (evalStartSec > 0 && b.time < evalStartSec)) return false;
        return trade.dir === 1 ? b.low <= effectiveSl : b.high >= effectiveSl;
      });
      if (breachedBar) {
        await exit(trade, cfg, "stop", effectiveSl, trade.remainingVolume, "Stop price breached on candle wick");
        return;
      }
    }

    const closeAtMin = Number(trade.levelDetails?.closeAtEetMinutes || (!trade.isLive ? cfg.intradayCloseMinutesEet : 0) || 0);
    if (closeAtMin > 0 && (!trade.isLive || Boolean(trade.levelDetails?.respectCustomTargets || isPortfolioModelId(trade.modelId || trade.entryModel?.id)))) {
      const eetNow = getEetTime(p.now());
      if (Number.isFinite(eetNow.totalMinutes) && eetNow.totalMinutes >= closeAtMin) {
        await update(trade, { exitReason: "Intraday EOD session close window reached" }, event("EOD_CLOSE", `Flattening intraday position at ${closeAtMin}m EET @ ${price}`, p.now()));
        await exit(trade, cfg, "eod_close", price, trade.remainingVolume, "Intraday EOD session close window reached");
        return;
      }
    }

    // =========================================================================
    // FRIDAY PRE-WEEKEND FLATTEN (TradFi Intraday Gap Protection)
    // =========================================================================
    const activeCanon = trade.canonicalSymbol || canonOf(trade.symbol || "");
    const isCryptoActive = /^(BTC|ETH)/.test(activeCanon);
    const activeHorizon = String(trade.scenario?.id || trade.horizon || cfg?.scenario?.id || "day").toLowerCase();
    if (!isCryptoActive && activeHorizon !== "swing" && !trade.levelDetails?.allowWeekendHold && cfg?.allowFridayOvernightHold !== true) {
      const eetDay = getEetDayOfWeek(p.now());
      const eetClock = getEetTime(p.now());
      if (eetDay === 5 && eetClock.totalMinutes >= 1290) {
        await update(trade, { exitReason: "Friday pre-weekend close flatten (gap protection)" }, event("WEEKEND_FLATTEN", `Flattening TradFi position before weekend close @ ${price}`, p.now()));
        await exit(trade, cfg, "weekend_flatten", price, trade.remainingVolume, "Friday pre-weekend close flatten (gap protection)");
        return;
      }
    }

    // =========================================================================
    // UNIFIED RISK MANAGEMENT: Prop-Firm Safe Mode (Option B: Relaxed +2.0R Breakeven)
    // =========================================================================
    const isPureBracket = Boolean(
      trade.pureBracket ||
      trade.levelDetails?.pureBracket ||
      trade.stagedLevel?.pureBracket ||
      trade.evidence?.pureBracket
    );
    const mgmtCfg = isPureBracket
      ? {
          ...cfg,
          enableHalfRiskCushion: false,
          propBreakevenAtR: 999,
          breakevenTriggerR: 999,
          usePropPartialExits: false,
        }
      : cfg;
    const propAction = evaluatePropFirmSafeAction(trade, price, mark.unrealizedR, trade.symbolSpec, mgmtCfg);
    if (propAction) {
      if (propAction.action === "partial_tp1") {
        const step = Number(trade.symbolSpec?.volume_step) || 0.01;
        const minLot = Number(trade.symbolSpec?.volume_min) || 0.01;
        const tp1Vol = trade.partialVolumes?.tp1 > 0
          ? Math.min(trade.partialVolumes.tp1, trade.remainingVolume)
          : floorVolume((trade.initialVolume || trade.remainingVolume) * (propAction.fraction || 0.33), step);
        const remAfter = Number((trade.remainingVolume - tp1Vol).toFixed(8));
        if (tp1Vol >= minLot && remAfter >= minLot) {
          await exit(trade, cfg, "tp1", price, tp1Vol, propAction.reason);
          if (!trade.isLive && !trade.isBreakeven && propAction.newSl) {
            const isBetter = trade.dir === 1 ? propAction.newSl > trade.slPrice : propAction.newSl < trade.slPrice;
            if (isBetter) await modify(trade, propAction.newSl, "breakeven");
          }
        } else {
          await update(trade, { tp1Done: true }, event("PARTIAL_SKIP", "Minimum lot constraints prevent split; arming Breakeven on full runner", p.now()));
          if (!trade.isBreakeven && propAction.newSl) {
            const isBetter = trade.dir === 1 ? propAction.newSl > trade.slPrice : propAction.newSl < trade.slPrice;
            if (isBetter) await modify(trade, propAction.newSl, "breakeven");
          }
        }
        return;
      } else if (propAction.action === "partial_tp2") {
        const step = Number(trade.symbolSpec?.volume_step) || 0.01;
        const minLot = Number(trade.symbolSpec?.volume_min) || 0.01;
        const tp2Vol = trade.partialVolumes?.tp2 > 0
          ? Math.min(trade.partialVolumes.tp2, trade.remainingVolume)
          : floorVolume((trade.initialVolume || trade.remainingVolume) * (propAction.fraction || 0.33), step);
        const remAfter = Number((trade.remainingVolume - tp2Vol).toFixed(8));
        if (tp2Vol >= minLot && remAfter >= minLot) {
          await exit(trade, cfg, "tp2", price, tp2Vol, propAction.reason);
        } else {
          await update(trade, { tp2Done: true }, event("PARTIAL_SKIP", "Minimum lot constraints prevent second split; holding runner to final TP", p.now()));
        }
        return;
      } else if (propAction.action === "reduce_sl_half") {
        await modify(trade, propAction.newSl, "reduced_risk_half");
        return;
      } else if (propAction.action === "breakeven") {
        await modify(trade, propAction.newSl, "breakeven");
        return;
      } else if (propAction.action === "exit_full_tp") {
        await exit(trade, cfg, "target", price, trade.remainingVolume, propAction.reason);
        return;
      }
    }

    // Trailing on Prop-Firm Safe trades once Breakeven is locked
    // Protect trades from premature noise exits: Prop-firm safe trades have a defined bracket (1.5R - 3.0R).
    // Only trail once unrealized profit >= 2.0R and preserve at least 0.75R structural breathing room from market price.
    if (!trade.operation && !isPureBracket && trade.isBreakeven && mark.unrealizedR >= 2.0) {
      if (micro?.bars?.length >= 5) {
        const trailPrice = confirmedTrailPrice(trade, micro.bars, p.now());
        if (trailPrice != null && Number.isFinite(trailPrice)) {
          const isBetter = trade.dir === 1 ? trailPrice > trade.slPrice : trailPrice < trade.slPrice;
          const isSafeFromMarket = trade.dir === 1 ? trailPrice < price : trailPrice > price;
          const minStop = (Number(trade.symbolSpec?.trade_stops_level || 0) * Number(trade.symbolSpec?.point || 0.0001)) || 0;
          const minBuffer = Math.max(minStop, (trade.initialRiskDistance || 0) * 0.75);
          if (isBetter && isSafeFromMarket && Math.abs(price - trailPrice) >= minBuffer) {
            await modify(trade, trailPrice, "trailing");
          }
        }
      }
    }
  }

  async function processTicks(ticks) {
    const cfg = await p.getConfig();
    if (!cfg?.enabled) {
      pendingTicks = {};
      return;
    }
    const open = await findOpen();
    g._tsAutonomousSymbols = new Set(open.map((t) => t.symbol));
    for (const trade of open) {
      try {
        const sym = trade.symbol || "";
        const canonSym = trade.canonicalSymbol || canonOf(sym);
        const cleanSym = sym.replace(/[._-].*$/, "").toUpperCase();
        const tick = ticks[sym]
          || ticks[canonSym]
          || ticks[cleanSym]
          || ticks[sym.toLowerCase()]
          || ticks[sym.toUpperCase()]
          || ticks[canonOf(sym)]
          || ticks[canonOf(sym).toLowerCase()]
          || Object.entries(ticks).find(([k]) => canonOf(k) === canonSym || canonOf(k) === canonOf(sym))?.[1];
        const tickMs = tick?.time ? (Number(tick.time) < 1e11 ? Number(tick.time) * 1000 : Number(tick.time)) : 0;
        if (tick && (!(entryQuote(trade.dir, tick) > 0) || !(exitQuote(trade.dir, tick) > 0) || (tickMs && p.now() - tickMs > (cfg.accountFreshnessMs || 60000)))) continue;
        // Already filled positions remain managed when master/session/watchlist changes.
        if (store.ACTIVE_STATES.includes(trade.status)) { if (tick) await manage(trade, cfg, tick); continue; }
        if (trade.status === "staged") {
          const ageMs = p.now() - new Date(trade.createdAt || trade.updatedAt).getTime();
          const maxAgeMs = getStagedMaxAgeMs(trade, cfg);
          const dayStart = toMs(p.getStartOfTradingDay(new Date(p.now())));
          const isPriorDay = new Date(trade.createdAt).getTime() < dayStart;

          // Day trade idea lifecycle: expires at daily session rollover (relaxed: require age > 12h to prevent killing late-day orders)
          if (ageMs > maxAgeMs || (cfg.exhaustedIdeaScope !== "none" && isPriorDay && ageMs > 12 * 3600 * 1000)) {
            await terminal(trade, "expired", "Day trade idea expired at daily session rollover");
            continue;
          }

          if (tick) {
            const stopPrice = trade.dir === 1
              ? (trade.initialSlPrice ?? trade.slPrice)
              : (trade.brokerLevels?.sl || trade.initialSlPrice || trade.slPrice);
            if (stopPrice != null && Number.isFinite(Number(stopPrice))) {
              const slHit = trade.dir === 1 ? exitQuote(trade.dir, tick) <= stopPrice : exitQuote(trade.dir, tick) >= stopPrice;
              if (slHit) {
                await terminal(trade, "invalidated", "Structural invalidation stop breached prior to entry fill");
                continue;
              }
            }
            const targetPrice = trade.fullTp || trade.targetDOL?.price || trade.targets?.at(-1)?.price || trade.tpPrice;
            if (targetPrice > 0 && Number.isFinite(Number(targetPrice))) {
              const tpHit = trade.dir === 1 ? exitQuote(trade.dir, tick) >= targetPrice : exitQuote(trade.dir, tick) <= targetPrice;
              if (tpHit) {
                await terminal(trade, "invalidated", "Target reached prior to limit entry fill (move already completed / liquidity consumed)");
                continue;
              }
            }
          }

          // Dynamic staged re-arming on hot ticks (eliminates 180s scan interval latency gap)
          if (cfg.enabled && cfg.executionMode !== "copilot") {
            const lastArm = trade._lastArmAttempt || 0;
            if (p.now() - lastArm >= 5000) {
              trade._lastArmAttempt = p.now();
              const armRes = await arm(trade, cfg);
              if (armRes?.ok) {
                if (tick) {
                  await place(trade, cfg, tick);
                  if (trade.groupId) {
                    const sibling = open.find((o) => o !== trade && o.groupId === trade.groupId && o.status === "armed");
                    if (sibling) await place(sibling, cfg, tick);
                  }
                }
                continue;
              } else if (armRes?.vetoes?.some((v) => ["TARGET_ALREADY_HIT", "STRUCTURE_INVALIDATED", "INVALID_GEOMETRY", "DOL_MISALIGNED", "PREMIUM_DISCOUNT"].includes(v.code))) {
                await terminal(trade, "invalidated", armRes.error || "Fatal structural thesis veto on staged re-evaluation");
                continue;
              }
            }
          }
          continue;
        }
        if (trade.status === "armed") {
          if (trade.expiresAt && new Date(trade.expiresAt).getTime() <= p.now()) {
            await terminal(trade, "expired", "Armed trade idea expired before order placement");
            continue;
          }
          if (tick) {
            await place(trade, cfg, tick);
            if (trade.groupId) {
              const sibling = open.find((o) => o !== trade && o.groupId === trade.groupId && o.status === "armed");
              if (sibling) {
                await place(sibling, cfg, tick);
              }
            }
          }
          continue;
        }
        if (!["pending", "cancelling"].includes(trade.status)) continue;

        // Pending Resting Limit Order Lifespan & Guard Checks
        const dayStart = toMs(p.getStartOfTradingDay(new Date(p.now())));
        const isPriorDay = new Date(trade.createdAt).getTime() < dayStart;

        // 1. Session rollover expiry: Day trade resting limits must not linger into next trading day (relaxed: require age > 12h)
        if (cfg.exhaustedIdeaScope !== "none" && isPriorDay && (p.now() - new Date(trade.createdAt).getTime()) > 12 * 3600 * 1000) {
          await cancel(trade, "Day trade resting limit expired at daily session rollover", trade.status === "cancelling");
          continue;
        }

        // 2. Pending entry expired
        if (trade.expiresAt && new Date(trade.expiresAt).getTime() <= p.now()) {
          await cancel(trade, "Pending entry expired", trade.status === "cancelling");
          continue;
        }

        // 3. Strict Rollover Dead Zone (00:00 - 02:00 EET) spread blowout protection
        const session = p.isTradingPermittedNow(new Date(p.now()), cfg, trade.canonicalSymbol || trade.symbol);
        if (session.isDeadZone) {
          await cancel(trade, "Daily rollover dead zone spread protection; resting limit cancelled", trade.status === "cancelling");
          continue;
        }
        if (cfg.allowFridayOvernightHold !== true) {
          const pendCanon = trade.canonicalSymbol || canonOf(trade.symbol || "");
          if (!/^(BTC|ETH)/.test(pendCanon) && String(trade.scenario?.id || trade.horizon || "day").toLowerCase() !== "swing") {
            if (getEetDayOfWeek(p.now()) === 5 && getEetTime(p.now()).totalMinutes >= 1260) {
              await cancel(trade, "Friday pre-weekend close: cancelling unfilled TradFi limit", trade.status === "cancelling");
              continue;
            }
          }
        }

        // 4. Intraday session closure: If trading session ended for an intraday symbol, cancel resting limit
        if (cfg.enforceSymbolSessions && !session.permitted && session.isUserSlotDisabled) {
          await cancel(trade, `Trading session closed: ${session.reason}`, trade.status === "cancelling");
          continue;
        }

        const check = await guard(trade, cfg, { cached: true });
        // Only fatal structural or explicit switch vetoes revoke an active resting limit order.
        // Transient timing/equity/session vetoes must never revoke placed orders.
        const fatalVeto = check.vetoes?.find((v) =>
          ["MASTER_PAUSED", "LIVE_PAUSED", "MODE_CHANGED", "WATCHLIST", "STRUCTURAL_RISK", "TARGET_ALREADY_HIT", "STRUCTURE_INVALIDATED", "THESIS_CHANGED", "DOL_CHANGED"].includes(v.code)
        );
        if (fatalVeto) {
          await update(trade, { vetoes: check.vetoes });
          await cancel(trade, `Thesis invalidated: ${fatalVeto.reason || fatalVeto.code}`);
          continue;
        }
        if (!tick) continue;
        const price = entryQuote(trade.dir, tick);
        const stopPrice = trade.dir === 1
          ? (trade.initialSlPrice ?? trade.slPrice)
          : (trade.brokerLevels?.sl || trade.initialSlPrice || trade.slPrice);
        const currentExit = exitQuote(trade.dir, tick);

        // 5. Invalidation stop breached prior to fill
        const invalid = trade.dir === 1
          ? currentExit <= stopPrice
          : currentExit >= stopPrice;
        if (invalid) { await cancel(trade, "Invalidation stop breached before entry fill"); continue; }

        // 6. Target reached prior to limit entry fill (move already completed / liquidity consumed)
        const targetPrice = trade.fullTp || trade.targetDOL?.price || trade.targets?.at(-1)?.price || trade.tpPrice;
        if (targetPrice > 0 && Number.isFinite(Number(targetPrice))) {
          const tpHit = trade.dir === 1 ? currentExit >= targetPrice : currentExit <= targetPrice;
          if (tpHit) {
            await cancel(trade, "Target reached prior to limit entry fill (move completed / liquidity consumed)");
            continue;
          }
        }

        // 7. Runaway price protection: Cancel if price expanded favorably beyond setup origin or largely consumed target without filling limit
        const entryTriggerPrice = trade.brokerLevels?.entry || trade.entryPrice;
        const riskDist = trade.initialRiskDistance || Math.abs(Number(entryTriggerPrice) - Number(stopPrice));
        const anchorPrice = Number(trade.stagedPrice || trade.currentPrice || entryTriggerPrice);
        if (riskDist > 0 && currentExit > 0 && anchorPrice > 0 && entryTriggerPrice > 0) {
          // A. Measure true runaway expansion past the setup swing origin/anchor where the setup was formed
          const expansionPastAnchor = trade.dir === 1 ? (currentExit - anchorPrice) : (anchorPrice - currentExit);
          const maxRunawayR = cfg.maxPendingRunawayR ?? 2.0;
          if (expansionPastAnchor >= maxRunawayR * riskDist) {
            const runawayR = (expansionPastAnchor / riskDist).toFixed(2);
            await cancel(trade, `Runaway price: move expanded ${runawayR}R past setup origin without fill; setup expired`);
            continue;
          }

          // B. Target distance consumption: Cancel if price already completed >= 85% of the move to target without filling limit
          if (targetPrice > 0 && Number.isFinite(Number(targetPrice))) {
            const fullTargetDist = Math.abs(Number(targetPrice) - Number(entryTriggerPrice));
            const moveInDir = trade.dir === 1 ? (currentExit - entryTriggerPrice) : (entryTriggerPrice - currentExit);
            if (fullTargetDist > 0 && (moveInDir / fullTargetDist) >= 0.85) {
              const consumedPct = Math.round((moveInDir / fullTargetDist) * 100);
              await cancel(trade, `Target largely reached (${consumedPct}% of move completed) without limit fill; setup expired`);
              continue;
            }
          }
        }

        // 8. Protected dealing range breached prior to fill
        const dealingRange = trade.brain?.dealingRange || trade.dealingRange;
        if (dealingRange && Number(dealingRange.high) > Number(dealingRange.low)) {
          const rangeBlown = trade.dir === 1 ? currentExit >= Number(dealingRange.high) : currentExit <= Number(dealingRange.low);
          if (rangeBlown) {
            await cancel(trade, "Dealing range liquidity fully expanded prior to fill");
            continue;
          }
        }
        if (!trade.isLive && price > 0 && (trade.dir === 1 ? price <= entryTriggerPrice : price >= entryTriggerPrice)) {
          let frames = null;
          if (p.getFrames) {
            frames = await p.getFrames(trade.symbol).catch(() => null);
          }
          const preEntry = await p.validatePreEntrySetup({
            trade,
            frames: frames || {},
            currentPrice: price,
            config: cfg,
            now: new Date(p.now()),
          });
          if (!preEntry.ok) {
            const isTransientPreEntry = preEntry.vetoes?.every((v) =>
              ["DEAD_ZONE_RESTRICTION", "TIME_SLOT_UNAVAILABLE", "ADVERSE_FREIGHT_TRAIN", "TARGET_RUNWAY_EXHAUSTED", "ENTRY_TOO_DISTANT"].includes(v.code)
            );
            if (isTransientPreEntry) continue;
            const firstReason = preEntry.vetoes?.[0]?.reason || "Pre-entry thesis invalidated on entry tap";
            await terminal(trade, "invalidated", firstReason, { vetoes: preEntry.vetoes, preEntry });
            continue;
          }
          const fillCheck = await guard(trade, cfg, { cached: true });
          if (fillCheck.permitted) {
            await confirmFill(trade, price, trade.lotSize);
          } else {
            const isTransient = fillCheck.vetoes?.every((v) =>
              ["SESSION", "TIMING", "DEAD_ZONE", "MASTER_PAUSED", "LIVE_PAUSED", "ACCOUNT_STALE", "ACCOUNT_CHANGED", "CAPACITY", "ZERO_RISK", "TARGET_RUNWAY_EXHAUSTED", "ENTRY_TOO_DISTANT"].includes(v.code)
            );
            if (!isTransient) {
              await terminal(trade, "invalidated", fillCheck.vetoes.map((v) => v.reason).join(" · "), { vetoes: fillCheck.vetoes });
            }
          }
        }
      } catch (err) { await p.logEvent("ENGINE_ERROR", err.message, { tradeId: String(trade._id), symbol: trade.symbol }); }
    }
  }
  function autonomousOnTicks(ticks) {
    if (g._tsAutonomousStarted === false || !ticks || !Object.keys(ticks).length) return Promise.resolve();
    Object.assign(pendingTicks, ticks);
    if (!tickRun) {
      tickRun = (async () => {
        while (Object.keys(pendingTicks).length) {
          const cfg = await p.getConfig();
          if (!cfg?.enabled) {
            pendingTicks = {};
            break;
          }
          const batch = pendingTicks;
          pendingTicks = {};
          await serialize(() => processTicks(batch));
        }
      })().finally(() => { tickRun = null; });
    }
    return tickRun;
  }

  async function pollBroker() {
    const cfg = await p.getConfig();
    if (!cfg?.enabled) return 5000;
    const open = await findOpen();
    g._tsAutonomousSymbols = new Set(open.map((t) => t.symbol));
    // Migration reads are throttled and performed on the broker cadence, never
    // once per hot tick. Legacy paper docs still use their original one target.
    await serialize(async () => {
      for (const trade of (await findOpen()).filter((t) => store.ACTIVE_STATES.includes(t.status) && !t.symbolSpec)) await legacySpec(trade, cfg);
    });
    if (!open.some((t) => t.isLive || t.status === "cancelling") && !cfg.liveTrading) return open.length > 0 ? 5000 : 25000;
    const state = await refreshBrokerState();
    if (!state) return open.length > 0 ? 5000 : 25000;
    await serialize(async () => {
      // Reload after queued tick writes; snapshots do not overwrite stale trade docs.
      const openLive = (await findOpen()).filter((t) => t.isLive);
      for (const trade of openLive) await reconcile(trade, cfg, state);

      // Sweep orphaned resting orders from broker if TradeSpace no longer tracks them as open
      if (Array.isArray(state.orders) && state.orders.length > 0) {
        const activeOrderTickets = new Set(
          openLive
            .filter((t) => ["pending", "placing", "armed"].includes(t.status))
            .map((t) => t.orderTicket || t.ticket)
            .filter(Boolean)
            .map(Number)
        );
        for (const bo of state.orders) {
          const boTicket = Number(bo.ticket);
          if (!boTicket) continue;

          // Proactive recovery: if TradeSpace tracks this order in "cancelling" status, cancel it on MT5 now!
          const cancellingTrade = openLive.find((t) => t.status === "cancelling" && (Number(t.orderTicket) === boTicket || Number(t.ticket) === boTicket));
          if (cancellingTrade) {
            console.warn(`[pollBroker] Forcefully cancelling stuck pending order #${boTicket} for trade ${cancellingTrade._id}...`);
            const cancelRes = await p.cancelMT5Order({
              orderTicket: boTicket,
              requestId: p.id(),
              accountLogin: state.account?.login,
            }).catch((err) => ({ ok: false, error: err.message }));
            const errMsg = String(cancelRes?.error || cancelRes?.message || "").toLowerCase();
            const isGone = cancelRes?.ok || errMsg.includes("not found") || errMsg.includes("absent") || errMsg.includes("invalid ticket");
            if (isGone) {
              await terminal(cancellingTrade, "cancelled", "Pending order cancelled during broker sweep", { brokerStatus: "cancelled" });
            }
            continue;
          }

          if (activeOrderTickets.has(boTicket)) continue;

          // Throttle orphan cleanup to at most once per 30 seconds per ticket to prevent infinite memory leak loops
          const lastAttempt = orphanCleanupThrottle.get(boTicket) || 0;
          const nowMs = Date.now();
          if (nowMs - lastAttempt < 30000) continue;
          orphanCleanupThrottle.set(boTicket, nowMs);
          if (orphanCleanupThrottle.size > 200) orphanCleanupThrottle.clear();

          // Check if this ticket belongs to a trade in MongoDB that is already terminal
          const { tradesCol } = await cols();
          const dbTrade = await tradesCol.findOne({
            $or: [{ orderTicket: boTicket }, { ticket: boTicket }]
          });
          const isTrackedTerminal = dbTrade && store.TERMINAL_STATES.includes(dbTrade.status);
          const isTSComment = typeof bo.comment === "string" && bo.comment.startsWith("TS:");
          const isTSMagic = String(bo.magic || "").startsWith("23") || (cfg.magicNumber && Number(bo.magic) === Number(cfg.magicNumber));
          if (isTrackedTerminal || isTSComment || isTSMagic) {
            console.warn(`[pollBroker] Detected orphaned TradeSpace order #${boTicket} (${bo.symbol}) on MT5 (dbTrade: ${dbTrade?._id}, status: ${dbTrade?.status}). Cleaning up...`);
            await p.cancelMT5Order({
              orderTicket: boTicket,
              requestId: p.id(),
              accountLogin: state.account?.login,
            }).catch((err) => console.error(`[pollBroker] Failed to cancel orphan order #${boTicket}:`, err.message));
          }
        }
      }
    });
    return open.length > 0 ? 5000 : 25000;
  }

  let pendingRescanReason = null;

  async function runAutonomousScan(reason = "interval") {
    const isManual = reason === "manual" || reason === "force";
    const cfg = await p.getConfig();
    if (!cfg?.enabled && !isManual) {
      return { ok: false, error: "Autonomous engine paused" };
    }
    if (scanRun) {
      if (isManual) {
        pendingRescanReason = reason;
      }
      return { ok: false, error: "Scan already in progress" };
    }
    scanRun = true;
    g._tsAutonomousScanning = true;
    try {
      const watchlist = await p.getMainWatchlistSymbols();

      // --- PHASE 1: Unified Bias Lifecycle (Skipped in exclusive 10-Model Portfolio mode to eliminate unused MT5 calls) ---
      let precomputedBiasMap = new Map();
      if (cfg.strategyProfile !== "recommended_3asset") {
        try {
          precomputedBiasMap = await computeLifecycleBias(watchlist, cfg, p.now(), p.getFrames);
        } catch (biasErr) {
          console.warn("[autonomous engine] Lifecycle bias compute error (continuing with scan):", biasErr.message);
        }
      }

      // Event loop yield between Bias phase and Strategy scan phase to prevent CPU spikes
      if (!cfg.isReplay) {
        await new Promise((r) => setTimeout(r, 80));
      }

      // --- PHASE 2: Autonomous Strategy Scanning (Reusing Precomputed Bias) ---
      const { tradesCol, controlCol } = await cols();
      const portfolioRecentCutoff = new Date(p.now() - 36 * 3600_000);
      const portfolioRecentTrades = await tradesCol.find({
        $or: [{ status: { $in: store.OPEN_STATES } }, { createdAt: { $gte: portfolioRecentCutoff } }],
      }).toArray();
      const scan = await p.scanUniverse(
        strategyConfig(cfg, { forceRefresh: isManual, precomputedBiasMap, recentTrades: portfolioRecentTrades }),
        watchlist
      );
      const sanitizedRanked = (scan.rankedPairs || []).map(sanitizeScannedPair);
      g._tsAutonomousLeaderboard = {
        ...scan,
        rankedPairs: sanitizedRanked,
        primeSetups: [],
        scannedAt: new Date(p.now()),
        summary: { total: scan.totalScanned, prime: scan.primeCount, watching: scan.watchingCount, blocked: scan.blockedCount },
      };
      if (controlCol) {
        await controlCol.updateOne(
          { _id: "latest_autonomous_scan" },
          { $set: { leaderboard: g._tsAutonomousLeaderboard, updatedAt: new Date(p.now()) } },
          { upsert: true }
        ).catch((e) => console.warn("[autonomous scan persist]", e.message));
      }

      // Pre-Fill Setup & Resting Order Lifecycle Sweep: revalidate staged setups and active resting limit orders
      const openPreFill = await tradesCol.find({ status: { $in: ["staged", "armed", "placing", "pending"] } }).toArray();
      const dayStart = toMs(p.getStartOfTradingDay(new Date(p.now())));
      const revalCache = new Map();
      for (const t of openPreFill) {
        const maxAgeMs = t.status === "pending" ? getPendingExpiryMs(t, cfg) : getStagedMaxAgeMs(t, cfg);
        const ageMs = p.now() - new Date(t.createdAt || t.updatedAt).getTime();
        const isPriorDay = new Date(t.createdAt).getTime() < dayStart;

        // Disabled Entry Model check: If an entry model was disabled in settings, dismiss any pre-fill setup immediately
        if (t.modelId && cfg.enabledModels?.[t.modelId] === false) {
          if (["pending", "cancelling"].includes(t.status)) {
            await cancel(t, `Entry model [${t.modelId}] disabled in settings; cancelled resting limit order`, true);
          } else {
            await terminal(t, "dismissed", `Entry model [${t.modelId}] disabled in settings; dismissed staged idea`);
          }
          continue;
        }

        // Armed / placing without broker ticket expiry
        if (["armed", "placing"].includes(t.status) && !t.orderTicket && !t.ticket) {
          if ((t.expiresAt && new Date(t.expiresAt).getTime() <= p.now()) || ageMs > maxAgeMs) {
            await terminal(t, "expired", "Armed trade idea expired before order placement");
            continue;
          }
        }

        // Pending limit expiry
        if (["pending", "cancelling"].includes(t.status) && t.expiresAt && new Date(t.expiresAt).getTime() <= p.now()) {
          await cancel(t, "Pending limit order expired", true);
          continue;
        }

        // Day trade time expiry: Day trades expire at daily session rollover (relaxed: require age > 12h)
        if (ageMs > maxAgeMs || (cfg.exhaustedIdeaScope !== "none" && isPriorDay && ageMs > 12 * 3600 * 1000)) {
          if (["pending", "cancelling"].includes(t.status)) {
            await cancel(t, ageMs > maxAgeMs ? "Pending limit order expired" : "Day trade resting limit expired at daily session rollover", true);
          } else {
            await terminal(t, "expired", "Day trade idea expired at daily session rollover");
          }
          continue;
        }

        // Intraday session & dead zone check for pending limits
        if (["pending", "cancelling"].includes(t.status)) {
          const session = p.isTradingPermittedNow(new Date(p.now()), cfg, t.canonicalSymbol || t.symbol);
          if (session.isDeadZone) {
            await cancel(t, "Daily rollover dead zone spread protection; resting limit cancelled", true);
            continue;
          }
          if (cfg.allowFridayOvernightHold !== true) {
            const pendCanon = t.canonicalSymbol || canonOf(t.symbol || "");
            if (!/^(BTC|ETH)/.test(pendCanon) && String(t.scenario?.id || t.horizon || "day").toLowerCase() !== "swing") {
              if (getEetDayOfWeek(p.now()) === 5 && getEetTime(p.now()).totalMinutes >= 1260) {
                await cancel(t, "Friday pre-weekend close: cancelling unfilled TradFi limit", true);
                continue;
              }
            }
          }
          if (cfg.enforceSymbolSessions && !session.permitted && session.isUserSlotDisabled) {
            await cancel(t, `Trading session closed: ${session.reason}`, true);
            continue;
          }
        }

        // Structural revalidation check: target hit, stop breached, macro thesis inverted, or DOL consumed
        let reval = null;
        try {
          const cacheKey = `${t.symbol}_${t.dir}_${t.horizon || "day"}_${t.legId || t._id}`;
          if (revalCache.has(cacheKey)) {
            reval = revalCache.get(cacheKey);
          } else {
            reval = await p.revalidateTradeIdea(t, strategyConfig(cfg), new Date(p.now()));
            revalCache.set(cacheKey, reval);
          }
          const isFatalVeto = (v) => {
            if (!v) return false;
            if (["TARGET_ALREADY_HIT", "STRUCTURE_INVALIDATED", "THESIS_CHANGED", "DOL_CHANGED", "HTF_MAGNET_TRAP"].includes(v.code)) return true;
            if (v.code === "BRAIN_NOT_PERMITTED" && !v.reason?.includes("WAIT_FOR_15M_PULLBACK") && !v.reason?.includes("WAIT_FOR_15M_TRIGGER")) return true;
            if (v.code === "LTF_GATEKEEPER" && !v.reason?.includes("pullback") && !v.reason?.includes("retracement") && !v.reason?.includes("Awaiting")) return true;
            return false;
          };
          if (!reval?.permitted && reval?.vetoes?.some(isFatalVeto)) {
            const fatal = reval.vetoes.find(isFatalVeto);
            if (t.status === "pending") {
              await cancel(t, `Thesis invalidated: ${fatal.reason || fatal.code}`);
            } else {
              await terminal(t, "invalidated", fatal.reason || "Structural thesis invalidated before fill", { vetoes: reval.vetoes });
            }
            continue;
          }
        } catch (_) {}

        // CONTINUOUS SETUP-VS-SETUP REDECISIONING & HOT-SWAP UPGRADE
        // Continuously compares the resting trade against the top 3 contenders and fresh champion.
        // Hot-swaps staged trades if a blended sweet spot, HTF magnet, or decisive quality upgrade occurs.
        const cmp = reval?.comparisonResult;
        if (cmp && cmp.shouldUpgrade && cmp.recommendedSetup) {
          const upgraded = cmp.recommendedSetup;
          const upgradeReason = cmp.reason || `Upgraded to ${upgraded.modelName || upgraded.modelId}`;

          if (t.status === "pending") {
            // Cancel resting limit order on MT5 so the upgraded champion can be armed/placed
            await cancel(t, `Hot-swap upgrade: ${upgradeReason}`);
            continue;
          }

          // Apply hot-swap patch to staged setup
          const riskDist = Math.abs(upgraded.entry - upgraded.sl);
          if (riskDist > 0) {
            const spec = cfg.paperSymbolSpecs?.[t.symbol] || cfg.paperSymbolSpecs?.[t.canonicalSymbol] || specCache.get(t.symbol)?.spec || {};
            const digits = Number(spec.digits || 5);
            const tick = pendingTicks[t.symbol] || g._tsAutonomousTicks?.[t.symbol];
            const spreadPrice = extractSpreadPrice(tick, spec);
            const freshFp = getSetupFingerprint(t.symbol, t.dir, upgraded, upgraded.modelId, upgraded.tf);

            const patch = {
              fingerprint: freshFp,
              entryPrice: upgraded.entry,
              slPrice: upgraded.sl,
              initialSlPrice: upgraded.sl,
              initialRiskDistance: riskDist,
              tpPrice: upgraded.tp,
              targets: upgraded.targets || t.targets,
              targetRR: upgraded.rr || upgraded.targetRR,
              modelId: upgraded.modelId,
              modelName: upgraded.modelName || upgraded.name,
              entryModel: { ...upgraded, id: upgraded.modelId, name: upgraded.modelName },
              confluenceScore: upgraded.confluenceScore || t.confluenceScore,
              confluenceBreakdown: upgraded.confluenceBreakdown || t.confluenceBreakdown,
              positiveScore: upgraded.positiveScore ?? upgraded.confluenceBreakdown?.positiveScore ?? t.positiveScore,
              negativeScore: upgraded.negativeScore ?? upgraded.confluenceBreakdown?.negativeScore ?? t.negativeScore,
              negativeTags: upgraded.negativeTags || t.negativeTags || [],
              netCompositeScore: upgraded.netCompositeScore || upgraded.zoneScore,
              isBlended: Boolean(upgraded.isBlended),
              allocationRpt: upgraded.allocationRpt || t.allocationRpt || 1.0,
              usePartialExits: Boolean(upgraded.usePartialExits ?? upgraded.evidence?.usePartialExits),
              topContenders: reval.topContenders || t.topContenders,
              stagedLevel: { ...upgraded },
              levelDetails: { ...upgraded },
              brain: reval.brain || t.brain,
              brainSnapshot: reval.brain || t.brainSnapshot,
              convictionBreakdown: reval.brain?.convictionBreakdown || t.convictionBreakdown || null,
              primaryDrag: reval.brain?.primaryDrag || t.primaryDrag || null,
              lastRefinedAt: new Date(p.now()),
              updatedAt: new Date(p.now()),
            };
            await update(t, patch, event("STAGED_UPGRADED", upgradeReason, p.now()));
            continue;
          }
        }

        // Resting pending limits on MT5 are never modified/re-anchored; only staged setups are re-anchored
        if (t.status === "pending") continue;

        // DYNAMIC STAGED RE-ANCHORING:
        // Update stale staged setups when fresh institutional levels are generated from evolving order flow
        const fresh = reval?.freshLevel;
        if (fresh && fresh.dir === t.dir && [fresh.entry, fresh.sl, fresh.tp].every(v => Number(v) > 0)) {
          const validGeometry = t.dir === 1 ? (fresh.entry > fresh.sl && fresh.tp > fresh.entry) : (fresh.entry < fresh.sl && fresh.tp < fresh.entry);
          const entryDiff = Math.abs(Number(t.entryPrice) - Number(fresh.entry));
          const slDiff = Math.abs(Number(t.slPrice) - Number(fresh.sl));
          const tpDiff = Math.abs(Number(t.tpPrice) - Number(fresh.tp));
          const hasChanged = entryDiff > 1e-5 || slDiff > 1e-5 || tpDiff > 1e-5;

          if (hasChanged && validGeometry) {
            const riskDist = Math.abs(fresh.entry - fresh.sl);
            if (riskDist <= 0) continue;
            const spec = cfg.paperSymbolSpecs?.[t.symbol] || cfg.paperSymbolSpecs?.[t.canonicalSymbol] || specCache.get(t.symbol)?.spec || {};
            const digits = Number(spec.digits || 5);
            const tick = pendingTicks[t.symbol] || g._tsAutonomousTicks?.[t.symbol];
            const spreadPrice = extractSpreadPrice(tick, spec);
            const freshFp = getSetupFingerprint(t.symbol, t.dir, fresh, fresh.modelId, fresh.tf);

            const propTarget = resolveDynamicPropFirmTarget({
              entry: fresh.entry,
              sl: fresh.sl,
              dir: t.dir,
              scenario: t.scenario,
              horizon: t.horizon,
              frames: reval.evaluation?.frames || {},
              ranges: reval.evaluation?.bias?.ranges || reval.brain?.ranges,
              brain: reval.brain,
              htfFvg: reval.evaluation?.bias?.htfFvg,
              htfLiq: reval.brain?.htfLiquidity,
              evidence: fresh.evidence,
              targets: fresh.targets,
              dealingRange: fresh.dealingRange,
              targetRR: fresh.targetRR,
              digits,
            });
            const propRR = propTarget.targetRR;
            const propTp = propTarget.tpPrice;
            const revalTargets = (Array.isArray(fresh.targets) && fresh.targets.length > 0)
              ? fresh.targets
              : [{ id: "tp1", price: propTp, fraction: 1.0, kind: "target", source: propTarget.source, landmarkType: propTarget.landmarkType, tf: propTarget.tf }];
            const revalTpPrice = (Array.isArray(fresh.targets) && fresh.targets.length > 0)
              ? Number(fresh.tp || fresh.targets.at(-1)?.price || propTp)
              : propTp;
            const revalTargetRR = (riskDist > 0 && revalTpPrice)
              ? Math.round((Math.abs(revalTpPrice - fresh.entry) / riskDist) * 100) / 100
              : propRR;

            const frictionProp = calculateSpreadFriction({
              dir: t.dir,
              entryPrice: fresh.entry,
              slPrice: fresh.sl,
              tpPrice: revalTpPrice,
              spread: spreadPrice,
              digits,
            });

            const patch = {
              entryPrice: fresh.entry,
              slPrice: fresh.sl,
              initialSlPrice: fresh.sl,
              initialRiskDistance: riskDist,
              tpPrice: revalTpPrice,
              targets: revalTargets,
              targetRR: revalTargetRR,
              fingerprint: freshFp,
              confluenceScore: fresh.confluenceScore || t.confluenceScore,
              confluenceBreakdown: fresh.confluenceBreakdown || t.confluenceBreakdown,
              positiveScore: fresh.positiveScore ?? fresh.confluenceBreakdown?.positiveScore ?? t.positiveScore,
              negativeScore: fresh.negativeScore ?? fresh.confluenceBreakdown?.negativeScore ?? t.negativeScore,
              negativeTags: fresh.negativeTags || t.negativeTags || [],
              netCompositeScore: fresh.netCompositeScore ?? fresh.zoneScore ?? t.netCompositeScore,
              isBlended: Boolean(fresh.isBlended ?? t.isBlended),
              allocationRpt: fresh.allocationRpt || t.allocationRpt || 1.0,
              usePartialExits: Boolean(fresh.usePartialExits ?? fresh.evidence?.usePartialExits ?? t.usePartialExits),
              topContenders: reval.topContenders || t.topContenders,
              modelId: fresh.modelId || t.modelId,
              entryModel: fresh.entryModel || t.entryModel,
              targetDOL: fresh.targetDOL || reval.brain?.targetDOL || t.targetDOL,
              dealingRange: fresh.dealingRange || reval.brain?.dealingRange || t.dealingRange,
              brokerLevels: frictionProp.brokerLevels,
              spreadPrice: frictionProp.spreadPrice,
              spreadToRiskPct: frictionProp.spreadToRiskPct,
              isFrictionExcessive: frictionProp.isFrictionExcessive,
              idleRR: frictionProp.idleRR,
              coveredRR: frictionProp.coveredRR,
              frictionDragR: frictionProp.frictionDragR,
              recoveryPct: frictionProp.recoveryPct,
              propTarget,
              targetLandmark: propTarget.source,
              halfTarget: null,
              fullTp: propTp,
              fullRR: propRR,
              levelDetails: { ...fresh, fullTp: propTp, fullRR: propRR, halfTarget: null, targets: [{ id: "tp1", price: propTp, fraction: 1.0, kind: "target" }] },
              stagedLevel: { ...fresh, fullTp: propTp, fullRR: propRR, halfTarget: null },
              brain: reval.brain || t.brain,
              brainSnapshot: reval.brain || t.brainSnapshot,
              convictionBreakdown: reval.brain?.convictionBreakdown || t.convictionBreakdown || null,
              primaryDrag: reval.brain?.primaryDrag || t.primaryDrag || null,
              lastRefinedAt: new Date(p.now()),
              updatedAt: new Date(p.now()),
            };
            await update(t, patch, event("STAGED_REFINED", `Dynamically re-anchored to fresh ${fresh.modelName || fresh.modelId || 'structure'} (Entry: ${fresh.entry}, SL: ${fresh.sl}, TP: ${propTp} @ ${propRR}R)`, p.now()));
          }
        }

        // Autonomous Pre-Entry Validation Engine (APVE) lightweight sweep
        try {
          let frames = null;
          if (p.getFrames) frames = await p.getFrames(t.symbol).catch(() => null);
          const freshPrice = frames?.M5?.at(-1)?.close ?? frames?.M15?.at(-1)?.close ?? frames?.H1?.at(-1)?.close ?? t.currentPrice;
          const preEntry = await p.validatePreEntrySetup({
            trade: t,
            frames: frames || {},
            currentPrice: freshPrice,
            config: cfg,
            now: new Date(p.now()),
          });
          if (freshPrice !== t.currentPrice) {
            await tradesCol.updateOne({ _id: t._id }, { $set: { currentPrice: freshPrice, updatedAt: new Date(p.now()) } }).catch(() => {});
            t.currentPrice = freshPrice;
          }
          if (!preEntry.ok && preEntry.vetoes?.length > 0) {
            const fatalVeto = preEntry.vetoes.find((v) =>
              ["STOP_ALREADY_BREACHED", "TARGET_ALREADY_REACHED", "MACRO_BIAS_INVERTED", "FVG_INVERTED_FAILURE", "BREAKER_STRUCTURE_BROKEN", "SWEEP_FAILED_BREAKOUT"].includes(v.code)
            );
            if (fatalVeto) {
              await terminal(t, "invalidated", fatalVeto.reason || "Pre-entry thesis invalidated during scan sweep", { vetoes: preEntry.vetoes, preEntry });
              continue;
            }
          }
        } catch (_) {}

        // In Auto execution mode: Attempt arming for eligible staged setups whose transient vetoes cleared
        if (cfg.executionMode !== "copilot" && cfg.enabled && t.status === "staged") {
          try {
            const armRes = await arm(t, cfg);
            if (!armRes?.ok && armRes?.vetoes?.some(isFatalVeto)) {
              await terminal(t, "invalidated", armRes.error || "Fatal structural thesis veto on auto-arm sweep");
            }
          } catch (_) {}
        }
      }

      const dedupWindow = Math.max(
        cfg.cooldownMinutes || 15,
        cfg.lossCooldownMinutes || 15,
        cfg.dedupFingerprintWindowMinutes || 60,
        cfg.cancelledDedupWindowMinutes || 120
      );
      const cutoff = new Date(p.now() - dedupWindow * 60000);
      const recent = await tradesCol.find({ $or: [{ status: { $in: store.OPEN_STATES } }, { createdAt: { $gte: cutoff } }, { closedAt: { $gte: cutoff } }, { updatedAt: { $gte: cutoff } }] }).toArray();
      const exhausted = cfg.exhaustedIdeaScope === "none" ? new Set() : await getExhaustedTodayFingerprints(tradesCol, p.getStartOfTradingDay(new Date(p.now())));
      let stagedCount = 0;
      if (cfg.enabled) {
        for (const setup of scan.primeSetups || []) {
        if (cfg.enabledHorizons && cfg.enabledHorizons.day === false) {
          continue;
        }
        const level = setup.stagedLevel, symbol = setup.tradeableSymbol || setup.symbol;
        if (!level || ![level.entry, level.sl, level.tp].every((v) => Number(v) > 0)) continue;
        const fingerprint = getSetupFingerprint(setup.symbol, setup.dir, level, setup.entryModel?.id, level.tf);
        if (exhausted.has(fingerprint)) continue;
        const setupModelId = setup.entryModel?.id || level.modelId;
        const allowMultiModel = Boolean(
          (cfg.singleTradePerSymbol === false) ||
          (cfg.singleTradePerModelPerSymbol !== false && (level.respectCustomTargets || isPortfolioModelId(setupModelId)))
        );
        const openForSymbolCount = recent.filter((t) =>
          ([t.symbol, t.canonicalSymbol].includes(symbol) || [t.symbol, t.canonicalSymbol].includes(setup.symbol)) &&
          store.OPEN_STATES.includes(t.status) &&
          t.status !== "cancelling"
        ).length;
        if (allowMultiModel && openForSymbolCount >= (cfg.maxConcurrentPerSymbol ?? 4)) continue;
        const effectiveCooldownMin = level.cooldownMinutes ?? cfg.cooldownMinutes ?? 15;
        const effectiveLossCooldownMin = level.lossCooldownMinutes ?? cfg.lossCooldownMinutes ?? 30;
        if (recent.some((t) => {
          const sameSymbol = [t.symbol, t.canonicalSymbol].includes(symbol) || [t.symbol, t.canonicalSymbol].includes(setup.symbol);
          const age = p.now() - new Date(t.closedAt || t.createdAt || t.updatedAt).getTime();
          const setupHorizon = setup.scenario?.id || setup.horizon || "day";
          const tradeHorizon = t.horizon || t.scenario?.id || "day";
          const sameHorizon = tradeHorizon === setupHorizon;
          const tModelId = t.modelId || t.entryModel?.id;
          const sameModel = Boolean(setupModelId && tModelId && tModelId === setupModelId);
          const isSameFingerprint = t.fingerprint && (t.fingerprint === fingerprint || t.fingerprint.startsWith(`${fingerprint}_`));
          const isHotSwapReplace = String(t.exitReason || t.invalidationReason || "").startsWith("Hot-swap") || t.supersededByHotSwap === true;
          const isCancelledOrExpired = !isHotSwapReplace && ["cancelled", "expired", "invalidated"].includes(t.status);
          const cancelCooldownMs = (cfg.cancelledDedupWindowMinutes ?? 120) * 60000;

          if (allowMultiModel) {
            return (sameSymbol && sameModel && store.OPEN_STATES.includes(t.status)) ||
              (isSameFingerprint && store.OPEN_STATES.includes(t.status)) ||
              (isSameFingerprint && isCancelledOrExpired && age < cancelCooldownMs) ||
              (isSameFingerprint && !isHotSwapReplace && age < (cfg.dedupFingerprintWindowMinutes || 60) * 60000) ||
              (sameSymbol && sameModel && !isCancelledOrExpired && !isHotSwapReplace && age < effectiveCooldownMin * 60000) ||
              (sameSymbol && sameModel && t.dir === setup.dir && ["closed_sl", "invalidated"].includes(t.status) && age < effectiveLossCooldownMin * 60000);
          }

          return (sameSymbol && sameHorizon && store.OPEN_STATES.includes(t.status)) ||
            (sameSymbol && (cfg.singleTradePerSymbol !== false) && store.OPEN_STATES.includes(t.status)) ||
            (isSameFingerprint && store.OPEN_STATES.includes(t.status)) ||
            (isSameFingerprint && isCancelledOrExpired && age < cancelCooldownMs) ||
            (isSameFingerprint && !isHotSwapReplace && age < (cfg.dedupFingerprintWindowMinutes || 60) * 60000) ||
            (sameSymbol && sameHorizon && !isCancelledOrExpired && !isHotSwapReplace && age < effectiveCooldownMin * 60000) ||
            (sameSymbol && sameHorizon && t.dir === setup.dir && ["closed_sl", "invalidated"].includes(t.status) && age < effectiveLossCooldownMin * 60000);
        })) continue;
        const riskDist = Math.abs(level.entry - level.sl);

        // CFD Spread Friction & Microstructure Analysis
        const tick = pendingTicks[symbol] || pendingTicks[setup.symbol] || g._tsAutonomousTicks?.[symbol] || g._tsAutonomousTicks?.[setup.symbol];
        const spec = cfg.paperSymbolSpecs?.[symbol] || cfg.paperSymbolSpecs?.[setup.symbol] || specCache.get(symbol)?.spec || {};
        const spreadPrice = extractSpreadPrice(tick, spec);
        const digits = Number(spec.digits || 5);

        // Gatekeeper: Veto trade if spread exceeds max spread tolerance (default 25% of Stop Loss distance)
        if (cfg.vetoExcessiveFriction && !isSpreadAcceptable(spreadPrice, riskDist, cfg.maxSpreadToRisk || 0.25)) {
          notify(cfg, `⚠️ <b>${symbol}</b> | SPREAD VETO | ${spreadPrice} > ${((cfg.maxSpreadToRisk || 0.25) * 100).toFixed(0)}% SL`, `${symbol}:VETO_SPREAD`);
          continue;
        }

        // Standardized Autonomous Mode: Prop-Firm Safe Mode (or direct Custom Portfolio Target Ladder)
        const propTarget = level.skipPropTargetResolver
          ? {
              tpPrice: Number(level.tp || level.targets?.at(-1)?.price),
              targetRR: Number(level.targetRR || 4.0),
              source: setup.entryModel?.name || "Portfolio Ladder",
              landmarkType: "PORTFOLIO_LADDER",
              tf: level.tf,
              compositeScore: setup.opportunityScore || 88,
            }
          : resolveDynamicPropFirmTarget({
              entry: level.entry,
              sl: level.sl,
              dir: setup.dir,
              scenario: setup.scenario,
              horizon: setup.scenario?.id || setup.horizon,
              frames: setup.frames,
              ranges: setup.ranges || setup.brain?.ranges,
              brain: setup.brain,
              htfFvg: setup.brain?.htfFvg,
              htfLiq: setup.brain?.htfLiquidity,
              evidence: level.evidence || setup.evidence,
              targets: level.targets,
              dealingRange: level.dealingRange || setup.dealingRange,
              targetRR: level.targetRR,
              digits,
            });
        const skipResolver = Boolean(level.skipPropTargetResolver || cfg.skipPropTargetResolver);
        const isPureBracket = Boolean(level.pureBracket || level.stagedLevel?.pureBracket || level.evidence?.pureBracket);
        const hasCustomPartialTargets = Boolean(
          !isPureBracket &&
          (level.usePartialExits || level.evidence?.usePartialExits) &&
          Array.isArray(level.targets) &&
          level.targets.length >= 2
        );

        const maxPropCapR = Number(cfg.propMaxTargetRR ?? 2.0);
        const minPropFloorR = Number(cfg.propFirmMinRR ?? 1.25);
        const rawPropRR = Number(propTarget.targetRR) || 1.6;
        const propRR = (hasCustomPartialTargets || skipResolver || isPureBracket)
          ? (riskDist > 0 ? Math.round((Math.abs(Number(level.tp || level.targets?.at(-1)?.price) - level.entry) / riskDist) * 100) / 100 : rawPropRR)
          : Math.round(Math.min(maxPropCapR, Math.max(minPropFloorR, rawPropRR)) * 100) / 100;
        const propTp = (hasCustomPartialTargets || skipResolver || isPureBracket)
          ? Number(level.tp || level.targets?.at(-1)?.price || propTarget.tpPrice)
          : ((propRR !== rawPropRR && riskDist > 0)
              ? Number((level.entry + setup.dir * (riskDist * propRR)).toFixed(digits))
              : Number(propTarget.tpPrice || (level.entry + setup.dir * (riskDist * propRR)).toFixed(digits)));

        const propPartialFraction = Number(cfg.propPartialFraction ?? 0.5);
        const enablePropPartial = !hasCustomPartialTargets && !skipResolver && !isPureBracket && propPartialFraction > 0 && propPartialFraction < 1 && propRR >= 1.4 && (cfg.usePropPartialExits !== false);
        const tp1PartialPrice = riskDist > 0
          ? Number((level.entry + setup.dir * (riskDist * Number(cfg.propTp1R ?? 1.0))).toFixed(digits))
          : propTp;

        const tradeTargets = hasCustomPartialTargets
          ? level.targets
          : isPureBracket
          ? (Array.isArray(level.targets) && level.targets.length > 0
              ? level.targets
              : [{ id: "tp1", price: propTp, fraction: 1.0, rr: propRR, kind: "target", source: propTarget.source, landmarkType: propTarget.landmarkType, tf: propTarget.tf }])
          : enablePropPartial
          ? [
              { id: "tp1", price: tp1PartialPrice, fraction: propPartialFraction, kind: "prop_tp1_lock", source: `Prop ${Number(cfg.propTp1R ?? 1.0)}R Partial + BE`, tf: "M15" },
              { id: "runner", price: propTp, fraction: Number((1 - propPartialFraction).toFixed(2)), kind: "target", source: propTarget.source, landmarkType: propTarget.landmarkType, tf: propTarget.tf },
            ]
          : [{ id: "tp1", price: propTp, fraction: 1.0, kind: "target", source: propTarget.source, landmarkType: propTarget.landmarkType, tf: propTarget.tf }];

        const usePropBracket = !hasCustomPartialTargets && !skipResolver && !isPureBracket && cfg.managementLogic !== "full_structural";
        const trueStructuralTp = usePropBracket
          ? propTp
          : ((Array.isArray(level.targets) && level.targets.length > 0)
              ? Number(level.tp || level.targets.at(-1)?.price || propTp)
              : propTp);
        const trueStructuralRR = (riskDist > 0 && trueStructuralTp)
          ? Math.round((Math.abs(trueStructuralTp - level.entry) / riskDist) * 100) / 100
          : propRR;

        const frictionProp = calculateSpreadFriction({
          dir: setup.dir,
          entryPrice: level.entry,
          slPrice: level.sl,
          tpPrice: trueStructuralTp,
          spread: spreadPrice,
          digits,
        });

        const cleanCanonical = canonOf(setup.symbol || symbol);
        const routingProp = resolveCopierRouting({
          symbol,
          canonicalSymbol: cleanCanonical,
          scenario: setup.scenario,
          tf: level.tf,
          entryModel: setup.entryModel,
          modelId: level.modelId,
          managementLogic: "prop_firm_safe",
        }, cfg.copierProfiles);

        const tradeProp = {
          symbol, canonicalSymbol: cleanCanonical, fingerprint, groupId: null, legId: "prop_firm", legLabel: "Dynamic Structural Target",
          dir: setup.dir, dirLabel: setup.dirLabel, status: "staged", executionMode: cfg.executionMode, isLive: Boolean(cfg.liveTrading),
          ticket: null, orderTicket: null, positionId: null, operation: null, brokerStatus: "not_submitted",
          entryPrice: level.entry, slPrice: level.sl, tpPrice: trueStructuralTp, initialSlPrice: level.sl, initialRiskDistance: riskDist, initialRiskUsd: 0,
          filledPrice: null, targets: tradeTargets, orderType: level.orderType || level.entryOrderType || "limit", tf: level.tf, dealingRange: level.dealingRange,
          thesisId: level.thesisId, ideaId: level.ideaId, targetDOL: level.targetDOL || setup.brain?.targetDOL, modelId: level.modelId,
          confluenceScore: level.confluenceScore,
          positiveScore: level.positiveScore ?? level.confluenceBreakdown?.positiveScore,
          negativeScore: level.negativeScore ?? level.confluenceBreakdown?.negativeScore,
          negativeTags: level.negativeTags || [],
          netCompositeScore: level.netCompositeScore ?? level.zoneScore ?? level.confluenceScore,
          isBlended: Boolean(level.isBlended),
          allocationRpt: level.allocationRpt || 1.0,
          topContenders: setup.topContenders || level.topContenders || [],
          confluenceBreakdown: level.confluenceBreakdown, evidence: level.evidence, partialExits: [], remainingFraction: 1,
          scenario: setup.scenario, horizon: setup.scenario?.id || "day", horizonCode: setup.scenario?.horizonCode || 2,
          stagedPrice: setup.currentPrice, currentPrice: setup.currentPrice, targetRR: trueStructuralRR,
          spreadPrice: frictionProp.spreadPrice, spreadToRiskPct: frictionProp.spreadToRiskPct, isFrictionExcessive: frictionProp.isFrictionExcessive,
          idleRR: frictionProp.idleRR, coveredRR: frictionProp.coveredRR, frictionDragR: frictionProp.frictionDragR, recoveryPct: frictionProp.recoveryPct, brokerLevels: frictionProp.brokerLevels,
          propTarget, targetLandmark: propTarget.source,
          halfTarget: null, fullTp: trueStructuralTp, fullRR: trueStructuralRR,
          slAudit: level.slAudit,
          riskUsd: 0, lotSize: 0, unrealizedR: 0, unrealizedPnl: 0,
          levelDetails: { ...level, fullTp: trueStructuralTp, fullRR: trueStructuralRR, halfTarget: null, tp: trueStructuralTp, rr: trueStructuralRR, propTarget },
          stagedLevel: { ...level, fullTp: trueStructuralTp, fullRR: trueStructuralRR, halfTarget: null, tp: trueStructuralTp, rr: trueStructuralRR, propTarget },
          entryModel: setup.entryModel,
          brainSnapshot: setup.brain, brain: setup.brain, activeTimeSlot: setup.activeTimeSlot, opportunityScore: setup.opportunityScore,
          convictionBreakdown: setup.brain?.convictionBreakdown || setup.convictionBreakdown || null,
          primaryDrag: setup.brain?.primaryDrag || setup.primaryDrag || null,
          magicNumber: routingProp.magicNumber, brokerComment: routingProp.comment, copierRouting: routingProp,
          eligibleAccounts: routingProp.eligibleAccounts, managementLogic: "prop_firm_safe", isPropFirm: true,
          pureBracket: isPureBracket,
          respectCustomTargets: Boolean(level.respectCustomTargets ?? hasCustomPartialTargets ?? isPureBracket),
          usePartialExits: Boolean(hasCustomPartialTargets || (!isPureBracket && (level.usePartialExits || level.evidence?.usePartialExits))),
          createdAt: new Date(p.now()), updatedAt: new Date(p.now()), events: [event("STAGED", hasCustomPartialTargets ? `Qualified Portfolio Market Setup (${setup.entryModel?.name || level.modelId}: 40/30/30 @ 1.5R/2.5R/${propRR}R)` : isPureBracket ? `Qualified Portfolio Market Setup (${setup.entryModel?.name || level.modelId}: Pure Bracket @ ${propRR}R)` : `Qualified structural limit idea (Prop-Firm Safe: ${propTarget.source} @ ${propRR}R)`, p.now())],
        };
        const insProp = await tradesCol.insertOne(tradeProp); tradeProp._id = insProp.insertedId;
        recent.push(tradeProp); stagedCount++;

        if (cfg.executionMode !== "copilot" && cfg.enabled) {
          const armProp = await arm(tradeProp, cfg);
          const isFatalArmVeto = (v) => {
            if (!v) return false;
            if (["TARGET_ALREADY_HIT", "STRUCTURE_INVALIDATED", "INVALID_GEOMETRY", "STOP_ALREADY_BREACHED", "DOL_MISALIGNED"].includes(v.code)) return true;
            if (v.code === "BRAIN_NOT_PERMITTED" && !v.reason?.includes("WAIT_FOR_15M_PULLBACK") && !v.reason?.includes("WAIT_FOR_15M_TRIGGER")) return true;
            return false;
          };
          if (!armProp?.ok && armProp?.vetoes?.some(isFatalArmVeto)) {
            await terminal(tradeProp, "invalidated", armProp.error || "Fatal structural thesis veto on auto-arm");
          }
        }
        }
      }
      invalidateOpenCache();
      changed();
      return { ok: true, scannedCount: scan.totalScanned, stagedCount };
    } catch (err) { return { ok: false, error: err.message }; }
    finally {
      scanRun = false;
      g._tsAutonomousScanning = false;
      if (typeof global.gc === "function") {
        try { global.gc(); } catch {}
      }
      if (pendingRescanReason) {
        const nextReason = pendingRescanReason;
        pendingRescanReason = null;
        p.getConfig().then((latestCfg) => {
          if (latestCfg?.enabled || nextReason === "manual" || nextReason === "force") {
            setTimeout(() => runAutonomousScan(nextReason).catch(() => {}), 100);
          }
        }).catch(() => {});
      }
    }
  }

  async function approveStagedTrade(tradeId) {
    const { tradesCol } = await cols();
    const trade = await tradesCol.findOne({ _id: oid(tradeId) });
    if (!trade || trade.status !== "staged") return { ok: false, error: "Trade is not staged" };
    const cfg = await p.getConfig();
    if (cfg.exhaustedIdeaScope !== "none" && (await getExhaustedTodayFingerprints(tradesCol, p.getStartOfTradingDay(new Date(p.now())))).has(trade.fingerprint)) return { ok: false, error: "Trade idea exhausted for this broker day" };
    const siblings = trade.groupId ? await tradesCol.find({ groupId: trade.groupId, status: "staged" }).toArray() : [trade];
    let lastArmRes = null;
    let armedCount = 0;
    for (const t of siblings) {
      t.executionMode = cfg.executionMode;
      t.isLive = Boolean(cfg.liveTrading);
      await update(t, { executionMode: cfg.executionMode, isLive: Boolean(cfg.liveTrading) });
      lastArmRes = await arm(t, cfg);
      if (!lastArmRes?.ok && lastArmRes?.vetoes?.length) {
        const isTransient = lastArmRes.vetoes.every((v) =>
          ["SESSION", "TIMING", "DEAD_ZONE", "ACCOUNT_STALE", "ACCOUNT_CHANGED", "CAPACITY", "DEAD_ZONE_RESTRICTION", "TIME_SLOT_UNAVAILABLE"].includes(v.code)
        );
        if (isTransient) {
          const initialRiskDistance = t.initialRiskDistance ?? Math.abs(Number(t.entryPrice) - Number(t.initialSlPrice ?? t.slPrice));
          await update(t, {
            status: "armed",
            approvedByTrader: true,
            executionMode: cfg.executionMode,
            isLive: Boolean(cfg.liveTrading),
            initialRiskDistance,
            vetoes: lastArmRes.vetoes,
            expiresAt: new Date(p.now() + getPendingExpiryMs(t, cfg)),
          }, event("ARMED", `Approved by trader; queued waiting for session/capacity (${lastArmRes.vetoes.map(v => v.code).join(", ")})`, p.now()));
          lastArmRes = { ok: true, queued: true };
          armedCount++;
          continue;
        }
        await terminal(t, "invalidated", lastArmRes.error || "Pre-entry thesis invalidated on approval", { vetoes: lastArmRes.vetoes });
      } else if (lastArmRes?.ok) {
        armedCount++;
      }
    }
    if (!lastArmRes?.ok && armedCount === 0) {
      return { ok: false, error: lastArmRes?.error || "Setup invalidated before entry" };
    }
    return { ok: true, armedCount: armedCount || siblings.length };
  }
  async function dismissStagedTrade(tradeId) {
    const { tradesCol } = await cols();
    const trade = await tradesCol.findOne({ _id: oid(tradeId) });
    if (!trade || !["staged", "armed", "pending", "placing", "reconciling", "cancelling"].includes(trade.status)) return { ok: false, error: "Entry already executed or unavailable" };
    const siblings = trade.groupId ? await tradesCol.find({ groupId: trade.groupId, status: { $in: ["staged", "armed", "pending", "placing", "reconciling", "cancelling"] } }).toArray() : [trade];
    for (const t of siblings) {
      if (["cancelling", "reconciling"].includes(t.status)) {
        const ticketToCancel = t.orderTicket || t.ticket;
        if (t.isLive && ticketToCancel) {
          await p.cancelMT5Order({ orderTicket: ticketToCancel, requestId: p.id(), accountLogin: t.brokerAccountLogin }).catch(() => {});
        }
        await terminal(t, "cancelled", "Trader manual resolution", { brokerStatus: "cancelled" });
      } else {
        await cancel(t, "Trader dismissed setup", true);
      }
    }
    return { ok: true, dismissedCount: siblings.length };
  }
  async function closeActiveTrade(tradeId, reason = "Trader manual close", closeSiblings = false) {
    const { tradesCol } = await cols();
    const trade = await tradesCol.findOne({ _id: oid(tradeId) });
    if (!trade) return { ok: false, error: "Trade not found" };
    if (trade.status === "pending") {
      const res = await cancel(trade, reason, true);
      return { ok: true, cancelled: true, ...res };
    }
    if (!store.ACTIVE_STATES.includes(trade.status)) return { ok: false, error: "Trade is not active" };
    const cfg = await p.getConfig();
    const tradesToClose = (closeSiblings && trade.groupId)
      ? await tradesCol.find({ groupId: trade.groupId, status: { $in: store.ACTIVE_STATES } }).toArray()
      : [trade];
    let lastRes = { ok: true, closedCount: tradesToClose.length };
    for (const t of tradesToClose) {
      const risk = initialTradeRisk(t);
      if (!t.initialVolume) await update(t, { initialSlPrice: risk.sl, initialRiskDistance: risk.distance, initialRiskUsd: risk.riskUsd, initialVolume: risk.volume, remainingVolume: risk.volume, remainingFraction: 1 });
      lastRes = await exit(t, cfg, "manual", t.currentPrice, t.remainingVolume, reason, true);
    }
    return { ...lastRes, closedCount: tradesToClose.length };
  }

  async function modifyTradeTarget(tradeId, { targetRR, tpPrice }) {
    const { tradesCol } = await cols();
    const trade = await tradesCol.findOne({ _id: oid(tradeId) });
    if (!trade) return { ok: false, error: "Trade not found" };

    const risk = initialTradeRisk(trade);
    const distance = risk.distance || Math.abs(Number(trade.entryPrice) - Number(trade.slPrice));
    if (!distance || distance <= 0) return { ok: false, error: "Initial risk distance unavailable" };

    let newRR = null;
    let newTp = null;
    const isPropFirm = trade.managementLogic === "prop_firm_safe";

    if (targetRR != null && Number.isFinite(Number(targetRR))) {
      newRR = Math.max(1.0, Number(targetRR));
      newTp = Number((risk.entry + trade.dir * (distance * newRR)).toFixed(trade.symbolSpec?.digits || 5));
    } else if (tpPrice != null && Number.isFinite(Number(tpPrice))) {
      const rawRR = trade.dir * (Number(tpPrice) - risk.entry) / distance;
      if (rawRR <= 0) return { ok: false, error: "Target price must be in trade profit direction" };
      newRR = Math.max(1.0, Math.round(rawRR * 100) / 100);
      newTp = Number((risk.entry + trade.dir * (distance * newRR)).toFixed(trade.symbolSpec?.digits || 5));
    } else {
      return { ok: false, error: "Must specify targetRR or tpPrice" };
    }

    const patch = {
      targetRR: newRR,
      tpPrice: newTp,
      updatedAt: new Date(p.now()),
    };

    if (Array.isArray(trade.targets) && trade.targets.length > 0) {
      const updatedTargets = [...trade.targets];
      const lastIdx = updatedTargets.length - 1;
      updatedTargets[lastIdx] = { ...updatedTargets[lastIdx], price: newTp };
      patch.targets = updatedTargets;
    }

    let brokerResult = null;
    if (trade.isLive && trade.ticket && store.ACTIVE_STATES.includes(trade.status)) {
      try {
        brokerResult = await p.modifyMT5Order({
          ticket: trade.ticket,
          sl: trade.slPrice,
          tp: newTp,
          requestId: p.id(),
          accountLogin: trade.brokerAccountLogin,
        });
      } catch (e) { return { ok: false, pending: true, error: e.message }; }
      if (!brokerResult?.ok) return { ok: false, pending: brokerResult?.ambiguous === true, error: brokerResult?.error || brokerResult?.message || "Broker rejected target modification" };
    }

    await tradesCol.updateOne({ _id: trade._id }, { $set: patch, $push: { events: event("TARGET_MODIFIED", `Target modified to ${newRR}R @ ${newTp}`, p.now()) } });
    Object.assign(trade, patch);
    invalidateOpenCache();
    changed();
    return { ok: true, tradeId, targetRR: newRR, tpPrice: newTp, broker: brokerResult };
  }

  function stop() {
    pendingTicks = {};
    pendingRescanReason = null;
    scanRun = false;
    tickRun = null;
    snapshot = null;
  }

  return { autonomousOnTicks, runAutonomousScan, approveStagedTrade: (...args) => serialize(() => approveStagedTrade(...args)), dismissStagedTrade: (...args) => serialize(() => dismissStagedTrade(...args)), closeActiveTrade: (...args) => serialize(() => closeActiveTrade(...args)), modifyTradeTarget: (...args) => serialize(() => modifyTradeTarget(...args)), pollBroker, refreshBrokerState, guard, reconcile, stop };
}

export function getEngine(forceNew = false) {
  if (forceNew || !g._tsAutonomousEngine) g._tsAutonomousEngine = createAutonomousEngine();
  return g._tsAutonomousEngine;
}
export const autonomousOnTicks = (...args) => getEngine().autonomousOnTicks(...args);
export const runAutonomousScan = (reason) => getEngine(reason === "manual").runAutonomousScan(reason);
export const approveStagedTrade = (...args) => getEngine().approveStagedTrade(...args);
export const dismissStagedTrade = (...args) => getEngine().dismissStagedTrade(...args);
export const closeActiveTrade = (...args) => getEngine().closeActiveTrade(...args);
export const modifyTradeTarget = (...args) => getEngine().modifyTradeTarget(...args);
export const pollBroker = (...args) => getEngine().pollBroker(...args);

let symbolsAt = 0;
export async function getAutonomousTickSymbols() {
  const cfg = await store.getConfig().catch(() => null);
  if (!cfg?.enabled) {
    g._tsAutonomousSymbols = new Set();
    return [];
  }
  if (Date.now() - symbolsAt > 10000 || !g._tsAutonomousSymbols) {
    const { tradesCol } = await store.autonomousCols();
    const open = await tradesCol.find({ status: { $in: store.OPEN_STATES } }, { projection: { symbol: 1 } }).toArray();
    g._tsAutonomousSymbols = new Set(open.map((t) => t.symbol));
    symbolsAt = Date.now();
  }
  return [...g._tsAutonomousSymbols];
}

export async function startAutonomousLoop() {
  if (g._tsAutonomousStarted) return;
  try {
    const cfg = await store.getConfig();
    if (!cfg?.enabled) {
      console.log("[autonomous engine] Config.enabled is false; autonomous background loop will NOT start.");
      g._tsAutonomousStarted = false;
      return;
    }
    g._tsAutonomousStarted = true;
    console.log("[autonomous engine] Starting autonomous background loops (scan 5m, adaptive broker poll)...");

    const scan = async () => {
      try {
        const currentCfg = await store.getConfig();
        if (currentCfg?.enabled) {
          await runAutonomousScan("interval");
        } else {
          stopAutonomousLoop();
        }
      } catch (err) {
        console.error("[autonomous scan loop error]", err?.message || err);
      }
    };

    let pollTimeout = null;
    const scheduleNextPoll = (delayMs) => {
      if (!g._tsAutonomousStarted) return;
      if (pollTimeout) clearTimeout(pollTimeout);
      pollTimeout = setTimeout(async () => {
        try {
          const currentCfg = await store.getConfig();
          if (!currentCfg?.enabled) {
            stopAutonomousLoop();
            return;
          }
          const nextInterval = await getEngine().pollBroker();
          const effectiveDelay = Number.isFinite(nextInterval) ? nextInterval : 5000;
          scheduleNextPoll(effectiveDelay);
        } catch (err) {
          console.warn("[autonomous broker poll]", err?.message || err);
          scheduleNextPoll(5000);
        }
      }, delayMs);
      g._tsAutonomousPollTimer = pollTimeout;
    };

    const scheduleNextScan = (delayMs = null) => {
      if (!g._tsAutonomousStarted) return;
      if (g._tsAutonomousScanTimer) {
        clearTimeout(g._tsAutonomousScanTimer);
        clearInterval(g._tsAutonomousScanTimer);
      }

      let effectiveDelay = delayMs;
      if (!effectiveDelay) {
        const scheduleInfo = getAdaptiveScheduleWindow(new Date(), cfg);
        effectiveDelay = scheduleInfo.effectiveIntervalMin * 60_000;
        console.log(`[autonomous engine] Next scan scheduled in ${scheduleInfo.effectiveIntervalMin}m [${scheduleInfo.activeSessionName}]`);
      }

      g._tsAutonomousScanTimer = setTimeout(async () => {
        try {
          const currentCfg = await store.getConfig();
          if (currentCfg?.enabled) {
            await scan();
          } else {
            stopAutonomousLoop();
            return;
          }
        } catch (err) {
          console.error("[autonomous scan schedule error]", err?.message || err);
        } finally {
          const updatedCfg = await store.getConfig().catch(() => cfg);
          const nextSchedule = getAdaptiveScheduleWindow(new Date(), updatedCfg);
          scheduleNextScan(nextSchedule.effectiveIntervalMin * 60_000);
        }
      }, effectiveDelay);
    };

    if (g._tsAutonomousInitialScanTimer) clearTimeout(g._tsAutonomousInitialScanTimer);
    if (g._tsAutonomousScanTimer) {
      clearInterval(g._tsAutonomousScanTimer);
      clearTimeout(g._tsAutonomousScanTimer);
      g._tsAutonomousScanTimer = null;
    }
    if (g._tsAutonomousPollTimer) {
      clearInterval(g._tsAutonomousPollTimer);
      clearTimeout(g._tsAutonomousPollTimer);
      g._tsAutonomousPollTimer = null;
    }

    g._tsAutonomousInitialScanTimer = setTimeout(async () => {
      await scan().catch(() => {});
      const initialCfg = await store.getConfig().catch(() => cfg);
      const initialSchedule = getAdaptiveScheduleWindow(new Date(), initialCfg);
      scheduleNextScan(initialSchedule.effectiveIntervalMin * 60_000);
    }, 18000);

    g._tsRescheduleScan = (delayMs = null) => {
      if (!g._tsAutonomousStarted) return;
      scheduleNextScan(delayMs);
    };

    scheduleNextPoll(2000);
  } catch (err) {
    console.error("[autonomous startAutonomousLoop error]", err);
  }
}

export function stopAutonomousLoop() {
  console.log("[autonomous engine] Master Stop: completely stopping all background loops, scans, and broker polling (0 calculations, 0 data requests).");
  g._tsAutonomousStarted = false;
  g._tsAutonomousScanning = false;
  g._tsRescheduleScan = null;

  if (g._tsAutonomousInitialScanTimer) {
    clearTimeout(g._tsAutonomousInitialScanTimer);
    g._tsAutonomousInitialScanTimer = null;
  }
  if (g._tsAutonomousScanTimer) {
    clearTimeout(g._tsAutonomousScanTimer);
    clearInterval(g._tsAutonomousScanTimer);
    g._tsAutonomousScanTimer = null;
  }
  if (g._tsAutonomousPollTimer) {
    clearInterval(g._tsAutonomousPollTimer);
    clearTimeout(g._tsAutonomousPollTimer);
    g._tsAutonomousPollTimer = null;
  }

  g._tsAutonomousSymbols = new Set();
  const engine = g._tsAutonomousEngine;
  if (engine && typeof engine.stop === "function") {
    engine.stop();
  }
  if (typeof g._tsInvalidateAutonomousRouteCache === "function") {
    try { g._tsInvalidateAutonomousRouteCache(); } catch {}
  }
}

