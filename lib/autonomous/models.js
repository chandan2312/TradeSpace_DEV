// Strict causal Retail Trap entry models. A model is eligible only after its complete
// chronological sequence exists in closed bars (Retail Bait -> Retail Confirmation ->
// Institutional Counter-Displacement -> Passive Limit Anchor); ZERO lookahead.
import { confirmedFractals, displacementAt, detectPDArrays } from "../bias/institutional.js";
import { equalClusters, liquidityMap, detectCausalRetailBaitMap } from "../bias/liquidity.js";
import { findCausalTrendlines } from "../bias/buildup.js";
import { avgRange } from "../patterns/core.js";
import { getEetTime, getEetDayOfWeek, getCurrentTimeSlot, getStartOfTradingDay, isTradingPermittedNow } from "./timeslots.js";
import { canonOf } from "./symbols.js";
import { FRAME_SPEC, normalizeClosedBars } from "../bias/data.js";
import { evaluateEntryModelDecisionEngine } from "./entryDecisionEngine.js";
import { calculateStructuralStopLoss } from "./slEngine.js";

export const ENTRY_MODEL_DEFINITIONS = {
  RETAIL_TRAP_INDUCEMENT: {
    id: "retail_trap_inducement",
    name: "Retail Trap: S/R & EQH/EQL Sweep",
    badge: "S/R Trap",
    description: "M5/M15 EQH/EQL bait → retail pin bounce confirmation → counter-displacement FVG proximal limit targeting retail stops (55% TP1 + BE, 25% TP2) + HTF DOL runner (20%).",
  },
  RETAIL_TRAP_TRENDLINE: {
    id: "retail_trap_trendline",
    name: "Retail Trap: Trendline Liquidity",
    badge: "Trendline Trap",
    description: "Macro-aligned causal 3+ touch retail trendline bounce (non-Asian) → confirmation stops → counter-displacement FVG proximal limit (55% TP1 + BE, 25% TP2) + HTF DOL runner (20%).",
  },
  RETAIL_TRAP_BREAKOUT: {
    id: "retail_trap_breakout",
    name: "Retail Trap: Breakout & Session Fakeout",
    badge: "Breakout Trap",
    description: "Decisive retail breakout close beyond EQH/EQL → violent counter-displacement snap-back inside range → FVG proximal limit (55% TP1 + BE, 25% TP2) + HTF DOL runner (20%).",
  },
  RETAIL_TRAP_SHALLOW_PDA: {
    id: "retail_trap_shallow_pda",
    name: "Retail Trap: Shallow FVG Inducement",
    badge: "Inducement Trap",
    description: "Retail enters a shallow trigger-TF FVG ahead of untouched HTF POI or counter to D1/H4+H1 flow → counter-displacement FVG proximal limit (55% TP1 + BE, 25% TP2) + opposing HTF draw (20%).",
  },
};

export const RETAIL_TRAP_MODEL_IDS = new Set(Object.values(ENTRY_MODEL_DEFINITIONS).map((d) => d.id));

export function isRetailTrapModel(modelId) {
  const id = String(modelId || "").toLowerCase().trim();
  return RETAIL_TRAP_MODEL_IDS.has(id) || id.startsWith("retail_trap_");
}

const BREAKDOWN_WEIGHTS = {
  // Positive Confluence Factors
  dolAlignment: 25,
  premiumDiscount: 20,
  displacement: 20,
  retracementQuality: 15,
  killzone: 15,
  smt: 10,
  htfPdArray: 10,
  // Negative Friction & Hazard Deductions
  opposingFriction: -10,
  velocityDrag: -14,
  staleAge: -8,
  runwayExhaustion: -10,
  spreadDrag: -6,
  macroHeadwind: -15,
  timingLull: -15,
};

const finite = (value) => value != null && Number.isFinite(Number(value));
const timeOf = (b) => Number(b?.time ?? b?.t) * (Number(b?.time ?? b?.t) < 1e11 ? 1000 : 1);
const side = (dir, a, b) => (dir === 1 ? a > b : a < b);
const opposite = (dir, a, b) => (dir === 1 ? a < b : a > b);
const confirmedRange = (r) => Boolean(r && finite(r.high) && finite(r.low) && r.high > r.low);

export function symbolUnits(symbol, config = {}) {
  const meta = config.symbolMeta?.[symbol] || config.symbolMeta?.[canonOf(symbol)] || config.brokerMeta?.[symbol] || config.symbolMeta || {};
  const canonical = canonOf(symbol);
  const category = /^(US30|NAS100|US500|GER40|UK100|JP225)/.test(canonical) ? "index" : /^(XAUUSD|XAGUSD)/.test(canonical) ? "metal" : /^(BTC|ETH)/.test(canonical) ? "crypto" : /^[A-Z]{6}$/.test(canonical) ? "fx" : "unknown";
  const canonicalPip = category === "fx" ? (canonical.endsWith("JPY") ? 0.01 : 0.0001) : canonical === "XAUUSD" ? 0.1 : canonical === "XAGUSD" ? 0.01 : category === "index" || category === "crypto" ? 1 : null;
  const pip = Number(meta.pipSize ?? meta.pip ?? meta.analysisUnit ?? canonicalPip);
  const point = Number(meta.point ?? meta.pointSize ?? meta.tickSize ?? (meta.digits != null ? 10 ** -Number(meta.digits) : canonicalPip));
  const spread = Number(config.spreadPrice ?? meta.spreadPrice ?? (finite(meta.spreadPoints) ? meta.spreadPoints * point : 0));
  const defaultDigits = category === "fx" ? (canonical.endsWith("JPY") ? 3 : 5) : category === "metal" ? (canonical === "XAUUSD" ? 2 : 3) : category === "crypto" ? 2 : category === "index" ? 1 : 4;
  const digits = meta.digits != null ? Number(meta.digits) : defaultDigits;
  return { category, pip: pip > 0 ? pip : null, point: point > 0 ? point : null, spread: Math.max(0, spread), unitLabel: category === "fx" ? "pip" : "price point", source: meta.point || meta.pipSize ? "broker_metadata" : "canonical_analysis_only", name: meta.name || symbol, digits };
}

export function formatPrice(price, units) {
  if (!finite(price)) return price;
  const digits = units?.digits ?? 5;
  return Number(Number(price).toFixed(digits));
}

export function getFrameBars(frames, tf) {
  if (!frames) return [];
  if (frames[tf]?.length) return frames[tf];
  const map = {
    "15M": "M15", "M15": "15M",
    "5M": "M5", "M5": "5M",
    "30M": "M30", "M30": "30M",
    "1H": "H1", "H1": "1H",
    "4H": "H4", "H4": "4H",
    "1D": "D1", "D1": "1D",
  };
  const alt = map[tf];
  if (alt && frames[alt]?.length) return frames[alt];
  return [];
}

function barsFor(frames, scenario) {
  const sId = String(scenario?.id || "").toLowerCase();
  if (sId === "scalp") {
    return getFrameBars(frames, "M5").length ? getFrameBars(frames, "M5") : (getFrameBars(frames, "M15").length ? getFrameBars(frames, "M15") : getFrameBars(frames, "M30"));
  }
  if (sId === "swing") {
    return getFrameBars(frames, "H4").length ? getFrameBars(frames, "H4") : (getFrameBars(frames, "D1").length ? getFrameBars(frames, "D1") : getFrameBars(frames, "H1"));
  }
  return getFrameBars(frames, "M15").length ? getFrameBars(frames, "M15") : getFrameBars(frames, "H1");
}

const LRU_MAX = 256;
const _pdaMemo = new Map();
const _fractalMemo = new Map();
const _tlMemo = new Map();

function lruGet(map, key) {
  if (!map.has(key)) return undefined;
  const v = map.get(key);
  map.delete(key);
  map.set(key, v);
  return v;
}
function lruSet(map, key, val) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= LRU_MAX) map.delete(map.keys().next().value);
  map.set(key, val);
  return val;
}
function barsMemoKey(bars, tag) {
  const len = bars?.length || 0;
  if (!len) return `${tag}:0`;
  const first = bars[0];
  const last = bars[len - 1];
  return `${tag}:${len}:${first?.time}:${first?.open}:${last?.time}:${last?.close}`;
}

function getCachedPd(bars, tf) {
  const key = barsMemoKey(bars, tf);
  let pd = lruGet(_pdaMemo, key);
  if (!pd) {
    pd = detectPDArrays(bars, { tf });
    lruSet(_pdaMemo, key, pd);
  }
  return pd;
}

function getCachedFractals(bars, width, tag) {
  const key = barsMemoKey(bars, `${tag}:${width}`);
  let res = lruGet(_fractalMemo, key);
  if (!res) {
    res = confirmedFractals(bars, width) || {};
    lruSet(_fractalMemo, key, res);
  }
  return res;
}

function getCachedTrendlines(bars, atr, maxIdx, lookback, tfLabel) {
  const key = `${barsMemoKey(bars, tfLabel)}:${maxIdx}:${lookback}:${Number(atr).toFixed(6)}`;
  let res = lruGet(_tlMemo, key);
  if (!res) {
    res = findCausalTrendlines(bars, atr, { maxIdx, lookback }) || [];
    lruSet(_tlMemo, key, res);
  }
  return res;
}

function freshPda(frames, tf, dir, cachedPd = null) {
  const bars = getFrameBars(frames, tf);
  if (!bars?.length && !cachedPd) return { fvgs: [], orderBlocks: [], ifvgs: [], breakers: [] };
  const pd = cachedPd || getCachedPd(bars, tf);
  const eligible = (z) => z && z.dir === dir && z.eligible !== false && ["VIRGIN", "PARTIALLY_MITIGATED", "RESPECTED"].includes(String(z.state || "").toUpperCase()) && finite(z.top) && finite(z.bottom);
  const eligibleIfvgs = (pd?.ifvgs || []).filter((z) => z && z.dir === dir && !["INVALIDATED", "RECLAIMED"].includes(String(z.state || "").toUpperCase()) && finite(z.top) && finite(z.bottom));
  return {
    fvgs: (pd?.fvgs || pd?.fvg || []).filter(eligible),
    orderBlocks: (pd?.orderBlocks || pd?.obs || []).filter(eligible),
    breakers: (pd?.breakers || []).filter((z) => z && z.dir === dir && finite(z.top) && finite(z.bottom)),
    ifvgs: eligibleIfvgs,
    all: pd,
  };
}

const bornAt = (z) => Number(z.born ?? z.i ?? z.formationIndex);
const ceUntouched = (z, bars) => !bars.slice(bornAt(z) + 1).some((b) => (z.dir === 1 ? b.low <= z.ce : b.high >= z.ce));
const liveTarget = (z) => z && z.causal !== false && z.consumed !== true && !["swept", "broken", "consumed", "invalidated", "fully_mitigated"].includes(String(z.state || "").toLowerCase());

const alignedTargetSide = (target, dir) => {
  if (!target) return false;
  if (target.direction != null && target.direction !== dir) return false;
  if (target.side != null && (target.side === 1 || target.side === -1) && target.side !== dir) return false;
  if (target.targetSide != null) {
    const s = String(target.targetSide).toUpperCase();
    if (dir === 1 && !["BSL", "BUY", "LONG", "UP", "HIGH", "ABOVE"].includes(s)) return false;
    if (dir === -1 && !["SSL", "SELL", "SHORT", "DOWN", "LOW", "BELOW"].includes(s)) return false;
  }
  return true;
};

