/**
 * strategies_futures_prop_high_wr_v1.js
 *
 * Strictly Intraday Same-Day Flat High-WR (~60-65% Non-Loss @ ~1:1 R:R) Futures Prop Suite
 * Assets: NAS100, SP500, DJ30 (close 16:05 NY), XAUUSD (close 16:45 NY)
 * Every rule, parameter, and prop wrapper frozen strictly on < 2025-01-01 IS data before any 2025-2026 OOS run.
 *
 * Strictly obeys AGENTS.md:
 *  - Rule 1.7 Unified Timezone Protocol: UTC timestamps; EET via lib/time.js; NY via IANA America/New_York
 *  - Rule 1.8 Golden Engine Execution: runs inside canonical experimental_engine.js (0 modifications to lib/)
 */
import { getEetDayOfWeek, getEetOffsetSec, getEetTime, getTradingDayKey } from '../../../lib/time.js';

export const FUTURES_PROP_HIGH_WR_V1_SPECS = Object.freeze({
  hw_nas_ibs_dip:  { symbol: 'NAS100', tf: 'M15', weight: 1.00, targetRR: 1.00, pureBracket: false, nyCloseMin: 965 },
  hw_nas_m5_ext:   { symbol: 'NAS100', tf: 'M5',  weight: 1.00, targetRR: 1.00, pureBracket: false, nyCloseMin: 965 },
  hw_sp_m5_ext:    { symbol: 'SP500',  tf: 'M5',  weight: 1.00, targetRR: 1.00, pureBracket: false, nyCloseMin: 965 },
  hw_sp_ibs_ny:    { symbol: 'SP500',  tf: 'M15', weight: 1.00, targetRR: 0.90, pureBracket: true,  nyCloseMin: 965 },
  hw_dj_m5_ext_d1: { symbol: 'DJ30',   tf: 'M5',  weight: 1.00, targetRR: 1.00, pureBracket: false, nyCloseMin: 965 },
  hw_xau_swp_glb:  { symbol: 'XAUUSD', tf: 'M15', weight: 1.00, targetRR: 1.00, pureBracket: true,  nyCloseMin: 1005 },
});

export const LOCKED_FUTURES_PROP_HIGH_WR_V1_IDS = Object.freeze([
  'hw_nas_ibs_dip',
  'hw_nas_m5_ext',
  'hw_sp_m5_ext',
  'hw_sp_ibs_ny',
  'hw_dj_m5_ext_d1',
  'hw_xau_swp_glb',
]);

const nyFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const nyOffsetCache = new Map();
function getNyOffsetSec(epochSec) {
  const dayIdx = Math.floor(epochSec / 86400);
  const cached = nyOffsetCache.get(dayIdx);
  if (cached !== undefined) return cached;
  const parts = Object.fromEntries(nyFmt.formatToParts(new Date(epochSec * 1000)).map((p) => [p.type, p.value]));
  const localMs = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const off = Math.round((localMs - epochSec * 1000) / 1000);
  if (nyOffsetCache.size > 20000) nyOffsetCache.clear();
  nyOffsetCache.set(dayIdx, off);
  return off;
}

function getNyMinutesOfDay(epochSec) {
  const parts = Object.fromEntries(nyFmt.formatToParts(new Date(epochSec * 1000)).map((p) => [p.type, p.value]));
  const h = Number(parts.hour) % 24;
  return h * 60 + Number(parts.minute);
}

/**
 * Computes DST-safe EET closeAtEetMinutes corresponding to fixed NY close (16:05 NY Indices / 16:45 NY Gold).
 */
function calcCloseAtEetMin(cts, nyCloseMin) {
  const eetOff = getEetOffsetSec(cts);
  const nyOff = getNyOffsetSec(cts);
  return Math.round(nyCloseMin + (eetOff - nyOff) / 60);
}

function rnd(v, d = 2) {
  return Number(Number(v).toFixed(d));
}

function emaArray(vals, period) {
  const n = vals.length;
  const out = new Float64Array(n);
  if (!n) return out;
  const a = 2.0 / (period + 1.0);
  out[0] = vals[0];
  for (let i = 1; i < n; i++) out[i] = a * vals[i] + (1.0 - a) * out[i - 1];
  return out;
}

