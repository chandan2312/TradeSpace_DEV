// lib/autonomous/deepHistoryCache.js
//
// Incremental Deep-History Ring Cache for Live Modern Adaptive V2 Portfolio Models:
//   - Warm-up once per cold process: paginates MT5 POST /rates (`count <= 5000`, `offset`) up to
//     ~8,000 M5 bars (~25 RTH days) and ~35,000 M1 bars (~25 days).
//   - On every subsequent 5m scan: stitches only the newest recent bars onto the ring cache (O(240)).
//   - In Replay / Golden Digital Twin mode (`cfg.isReplay` or already deep frames): zero-cost pass-through.

import { bridge } from "../bridge.js";
import { toBrokerSymbol } from "../symbols/mapping.js";
import { brokerTimestampToUtcMs } from "../time.js";
import { FRAME_SPEC } from "../bias/data.js";
import { MODERN_ADAPTIVE_V2_IDS } from "./modernAdaptiveV2.js";

const g = globalThis;
const DEEP_CACHE = (g._tsModernDeepBarsCache ||= new Map());

const TARGET_BARS = {
  M5: 8000,   // ~27 trading days (~1,800+ RTH bars for 1,560-bar OLS pair window)
  M1: 35000,  // ~25 trading days (~20d ToD volatility buckets & gap std)
};
const MAX_KEEP = {
  M5: 9000,
  M1: 38000,
};
const PAGE_SIZE = 5000;

export function hasModernAdaptiveV2Enabled(cfg = {}) {
  return MODERN_ADAPTIVE_V2_IDS.some((id) => {
    if (cfg?.portfolioModels && id in cfg.portfolioModels) {
      return cfg.portfolioModels[id] !== false;
    }
    if (cfg?.enabledModels && id in cfg.enabledModels) {
      return cfg.enabledModels[id] !== false;
    }
    return true;
  });
}

function normalizeBridgeBars(rawBars, tf, nowMs) {
  const tfSec = FRAME_SPEC[tf]?.seconds || 60;
  const out = [];
  for (const b of rawBars || []) {
    const tMs = brokerTimestampToUtcMs(b.t ?? b.time, { brokerTimeZone: "Europe/Athens" });
    if (!Number.isFinite(tMs)) continue;
    const t = Math.floor(tMs / 1000);
    const closeTime = t + tfSec;
    if (nowMs > 0 && closeTime * 1000 > nowMs + 60_000) continue;
    const open = Number(b.o ?? b.open);
    const high = Number(b.h ?? b.high);
    const low = Number(b.l ?? b.low);
    const close = Number(b.c ?? b.close);
    if (![open, high, low, close].every((x) => Number.isFinite(x) && x > 0) || high < low) continue;
    out.push({
      t,
      time: t,
      closeTime,
      open,
      high,
      low,
      close,
      v: Number(b.tick_volume ?? b.v ?? 0),
      closed: true,
      timestampSemantics: "UTC_INSTANT",
    });
  }
  return out;
}

function mergeBars(existing = [], incoming = [], maxLen = 38000) {
  const map = new Map();
  for (const b of existing) map.set(b.t, b);
  for (const b of incoming) map.set(b.t, b);
  const sorted = [...map.values()].sort((a, b) => a.t - b.t);
  return sorted.length > maxLen ? sorted.slice(-maxLen) : sorted;
}

async function fetchRatesChunk(symbol, tf, count, offset, fetchRates) {
  if (typeof fetchRates === "function") {
    return await fetchRates(symbol, tf, count, offset);
  }
  return await bridge(
    "POST",
    "/rates",
    { sym: toBrokerSymbol(symbol), timeframe: tf, count, offset },
    { timeoutMs: 15_000 }
  );
}

async function ensureTfDeepBars({ canonical, symbol, tf, existingBars = [], cfg, nowMs }) {
  const target = TARGET_BARS[tf] || 5000;
  const maxKeep = MAX_KEEP[tf] || target;
  if (existingBars.length >= target * 0.9) {
    return existingBars;
  }

  const key = `${canonical}:${tf}`;
  let cached = DEEP_CACHE.get(key) || [];
  if (existingBars.length) {
    cached = mergeBars(cached, existingBars, maxKeep);
  }

  // Warm-up paginate only if cache depth is still below minimum needed
  if (cached.length < Math.min(target * 0.8, tf === "M5" ? 5000 : 22000)) {
    let offset = 0;
    let oldestSeen = Infinity;
    const maxPages = Math.ceil(target / 4800) + 1;
    for (let page = 0; page < maxPages; page++) {
      const res = await fetchRatesChunk(symbol, tf, PAGE_SIZE, offset, cfg.fetchRates).catch(() => null);
      if (!res?.ok || !Array.isArray(res.bars) || res.bars.length === 0) break;
      const norm = normalizeBridgeBars(res.bars, tf, nowMs);
      if (!norm.length) break;
      const pageOldest = norm[0].t;
      cached = mergeBars(cached, norm, maxKeep);
      if (pageOldest >= oldestSeen || cached.length >= target || res.bars.length < PAGE_SIZE * 0.8) {
        break;
      }
      oldestSeen = pageOldest;
      offset += PAGE_SIZE - 50; // 50-bar overlap prevents edge gaps
    }
  } else {
    // Incremental top-up of newest bars if existingBars was shorter than recent TTL window
    const latestCachedT = cached.at(-1)?.t || 0;
    const tfSec = FRAME_SPEC[tf]?.seconds || 60;
    if (nowMs / 1000 - latestCachedT > tfSec * 2 && existingBars.length < 100) {
      const res = await fetchRatesChunk(symbol, tf, 320, 0, cfg.fetchRates).catch(() => null);
      if (res?.ok && Array.isArray(res.bars)) {
        cached = mergeBars(cached, normalizeBridgeBars(res.bars, tf, nowMs), maxKeep);
      }
    }
  }

  if (cached.length) {
    DEEP_CACHE.set(key, cached);
    return cached;
  }
  return existingBars;
}

export async function hydrateDeepHistoryForPortfolio({ gathered, universe, cfg, now }) {
  if (cfg?.isReplay || cfg?.offline || !hasModernAdaptiveV2Enabled(cfg)) {
    return;
  }
  const nowMs = now instanceof Date ? now.getTime() : Number(now || Date.now());
  const jobs = [];
  for (const [canonical, frames] of gathered.entries()) {
    if (!["SP500", "DJ30", "NAS100", "XAUUSD"].includes(canonical) || !frames) continue;
    const symbol = universe.get(canonical) || canonical;
    const needTfs = ["SP500", "DJ30"].includes(canonical) ? ["M5", "M1"] : ["M1"];
    for (const tf of needTfs) {
      jobs.push(
        ensureTfDeepBars({
          canonical,
          symbol,
          tf,
          existingBars: frames[tf] || [],
          cfg,
          nowMs,
        }).then((deepBars) => {
          if (deepBars?.length) frames[tf] = deepBars;
        }).catch(() => {})
      );
    }
  }
  await Promise.all(jobs);
}