function majorLevels(frames, now) {
  const levels = [];
  const today = getStartOfTradingDay(new Date(now));
  const d1 = getFrameBars(frames, "D1");
  const previous = d1.filter((b) => (b.closeTime ? b.closeTime * 1000 : timeOf(b) + 86400000) <= today).at(-1);
  if (previous) {
    const confirmationTime = previous.closeTime ?? previous.time + 86400;
    levels.push(
      { id: `PDH:${previous.time}`, name: "PDH", price: previous.high, side: 1, confirmationTime, major: true },
      { id: `PDL:${previous.time}`, name: "PDL", price: previous.low, side: -1, confirmationTime, major: true }
    );
  }
  const m15 = getFrameBars(frames, "M15");
  const groups = new Map();
  const sessions = [{ name: "ASIA", start: 120, end: 480 }, { name: "LONDON", start: 600, end: 900 }, { name: "NY", start: 900, end: 1380 }];
  for (const b of m15) {
    const minute = getEetTime(new Date(timeOf(b))).totalMinutes;
    const session = sessions.find((s) => minute >= s.start && minute < s.end);
    if (!session) continue;
    const day = getStartOfTradingDay(new Date(timeOf(b)));
    const key = `${day}:${session.name}`;
    if (!groups.has(key)) groups.set(key, { session, day, bars: [] });
    groups.get(key).bars.push(b);
  }
  for (const [key, group] of groups) {
    const last = group.bars.at(-1);
    const closedMinute = getEetTime(new Date((last.closeTime ?? last.time + 900) * 1000)).totalMinutes;
    const expected = (group.session.end - group.session.start) / 15;
    if (group.bars.length !== expected || getEetTime(new Date(timeOf(group.bars[0]))).totalMinutes !== group.session.start ||
      group.bars.some((b, i) => i && b.time - group.bars[i - 1].time !== 900)) continue;
    if (closedMinute !== group.session.end || (last.closeTime ?? last.time + 900) * 1000 > now) continue;
    const confirmationTime = last.closeTime ?? last.time + 900;
    levels.push(
      { id: `${key}:HIGH`, name: `${group.session.name} High`, price: Math.max(...group.bars.map((b) => b.high)), side: 1, confirmationTime, major: true, session: group.session.name },
      { id: `${key}:LOW`, name: `${group.session.name} Low`, price: Math.min(...group.bars.map((b) => b.low)), side: -1, confirmationTime, major: true, session: group.session.name }
    );
  }
  return levels;
}

function unconsumedLevel(level, bars) {
  return liveTarget(level) && !bars.some((b) => b.time > level.confirmationTime && (level.side === 1 ? b.high >= level.price : b.low <= level.price));
}

function externalLevels(frames, ranges, targetDOL, brain, dir, entry) {
  const out = [];
  const push = (id, price, kind, source, tf) => {
    if (finite(price) && side(dir, Number(price), entry)) out.push({ id, price: Number(price), kind, source, tf });
  };
  if (targetDOL?.price != null && liveTarget(targetDOL) && alignedTargetSide(targetDOL, dir)) push(targetDOL.id || "dol", targetDOL.price, "DOL", targetDOL.name || "draw on liquidity", targetDOL.tf);
  const map = ranges?.ranges || ranges || {};
  for (const tf of ["M15", "H1", "H4", "D1"]) {
    const r = map[tf];
    const anchor = dir > 0 ? r?.highAnchor : r?.lowAnchor;
    const price = dir > 0 ? r?.high : r?.low;
    const bars = getFrameBars(frames, tf);
    if (confirmedRange(r) && finite(price) && bars?.length && anchor?.confirmationTime != null &&
      unconsumedLevel({ price, side: dir, confirmationTime: anchor.confirmationTime }, bars)) {
      push(`${r.id}:${dir}`, price, tf === "M15" || tf === "H1" ? "internal" : "external", "protected dealing-range extreme", tf);
    }
  }
  for (const pool of [
    ...(brain?.htfLiquidity?.pools?.bsl || []), ...(brain?.htfLiquidity?.pools?.ssl || []),
    ...(brain?.liquidity?.draws?.above || []), ...(brain?.liquidity?.draws?.below || []),
  ]) if (liveTarget(pool) && alignedTargetSide(pool, dir)) push(pool.id || pool.name || `pool_${out.length}`, pool.price, "external", pool.name || "liquidity pool", pool.tf);
  return out;
}

function computeFastAtr(bars, len = 14) {
  const n = bars?.length ?? 0;
  if (n < 2) return 1.0;
  const slice = bars.slice(Math.max(0, n - (len + 1)), n);
  let sum = 0;
  for (let k = 1; k < slice.length; k++) {
    const pClose = slice[k - 1].close;
    sum += Math.max(slice[k].high - slice[k].low, Math.abs(slice[k].high - pClose), Math.abs(slice[k].low - pClose));
  }
  return slice.length > 1 ? sum / (slice.length - 1) : (avgRange(bars) || 1.0);
}

function buildHtfPoiCache({ frames, ranges, brain, dir, atr, scanMemo = null }) {
  const out = [];
  // Restrict HTF POI anchors strictly to D1 and H4 virgin PDAs and dealing-range extremes.
  const tfSpecs = [
    { label: "D1", sec: 86400 },
    { label: "H4", sec: 14400 },
  ];
  for (const { label, sec } of tfSpecs) {
    const raw = getFrameBars(frames, label);
    if (!Array.isArray(raw) || raw.length < 6) continue;
    const htfAtr = avgRange(raw) || atr;
    let pd = scanMemo?.htfPdByTf?.[label];
    if (!pd) {
      pd = detectPDArrays(raw, { tf: label });
      if (scanMemo?.htfPdByTf) scanMemo.htfPdByTf[label] = pd;
    }
    const zones = [
      ...(pd?.orderBlocks || []).filter((z) => z.dir === dir && String(z.state || "").toUpperCase() === "VIRGIN"),
      ...(pd?.fvgs || []).filter((z) => z.dir === dir && String(z.state || "").toUpperCase() === "VIRGIN"),
      ...(pd?.ifvgs || []).filter((z) => z.dir === dir && ["ACTIVE", "VIRGIN"].includes(String(z.state || "").toUpperCase())),
    ];
    for (const z of zones) {
      const top = Math.max(z.top, z.bottom);
      const bottom = Math.min(z.top, z.bottom);
      out.push({
        tf: label,
        tfSec: sec,
        kind: z.kind || z.type || "HTF_PD_ARRAY",
        top,
        bottom,
        price: z.ce ?? z.mt ?? (top + bottom) / 2,
        bornTime: Math.max(z.bornTime ?? 0, z.inversionTime ?? 0, z.confirmationTime ?? 0),
        tol: Math.min(atr * 0.75, htfAtr * 0.18),
        htfAtr,
        triggerAtr: atr,
      });
    }
    const r = ranges?.ranges?.[label] || ranges?.[label] || (label === "H4" ? brain?.dealingRange : null);
    if (r && finite(r.high) && finite(r.low) && r.high > r.low) {
      const ext = dir === -1 ? Number(r.high) : Number(r.low);
      out.push({
        tf: label,
        tfSec: sec,
        kind: `${label}_DEALING_RANGE_EXTREME`,
        top: ext,
        bottom: ext,
        price: ext,
        bornTime: 0,
        tol: Math.min(atr * 0.85, htfAtr * 0.22),
        htfAtr,
        triggerAtr: atr,
        isRangeExtreme: true,
      });
    }
  }
  return out;
}

function matchCachedHtfPoi(poiCache, trapPeak, trapTime, dir) {
  for (const poi of poiCache || []) {
    if (poi.bornTime > trapTime) continue;
    const maxOvershoot = Math.min((poi.triggerAtr || poi.htfAtr) * 0.90, poi.htfAtr * 0.25);
    const hit = dir === -1
      ? (trapPeak >= poi.bottom - poi.tol && trapPeak <= poi.top + maxOvershoot)
      : (trapPeak <= poi.top + poi.tol && trapPeak >= poi.bottom - maxOvershoot);
    if (hit) return { matched: true, poi };
  }
  return { matched: false, poi: null };
}

const EET_MD_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Athens", month: "2-digit", day: "2-digit" });
function isHolidayThinLiquidityWindow(now) {
  const parts = EET_MD_FMT.format(new Date(now));
  return parts >= "12-20" || parts <= "01-02";
}

function buildRetailTrapTargets({ entry, risk, dir, retailStopsPrice, ranges, targetDOL, brain, frames, config, units, minTp1RR, minRunnerRR }) {
  if (!(risk > 0) || !finite(retailStopsPrice) || !side(dir, retailStopsPrice, entry)) return null;
  const rawRetailPx = formatPrice(retailStopsPrice, units);
  const rawTp1RR = Math.abs(rawRetailPx - entry) / risk;
  const reqTp1RR = Number(minTp1RR ?? 0.62);
  if (rawTp1RR < reqTp1RR - 0.02) return null;

  // Prop-firm passing calibration: keep TP1 realistically reachable (0.62R - 0.68R) so BE @ 0.70R + 55% partial banks lock 60-65%+ WR.
  // If raw S_retail sits further out (> 0.68R), bank TP1 @ 0.68R + BE and carry S_retail as a TP2 liquidity milestone.
  const cappedTp1RR = Math.min(rawTp1RR, Number(config.retailTrapMaxTp1RR ?? 0.68));
  const tp1Price = rawTp1RR > cappedTp1RR
    ? formatPrice(entry + dir * (risk * cappedTp1RR), units)
    : rawRetailPx;
  const tp1Dist = Math.abs(tp1Price - entry);

  const targetSide = dir === 1 ? "BSL" : "SSL";
  const minStepPastTp1 = Math.max(risk * 0.25, units.point ? units.point * 10 : tp1Dist * 0.15);
  const beyondTp1 = (px) => finite(px) && side(dir, Number(px), tp1Price) && Math.abs(Number(px) - tp1Price) >= minStepPastTp1;

  const evalM15 = getFrameBars(frames, "M15");
  let cachedMajor = config?._scanMemo?.majorLevels;
  if (!cachedMajor) {
    cachedMajor = majorLevels(frames, config.now ?? Date.now());
    if (config?._scanMemo) config._scanMemo.majorLevels = cachedMajor;
  }
  const rawPools = [
    ...(beyondTp1(rawRetailPx) ? [{ id: "retail_stops_tp2", price: rawRetailPx, kind: "retail_stops_full", source: "Full Retail Confirmation Stops", tf: "M15" }] : []),
    ...externalLevels(frames, ranges, targetDOL, brain, dir, entry),
    ...cachedMajor
      .filter((l) => l.side === dir && (evalM15.length ? unconsumedLevel(l, evalM15) : true))
      .map((l) => ({ id: l.id, price: l.price, kind: "external", source: l.name, tf: "D1" })),
  ].filter((p) => beyondTp1(p.price));

  rawPools.sort((a, b) => (dir === 1 ? a.price - b.price : b.price - a.price));
  const deduped = [];
  for (const p of rawPools) {
    if (!deduped.some((d) => Math.abs(d.price - p.price) <= Math.max(risk * 0.15, units.point || 0.0001))) {
      deduped.push(p);
    }
  }

  let tp2Price, tp2Source, tp2Tf, runnerPrice, runnerSource, runnerTf;
  const effectiveMinRunnerRR = Math.max(1.6, Number(minRunnerRR) || 1.8);
  const maxRunnerRR = Number(config.retailTrapMaxRunnerRR ?? 3.2);
  const minRunnerPx = formatPrice(entry + dir * Math.max(tp1Dist * 1.45, risk * effectiveMinRunnerRR), units);
  const deepCandidates = deduped.filter((p) => (Math.abs(p.price - entry) / risk) >= effectiveMinRunnerRR - 0.05);
  const reachable = deepCandidates.filter((c) => (Math.abs(c.price - entry) / risk) <= maxRunnerRR + 0.5);

  if (reachable.length >= 2) {
    tp2Price = formatPrice(reachable[0].price, units);
    tp2Source = reachable[0].source || "Structural Liquidity Milestone";
    tp2Tf = reachable[0].tf || "H1";
    const lastCand = reachable[reachable.length - 1];
    const lastRR = Math.min(maxRunnerRR, Math.abs(lastCand.price - entry) / risk);
    runnerPrice = Math.abs(lastCand.price - entry) / risk > maxRunnerRR
      ? formatPrice(entry + dir * (risk * lastRR), units)
      : formatPrice(lastCand.price, units);
    runnerSource = lastCand.source || "HTF Draw on Liquidity";
    runnerTf = lastCand.tf || "H4";
  } else if (deepCandidates.length >= 1) {
    const pick = reachable[0] || deepCandidates[0];
    const rawRunnerRR = Math.abs(pick.price - entry) / risk;
    const clampedRunnerRR = Math.min(maxRunnerRR, Math.max(effectiveMinRunnerRR, rawRunnerRR));
    runnerPrice = rawRunnerRR > maxRunnerRR
      ? formatPrice(entry + dir * (risk * clampedRunnerRR), units)
      : formatPrice(pick.price, units);
    runnerSource = pick.source || "HTF Draw on Liquidity";
    runnerTf = pick.tf || "H4";
    const midRR = Math.max(cappedTp1RR + 0.35, Math.min(clampedRunnerRR - 0.35, (cappedTp1RR + clampedRunnerRR) * 0.5));
    tp2Price = formatPrice(entry + dir * (risk * midRR), units);
    tp2Source = `50% Milestone (${runnerSource})`;
    tp2Tf = runnerTf;
  } else if (deduped.length >= 1 && side(dir, deduped[deduped.length - 1].price, minRunnerPx)) {
    const rawDedupRR = Math.abs(deduped[deduped.length - 1].price - entry) / risk;
    const clampedDedupRR = Math.min(maxRunnerRR, rawDedupRR);
    runnerPrice = rawDedupRR > maxRunnerRR
      ? formatPrice(entry + dir * (risk * clampedDedupRR), units)
      : formatPrice(deduped[deduped.length - 1].price, units);
    runnerSource = deduped[deduped.length - 1].source || "HTF Draw on Liquidity";
    runnerTf = deduped[deduped.length - 1].tf || "H4";
    tp2Price = formatPrice((tp1Price + runnerPrice) * 0.5, units);
    tp2Source = `50% Milestone to ${runnerSource}`;
    tp2Tf = runnerTf;
  } else {
    const baseRunnerDist = Math.max(tp1Dist * 1.75, risk * Math.max(2.2, effectiveMinRunnerRR));
    tp2Price = formatPrice(entry + dir * Math.max(tp1Dist * 1.35, risk * 1.65), units);
    tp2Source = "Structural Extension Milestone";
    tp2Tf = "H1";
    runnerPrice = formatPrice(entry + dir * Math.min(risk * maxRunnerRR, baseRunnerDist), units);
    runnerSource = "Structural Runner Extension";
    runnerTf = "H4";
  }

  if (!side(dir, tp2Price, tp1Price) || !side(dir, runnerPrice, tp2Price)) return null;
  const runnerRR = Math.abs(runnerPrice - entry) / risk;
  if (runnerRR < effectiveMinRunnerRR - 0.02) return null;

  return [
    { id: "tp1", price: tp1Price, fraction: 0.55, targetSide, kind: "retail_stops_pool", source: "Retail Confirmation Stops (S_retail)", tf: "M15" },
    { id: "tp2", price: tp2Price, fraction: 0.25, targetSide, kind: "structural_milestone", source: tp2Source, tf: tp2Tf },
    { id: "runner", price: runnerPrice, fraction: 0.20, targetSide, kind: "external_dol", source: runnerSource, tf: runnerTf },
  ];
}

