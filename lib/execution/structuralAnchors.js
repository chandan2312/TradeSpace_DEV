// lib/execution/structuralAnchors.js
// Dynamic Structural Candle Level Finder (High / Low / Open / Close + Buffer) & Per-Anchor Translation.
// Pure UTC epoch seconds for bar timestamps (Rule 1.7 compliant).

const TF_SEC_MAP = {
  M1: 60, "1M": 60,
  M5: 300, "5M": 300,
  M15: 900, "15M": 900,
  M30: 1800, "30M": 1800,
  H1: 3600, "1H": 3600,
  H4: 14400, "4H": 14400,
  D1: 86400, "1D": 86400,
};

export function normalizeTfCode(tf = "M5") {
  const u = String(tf || "M5").trim().toUpperCase();
  if (u === "1M" || u === "M1") return "M1";
  if (u === "5M" || u === "M5") return "M5";
  if (u === "15M" || u === "M15") return "M15";
  if (u === "30M" || u === "M30") return "M30";
  if (u === "1H" || u === "H1") return "H1";
  if (u === "4H" || u === "H4") return "H4";
  if (u === "1D" || u === "D1") return "D1";
  return "M5";
}

function estimateAtr(bars, endIdx, period = 20) {
  const start = Math.max(1, endIdx - period + 1);
  let sum = 0;
  let count = 0;
  for (let i = start; i <= endIdx; i++) {
    const b = bars[i];
    const prev = bars[i - 1];
    if (!b) continue;
    const h = Number(b.high);
    const l = Number(b.low);
    const pc = prev ? Number(prev.close) : Number(b.open);
    if (!Number.isFinite(h) || !Number.isFinite(l)) continue;
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    if (tr > 0) {
      sum += tr;
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Find the structural candle High/Low/Open/Close closest to `targetPrice`.
 * Prioritizes:
 *   1. Close proximity to candle OHLC
 *   2. Swing highs/lows (3-bar fractals)
 *   3. Natural role semantics (e.g. BUY SL -> LOW, BUY TP -> HIGH, SELL SL -> HIGH, SELL TP -> LOW)
 */
export function matchPriceToStructuralCandle({
  bars = [],
  tf = "M5",
  targetPrice,
  role = "SL", // "ENTRY" | "SL" | "TP"
  side = "BUY",
  lookbackBars = 350,
}) {
  const px = Number(targetPrice || 0);
  const normTf = normalizeTfCode(tf);
  if (!(px > 0) || !Array.isArray(bars) || bars.length === 0) {
    return {
      matched: false,
      role,
      tf: normTf,
      field: "RAW",
      timeUtc: 0,
      candlePrice: px,
      padPts: 0,
    };
  }

  const endIdx = bars.length - 1;
  const startIdx = Math.max(0, bars.length - lookbackBars);
  const atr = estimateAtr(bars, endIdx, 24) || px * 0.0015;
  const tolerance = Math.max(atr * 0.65, px * 0.0012);
  const isBuy = String(side).toUpperCase() !== "SELL";

  const preferredField =
    role === "SL"
      ? isBuy
        ? "LOW"
        : "HIGH"
      : role === "TP"
      ? isBuy
        ? "HIGH"
        : "LOW"
      : null;

  let best = null;
  let bestScore = Infinity;

  for (let i = endIdx; i >= startIdx; i--) {
    const b = bars[i];
    if (!b) continue;
    const t = Number(b.time || b.timeSec || 0);
    if (!(t > 0)) continue;

    const prev = i > 0 ? bars[i - 1] : null;
    const next = i < endIdx ? bars[i + 1] : null;
    const isSwingHigh = Boolean(prev && next && Number(b.high) >= Number(prev.high) && Number(b.high) > Number(next.high));
    const isSwingLow = Boolean(prev && next && Number(b.low) <= Number(prev.low) && Number(b.low) < Number(next.low));

    const candidates = [
      { field: "HIGH", val: Number(b.high), isSwing: isSwingHigh },
      { field: "LOW", val: Number(b.low), isSwing: isSwingLow },
      { field: "OPEN", val: Number(b.open), isSwing: false },
      { field: "CLOSE", val: Number(b.close), isSwing: false },
    ];

    for (const c of candidates) {
      if (!Number.isFinite(c.val) || c.val <= 0) continue;
      const dist = Math.abs(px - c.val);
      if (dist > tolerance) continue;

      // Directional safety for SL padding: prefer candle extremums that align cleanly with stop placement
      let roleBonus = 0;
      if (preferredField === c.field) roleBonus -= atr * 0.12;
      if (c.isSwing) roleBonus -= atr * 0.14;
      // Mild preference for more recent structural candles when tied
      const recencyPenalty = (endIdx - i) * atr * 0.0004;

      const score = dist + roleBonus + recencyPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = {
          matched: true,
          role,
          tf: normTf,
          field: c.field,
          timeUtc: Math.round(t > 1e12 ? t / 1000 : t),
          candlePrice: c.val,
          padPts: Number((px - c.val).toFixed(6)),
          isSwing: c.isSwing,
          barOhlc: {
            open: Number(b.open),
            high: Number(b.high),
            low: Number(b.low),
            close: Number(b.close),
          },
        };
      }
    }
  }

  if (best) return best;

  // Unmatched gap target: still attach latest closed bar UTC time for accurate current-hour offset lookup
  const lastBar = bars[endIdx];
  const lastT = Number(lastBar?.time || 0);
  return {
    matched: false,
    role,
    tf: normTf,
    field: "RAW",
    timeUtc: lastT > 0 ? Math.round(lastT > 1e12 ? lastT / 1000 : lastT) : 0,
    candlePrice: px,
    padPts: 0,
  };
}

/**
 * Scan chart bars for all 3 handles (Entry, SL, TP) of a Chart RR Box.
 */
export function detectStructuralAnchorsForRR({
  bars = [],
  tf = "M5",
  entryPrice = 0,
  slPrice = 0,
  tpPrice = 0,
  side = "BUY",
}) {
  return {
    tf: normalizeTfCode(tf),
    entry: matchPriceToStructuralCandle({ bars, tf, targetPrice: entryPrice, role: "ENTRY", side }),
    sl: matchPriceToStructuralCandle({ bars, tf, targetPrice: slPrice, role: "SL", side }),
    tp: matchPriceToStructuralCandle({ bars, tf, targetPrice: tpPrice, role: "TP", side }),
  };
}

export function formatUtcHourLabel(timeUtcSec) {
  const t = Number(timeUtcSec || 0);
  if (!(t > 0)) return "";
  const d = new Date(t * 1000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/**
 * Resolve offset from an account's stored hourly offset curve for a given anchor timestamp,
 * falling back smoothly through:
 *   1. Exact recorded UTC hour bucket -> account.hourlyOffsets[symbol].byHourUtc[hourSec]
 *   2. Rolling same UTC hour-of-day -> account.hourlyOffsets[symbol].byUtcHourOfDay[utcHour]
 *   3. Account's current live quote offset (liveOffset)
 */
export function lookupHourlyOffset({
  account,
  symbolCandidates = [],
  anchorTimeUtc = 0,
  liveOffset = 0,
  hasLiveQuote = false,
}) {
  const map = account?.hourlyOffsets;
  let symLedger = null;
  if (map && typeof map === "object") {
    for (const raw of symbolCandidates) {
      if (!raw) continue;
      const k = String(raw).trim().toUpperCase().split(/[\s./]/)[0];
      if (map[raw]) { symLedger = map[raw]; break; }
      if (map[k]) { symLedger = map[k]; break; }
    }
  }

  const t = Number(anchorTimeUtc || 0);
  if (symLedger && t > 0) {
    const hourSec = Math.floor(t / 3600) * 3600;
    const exactVal = symLedger.byHourUtc?.[String(hourSec)];
    if (Number.isFinite(Number(exactVal))) {
      return { offset: Number(exactVal), source: "hourly_exact", hourUtc: new Date(hourSec * 1000).getUTCHours() };
    }
    const utcHour = new Date(t * 1000).getUTCHours();
    const todVal = symLedger.byUtcHourOfDay?.[String(utcHour)];
    if (Number.isFinite(Number(todVal))) {
      return { offset: Number(todVal), source: "hourly_tod", hourUtc: utcHour };
    }
  }

  if (hasLiveQuote) {
    return { offset: Number(liveOffset || 0), source: "live_quote", hourUtc: null };
  }
  if (symLedger && Number.isFinite(Number(symLedger.lastOffset))) {
    return { offset: Number(symLedger.lastOffset), source: "ledger_last", hourUtc: null };
  }
  return { offset: Number(liveOffset || 0), source: "fallback", hourUtc: null };
}

export { TF_SEC_MAP };