function wilderAtrArray(bars, period = 10) {
  const n = bars.length;
  const out = new Float64Array(n);
  if (!n) return out;
  const a = 1.0 / period;
  out[0] = Math.max(0, bars[0].high - bars[0].low);
  for (let i = 1; i < n; i++) {
    const pc = bars[i - 1].close;
    const tr = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc));
    out[i] = a * tr + (1.0 - a) * out[i - 1];
  }
  return out;
}

export function buildEetDailyBars(subBars) {
  const days = [];
  let cur = null;
  for (const b of subBars) {
    const dow = getEetDayOfWeek(b.t);
    if (dow === 0 || dow === 6) continue;
    const dk = getTradingDayKey(b.t);
    if (!cur || cur.dayKey !== dk) {
      if (cur) days.push(cur);
      cur = { dayKey: dk, t: b.t, open: b.open, high: b.high, low: b.low, close: b.close };
    } else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
    }
  }
  if (cur) days.push(cur);
  return days;
}

function makeHighWrSetup({ symbol, dir, modelId, tf, closePrice, dist, targetRR, pureBracket, spread, digits, closeAtEetMinutes }) {
  if (!(dist > 0) || spread / dist > 0.25) return null;
  const entry = rnd(dir === 1 ? (closePrice + spread) : closePrice, digits);
  const sl = rnd(entry - dir * dist, digits);
  const tp = rnd(entry + dir * dist * targetRR, digits);
  return {
    symbol,
    tradeableSymbol: symbol,
    permitted: true,
    dir,
    dirLabel: dir === 1 ? 'BUY' : 'SELL',
    currentPrice: rnd(closePrice, digits),
    opportunityScore: 88,
    scenario: { id: modelId, label: modelId, horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId },
    stagedLevel: {
      entry,
      sl,
      tp,
      targetRR,
      beTriggerR: pureBracket ? 999 : 0.72,
      tf,
      modelId,
      horizon: modelId,
      orderType: 'market',
      pendingExpiryMinutes: 15,
      closeAtEetMinutes,
      cooldownMinutes: 120,
      lossCooldownMinutes: 120,
      pureBracket,
      usePartialExits: false,
      respectCustomTargets: true,
      targets: [{ price: tp, rr: targetRR }],
      skipPropTargetResolver: true,
      skipLegacyPreEntry: true,
      skipRevalidation: true,
      skipMicroBarWickCheck: false,
      skipMitigatedFriction: true,
      expiresAt: null,
      evidence: { usePartialExits: false, pureBracket, respectCustomTargets: true },
    },
  };
}

/**
 * Strictly causal precomputation of all 6 locked High-WR intraday setups keyed by closed bar cutoff timestamp.
 */