function makeCandidate({ id, symbol, dir, entry, zoneLow, zoneHigh, extreme, evidence, frames, ranges, targetDOL, brain, config, minRR, tf, customTargets, usePartialExits = true }) {
  if (![entry, zoneLow, zoneHigh].every(finite) || !(zoneLow <= entry && entry <= zoneHigh)) return null;
  const setupBars = barsFor(frames, config?.scenario);
  const currentClose = getFrameBars(frames, tf)?.at(-1)?.close ?? setupBars?.at(-1)?.close;
  if (finite(currentClose) && !side(dir, currentClose, entry)) return null;

  const slRes = calculateStructuralStopLoss({
    dir,
    entry,
    modelId: id,
    zoneLow,
    zoneHigh,
    extreme,
    evidence,
    scenario: config?.scenario,
    frames,
    ranges,
    brain,
    symbol,
    config,
    tf,
  });
  const units = symbolUnits(symbol, config);
  const sl = slRes?.sl;
  if (!finite(sl) || !opposite(dir, sl, entry)) return null;
  const targets = customTargets;
  if (!Array.isArray(targets) || targets.length < 2) return null;

  const risk = Math.abs(entry - sl);
  const r1 = risk > 0 ? (dir * (targets[0].price - entry)) / risk : 0;
  const r2 = risk > 0 && targets[1] ? (dir * (targets[1].price - entry)) / risk : r1;
  const r3 = risk > 0 && targets.at(-1) ? (dir * (targets.at(-1).price - entry)) / risk : r2;
  if (!(r1 > 0) || !(r3 > 0)) return null;

  const f1 = Number(targets[0].fraction ?? 0.33);
  const f2 = Number(targets[1]?.fraction ?? 0.33);
  const f3 = Number(targets[2]?.fraction ?? 0.34);
  const weightedRR = Math.round((f1 * r1 + f2 * r2 + f3 * r3) * 100) / 100;
  const runnerR = Math.round(r3 * 100) / 100;
  const tp1RR = Math.round(r1 * 100) / 100;

  const model = ENTRY_MODEL_DEFINITIONS[id.toUpperCase()] || Object.values(ENTRY_MODEL_DEFINITIONS).find((x) => x.id === id);
  const range = brain.dealingRange;
  const smt = brain.smtEvidence?.find((x) => x.dir === dir && x.confirmed !== false);

  const isDolAligned = liveTarget(targetDOL) && alignedTargetSide(targetDOL, dir) && side(dir, Number(targetDOL?.price), entry);
  const dolDist = isDolAligned ? Math.abs(Number(targetDOL.price) - entry) : 0;
  const dolRR = risk > 0 && dolDist > 0 ? dolDist / risk : runnerR;
  const dolScore = isDolAligned ? (dolRR >= 2.0 ? 25 : dolRR >= 1.2 ? 20 : 16) : 16;

  const inDiscount = confirmedRange(range) && finite(range?.eq) && opposite(dir, entry, range.eq);
  const rangeSpan = confirmedRange(range) && range.high > range.low ? (range.high - range.low) : 0;
  const rangePos = rangeSpan > 0 ? (dir === 1 ? (entry - range.low) / rangeSpan : (range.high - entry) / rangeSpan) : 0.5;
  const pdScore = evidence?.htfPoiRejection ? 20 : (inDiscount ? (rangePos <= 0.40 ? 20 : 18) : (rangePos <= 0.62 ? 13 : 6));

  const hasDisp = evidence.displacement?.valid;
  const dispScore = hasDisp ? 20 : 14;

  const retrace = brain.retracement?.m15 || brain.retracements?.M15;
  let retraceScore = 11;
  if (retrace) {
    const qGrade = retrace.qualityGrade || retrace.grade;
    if (qGrade === "A+") retraceScore = 15;
    else if (qGrade === "A") retraceScore = 13;
    else if (retrace.stage === "EQUILIBRIUM_DISCOUNT") retraceScore = 11;
    else if (qGrade === "F") retraceScore = 3;
    else retraceScore = 9;
  }

  const slot = getCurrentTimeSlot(new Date(config.now ?? Date.now()), config, symbol);
  const kzScore = slot.isKillzone ? 15 : (slot.isDeadZone ? 0 : 11);
  const smtScore = smt ? 10 : 0;
  const htfPdArray = Boolean(evidence?.htfPoiRejection || ["H4", "D1"].some((frame) => {
    const cached = config?._scanMemo?.htfPdByTf?.[frame] || null;
    const pd = freshPda(frames, frame, dir, cached);
    if (config?._scanMemo?.htfPdByTf && !cached && pd.all) config._scanMemo.htfPdByTf[frame] = pd.all;
    return [...pd.fvgs, ...pd.orderBlocks, ...(pd.ifvgs || [])].some((z) => entry >= z.bottom && entry <= z.top);
  }));
  const pdaScore = htfPdArray ? 10 : 0;

  const positiveBreakdown = {
    dolAlignment: dolScore,
    premiumDiscount: pdScore,
    displacement: dispScore,
    retracementQuality: retraceScore,
    killzone: kzScore,
    smt: smtScore,
    htfPdArray: pdaScore,
  };
  const positiveScore = Object.values(positiveBreakdown).reduce((a, b) => a + b, 0);

  const spreadDist = Number(units?.spread || 0);
  const spreadPenalty = risk > 0 && spreadDist > 0 && spreadDist / risk >= 0.15 ? -6 : 0;
  let velocityPenalty = 0;
  if (retrace?.isFreightTrain || (retrace?.qualityGrade || retrace?.grade) === "F") velocityPenalty = -8;
  const macroDir = brain?.macroDir ?? (brain?.macroBias === "BULLISH" ? 1 : brain?.macroBias === "BEARISH" ? -1 : 0);
  const headwindPenalty = macroDir !== 0 && macroDir !== dir ? -15 : 0;
  const timingPenalty = slot.isDeadZone ? -15 : 0;

  const negativeBreakdown = {
    opposingFriction: 0,
    velocityDrag: velocityPenalty,
    staleAge: 0,
    runwayExhaustion: 0,
    spreadDrag: spreadPenalty,
    macroHeadwind: headwindPenalty,
    timingLull: timingPenalty,
  };
  const negativeScore = Object.values(negativeBreakdown).reduce((a, b) => a + b, 0);
  const netConfluence = Math.max(10, Math.min(100, Math.round(positiveScore + negativeScore)));

  const confluenceBreakdown = {
    ...positiveBreakdown,
    ...negativeBreakdown,
    positiveScore,
    negativeScore,
    netScore: netConfluence,
  };
  const fullEvidence = {
    ...evidence,
    formationTime: evidence.formationTime,
    smt: smt || null,
    symbol,
    dir,
    entry,
    sl,
    slAudit: slRes,
    structuralStop: true,
    units,
    targets,
    confluenceBreakdown,
    positiveScore,
    negativeScore,
    positiveBreakdown,
    negativeBreakdown,
    usePartialExits: Boolean(usePartialExits),
  };

  const candidate = {
    id,
    modelId: id,
    dir,
    name: model?.name || id,
    modelName: model?.name || id,
    badge: model?.badge || id,
    modelBadge: model?.badge || id,
    type: id.toUpperCase(),
    orderType: "limit",
    tf,
    entry,
    price: entry,
    sl,
    slAudit: slRes,
    tp: targets.at(-1).price,
    targets,
    rr: runnerR,
    targetRR: runnerR,
    weightedRR,
    tp1RR,
    minRR,
    usePartialExits: Boolean(usePartialExits),
    meetsMinRR: runnerR >= minRR,
    confluenceScore: netConfluence,
    positiveScore,
    negativeScore,
    confluenceBreakdown,
    positiveBreakdown,
    negativeBreakdown,
    confluenceTags: Object.entries(positiveBreakdown).filter(([, v]) => v > 0).map(([k]) => k.toUpperCase()),
    negativeTags: Object.entries(negativeBreakdown).filter(([, v]) => v < 0).map(([k]) => k.toUpperCase()),
    evidence: fullEvidence,
    rationale: model?.description || id,
    label: `${model?.name || id} limit @ ${entry}`,
  };

  return hasModelEvidence(candidate, dir) ? candidate : null;
}

/**
 * Shared Retail Confirmation Detector
 * Detects when retail traders commit stops:
 *   1. Pin bar rejection off bait level (wick >= 40% of range, directional close away)
 *   2. Strong engulfing / solid bounce candle off bait level (body >= 45% of range)
 *   3. Minor swing MSS in retailDir away from bait level (same TF or M5 sub-bars)
 */
