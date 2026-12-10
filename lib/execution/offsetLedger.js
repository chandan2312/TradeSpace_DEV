// lib/execution/offsetLedger.js
// Hourly VPS-Broker vs Multi-Account (MT5 CFD Brokers + NT8 Futures) Basis & Price Offset Ledger.
// Pure UTC epoch hour buckets (hourUtcSec = Math.floor(utcSec / 3600) * 3600) per Rule 1.7.

import { canonOf } from "../autonomous/symbols.js";
import { getVpsQuotesMap } from "../realtime.js";

const g = globalThis;
if (!g._tsOffsetWriteThrottle) g._tsOffsetWriteThrottle = new Map();

export function getUtcHourBucketSec(nowMs = Date.now()) {
  const sec = Math.floor(Number(nowMs) / 1000);
  return Math.floor(sec / 3600) * 3600;
}

/**
 * Map a raw spec key (e.g. "MNQ", "NQ", "MES", "NAS100", "XAUUSD") to canonical VPS symbol.
 */
export function resolveCanonicalVpsSymbol(rawKey) {
  const upper = String(rawKey || "").trim().toUpperCase().split(/[\s./]/)[0];
  const futuresToCanon = {
    MNQ: "NAS100", NQ: "NAS100",
    MES: "SP500", ES: "SP500",
    MYM: "DJ30", YM: "DJ30",
    MGC: "XAUUSD", GC: "XAUUSD",
    MCL: "USOIL", CL: "USOIL",
    M6E: "EURUSD", "6E": "EURUSD",
    M6B: "GBPUSD", "6B": "GBPUSD",
    M6J: "USDJPY", "6J": "USDJPY",
    FDXS: "GER40", FDAX: "GER40",
    MBT: "BTCUSD", BTC: "BTCUSD",
  };
  if (futuresToCanon[upper]) return futuresToCanon[upper];
  return canonOf(upper).toUpperCase();
}

/**
 * Look up live canonical VPS reference quote from in-memory WebSocket/AlertEngine cache.
 */
export function getFreshVpsQuote(canonSym, maxAgeMs = 180_000) {
  const canon = canonOf(canonSym).toUpperCase();
  const quotes = getVpsQuotesMap();
  let q = quotes?.get(canon);
  if (!q && g._tsLastBroadcastTick instanceof Map) {
    const b = g._tsLastBroadcastTick.get(canon);
    if (b && (b.bid > 0 || b.ask > 0)) {
      const mid = b.bid > 0 && b.ask > 0 ? (b.bid + b.ask) * 0.5 : (b.bid || b.ask);
      q = { bid: b.bid, ask: b.ask, mid, ts: b.broadcastAt || 0 };
    }
  }
  if (!q || !(q.mid > 0)) return null;
  if (q.ts > 0 && Date.now() - q.ts > maxAgeMs) return null;
  return q;
}

/**
 * Record hourly VPS vs Account offset samples into MongoDB `execution_offsets` (throttled every 30s per key/hour).
 */