export function precomputeFuturesPropHighWrV1Signals(masterFrames, paperSpecs, minEvalSec = 0) {
  const signalMap = new Map();
  const pushSig = (cts, setup) => {
    if (!setup || cts < minEvalSec) return;
    let arr = signalMap.get(cts);
    if (!arr) {
      arr = [];
      signalMap.set(cts, arr);
    }
    arr.push(setup);
  };

  for (const sym of ['NAS100', 'SP500', 'DJ30', 'XAUUSD']) {
    const mf = masterFrames[sym];
    const spec = paperSpecs[sym];
    if (!mf?.M15?.length || !spec) continue;
    const { spread, digits } = spec;
    const nyCloseMin = sym === 'XAUUSD' ? 1005 : 965;

    const d1 = buildEetDailyBars(mf.D1?.length ? mf.D1 : mf.M15);
    const d1Closes = d1.map((b) => b.close);
    const d1E20 = emaArray(d1Closes, 20);
    const d1E50 = emaArray(d1Closes, 50);
    const d1Atr10 = wilderAtrArray(d1, 10);
    const d1Ibs = d1.map((b) => (b.close - b.low) / Math.max(b.high - b.low, 1e-8));

    // ---- M15 models: hw_nas_ibs_dip, hw_sp_ibs_ny, hw_xau_swp_glb ----
    const m15 = mf.M15;
    let dIdx = -1;
    let curDk15 = null;
    let glbHigh = -Infinity;
    let glbLow = Infinity;
    const fired15 = new Set();

    for (let j = 1; j < m15.length; j++) {
      const b = m15[j];
      const p1 = m15[j - 1];
      const dow = getEetDayOfWeek(b.t);
      if (dow < 1 || dow > 5) continue;
      const dk = getTradingDayKey(b.t);
      if (dk !== curDk15) {
        curDk15 = dk;
        glbHigh = -Infinity;
        glbLow = Infinity;
      }
      const hm = getEetTime(b.t).totalMinutes;
      const nyHm = getNyMinutesOfDay(b.t);
      if (hm >= 120 && nyHm < 560) {
        if (b.high > glbHigh) glbHigh = b.high;
        if (b.low < glbLow) glbLow = b.low;
      }

      while (dIdx + 1 < d1.length && d1[dIdx + 1].dayKey < dk) dIdx++;
      if (dIdx < 60) continue;
      const da = d1Atr10[dIdx];
      if (!(da > 0)) continue;

      const cts = b.t + 900;
      const closeAtEetMinutes = calcCloseAtEetMin(cts, nyCloseMin);
      const { close: c, open: o, high: h, low: l } = b;
      const rng = Math.max(h - l, 1e-8);
      const bp = Math.abs(c - o) / rng;
      const dUp = d1[dIdx].close > d1E20[dIdx] && d1E20[dIdx] > d1E50[dIdx];
      const dDn = d1[dIdx].close < d1E20[dIdx] && d1E20[dIdx] < d1E50[dIdx];
      const dE50Up = d1[dIdx].close > d1E50[dIdx];

      if (sym === 'NAS100' && hm >= 510 && hm <= 690 && !fired15.has(`ibs:${dk}`)) {
        if (dE50Up && d1Ibs[dIdx] < 0.35 && p1.close < p1.open && c > o && c > p1.high && (c - l) / rng >= 0.50) {
          pushSig(cts, makeHighWrSetup({
            symbol: sym, dir: 1, modelId: 'hw_nas_ibs_dip', tf: 'M15', closePrice: c,
            dist: 0.45 * da, targetRR: 1.00, pureBracket: false, spread, digits, closeAtEetMinutes,
          }));
          fired15.add(`ibs:${dk}`);
        }
      }

      if (sym === 'SP500' && nyHm >= 570 && nyHm <= 720 && !fired15.has(`ibs:${dk}`)) {
        if (dE50Up && d1Ibs[dIdx] < 0.30 && p1.close < p1.open && c > o && c > p1.high && (c - l) / rng >= 0.50) {
          pushSig(cts, makeHighWrSetup({
            symbol: sym, dir: 1, modelId: 'hw_sp_ibs_ny', tf: 'M15', closePrice: c,
            dist: 0.35 * da, targetRR: 0.90, pureBracket: true, spread, digits, closeAtEetMinutes,
          }));
          fired15.add(`ibs:${dk}`);
        }
      }

      if (sym === 'XAUUSD' && nyHm >= 570 && nyHm <= 780 && !fired15.has(`swp:${dk}`) && bp >= 0.40 && Number.isFinite(glbHigh) && Number.isFinite(glbLow)) {
        if (glbHigh - glbLow >= 0.15 * da) {
          if (h > glbHigh + 0.02 * da && c < glbHigh && c < o && dDn) {
            const dist = Math.max(0.25 * da, Math.min(0.55 * da, h - c + 0.08 * da));
            pushSig(cts, makeHighWrSetup({
              symbol: sym, dir: -1, modelId: 'hw_xau_swp_glb', tf: 'M15', closePrice: c,
              dist, targetRR: 1.00, pureBracket: true, spread, digits, closeAtEetMinutes,
            }));
            fired15.add(`swp:${dk}`);
          } else if (l < glbLow - 0.02 * da && c > glbLow && c > o && dUp) {
            const dist = Math.max(0.25 * da, Math.min(0.55 * da, c - l + 0.08 * da));
            pushSig(cts, makeHighWrSetup({
              symbol: sym, dir: 1, modelId: 'hw_xau_swp_glb', tf: 'M15', closePrice: c,
              dist, targetRR: 1.00, pureBracket: true, spread, digits, closeAtEetMinutes,
            }));
            fired15.add(`swp:${dk}`);
          }
        }
      }
    }

    // ---- M5 models: hw_nas_m5_ext, hw_sp_m5_ext, hw_dj_m5_ext_d1 ----
    const m5 = mf.M5;
    if ((sym === 'NAS100' || sym === 'SP500' || sym === 'DJ30') && m5?.length) {
      let dIdx5 = -1;
      let curDk5 = null;
      let dayOpen5 = NaN;
      const fired5 = new Set();

      const cfg5 = sym === 'NAS100'
        ? { modelId: 'hw_nas_m5_ext', kExt: 0.75, kSl: 0.38, nyMin: 120, nyMax: 840 }
        : sym === 'SP500'
          ? { modelId: 'hw_sp_m5_ext', kExt: 0.55, kSl: 0.38, nyMin: 120, nyMax: 840 }
          : { modelId: 'hw_dj_m5_ext_d1', kExt: 0.65, kSl: 0.28, nyMin: 540, nyMax: 840 };

      for (let j = 1; j < m5.length; j++) {
        const b = m5[j];
        const p1 = m5[j - 1];
        const dow = getEetDayOfWeek(b.t);
        if (dow < 1 || dow > 5) continue;
        const dk = getTradingDayKey(b.t);
        if (dk !== curDk5) {
          curDk5 = dk;
          dayOpen5 = b.open;
        }
        while (dIdx5 + 1 < d1.length && d1[dIdx5 + 1].dayKey < dk) dIdx5++;
        if (dIdx5 < 60) continue;
        const da = d1Atr10[dIdx5];
        if (!(da > 0) || !Number.isFinite(dayOpen5)) continue;

        const nyHm = getNyMinutesOfDay(b.t);
        if (nyHm < cfg5.nyMin || nyHm > cfg5.nyMax || fired5.has(dk)) continue;

        const { close: c, open: o, high: h, low: l } = b;
        const bp = Math.abs(c - o) / Math.max(h - l, 1e-8);
        if (bp < 0.45) continue;

        const dE50Up = d1[dIdx5].close > d1E50[dIdx5];
        const dE50Dn = d1[dIdx5].close < d1E50[dIdx5];
        const ext = (c - dayOpen5) / da;
        const cts = b.t + 300;
        const closeAtEetMinutes = calcCloseAtEetMin(cts, nyCloseMin);

        if (ext > cfg5.kExt && dE50Up && p1.close < p1.open && c > p1.high && c > o) {
          pushSig(cts, makeHighWrSetup({
            symbol: sym, dir: 1, modelId: cfg5.modelId, tf: 'M5', closePrice: c,
            dist: cfg5.kSl * da, targetRR: 1.00, pureBracket: false, spread, digits, closeAtEetMinutes,
          }));
          fired5.add(dk);
        } else if (ext < -cfg5.kExt && dE50Dn && p1.close > p1.open && c < p1.low && c < o) {
          pushSig(cts, makeHighWrSetup({
            symbol: sym, dir: -1, modelId: cfg5.modelId, tf: 'M5', closePrice: c,
            dist: cfg5.kSl * da, targetRR: 1.00, pureBracket: false, spread, digits, closeAtEetMinutes,
          }));
          fired5.add(dk);
        }
      }
    }
  }
  return signalMap;
}

export function buildFuturesPropHighWrV1Scanner(signalMap, enabledIds = LOCKED_FUTURES_PROP_HIGH_WR_V1_IDS) {
  const allowed = new Set(enabledIds);
  return ({ now }) => {
    const cc = Math.floor(now / 1000);
    const setups = (signalMap.get(cc) || []).filter((s) => allowed.has(s.entryModel?.id));
    return { ok: true, primeSetups: setups, totalScanned: 4, rankedPairs: [] };
  };
}