function detectRetailConfirmation({ evalBars, m5Bars, tapIdx, confIdx, retailDir, levelPrice, atr, mode = "bounce", cache = null }) {
  const b = evalBars[confIdx];
  const prev = evalBars[confIdx - 1];
  if (!b || !prev) return null;

  const range = b.high - b.low;
  if (!(range > 0)) return null;
  const body = Math.abs(b.close - b.open);
  const bodyRatio = body / range;

  if (mode === "breakout") {
    // Retail closed decisively beyond level in retailDir (trapping breakout orders)
    const closedBeyond = retailDir === 1 ? b.close >= levelPrice + 0.05 * atr : b.close <= levelPrice - 0.05 * atr;
    if (closedBeyond && retailDir * (b.close - b.open) > 0 && range >= 0.42 * atr && bodyRatio >= 0.38) {
      return {
        type: "RETAIL_BREAKOUT_COMMIT",
        confIdx,
        time: b.time,
        close: b.close,
        open: b.open,
      };
    }
    return null;
  }

  const closePos = retailDir === 1 ? (b.close - b.low) / range : (b.high - b.close) / range;
  const wick = retailDir === 1 ? (Math.min(b.open, b.close) - b.low) : (b.high - Math.max(b.open, b.close));

  // Bounce Pin Rejection Candle (Hammer / Shooting Star / Classic Pin Bar)
  if (retailDir * (b.close - b.open) >= -0.15 * range) {
    const isPin = range >= 0.45 * atr && (wick / range) >= 0.40 && closePos >= 0.55;
    if (isPin) {
      return {
        type: "PIN_BOUNCE",
        confIdx,
        time: b.time,
        close: b.close,
        open: b.open,
      };
    }
  }

  // Decisive Directional Bounce Candle (excludes low-edge generic ENGULFING_BOUNCE by default)
  if (retailDir * (b.close - b.open) > 0 && range >= 0.42 * atr) {
    if (bodyRatio >= 0.55 && closePos >= 0.65) {
      return { type: "STRONG_BOUNCE", confIdx, time: b.time, close: b.close, open: b.open };
    }
    if (cache?.config?.allowEngulfingBounce === true) {
      const engulfed = retailDir === 1 ? b.close > prev.high : b.close < prev.low;
      if (engulfed && bodyRatio >= 0.48) {
        return { type: "ENGULFING_BOUNCE", confIdx, time: b.time, close: b.close, open: b.open };
      }
    }
  }

  return null;
}

/**
 * Shared 3-Tier Counter-Displacement Entry Builder (iFVG -> FVG -> Breaker Candle)
 * Used cleanly across all 4 Retail Trap models.
 */
function buildCounterEntryCandidate({
  modelId,
  symbol,
  dir,
  evalBars,
  tfLabel,
  atr,
  pd,
  m5Pd = null,
  m5Bars = [],
  dispIdx,
  disp,
  confIdx,
  chosenZone,
  confirmation,
  retailBounceExtreme,
  sweepExtreme,
  poiCache,
  h1FlowDir = 0,
  frames,
  ranges,
  targetDOL,
  brain,
  config,
  minRR,
  units,
  spreadPrice,
  maxSpreadRatio,
}) {
  const retailDir = -dir;
  const macroDir = brain?.macroDir ?? (brain?.macroBias === "BULLISH" ? 1 : brain?.macroBias === "BEARISH" ? -1 : 0);
  const poiRes = matchCachedHtfPoi(poiCache, sweepExtreme, evalBars[dispIdx].time, dir);
  if (macroDir === 0 && !poiRes.matched && !brain?.retailTrapContext?.htfPoiActive) {
    return null;
  }
  if (modelId === "retail_trap_trendline" && macroDir !== dir) {
    return null;
  }

  // Eliminate counter-H1-flow knife catching universally across all 4 models (-19.33R OOS drag when overridden)
  const withH1Flow = h1FlowDir === dir;
  if (h1FlowDir !== 0 && !withH1Flow) {
    return null;
  }

  const currentClose = evalBars[evalBars.length - 1].close;
  const stopPenBuffer = Math.max(spreadPrice, 0.04 * atr, units.point ? units.point * 3 : 0);
  const rawRetailStops = dir === -1 ? (retailBounceExtreme - stopPenBuffer) : (retailBounceExtreme + stopPenBuffer);
  const retailIntact = !evalBars.slice(confIdx + 1).some((b) => (
    dir === -1 ? b.low <= retailBounceExtreme : b.high >= retailBounceExtreme
  ));
  const trendlineMssAllowed = modelId === "retail_trap_trendline" && tfLabel === "M15" && Number(chosenZone?.r2 || 0) >= 0.80;
  if (!retailIntact && !trendlineMssAllowed) return null;

  const entryCandidates = [];

  // Institutional Entry Anchor: Strictly require Counter-Displacement Fair Value Gap (`FVG`)
  // Supports both trigger-TF FVGs (including 2-bar shift completion from confIdx+1/dispIdx-1) and causal M5 sub-bar FVGs.
  const minFvgBorn = Math.max(confIdx + 1, dispIdx - 1);
  const freshFvgs = (pd.fvgs || []).filter((z) => {
    if (!z || !(bornAt(z) >= minFvgBorn && bornAt(z) <= dispIdx + 2)) return false;
    return !evalBars.slice(bornAt(z) + 1).some((b) => (dir === 1 ? b.close < z.bottom : b.close > z.top));
  });
  for (const fvg of [...freshFvgs].reverse()) {
    const top = Math.max(fvg.top, fvg.bottom);
    const bottom = Math.min(fvg.top, fvg.bottom);
    entryCandidates.push({
      kind: "FVG",
      obj: fvg,
      proximal: dir === 1 ? top : bottom,
      mid: Number(fvg.ce ?? (top + bottom) / 2),
      zoneLow: bottom,
      zoneHigh: top,
    });
  }

  // Sub-bar M5 FVG refinement when M15 trap displacement hasn't closed bar 3 or left an internal M5 imbalance
  if (tfLabel !== "M5" && m5Pd?.fvgs?.length && Array.isArray(m5Bars) && m5Bars.length) {
    const winStartSec = evalBars[confIdx].time;
    const tfSec = tfLabel === "H1" ? 3600 : 900;
    const winEndSec = evalBars[dispIdx].closeTime ?? (evalBars[dispIdx].time + tfSec);
    const maxBornSec = evalBars.at(-1).closeTime ?? (evalBars.at(-1).time + tfSec);
    const subFvgs = m5Pd.fvgs.filter((z) => {
      if (!z || z.dir !== dir) return false;
      const ot = Number(z.originTime ?? z.bornTime ?? 0);
      const bt = Number(z.bornTime ?? 0);
      if (!(ot >= winStartSec && ot <= winEndSec && bt <= maxBornSec)) return false;
      return !m5Bars.slice(bornAt(z) + 1).some((b) => (dir === 1 ? b.close < z.bottom : b.close > z.top));
    });
    for (const fvg of [...subFvgs].reverse()) {
      const top = Math.max(fvg.top, fvg.bottom);
      const bottom = Math.min(fvg.top, fvg.bottom);
      entryCandidates.push({
        kind: "FVG",
        subTf: "M5",
        obj: fvg,
        proximal: dir === 1 ? top : bottom,
        mid: Number(fvg.ce ?? (top + bottom) / 2),
        zoneLow: bottom,
        zoneHigh: top,
      });
    }
  }

  // Optional Opt-In Priority 2: Counter iFVG (disabled by default after -20.29R OOS drag & June IFVG streak)
  if (config.allowTrapIfvg === true) {
    const invFvgs = (pd.all?.ifvgs || []).filter((z) => (
      z && z.dir === dir && z.invertedAt >= dispIdx - 2 && z.invertedAt <= dispIdx + 1 &&
      !["INVALIDATED", "RECLAIMED"].includes(String(z.state || "").toUpperCase())
    ));
    for (const ifvg of [...invFvgs].reverse()) {
      const top = Math.max(ifvg.top, ifvg.bottom);
      const bottom = Math.min(ifvg.top, ifvg.bottom);
      entryCandidates.push({
        kind: "IFVG",
        obj: ifvg,
        proximal: dir === 1 ? top : bottom,
        mid: Number(ifvg.ce ?? (top + bottom) / 2),
        zoneLow: bottom,
        zoneHigh: top,
      });
    }
  }

  // Optional Breaker fallback only when explicitly enabled (disabled by default: -15.07R in 2025 OOS)
  if (config.allowBreakerFallback === true) {
    let breakerCandle = null;
    for (let k = dispIdx - 1; k >= Math.max(0, confIdx - 1); k--) {
      if (retailDir * (evalBars[k].close - evalBars[k].open) > 0) {
        breakerCandle = evalBars[k];
        break;
      }
    }
    if (breakerCandle) {
      const blown = evalBars.slice(dispIdx + 1).some((b) => (
        dir === 1 ? b.close < breakerCandle.low : b.close > breakerCandle.high
      ));
      if (!blown) {
        const bTop = Math.max(breakerCandle.high, breakerCandle.low);
        const bBottom = Math.min(breakerCandle.high, breakerCandle.low);
        const bodyMid = (breakerCandle.open + breakerCandle.close) / 2;
        const prox = dir === 1 ? bTop : bBottom;
        const hasPullbackRoom = Math.abs(currentClose - prox) >= 0.45 * atr;
        entryCandidates.push({
          kind: "BREAKER",
          obj: breakerCandle,
          proximal: bodyMid,
          mid: hasPullbackRoom ? prox : bodyMid,
          zoneLow: Math.min(bBottom, sweepExtreme),
          zoneHigh: Math.max(bTop, sweepExtreme),
        });
      }
    }
  }

  const minTp1RR = Number(config.retailTrapMinTp1RR ?? 0.62);
  const effectiveMinRunner = Math.max(1.6, Number(minRR) || 1.8);

  for (const zoneCand of entryCandidates) {
    const tryLevels = config.allowMidpointFallback === true
      ? [
          { px: formatPrice(zoneCand.proximal, units), calibration: "PROXIMAL" },
          { px: formatPrice(zoneCand.mid, units), calibration: "MIDPOINT_CE_MT" },
        ]
      : [{ px: formatPrice(zoneCand.proximal, units), calibration: "PROXIMAL" }];
    for (const opt of tryLevels) {
      const entry = opt.px;
      if (!finite(entry) || entry <= 0) continue;
      if (!side(dir, currentClose, entry)) continue;

      const slRes = calculateStructuralStopLoss({
        dir,
        entry,
        modelId,
        zoneLow: zoneCand.zoneLow,
        zoneHigh: zoneCand.zoneHigh,
        extreme: sweepExtreme,
        evidence: { sweepExtreme },
        scenario: config?.scenario,
        frames,
        ranges,
        brain,
        symbol,
        config,
        tf: tfLabel,
      });
      const sl = slRes?.sl;
      if (!finite(sl) || !opposite(dir, sl, entry)) continue;

      const risk = Math.abs(entry - sl);
      if (!(risk > 0)) continue;
      if (atr > 0 && risk > 2.6 * atr) continue;
      if (spreadPrice > 0 && (spreadPrice / risk) > maxSpreadRatio) continue;

      let effRetailStops = rawRetailStops;
      if (!retailIntact) {
        // When counter-displacement MSS already swept confBar's wick extreme, anchor TP1 at nearest unswept external/structural pool ahead of price (min 0.72R..0.80R)
        const ahead = externalLevels(frames, ranges, targetDOL, brain, dir, entry)
          .filter((p) => side(dir, p.price, currentClose) && Math.abs(p.price - entry) / risk >= minTp1RR)
          .sort((a, b) => (dir === 1 ? a.price - b.price : b.price - a.price));
        if (ahead.length) {
          effRetailStops = formatPrice(ahead[0].price, units);
        } else if (targetDOL?.price && side(dir, targetDOL.price, currentClose) && Math.abs(targetDOL.price - entry) / risk >= effectiveMinRunner) {
          effRetailStops = formatPrice(entry + dir * (risk * 0.78), units);
        } else {
          effRetailStops = formatPrice(entry + dir * (risk * 0.78), units);
        }
      }
      if (!side(dir, effRetailStops, entry)) continue;

      const customTargets = buildRetailTrapTargets({
        entry,
        risk,
        dir,
        retailStopsPrice: effRetailStops,
        ranges,
        targetDOL,
        brain,
        frames,
        config: { ...config, symbol },
        units,
        minTp1RR,
        minRunnerRR: effectiveMinRunner,
      });
      if (!customTargets) continue;

      const candidate = makeCandidate({
        id: modelId,
        symbol,
        dir,
        entry,
        zoneLow: Math.min(zoneCand.zoneLow, entry),
        zoneHigh: Math.max(zoneCand.zoneHigh, entry),
        extreme: sweepExtreme,
        frames,
        ranges,
        targetDOL: targetDOL || {
          id: `${modelId}_dol`,
          price: customTargets.at(-1).price,
          name: customTargets.at(-1).source,
          targetSide: dir === 1 ? "BSL" : "SSL",
          direction: dir,
          side: dir,
          causal: true,
          state: "UNCONSUMED",
        },
        brain,
        config,
        minRR: effectiveMinRunner,
        tf: tfLabel,
        customTargets,
        usePartialExits: true,
        evidence: {
          sequence: [
            `retail_bait_${String(chosenZone.kind || modelId).toLowerCase()}`,
            `retail_confirmation_${confirmation.type.toLowerCase()}`,
            "counter_displacement_failure",
            `${zoneCand.kind.toLowerCase()}_${opt.calibration.toLowerCase()}_limit`,
          ],
          retailZone: chosenZone,
          retailConfirmation: confirmation,
          retailBounceExtreme: retailIntact ? retailBounceExtreme : customTargets[0].price,
          retailStopsPrice: customTargets[0].price,
          mssSweepFvg: !retailIntact,
          sweepExtreme,
          displacement: disp,
          entryZoneType: zoneCand.kind,
          calibration: opt.calibration,
          htfPoiRejection: poiRes.matched,
          htfPoiAnchor: poiRes.poi,
          usePartialExits: true,
          formationTime: evalBars[dispIdx].time,
        },
      });
      if (candidate) return candidate;
    }
  }
  return null;
}