export async function recordAccountHourlyOffsets({
  db,
  accountKey,
  cleanSymbolSpecs,
  nowMs = Date.now(),
  throttleMs = 30_000,
  forceRecord = false,
  vpsQuoteOverride = null,
}) {
  if (!db || !accountKey || !cleanSymbolSpecs || typeof cleanSymbolSpecs !== "object") return 0;

  const hourUtcSec = getUtcHourBucketSec(nowMs);
  const utcHour = new Date(hourUtcSec * 1000).getUTCHours();
  const offsetsCol = db.collection("execution_offsets");

  if (!g._tsOffsetsIndexReady) {
    g._tsOffsetsIndexReady = offsetsCol
      .createIndex({ accountKey: 1, specKey: 1, hourUtcSec: 1 }, { unique: true })
      .then(() => offsetsCol.createIndex({ hourUtcSec: -1 }))
      .catch(() => {});
  }
  await g._tsOffsetsIndexReady;

  const ops = [];
  for (const [specKey, spec] of Object.entries(cleanSymbolSpecs)) {
    const accMid = Number(spec?.mid || 0);
    if (!(accMid > 0)) continue;

    const vpsCanon = resolveCanonicalVpsSymbol(specKey);
    const vpsQ =
      (vpsQuoteOverride && (vpsQuoteOverride[vpsCanon] || vpsQuoteOverride[specKey])) ||
      getFreshVpsQuote(vpsCanon);
    const vpsMid = Number(vpsQ?.mid || (vpsQ?.bid > 0 && vpsQ?.ask > 0 ? (vpsQ.bid + vpsQ.ask) * 0.5 : vpsQ?.bid || vpsQ?.ask || 0));
    if (!(vpsMid > 0)) continue;

    const offset = Number((accMid - vpsMid).toFixed(6));
    // Reject >8% outlier corruption (wrong broker symbol mapping)
    if (Math.abs(offset) / vpsMid > 0.08) continue;

    const throttleKey = `${accountKey}:${specKey}:${hourUtcSec}`;
    const lastWrite = g._tsOffsetWriteThrottle.get(throttleKey) || 0;
    if (!forceRecord && nowMs - lastWrite < throttleMs) continue;
    g._tsOffsetWriteThrottle.set(throttleKey, nowMs);

    ops.push({
      updateOne: {
        filter: { accountKey, specKey, hourUtcSec },
        update: {
          $inc: { sampleCount: 1, sumOffset: offset },
          $min: { minOffset: offset },
          $max: { maxOffset: offset },
          $set: {
            vpsCanon,
            lastOffset: offset,
            vpsRefPrice: vpsMid,
            accountPrice: accMid,
            updatedAt: new Date(nowMs),
          },
          $setOnInsert: {
            accountKey,
            specKey,
            hourUtcSec,
            utcHour,
            createdAt: new Date(nowMs),
          },
        },
        upsert: true,
      },
    });
  }

  if (ops.length > 0) {
    await offsetsCol.bulkWrite(ops, { ordered: false }).catch(() => {});
  }
  return ops.length;
}

/**
 * Load rolling 7-day / 48-hour offset curves for all execution accounts in one lightweight query.
 * Returns Map<accountKey, { [specKey]: { byHourUtc: {...}, byUtcHourOfDay: {...}, lastOffset, recentHours: [...] } }>
 */
export async function loadHourlyOffsetSummaries(db, { lookbackHours = 168 } = {}) {
  const byAccount = new Map();
  if (!db) return byAccount;

  const cutoffSec = getUtcHourBucketSec(Date.now() - lookbackHours * 3600 * 1000);
  const docs = await db
    .collection("execution_offsets")
    .find({ hourUtcSec: { $gte: cutoffSec } })
    .sort({ hourUtcSec: -1 })
    .limit(4000)
    .toArray()
    .catch(() => []);

  // Aggregate by accountKey -> specKey -> hourUtcSec & utcHour
  const todSums = new Map();
  for (const d of docs) {
    const accKey = d.accountKey;
    const specKey = d.specKey;
    if (!accKey || !specKey) continue;

    const avg = d.sampleCount > 0 ? Number((d.sumOffset / d.sampleCount).toFixed(5)) : Number(d.lastOffset || 0);

    if (!byAccount.has(accKey)) byAccount.set(accKey, {});
    const accMap = byAccount.get(accKey);
    if (!accMap[specKey]) {
      accMap[specKey] = {
        byHourUtc: {},
        byUtcHourOfDay: {},
        lastOffset: avg,
        recentHours: [],
      };
    }
    const entry = accMap[specKey];
    entry.byHourUtc[String(d.hourUtcSec)] = avg;
    if (entry.recentHours.length < 24) {
      entry.recentHours.push({
        hourUtcSec: d.hourUtcSec,
        utcHour: d.utcHour,
        avgOffset: avg,
        minOffset: d.minOffset,
        maxOffset: d.maxOffset,
        samples: d.sampleCount || 1,
      });
    }

    const todKey = `${accKey}::${specKey}::${d.utcHour}`;
    const prev = todSums.get(todKey) || { sum: 0, n: 0, accKey, specKey, utcHour: d.utcHour };
    prev.sum += avg;
    prev.n += 1;
    todSums.set(todKey, prev);
  }

  for (const { accKey, specKey, utcHour, sum, n } of todSums.values()) {
    if (n <= 0) continue;
    const entry = byAccount.get(accKey)?.[specKey];
    if (entry) {
      entry.byUtcHourOfDay[String(utcHour)] = Number((sum / n).toFixed(5));
    }
  }

  return byAccount;
}