/**
 * Unified Per-Timeframe Trap Context & Precomputation
 * Eliminates repeated ATR, PDA, Pivot, Cluster, and HTF POI recomputations across models.
 */
function computeCausalH1FlowDir(h1Bars = []) {
  const n = h1Bars?.length ?? 0;
  if (n < 10) return 0;
  const hAtr = computeFastAtr(h1Bars, 14) || 1;
  const look = Math.min(8, n - 1);
  const slope = h1Bars[n - 1].close - h1Bars[n - 1 - look].close;
  // Causal 16-period EMA over closed H1 bars
  const alpha = 2 / 17;
  let ema = h1Bars[Math.max(0, n - 24)].close;
  for (let i = Math.max(0, n - 23); i < n; i++) {
    ema = ema + alpha * (h1Bars[i].close - ema);
  }
  const lastClose = h1Bars[n - 1].close;
  if (slope > 0.15 * hAtr && lastClose >= ema) return 1;
  if (slope < -0.15 * hAtr && lastClose <= ema) return -1;
  if (Math.abs(slope) >= 0.50 * hAtr) return Math.sign(slope);
  return 0;
}

function buildTimeframeTrapContext({ symbol, dir, evalBars, tfLabel, frames, ranges, brain, config }) {
  const n = evalBars?.length ?? 0;
  if (n < 30) return null;
  const atr = computeFastAtr(evalBars, 14);
  if (!(atr > 0)) return null;

  const maxAgeBars = tfLabel === "M5" ? (config.maxTrapAgeBarsM5 ?? 12) : (config.maxTrapAgeBars ?? 10);
  const minDispIdx = Math.max(15, n - 1 - maxAgeBars);
  const dispIndices = [];

  for (let i = n - 1; i >= minDispIdx; i--) {
    const dSingle = displacementAt(evalBars, i, dir, { avg: atr, minBodyRatio: 0.48, minAtrRatio: 0.90 });
    if (dSingle?.valid) {
      dispIndices.push({ i, disp: dSingle });
      continue;
    }
    // Two-bar combined institutional displacement shift
    if (i >= 1) {
      const b1 = evalBars[i - 1];
      const b2 = evalBars[i];
      const netMove = dir * (b2.close - b1.open);
      const b2Body = dir * (b2.close - b2.open);
      const b2Range = b2.high - b2.low;
      if (netMove >= 1.12 * atr && b2Body > 0 && b2Range > 0 && (b2Body / b2Range) >= 0.45) {
        dispIndices.push({
          i,
          disp: { valid: true, dir, twoBarShift: true, bodyRatio: b2Body / b2Range, atrRatio: netMove / atr },
        });
      }
    }
  }
  if (!dispIndices.length) return null;

  const units = symbolUnits(symbol, config);
  const spreadPrice = Number(units.spread || config.spreadPrice || 0);
  const maxSpreadRatio = Number(config.maxSpreadToRisk ?? 0.25);
  const h1Bars = getFrameBars(frames, "H1");
  const m5Bars = getFrameBars(frames, "M5");
  const pd = freshPda({ ...frames, [tfLabel]: evalBars }, tfLabel, dir);
  const m5Pd = tfLabel !== "M5" && Array.isArray(m5Bars) && m5Bars.length >= 30
    ? freshPda({ M5: m5Bars }, "M5", dir)
    : null;
  const poiCache = buildHtfPoiCache({ frames, ranges, brain, dir, atr, scanMemo: config?._scanMemo });
  const causalH1 = Array.isArray(h1Bars) && h1Bars.length >= 10 ? h1Bars : [];
  const h1FlowDir = computeCausalH1FlowDir(causalH1);

  return {
    evalBars,
    n,
    tfLabel,
    atr,
    dispIndices,
    units,
    spreadPrice,
    maxSpreadRatio,
    h1Bars: causalH1,
    h1FlowDir,
    withH1Flow: h1FlowDir === dir || h1FlowDir === 0,
    m5Bars,
    pd,
    m5Pd,
    poiCache,
    trendlines: null,
    tapCache: new Map(),
    piv3ByConf: new Map(),
    m5ByConf: new Map(),
    h1PivotsByLastTime: config?._scanMemo?.h1PivotsByLastTime || new Map(),
    config,
  };
}

function getCausalBaitPrecomputed(ctx, tapIdx) {
  let cached = ctx.tapCache.get(tapIdx);
  if (cached) return cached;
  const { evalBars, atr, h1Bars, tfLabel } = ctx;
  const tapTime = evalBars[tapIdx].time;
  const prefix = evalBars.slice(0, tapIdx);
  const causalH1 = h1Bars.length >= 10 ? h1Bars.filter((b) => (b.closeTime ?? (b.time + 3600)) <= tapTime) : [];
  let h1Pivots = null;
  if (causalH1.length >= 6) {
    h1Pivots = getCachedFractals(causalH1, 3, "H1");
  }
  const clKey = prefix.length >= 20 ? `${barsMemoKey(prefix, tfLabel)}:cl:${Number(atr).toFixed(6)}` : null;
  let clusters = clKey ? lruGet(_fractalMemo, clKey) : [];
  if (clKey && !clusters) {
    clusters = equalClusters(prefix, atr, { tolMult: 0.30 });
    lruSet(_fractalMemo, clKey, clusters);
  }
  const slKey = prefix.length >= 2 ? `${barsMemoKey(prefix, tfLabel)}:sl:${Number(atr).toFixed(6)}` : null;
  let sessionLevels = slKey ? lruGet(_fractalMemo, slKey) : [];
  if (slKey && !sessionLevels) {
    sessionLevels = liquidityMap(prefix, atr)?.levels || [];
    lruSet(_fractalMemo, slKey, sessionLevels);
  }
  cached = {
    prefix,
    sessionLevels: sessionLevels || [],
    clusters: clusters || [],
    trigPivots: prefix.length >= 10 ? getCachedFractals(prefix, 5, tfLabel) : {},
    causalH1,
    h1Pivots,
  };
  ctx.tapCache.set(tapIdx, cached);
  return cached;
}

function findDisplacedIndicesOk(evalBars, confIdx, dispIdx, retailBounceExtreme, dir, allowDispSweep = false) {
  if (!allowDispSweep) {
    const alreadySwept = evalBars.slice(confIdx + 1).some((b) => (
      dir === -1 ? b.low <= retailBounceExtreme : b.high >= retailBounceExtreme
    ));
    if (alreadySwept) return null;
  }

  const trapSlice = evalBars.slice(confIdx, dispIdx + 1);
  const sweepExtreme = dir === -1
    ? Math.max(...trapSlice.map((b) => b.high))
    : Math.min(...trapSlice.map((b) => b.low));

  const extremeBroken = evalBars.slice(dispIdx + 1).some((b) => (
    dir === -1 ? b.high > sweepExtreme : b.low < sweepExtreme
  ));
  if (extremeBroken) return null;

  return sweepExtreme;
}

/**
 * Archetype 1: Horizontal S/R, EQH/EQL & Session Pivot Bounce Trap (`retail_trap_inducement`)
 */
function detectSrBounceTrap({ ctx, symbol, dir, frames, ranges, targetDOL, brain, config, minRR }) {
  const { evalBars, tfLabel, atr, dispIndices, h1Bars, h1FlowDir, m5Bars, pd, m5Pd, poiCache, units, spreadPrice, maxSpreadRatio } = ctx;
  const retailDir = -dir;

  for (const { i: dispIdx, disp } of dispIndices) {
    const dispBar = evalBars[dispIdx];
    const minConfIdx = Math.max(12, dispIdx - 6);
    for (let confIdx = dispIdx - 1; confIdx >= minConfIdx; confIdx--) {
      const confBar = evalBars[confIdx];
      const brokeRetail = dir === -1
        ? dispBar.close < Math.min(confBar.open, confBar.close)
        : dispBar.close > Math.max(confBar.open, confBar.close);
      if (!brokeRetail) continue;

      const minTapIdx = Math.max(12, confIdx - 3);
      for (let tapIdx = confIdx; tapIdx >= minTapIdx; tapIdx--) {
        const retailZones = detectCausalRetailBaitMap({
          evalBars,
          h1Bars,
          tapIdx,
          retailDir,
          atr,
          tfLabel,
          mode: "bounce",
          precomputed: getCausalBaitPrecomputed(ctx, tapIdx),
        });
        if (!retailZones.length) continue;

        for (const chosenZone of retailZones.slice(0, 3)) {
          // Restrict S/R inducement bait strictly to clustered multi-pivot pools (EQH/EQL)
          if (chosenZone.kind !== "EQH" && chosenZone.kind !== "EQL") {
            continue;
          }
          const confirmation = detectRetailConfirmation({
            evalBars,
            m5Bars,
            tapIdx,
            confIdx,
            retailDir,
            levelPrice: chosenZone.price,
            atr,
            mode: "bounce",
            cache: ctx,
          });
          if (!confirmation || confirmation.type !== "PIN_BOUNCE") continue;

          const bounceSlice = evalBars.slice(tapIdx, confIdx + 1);
          const retailBounceExtreme = dir === -1
            ? Math.min(...bounceSlice.map((b) => b.low))
            : Math.max(...bounceSlice.map((b) => b.high));

          const sweepExtreme = findDisplacedIndicesOk(evalBars, confIdx, dispIdx, retailBounceExtreme, dir, false);
          if (sweepExtreme == null) continue;

          const cand = buildCounterEntryCandidate({
            modelId: "retail_trap_inducement",
            symbol,
            dir,
            evalBars,
            tfLabel,
            atr,
            pd,
            m5Pd,
            m5Bars,
            dispIdx,
            disp,
            confIdx,
            chosenZone,
            confirmation,
            retailBounceExtreme,
            sweepExtreme,
            poiCache,
            h1FlowDir,
            frames,
            ranges,
            targetDOL,
            brain,
            config,
            minRR,
            units,
            spreadPrice,
            maxSpreadRatio,
          });
          if (cand) return cand;
        }
      }
    }
  }
  return null;
}

/**
 * Archetype 2: Causal Trendline Liquidity Trap (`retail_trap_trendline`)
 */
function detectTrendlineTrap({ ctx, symbol, dir, frames, ranges, targetDOL, brain, config, minRR }) {
  const { evalBars, tfLabel, atr, dispIndices, h1FlowDir, m5Bars, pd, m5Pd, poiCache, units, spreadPrice, maxSpreadRatio } = ctx;
  const macroDir = brain?.macroDir ?? (brain?.macroBias === "BULLISH" ? 1 : brain?.macroBias === "BEARISH" ? -1 : 0);
  if (macroDir !== dir) return null;
  if (h1FlowDir !== 0 && h1FlowDir !== dir) return null;
  const retailDir = -dir;
  const tlSide = retailDir === 1 ? -1 : 1; // Retail buys ascending support (-1), sells descending resistance (+1)

  for (const { i: dispIdx, disp } of dispIndices) {
    const dispBar = evalBars[dispIdx];
    const dispSlot = getCurrentTimeSlot(new Date(timeOf(dispBar)), config, symbol);
    if (dispSlot?.id === "asian_range" || dispSlot?.id === "deadzone") continue;
    const causalLines = getCachedTrendlines(evalBars, atr, Math.max(20, dispIdx - 1), 110, tfLabel)
      .filter((tl) => {
        if (tl.side !== tlSide || (tl.touches || 0) < 3) return false;
        const slopeOk = tlSide === 1 ? Number(tl.slope || 0) <= 0.010 * atr : Number(tl.slope || 0) >= -0.010 * atr;
        return slopeOk && Number(tl.r2 || 0) >= 0.68;
      });
    if (!causalLines.length) continue;

    const minConfIdx = Math.max(15, dispIdx - 5);
    for (let confIdx = dispIdx - 1; confIdx >= minConfIdx; confIdx--) {
      const confBar = evalBars[confIdx];
      const brokeRetail = dir === -1
        ? dispBar.close < Math.min(confBar.open, confBar.close)
        : dispBar.close > Math.max(confBar.open, confBar.close);
      if (!brokeRetail) continue;

      const minTapIdx = Math.max(15, confIdx - 3);
      for (let tapIdx = confIdx; tapIdx >= minTapIdx; tapIdx--) {
        const tapBar = evalBars[tapIdx];
        for (const tl of causalLines) {
          if (tl.confirmedAt >= tapIdx) continue;
          const linePx = tl.lineAt(tapIdx);
          const tolTap = 0.45 * atr;
          const tapped = tlSide === -1
            ? (tapBar.low <= linePx + tolTap && tapBar.close >= linePx - 0.65 * atr)
            : (tapBar.high >= linePx - tolTap && tapBar.close <= linePx + 0.65 * atr);
          if (!tapped) continue;

          const confirmation = detectRetailConfirmation({
            evalBars,
            m5Bars,
            tapIdx,
            confIdx,
            retailDir,
            levelPrice: linePx,
            atr,
            mode: "bounce",
            cache: ctx,
          });
          if (!confirmation) continue;
          // Require PIN_BOUNCE unless crisp >= 3-touch H4-aligned STRONG_BOUNCE (R^2 >= 0.92)
          if (confirmation.type !== "PIN_BOUNCE" && !(Number(tl.r2 || 0) >= 0.92 && (tl.touches || 0) >= 3)) {
            continue;
          }

          const bounceSlice = evalBars.slice(tapIdx, confIdx + 1);
          const retailBounceExtreme = dir === -1
            ? Math.min(...bounceSlice.map((b) => b.low))
            : Math.max(...bounceSlice.map((b) => b.high));

          const allowDispSweep = tfLabel === "M15" && Number(tl.r2 || 0) >= 0.80;
          const sweepExtreme = findDisplacedIndicesOk(
            evalBars,
            confIdx,
            dispIdx,
            retailBounceExtreme,
            dir,
            allowDispSweep
          );
          if (sweepExtreme == null) continue;

          const chosenZone = {
            id: tl.id,
            kind: tlSide === -1 ? "TRENDLINE_SUPPORT" : "TRENDLINE_RESISTANCE",
            price: linePx,
            side: tlSide,
            touches: tl.touches,
            r2: tl.r2,
            priority: 3,
          };

          const cand = buildCounterEntryCandidate({
            modelId: "retail_trap_trendline",
            symbol,
            dir,
            evalBars,
            tfLabel,
            atr,
            pd,
            m5Pd,
            m5Bars,
            dispIdx,
            disp,
            confIdx,
            chosenZone,
            confirmation,
            retailBounceExtreme,
            sweepExtreme,
            poiCache,
            h1FlowDir,
            frames,
            ranges,
            targetDOL,
            brain,
            config,
            minRR,
            units,
            spreadPrice,
            maxSpreadRatio,
          });
          if (cand) return cand;
        }
      }
    }
  }
  return null;
}

/**
 * Archetype 3: Breakout & Session/PDH-PDL Fakeout Trap (`retail_trap_breakout`)
 */
function detectBreakoutFakeoutTrap({ ctx, symbol, dir, frames, ranges, targetDOL, brain, config, minRR }) {
  const { evalBars, tfLabel, atr, dispIndices, h1Bars, h1FlowDir, m5Bars, pd, m5Pd, poiCache, units, spreadPrice, maxSpreadRatio } = ctx;
  const retailDir = -dir; // Retail chases breakout in `-dir`; institutions snap back in `dir`

  for (const { i: dispIdx, disp } of dispIndices) {
    const dispBar = evalBars[dispIdx];
    const minConfIdx = Math.max(12, dispIdx - 4);
    for (let confIdx = dispIdx - 1; confIdx >= minConfIdx; confIdx--) {
      const confBar = evalBars[confIdx];
      const snappedPastBreakout = dir === -1
        ? dispBar.close < confBar.open
        : dispBar.close > confBar.open;
      if (!snappedPastBreakout) continue;

      const allowedBreakoutKinds = ["EQH", "EQL"];
      const retailZones = detectCausalRetailBaitMap({
        evalBars,
        h1Bars,
        tapIdx: confIdx,
        retailDir,
        atr,
        tfLabel,
        mode: "breakout",
        precomputed: getCausalBaitPrecomputed(ctx, confIdx),
      }).filter((z) => allowedBreakoutKinds.includes(z.kind));
      if (!retailZones.length) continue;

      for (const chosenZone of retailZones.slice(0, 3)) {
        const snappedInsideRange = dir === -1
          ? dispBar.close <= chosenZone.price - 0.04 * atr
          : dispBar.close >= chosenZone.price + 0.04 * atr;
        if (!snappedInsideRange) continue;

        const confirmation = detectRetailConfirmation({
          evalBars,
          m5Bars,
          tapIdx: confIdx,
          confIdx,
          retailDir,
          levelPrice: chosenZone.price,
          atr,
          mode: "breakout",
          cache: ctx,
        });
        if (!confirmation) continue;

        // Trapped breakout traders hold stops at the pre-breakout consolidation swing origin;
        // verify neither displacement nor subsequent closed bars already swept those stops.
        const priorSlice = evalBars.slice(Math.max(0, confIdx - 4), confIdx + 1);
        const retailBounceExtreme = dir === -1
          ? Math.min(...priorSlice.map((b) => b.low))
          : Math.max(...priorSlice.map((b) => b.high));
        const alreadySweptAfter = evalBars.slice(dispIdx).some((b) => (
          dir === -1 ? b.low <= retailBounceExtreme : b.high >= retailBounceExtreme
        ));
        if (alreadySweptAfter) continue;
        const trapSlice = evalBars.slice(confIdx, dispIdx + 1);
        const sweepExtreme = dir === -1
          ? Math.max(...trapSlice.map((b) => b.high))
          : Math.min(...trapSlice.map((b) => b.low));
        const extremeBroken = evalBars.slice(dispIdx + 1).some((b) => (
          dir === -1 ? b.high > sweepExtreme : b.low < sweepExtreme
        ));
        if (extremeBroken) continue;

        const cand = buildCounterEntryCandidate({
          modelId: "retail_trap_breakout",
          symbol,
          dir,
          evalBars,
          tfLabel,
          atr,
          pd,
          m5Pd,
          m5Bars,
          dispIdx,
          disp,
          confIdx,
          chosenZone,
          confirmation,
          retailBounceExtreme,
          sweepExtreme,
          poiCache,
          h1FlowDir,
          frames,
          ranges,
          targetDOL,
          brain,
          config,
          minRR,
          units,
          spreadPrice,
          maxSpreadRatio,
        });
        if (cand) return cand;
      }
    }
  }
  return null;
}

/**
 * Archetype 3: Shallow Trigger-TF FVG / OB Inducement Trap (`retail_trap_shallow_pda`)
 */
function detectShallowPdaTrap({ ctx, symbol, dir, frames, ranges, targetDOL, brain, config, minRR }) {
  const { evalBars, tfLabel, atr, dispIndices, h1FlowDir, m5Bars, pd, m5Pd, poiCache, units, spreadPrice, maxSpreadRatio } = ctx;
  const retailDir = -dir;
  const retailPd = freshPda({ ...frames, [tfLabel]: evalBars }, tfLabel, retailDir, pd.all);
  // Keep SHALLOW_FVG (+17.5R edge) and prune SHALLOW_OB (-24.6R noisy drag)
  const shallowZones = [
    ...(retailPd.fvgs || []).map((z) => ({ ...z, pdaKind: "SHALLOW_FVG" })),
  ].filter((z) => {
    const bIdx = bornAt(z);
    return Number.isFinite(bIdx) && bIdx >= 5 && bIdx < evalBars.length - 3;
  });
  if (!shallowZones.length) return null;

  for (const { i: dispIdx, disp } of dispIndices) {
    const dispBar = evalBars[dispIdx];
    const minConfIdx = Math.max(12, dispIdx - 5);

    for (let confIdx = dispIdx - 1; confIdx >= minConfIdx; confIdx--) {
      const confBar = evalBars[confIdx];
      const brokeRetail = dir === -1
        ? dispBar.close < Math.min(confBar.open, confBar.close)
        : dispBar.close > Math.max(confBar.open, confBar.close);
      if (!brokeRetail) continue;

      const minTapIdx = Math.max(10, confIdx - 3);
      for (let tapIdx = confIdx; tapIdx >= minTapIdx; tapIdx--) {
        const tapBar = evalBars[tapIdx];
        for (const z of shallowZones) {
          if (bornAt(z) >= tapIdx - 1) continue;
          const zTop = Math.max(z.top, z.bottom);
          const zBot = Math.min(z.top, z.bottom);
          const zMid = (zTop + zBot) / 2;
          const tapped = retailDir === 1
            ? (tapBar.low <= zTop + 0.15 * atr && tapBar.close >= zBot - 0.45 * atr)
            : (tapBar.high >= zBot - 0.15 * atr && tapBar.close <= zTop + 0.45 * atr);
          if (!tapped) continue;

          // Shallow PDA sits in front of active D1/H4 virgin POI, or when D1/H4 macro AND H1 intraday flow confirm
          const poiNear = matchCachedHtfPoi(poiCache, retailDir === 1 ? zTop : zBot, dispBar.time, dir);
          const hasTightBackedHtfPoi = poiCache.some((p) => (
            p.bornTime <= dispBar.time && (
              dir === -1
                ? (p.bottom >= zTop - 0.25 * atr && p.bottom <= zTop + 2.0 * atr)
                : (p.top <= zBot + 0.25 * atr && p.top >= zBot - 2.0 * atr)
            )
          ));
          const macroDir = brain?.macroDir ?? (brain?.macroBias === "BULLISH" ? 1 : brain?.macroBias === "BEARISH" ? -1 : 0);
          const shallowFlowOk = macroDir === dir && h1FlowDir === dir;
          if (!poiNear.matched && !hasTightBackedHtfPoi && !shallowFlowOk) {
            continue;
          }

          const confirmation = detectRetailConfirmation({
            evalBars,
            m5Bars,
            tapIdx,
            confIdx,
            retailDir,
            levelPrice: zMid,
            atr,
            cache: ctx,
          });
          if (!confirmation || confirmation.type !== "PIN_BOUNCE") continue;

          const bounceSlice = evalBars.slice(tapIdx, confIdx + 1);
          const retailBounceExtreme = dir === -1
            ? Math.min(...bounceSlice.map((b) => b.low), zBot)
            : Math.max(...bounceSlice.map((b) => b.high), zTop);

          const sweepExtreme = findDisplacedIndicesOk(
            evalBars,
            confIdx,
            dispIdx,
            retailBounceExtreme,
            dir,
            false
          );
          if (sweepExtreme == null) continue;

          const chosenZone = {
            id: z.id || `${tfLabel}_${z.pdaKind}_${bornAt(z)}`,
            kind: z.pdaKind,
            price: zMid,
            side: -retailDir,
            touches: 1,
            priority: 2,
          };

          const cand = buildCounterEntryCandidate({
            modelId: "retail_trap_shallow_pda",
            symbol,
            dir,
            evalBars,
            tfLabel,
            atr,
            pd,
            m5Pd,
            m5Bars,
            dispIdx,
            disp,
            confIdx,
            chosenZone,
            confirmation,
            retailBounceExtreme,
            sweepExtreme,
            poiCache,
            h1FlowDir,
            frames,
            ranges,
            targetDOL,
            brain,
            config,
            minRR,
            units,
            spreadPrice,
            maxSpreadRatio,
          });
          if (cand) return cand;
        }
      }
    }
  }
  return null;
}

const RETAIL_TRAP_DETECTORS = [
  ["retail_trap_inducement", detectSrBounceTrap],
  ["retail_trap_trendline", detectTrendlineTrap],
  ["retail_trap_breakout", detectBreakoutFakeoutTrap],
  ["retail_trap_shallow_pda", detectShallowPdaTrap],
];

export function evaluateAllEntryModels({ symbol, dir, scenario, frames = {}, ranges, targetDOL, config = {}, brain = {} }) {
  if (![1, -1].includes(dir)) return null;
  const now = config.now ?? config.mockTime ?? Date.now();
  config = { ...config, now, scenario, symbolMeta: config.symbolMeta || frames.symbolMeta };
  frames = Object.fromEntries(Object.entries(frames).map(([key, value]) => [key, FRAME_SPEC[key] ? normalizeClosedBars(value, key, { now, timestampSemantics: "UTC_INSTANT" }) : value]));

  const aliasedFrames = { ...frames };
  const pairs = [["M5", "5M"], ["M15", "15M"], ["M30", "30M"], ["H1", "1H"], ["H4", "4H"], ["D1", "1D"]];
  for (const [k1, k2] of pairs) {
    if (aliasedFrames[k1] && !aliasedFrames[k2]) aliasedFrames[k2] = aliasedFrames[k1];
    else if (aliasedFrames[k2] && !aliasedFrames[k1]) aliasedFrames[k1] = aliasedFrames[k2];
  }
  frames = aliasedFrames;

  const activeSlot = getCurrentTimeSlot(new Date(now), config, symbol);
  const sId = String(scenario?.id || "").toLowerCase();
  const scanTfs = [];
  if (sId === "scalp") {
    if (getFrameBars(frames, "M5").length >= 30) scanTfs.push("M5");
    if (getFrameBars(frames, "M15").length >= 30) scanTfs.push("M15");
  } else {
    if (getFrameBars(frames, "M15").length >= 30) scanTfs.push("M15");
    // Allow M5 FVG traps across all active permitted session slots (except deadzone/non-active blocks enforced by evaluateExecutionVetoes)
    const allowM5Session = config.enableM5AllHours !== false || activeSlot?.isKillzone === true;
    if (config.enableM5Traps === true && allowM5Session && getFrameBars(frames, "M5").length >= 30) scanTfs.push("M5");
    if (!scanTfs.length && getFrameBars(frames, "H1").length >= 30) scanTfs.push("H1");
  }
  if (!scanTfs.length) return null;

  const minRR = config.minRR ?? scenario?.minRR ?? 1.8;
  const defaultEnabled = {
    retail_trap_inducement: true,
    retail_trap_trendline: true,
    retail_trap_breakout: true,
    retail_trap_shallow_pda: true,
  };
  const enabled = { ...defaultEnabled, ...(config.enabledModels || {}) };
  const onlyList = Array.isArray(config.onlyModels) && config.onlyModels.length ? config.onlyModels : null;
  if (!config._scanMemo) {
    config = {
      ...config,
      _scanMemo: { htfPdByTf: {}, h1PivotsByLastTime: new Map(), majorLevels: null },
    };
  }

  const candidates = [];
  if (config.candidate) candidates.push(config.candidate);

  const macroDir = brain?.macroDir ?? (brain?.macroBias === "BULLISH" ? 1 : brain?.macroBias === "BEARISH" ? -1 : 0);

  for (const tfLabel of scanTfs) {
    const evalBars = getFrameBars(frames, tfLabel);
    if (!evalBars || evalBars.length < 30) continue;
    if (macroDir !== 0 && macroDir !== dir) continue;

    const ctx = buildTimeframeTrapContext({ symbol, dir, evalBars, tfLabel, frames, ranges, brain, config });
    if (!ctx) continue;

    for (const [id, detectorFn] of RETAIL_TRAP_DETECTORS) {
      if (enabled[id] === false) continue;
      if (onlyList && !onlyList.includes(id)) continue;
      const modelThresholds = config.modelThresholds?.[id] || {};
      const effectiveMinRR = modelThresholds.minRR ?? minRR;
      const candidate = detectorFn({
        ctx,
        symbol,
        dir,
        frames,
        ranges,
        targetDOL,
        brain,
        config: { ...config, symbol },
        minRR: effectiveMinRR,
      });
      if (candidate) candidates.push(candidate);
    }
  }

  if (!candidates.length) return null;
  for (const candidate of candidates) {
    const gate = evaluateExecutionVetoes({ symbol, dir, entry: candidate.entry, sl: candidate.sl, brain, frames, config, now: config.now, candidate });
    candidate.vetoes = gate.vetoes;
    candidate.permitted = gate.permitted;
    candidate.timeSlotAffinity = Number(activeSlot?.modelAffinities?.[candidate.id] || 0);
  }

  const decisionResult = evaluateEntryModelDecisionEngine({
    candidates,
    symbol,
    dir,
    scenario,
    frames,
    ranges,
    targetDOL,
    brain,
    config,
    now,
  });

  if (!decisionResult) return null;
  return {
    ...decisionResult,
    modelId: decisionResult.id,
    modelName: decisionResult.name,
    modelBadge: decisionResult.badge,
    timeSlot: activeSlot,
  };
}

function veto(code, reason) {
  return { code, reason };
}

export function hasModelEvidence(candidate, dir) {
  if (!candidate) return false;
  if (candidate.isExistingTrade) return true;
  const modelId = candidate.modelId || candidate.id || candidate.type?.toLowerCase();
  if (!modelId || !isRetailTrapModel(modelId)) return false;
  if (!finite(candidate.entry) || !finite(candidate.sl) || candidate.entry <= 0 || candidate.sl <= 0) return false;
  if (!opposite(dir, candidate.sl, candidate.entry)) return false;

  const e = candidate.evidence;
  if (!e) return false;
  if (finite(e.formationTime) && e.formationTime <= 0) return false;
  if (!e.retailZone || !e.retailConfirmation || !finite(e.retailStopsPrice) || !e.displacement?.valid || !finite(e.sweepExtreme)) {
    return false;
  }
  return true;
}

export function evaluateExecutionVetoes({ symbol, dir, entry, sl, brain = {}, frames = {}, config = {}, now = new Date(), candidate = null }) {
  candidate ||= config.candidate || config.tradeIdea || null;
  const nowMs = new Date(now).getTime();
  const vetoes = [];

  if (symbol && (config.blacklist || []).some((s) => canonOf(s) === canonOf(symbol))) {
    vetoes.push(veto("BLACKLISTED", `Trade symbol ${symbol} is blacklisted in configuration.`));
  }
  if (!candidate || !hasModelEvidence(candidate, dir)) {
    vetoes.push(veto("NO_STRICT_MODEL", "A complete causal Retail Trap model with confirmed retail bait & counter-displacement evidence is required."));
  }
  if (candidate?.diagnosticOnly || candidate?.legacyDiagnostic || candidate?.evidence?.diagnosticOnly || candidate?.evidence?.legacyDiagnostic) {
    vetoes.push(veto("DIAGNOSTIC_ONLY", "Diagnostic setups are not eligible for execution."));
  }
  if (candidate && config.enabledModels?.[candidate.modelId] === false) {
    vetoes.push(veto("MODEL_DISABLED", "This entry model is disabled."));
  }
  const scenarioId = String(config.scenario?.id || candidate?.scenario?.id || candidate?.horizon || "").toLowerCase();
  if (scenarioId === "scalp" || scenarioId === "swing") {
    vetoes.push(veto("HORIZON_DISABLED", "Only Day Trade horizon (4H-15M/5M) is active in TradeSpace."));
  }
  const isDayDisabled = config.enabledHorizons && config.enabledHorizons.day === false;
  if ((scenarioId === "day" || scenarioId === "day_trade") && isDayDisabled) {
    vetoes.push(veto("HORIZON_DISABLED", "Day Trade horizon is disabled in settings."));
  }
  if (candidate?.evidence && finite(candidate.evidence.formationTime) && timeOf({ time: candidate.evidence.formationTime }) > nowMs + 60_000) {
    vetoes.push(veto("NON_CAUSAL_MODEL", "Entry model formation is in the future."));
  }
  if (![1, -1].includes(dir) || !finite(entry) || !finite(sl) || entry <= 0 || sl <= 0 || !opposite(dir, sl, entry)) {
    vetoes.push(veto("INVALID_GEOMETRY", "Direction, entry, and structural stop are not valid."));
  }

  const isExistingTrade = Boolean(
    config.isExistingTrade ||
    config.skipLimitGeometryCheck ||
    candidate?.isExistingTrade ||
    candidate?.filledAt != null ||
    ["FILLED", "ACTIVE", "PARTIALLY_FILLED"].includes(String(candidate?.status || "").toUpperCase())
  );

  if (!isExistingTrade) {
    const candTf = candidate?.tf || "M15";
    const curPx = Number(candidate?.currentPrice ?? getFrameBars(frames, candTf).at(-1)?.close ?? frames.M5?.at(-1)?.close ?? frames.M15?.at(-1)?.close);
    if (finite(curPx) && curPx > 0) {
      if (dir === 1 && entry > curPx) {
        vetoes.push(veto("INVERTED_LIMIT_ENTRY", `Buy limit entry (${entry}) is above market price (${curPx}); TradeSpace only stages passive retracement limits.`));
      } else if (dir === -1 && entry < curPx) {
        vetoes.push(veto("INVERTED_LIMIT_ENTRY", `Sell limit entry (${entry}) is below market price (${curPx}); TradeSpace only stages passive retracement limits.`));
      }

      // 1. Target Runway Consumption Guard: allow up to 85% before flagging exhaustion
      const candidateTargets = Array.isArray(candidate?.targets) ? candidate.targets : null;
      const targetPrice = Number(candidateTargets?.at(-1)?.price ?? candidate?.tp ?? brain?.targetDOL?.price);
      if (finite(targetPrice) && targetPrice > 0) {
        const totalTargetDist = dir === 1 ? (targetPrice - entry) : (entry - targetPrice);
        if (totalTargetDist > 0) {
          const moveInDir = dir === 1 ? (curPx - entry) : (entry - curPx);
          if (moveInDir > 0) {
            const consumedRatio = moveInDir / totalTargetDist;
            const maxConsumedRatio = (config.maxRunwayConsumedPct ?? 85) / 100;
            if (consumedRatio >= maxConsumedRatio) {
              vetoes.push(veto("TARGET_RUNWAY_EXHAUSTED", `Target distance already ${Math.round(consumedRatio * 100)}% consumed before entry fill; awaiting retracement.`));
            }
          }
        }
      }

      // 2. Maximum Entry Distance Proximity Guard
      const riskDist = Math.abs(entry - sl);
      const distFromEntry = Math.abs(curPx - entry);
      const maxDistanceR = config.maxEntryDistanceR ?? 3.2;
      if (riskDist > 0 && distFromEntry > 0 && (distFromEntry / riskDist) >= maxDistanceR) {
        vetoes.push(veto("ENTRY_TOO_DISTANT", `Entry (${entry}) is ${(distFromEntry / riskDist).toFixed(1)}R away from market (${curPx}).`));
      }
    }
  }

  const clock = isTradingPermittedNow(now, config, symbol);
  if (!clock.permitted) vetoes.push(veto(clock.isDeadZone ? "DEAD_ZONE" : "TIMING", clock.reason));

  const isCryptoAsset = /^(BTC|ETH)/.test(canonOf(symbol || ""));
  if (!isCryptoAsset && config.allowFridayLateEntries !== true) {
    const eetDay = getEetDayOfWeek(now);
    const eetClock = getEetTime(now);
    if (eetDay === 5 && eetClock.totalMinutes >= 1110) {
      vetoes.push(veto("TIMING", "Friday pre-weekend protection (after 18:30 EET): avoiding weekend gap exposure on TradFi assets."));
    }
  }
  if (config.allowHolidayEntries !== true && isHolidayThinLiquidityWindow(now)) {
    vetoes.push(veto("TIMING", "Year-end holiday thin-liquidity pause (Dec 20 - Jan 2 EET)."));
  }

  const brainDolOk = brain.targetDOL && finite(brain.targetDOL?.price) && brain.targetDOL.price > 0 && liveTarget(brain.targetDOL) && side(dir, Number(brain.targetDOL.price), entry) && alignedTargetSide(brain.targetDOL, dir);
  const candDolOk = candidate?.targetDOL && finite(candidate.targetDOL?.price) && candidate.targetDOL.price > 0 && liveTarget(candidate.targetDOL) && side(dir, Number(candidate.targetDOL.price), entry) && alignedTargetSide(candidate.targetDOL, dir);
  if ((brain.targetDOL || candidate?.targetDOL) && !brainDolOk && !candDolOk) {
    vetoes.push(veto("DOL_MISALIGNED", "Causal, unconsumed Draw on Liquidity is missing or its target side disagrees with the limit."));
  }

  const macroDir = brain.macroDir ?? (brain.macroBias === "BULLISH" ? 1 : brain.macroBias === "BEARISH" ? -1 : 0);
  const candidateModelId = candidate?.modelId || candidate?.id;
  const isExhaustionFade = Boolean(
    isRetailTrapModel(candidateModelId) &&
    brain?.retailTrapContext?.exhaustionFadeDir === dir &&
    macroDir === 0
  );
  const isPoiTrapException = Boolean(
    isRetailTrapModel(candidateModelId) &&
    (candidate?.evidence?.htfPoiRejection === true || isExhaustionFade) &&
    macroDir === 0
  );

  if (!macroDir || macroDir !== dir) {
    if (!isPoiTrapException) {
      vetoes.push(veto("HTF_MACRO", "D1/H4 macro direction is neutral, undefined, or opposes the trade direction."));
    }
  }

  const riskDistGlobal = Math.abs(entry - sl);
  const candTfGlobal = candidate?.tf || "M15";
  if (!isExistingTrade && config.enforceMinSlAtr !== false && finite(riskDistGlobal) && riskDistGlobal > 0) {
    const dispAtr10 = Number(candidate?.evidence?.displacement?.atr10);
    if (finite(dispAtr10) && dispAtr10 > 0 && riskDistGlobal < 1.2 * dispAtr10 && (getFrameBars(frames, candTfGlobal)?.length || 0) >= 15) {
      vetoes.push(veto("SL_TOO_TIGHT", `Structural stop (${riskDistGlobal.toFixed(5)}) is tighter than 1.2x ${candTfGlobal} ATR (${dispAtr10.toFixed(5)}).`));
    }
  }

  if (!isExistingTrade && config.enforceHtfTrendGuard !== false && (frames.D1?.length || 0) >= 20 && (frames.H4?.length || 0) >= 7) {
    const d1Slice = frames.D1.slice(-20);
    const d1Sma20 = d1Slice.reduce((s, b) => s + Number(b.close || 0), 0) / d1Slice.length;
    const h4AnchorClose = Number(frames.H4[frames.H4.length - 7]?.close);
    const refPx = Number(frames.M15?.at(-1)?.close ?? getFrameBars(frames, candTfGlobal)?.at(-1)?.close ?? frames.H4.at(-1)?.close);
    if (finite(refPx) && finite(d1Sma20) && d1Sma20 > 0 && finite(h4AnchorClose) && h4AnchorClose > 0) {
      const d1TrendDir = refPx > d1Sma20 ? 1 : refPx < d1Sma20 ? -1 : 0;
      const h4MomDir = refPx > h4AnchorClose ? 1 : refPx < h4AnchorClose ? -1 : 0;
      if (d1TrendDir === -dir && h4MomDir === -dir) {
        vetoes.push(veto("DUAL_HTF_COUNTER_TREND", `Both D1 20-bar trend (${d1TrendDir > 0 ? "BULL" : "BEAR"}) and 24h H4 momentum (${h4MomDir > 0 ? "BULL" : "BEAR"}) oppose trade direction.`));
      }
    }
  }

  const range = brain.dealingRange || brain.ranges?.H4 || brain.ranges?.D1;
  if (range && (!finite(range?.high) || !finite(range?.low) || range.high <= range.low)) {
    vetoes.push(veto("MISSING_DEALING_RANGE", "A causally confirmed HTF dealing range is required."));
  } else if (range) {
    if (dir === 1 ? range.coveragePct >= 92 : range.coveragePct <= 8) {
      vetoes.push(veto("EXHAUSTED_RANGE_CEILING", `Market price has consumed ${range.coveragePct}% of the HTF dealing range.`));
    }
    const h4Cov = finite(brain.h4CoveragePct) ? Number(brain.h4CoveragePct) : (finite(brain.ranges?.H4?.coveragePct) ? Number(brain.ranges.H4.coveragePct) : null);
    if (!isExistingTrade && config.enforceH4RangeBalance !== false && h4Cov != null && (frames.H4?.length || 0) >= 20) {
      if (dir === 1 ? h4Cov > 70 : h4Cov < 30) {
        vetoes.push(veto("EXHAUSTED_RANGE_CEILING", `Market at ${h4Cov}% of H4 dealing range exceeds ${dir === 1 ? "70% long ceiling" : "30% short floor"}; await pullback.`));
      }
    }
    const m15Cov = finite(brain.m15CoveragePct) ? Number(brain.m15CoveragePct) : (finite(brain.ranges?.M15?.coveragePct) ? Number(brain.ranges.M15.coveragePct) : null);
    if (!isExistingTrade && config.enforceM15RangeExtreme !== false && m15Cov != null && (frames.M15?.length || 0) >= 20) {
      if (dir === 1 ? m15Cov >= 95 : m15Cov <= 5) {
        vetoes.push(veto("EXHAUSTED_RANGE_CEILING", `Market price has consumed ${m15Cov}% of M15 dealing range.`));
      }
    }
    const skipPdCheck = isRetailTrapModel(candidateModelId) && candidate?.evidence?.entryZoneType === "FVG";
    if (!skipPdCheck && !isPoiTrapException && !candidate?.evidence?.htfPoiRejection && finite(range.eq) && finite(range.high) && finite(range.low)) {
      const buffer = (range.high - range.low) * 0.22;
      if (dir === 1 && entry > range.eq + buffer) {
        vetoes.push(veto("PREMIUM_DISCOUNT", `Buy limit entry (${entry}) is deep in premium of the HTF dealing range.`));
      } else if (dir === -1 && entry < range.eq - buffer) {
        vetoes.push(veto("PREMIUM_DISCOUNT", `Sell limit entry (${entry}) is deep in discount of the HTF dealing range.`));
      }
    }
  }

  const gatekeeper = brain.horizons?.DAY?.gatekeeper || brain.dayTraderContext?.ltfGatekeeper;
  if (gatekeeper?.vetoActive && gatekeeper.triggerStatus === "BLOCKED") {
    vetoes.push(veto("LTF_GATEKEEPER", gatekeeper.vetoReason || "Lower-timeframe gatekeeper has blocked delivery."));
  }

  const isBrainWaiting = brain.action === "WAIT_FOR_15M_PULLBACK" || brain.action === "WAIT_FOR_15M_TRIGGER" || brain.action === "TRAP_ABSORPTION_WATCH";
  const isExhaustedVerdict = Boolean(brain.verdict?.startsWith("EXHAUSTED"));
  const isOpposingMacro = !isExhaustedVerdict && (
    (dir === 1 && (brain.macroCompass === "BEARISH" || brain.macroDir === -1 || brain.verdict?.includes("BEARISH"))) ||
    (dir === -1 && (brain.macroCompass === "BULLISH" || brain.macroDir === 1 || brain.verdict?.includes("BULLISH")))
  );
  const fvgTrapAlignedBypass = isRetailTrapModel(candidateModelId) && candidate?.evidence?.entryZoneType === "FVG" && macroDir === dir && !isOpposingMacro && !isExhaustedVerdict && !String(brain.verdict || "").includes("CHOP");

  if (!fvgTrapAlignedBypass && ((brain.action === "STAND_ASIDE" && !isPoiTrapException) || isOpposingMacro)) {
    vetoes.push(veto("BRAIN_NOT_PERMITTED", `Brain paused ${dir === 1 ? "LONG" : "SHORT"} (action: ${brain.action || "BLOCKED"}, verdict: ${brain.verdict || "UNKNOWN"}).`));
  } else if (!fvgTrapAlignedBypass && !isBrainWaiting && !isPoiTrapException && (dir === 1 ? brain.allowedToLong !== true : brain.allowedToShort !== true)) {
    vetoes.push(veto("BRAIN_NOT_PERMITTED", `Brain has not approved ${dir === 1 ? "LONG" : "SHORT"} (action: ${brain.action || "BLOCKED"}, verdict: ${brain.verdict || "UNKNOWN"}).`));
  }

  if (config.allowedDirections === "long_only" && dir === -1) {
    vetoes.push(veto("DIRECTION_FILTER", "Trading restricted to Longs Only by user setting."));
  } else if (config.allowedDirections === "short_only" && dir === 1) {
    vetoes.push(veto("DIRECTION_FILTER", "Trading restricted to Shorts Only by user setting."));
  }

  if (brain.verdict && ((isExhaustedVerdict && !isPoiTrapException) || (brain.verdict.includes("CHOP") && !isPoiTrapException))) {
    vetoes.push(veto("MARKET_BRAIN_REGIME", `Market brain diagnosed non-executable regime: ${brain.verdict}`));
  }
  for (const reason of brain.vetoes || []) if (!vetoes.some((x) => x.code === reason.code)) vetoes.push(reason);

  const risk = Math.abs(entry - sl);
  const targets = Array.isArray(candidate?.targets) ? candidate.targets : null;
  const targetPrice = targets?.at(-1)?.price || candidate?.tp;
  const fullReward = targetPrice ? dir * (targetPrice - entry) : 0;
  const fullRR = fullReward > 0 && risk > 0 ? Math.round((fullReward / risk) * 100) / 100 : (Number(candidate?.targetRR || candidate?.rr) || 0);
  const modelThresholds = config.modelThresholds?.[candidateModelId] || {};
  const minRR = modelThresholds.minRR ?? config.propFirmMinRR ?? config.minRR ?? 1.8;

  if (risk > 0 && fullRR > 0 && fullRR < minRR - 0.05) {
    vetoes.push(veto("MIN_RR", `Target structural reward (${fullRR}R) is below minimum R:R (${minRR}R).`));
  }
  if (candidate && targets?.length && !targets.every((t) => t && finite(t.price) && t.price > 0 && alignedTargetSide(t, dir))) {
    vetoes.push(veto("INVALID_TARGETS", "Positive, directional, ordered structural targets are required."));
  }

  const snapshot = frames.snapshot;
  const requiredTfs = config.scenario?.requiredTfs || ["D1", "H4", "H1", "M15", candidate?.tf || "M5"];
  if (snapshot && (!snapshot.closedOnly || snapshot.semantics !== "UTC_INSTANT" || snapshot.stale === true)) {
    vetoes.push(veto("STALE_DATA", "Closed UTC snapshot is missing; setup remains diagnostic only."));
  }
  for (const tfKey of [...new Set(requiredTfs)]) {
    const tfBars = frames[tfKey];
    if (!tfBars?.length) continue;
    const spec = FRAME_SPEC[tfKey];
    if (spec && tfBars.some((b) => ![b.open, b.high, b.low, b.close, b.time].every(finite) || b.low <= 0 || b.high < Math.max(b.open, b.close) || b.low > Math.min(b.open, b.close) || b.high < b.low)) {
      vetoes.push(veto("NON_CAUSAL_OHLC", `${tfKey} contains malformed or non-positive OHLC bars.`));
    }
  }

  return { permitted: vetoes.length === 0, vetoes };
}

export { BREAKDOWN_WEIGHTS, evaluateEntryModelDecisionEngine };
