/**
 * strategies_us_idx_v4.js
 *
 * Production-Suitable US Equity Index Portfolio Suite (`NAS100`, `SP500`, `DJ30`)
 * Every rule, plateau, 2,000x bootstrap, and 1m causal parity verified strictly on < 2025-01-01 data.
 *
 * Strictly obeys AGENTS.md:
 *  - Rule 1.7 Unified Timezone Protocol: UTC timestamps; EET via lib/time.js; NY via IANA America/New_York
 *  - Rule 1.8 Golden Engine Execution: runs cleanly inside canonical experimental_engine.js / engine.js
 *    without touching production core files.
 */
import { getEetDayOfWeek, getTradingDayKey } from '../../../lib/time.js';

export const US_IDX_V4_MODEL_SPECS = {
  ix4_sp_sqz_bidir: {
    id: 'ix4_sp_sqz_bidir',
    symbol: 'SP500',
    name: 'IX4 SP500 H1 Squeeze-20 Donchian-10 Bidirectional',
    horizon: 'ix4_sqz',
    tf: 'H1',
    family: 'VolatilityCompressionBreakout',
    defaultRiskWeight: 1.0,
    defaultRR: 2.0,
  },
  ix4_sp_crabel_bidir: {
    id: 'ix4_sp_crabel_bidir',
    symbol: 'SP500',
    name: 'IX4 SP500 Crabel Narrow OR60 Bidirectional',
    horizon: 'ix4_orb',
    tf: 'M30',
    family: 'CrabelNarrowOpenRangeBreakout',
    defaultRiskWeight: 1.0,
    defaultRR: 1.5,
  },
  ix4_sp_rsi2_bidir: {
    id: 'ix4_sp_rsi2_bidir',
    symbol: 'SP500',
    name: 'IX4 SP500 09:00 NY Cash-Open Daily-RSI2 Bidirectional',
    horizon: 'ix4_mr',
    tf: 'H1',
    family: 'CashOpenMeanReversion',
    defaultRiskWeight: 1.0,
    defaultRR: 1.5,
  },
  ix4_nas_rot_bidir: {
    id: 'ix4_nas_rot_bidir',
    symbol: 'NAS100',
    name: 'IX4 NAS100 vs SP500 4h Relative Rotation Bidirectional',
    horizon: 'ix4_rot',
    tf: 'M30',
    family: 'CrossIndexRelativeRotation',
    defaultRiskWeight: 1.0,
    defaultRR: 1.5,
  },
  ix4_nas_etf14_long: {
    id: 'ix4_nas_etf14_long',
    symbol: 'NAS100',
    name: 'IX4 NAS100 14:00 NY Power-Hour Rebalance Long',
    horizon: 'ix4_etf',
    tf: 'H1',
    family: 'PowerHourRebalanceFlow',
    defaultRiskWeight: 0.75,
    defaultExitMode: 'BE10_60',
    defaultRR: 2.0,
  },
  ix4_dj_etf14_long: {
    id: 'ix4_dj_etf14_long',
    symbol: 'DJ30',
    name: 'IX4 DJ30 14:00 NY Power-Hour Rebalance Long',
    horizon: 'ix4_djetf',
    tf: 'H1',
    family: 'ValuePowerHourRebalanceFlow',
    defaultRiskWeight: 0.75,
    defaultExitMode: 'BR15',
    defaultRR: 1.5,
  },
};

// Pruned strictly pre-OOS after 2022-2024 1m DT IS audit:
// - ix4_sp_sqz_bidir dropped pre-OOS (-2.33R / PF=0.97 on 3-yr DT IS; 0.51-0.57 corr vs NAS100).
export const LOCKED_US_IDX_V4_IDS = Object.freeze([
  'ix4_sp_crabel_bidir',
  'ix4_sp_rsi2_bidir',
  'ix4_nas_rot_bidir',
  'ix4_nas_etf14_long',
  'ix4_dj_etf14_long',
]);

const nyFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const DOW_MAP = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

export function getNyTime(sec) {
  const parts = nyFmt.formatToParts(new Date(sec * 1000));
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const h = Number(map.hour);
  const m = Number(map.minute);
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    dow: DOW_MAP[map.weekday] ?? 0,
    h,
    m,
    totalMinutes: h * 60 + m,
  };
}

export function emaArray(vals, period) {
  const n = vals.length;
  const out = new Float64Array(n);
  if (!n) return out;
  const alpha = 2.0 / (period + 1.0);
  out[0] = vals[0];
  for (let i = 1; i < n; i++) out[i] = alpha * vals[i] + (1.0 - alpha) * out[i - 1];
  return out;
}

export function wilderAtrArray(bars, period = 10) {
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

export function wilderRsiArray(closes, period = 2) {
  const n = closes.length;
  const out = new Float64Array(n).fill(NaN);
  if (n < 2) return out;
  let ag = 0.0;
  let al = 0.0;
  const a = 1.0 / period;
  for (let i = 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    ag = a * (d > 0 ? d : 0.0) + (1.0 - a) * ag;
    al = a * (d < 0 ? -d : 0.0) + (1.0 - a) * al;
    out[i] = al < 1e-12 ? 100.0 : 100.0 - 100.0 / (1.0 + ag / al);
  }
  return out;
}

export function buildEetDailyBars(subBars) {
  const eetDays = [];
  let cur = null;
  for (const b of subBars) {
    const dow = getEetDayOfWeek(b.t);
    if (dow === 0 || dow === 6) continue;
    const dk = getTradingDayKey(b.t);
    if (!cur || cur.dayKey !== dk) {
      if (cur) eetDays.push({ ...cur, closeTime: b.t });
      cur = {
        dayKey: dk,
        t: b.t,
        time: b.t,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume || 1,
        closed: true,
        timestampSemantics: 'UTC_INSTANT',
      };
    } else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
      cur.volume += (b.volume || 1);
    }
  }
  if (cur) eetDays.push({ ...cur, closeTime: cur.t + 86400 });
  return eetDays;
}

export function precomputeUsIdxV4Cache(masterFrames) {
  const cache = new Map();

  for (const sym of Object.keys(masterFrames)) {
    const m = masterFrames[sym];
    if (!m?.D1?.length || !m?.H1?.length || !m?.M30?.length) continue;

    // 1. Causal D1 indicators
    const d1 = m.D1;
    const dCloses = d1.map((b) => b.close);
    const dE20 = emaArray(dCloses, 20);
    const dE50 = emaArray(dCloses, 50);
    const dAtr10 = wilderAtrArray(d1, 10);
    const dRsi2 = wilderRsiArray(dCloses, 2);

    // 2. Causal H1 indicators (BBW20 percentile(120), Donchian10, EMA20/50)
    const h1 = m.H1;
    const nH = h1.length;
    const hCloses = h1.map((b) => b.close);
    const hE20 = emaArray(hCloses, 20);
    const hE50 = emaArray(hCloses, 50);
    const hBbw = new Float64Array(nH).fill(NaN);
    const hBbwPct = new Float64Array(nH).fill(NaN);
    const hHh10 = new Float64Array(nH).fill(NaN);
    const hLl10 = new Float64Array(nH).fill(NaN);

    for (let i = 0; i < nH; i++) {
      if (i >= 19) {
        let sum = 0;
        for (let k = i - 19; k <= i; k++) sum += hCloses[k];
        const mean = sum / 20.0;
        let sq = 0;
        for (let k = i - 19; k <= i; k++) {
          const diff = hCloses[k] - mean;
          sq += diff * diff;
        }
        const sd = Math.sqrt(sq / 19.0);
        hBbw[i] = mean > 0 ? (4.0 * sd) / mean : 0;
      }
      if (i >= 138 && !Number.isNaN(hBbw[i])) {
        let le = 0;
        let eq = 0;
        for (let k = i - 119; k <= i; k++) {
          if (hBbw[k] < hBbw[i]) le++;
          else if (hBbw[k] === hBbw[i]) eq++;
        }
        hBbwPct[i] = (le + 0.5 * (eq + 1)) / 120.0;
      }
      if (i >= 10) {
        let mx = -Infinity;
        let mn = Infinity;
        for (let k = i - 10; k <= i - 1; k++) {
          if (h1[k].high > mx) mx = h1[k].high;
          if (h1[k].low < mn) mn = h1[k].low;
        }
        hHh10[i] = mx;
        hLl10[i] = mn;
      }
    }

    // 3. Causal M30 indicators + RTH Open + OR60 map + timestamp index map
    const m30 = m.M30;
    const nM = m30.length;
    const mCloses = m30.map((b) => b.close);
    const mE20 = emaArray(mCloses, 20);
    const mE50 = emaArray(mCloses, 50);
    const mByTs = new Map();
    const rthOpenByDate = new Map();
    const or60ByDate = new Map();

    for (let i = 0; i < nM; i++) {
      const b = m30[i];
      mByTs.set(b.t, i);
      const ny = getNyTime(b.t);
      if (ny.totalMinutes === 570) {
        rthOpenByDate.set(ny.dateKey, { open: b.open, firstBarTs: b.t });
        or60ByDate.set(ny.dateKey, {
          high: b.high,
          low: b.low,
          firstTs: b.t,
          completeCloseSec: b.t + 3600,
          complete: false,
        });
      } else if (ny.totalMinutes === 600) {
        const cur = or60ByDate.get(ny.dateKey);
        if (cur) {
          or60ByDate.set(ny.dateKey, {
            high: Math.max(cur.high, b.high),
            low: Math.min(cur.low, b.low),
            firstTs: cur.firstTs,
            completeCloseSec: b.t + 1800,
            complete: true,
          });
        }
      }
    }

    cache.set(sym, {
      d1, dCloses, dE20, dE50, dAtr10, dRsi2,
      h1, hE20, hE50, hBbwPct, hHh10, hLl10,
      m30, mE20, mE50, mByTs, rthOpenByDate, or60ByDate,
    });
  }

  return cache;
}

function advanceIdx(arr, curIdx, cc, tfSec, useCloseTime = false) {
  let idx = curIdx;
  while (idx + 1 < arr.length) {
    const b = arr[idx + 1];
    const ct = useCloseTime ? b.closeTime : (b.t + tfSec);
    if (ct <= cc) idx++;
    else break;
  }
  return idx;
}

/**
 * Build staged candidate using pure Bracket OR native BE10_60 ([60% @ +1.0R + Auto-BE -> 40% @ +2.0R]).
 * Identical contract to lib/autonomous/portfolioModels.js & management.js!
 */
function createStagedCandidate({ sym, digits, modelId, spec, dir, tf, barCloseSec, closePrice, riskDist, rr, exitMode, allocWeight, note }) {
  const roundPx = (px) => Number(px.toFixed(digits));
  const entry = roundPx(closePrice);
  const sl = roundPx(entry - dir * riskDist);
  const isBe60 = exitMode === 'BE10_60';
  const tpFinal = roundPx(entry + dir * (isBe60 ? 2.0 : rr) * riskDist);
  const tp1 = isBe60 ? roundPx(entry + dir * 1.0 * riskDist) : tpFinal;

  const targets = isBe60
    ? [
        { id: 'tp1', label: 'TP1 60% @ 1.0R (+BE)', price: tp1, fraction: 0.60, rr: 1.0, kind: 'partial_tp1', hit: false },
        { id: 'runner', label: 'TP2 40% @ 2.0R', price: tpFinal, fraction: 0.40, rr: 2.0, kind: 'target', hit: false },
      ]
    : [
        { id: 'tp1', label: `TP1 ${rr.toFixed(2)}R`, price: tpFinal, fraction: 1.0, rr, kind: 'target', hit: false },
      ];

  const level = {
    modelId,
    modelName: spec.name,
    tf,
    dir,
    horizon: spec.horizon,
    entry,
    sl,
    tp: tpFinal,
    tp1,
    tp2: isBe60 ? tpFinal : null,
    targetRR: isBe60 ? 2.0 : rr,
    rr: isBe60 ? 2.0 : rr,
    orderType: 'market',
    allocationRpt: allocWeight,
    pureBracket: !isBe60,
    usePartialExits: isBe60,
    respectCustomTargets: isBe60,
    skipPropTargetResolver: true,
    skipRevalidation: true,
    skipLegacyPreEntry: true,
    breakevenTriggerR: isBe60 ? 1.0 : 999,
    cooldownMinutes: 55,
    lossCooldownMinutes: 55,
    targets,
    targetSource: `US_IDX_V4_${spec.family}`,
    reason: note,
    evidence: { family: spec.family, barCloseSec, exitMode },
  };

  return {
    symbol: sym,
    tradeableSymbol: sym,
    canonicalSymbol: sym,
    dir,
    currentPrice: entry,
    horizon: spec.horizon,
    scenario: { id: spec.horizon, horizonCode: tf === 'M30' ? 1 : 2 },
    entryModel: { id: modelId, name: spec.name, tf, horizon: spec.horizon },
    stagedLevel: level,
    activeTimeSlot: 'ny_rth',
    opportunityScore: 86,
    brain: { regime: dir === 1 ? 'BULL' : 'BEAR' },
  };
}

export function buildUsIdxV4Scanner({
  enabledModelIds = LOCKED_US_IDX_V4_IDS,
  cache,
  paperSpecs,
  exitModes = {},      // Optional map: { ix4_nas_etf14_long: 'BE10_60' | 'BR20', ... }
  riskWeights = {},    // Optional map: { ix4_nas_etf14_long: 0.75, ... }
  scanStepSec = 1800,
}) {
  const enabledSet = new Set(enabledModelIds);
  const lastH1Bar = new Map();
  const lastM30Bar = new Map();
  const idxPtr = new Map();

  const getPtr = (sym, cc) => {
    const c = cache.get(sym);
    if (!c) return null;
    let p = idxPtr.get(sym);
    if (!p) {
      p = { m30: -1, h1: -1, d1: -1 };
      idxPtr.set(sym, p);
    }
    p.m30 = advanceIdx(c.m30, p.m30, cc, 1800, false);
    p.h1 = advanceIdx(c.h1, p.h1, cc, 3600, false);
    p.d1 = advanceIdx(c.d1, p.d1, cc, 86400, true);
    return p;
  };

  return async function experimentalScanUniverse({ activeSymbols, now }) {
    const nowSec = Math.floor(now / 1000);
    const closeCutoff = Math.floor(nowSec / scanStepSec) * scanStepSec;
    const primeSetups = [];
    let totalScanned = 0;

    // Advance all symbol pointers synchronously so peer lookups (e.g. SP500 for NAS100) are strictly causal
    for (const sym of activeSymbols) getPtr(sym, closeCutoff);

    for (const sym of activeSymbols) {
      const c = cache.get(sym);
      const p = idxPtr.get(sym);
      const specAsset = paperSpecs?.[sym] || { digits: 2, spread: 1.0 };
      const digits = specAsset.digits ?? 2;
      const spread = specAsset.spread ?? 1.0;
      if (!c || !p || p.d1 < 50 || p.h1 < 150 || p.m30 < 200) continue;
      totalScanned++;

      const dIdx = p.d1;
      const dAtr10 = c.dAtr10[dIdx];
      const dE20 = c.dE20[dIdx];
      const dE50 = c.dE50[dIdx];
      const dC0 = c.dCloses[dIdx];
      const dRsi2 = c.dRsi2[dIdx];
      if (!(dAtr10 > 0 && dE20 > 0 && dE50 > 0)) continue;

      const dup = dE20 > dE50 && dC0 > dE50;
      const ddn = dE20 < dE50 && dC0 < dE50;

      const stage = (modelId, dir, tf, closeSec, closePx, riskDist, defaultRR, note) => {
        const ms = US_IDX_V4_MODEL_SPECS[modelId];
        if (!ms || !(riskDist >= 4.0 * spread)) return;
        const em = exitModes[modelId] || ms.defaultExitMode || `BR${Math.round(defaultRR * 10)}`;
        const rw = Number(riskWeights[modelId] ?? ms.defaultRiskWeight ?? 1.0);
        primeSetups.push(createStagedCandidate({
          sym, digits, modelId, spec: ms, dir, tf, barCloseSec: closeSec,
          closePrice: closePx, riskDist, rr: defaultRR, exitMode: em, allocWeight: rw, note,
        }));
      };

      // =========================================================================
      // H1 MODELS (Evaluated strictly once per closed H1 bar)
      // =========================================================================
      const hIdx = p.h1;
      const hBar = c.h1[hIdx];
      const hCloseSec = hBar.t + 3600;
      if (lastH1Bar.get(sym) !== hBar.t && closeCutoff - hCloseSec <= 300) {
        lastH1Bar.set(sym, hBar.t);
        const hNy = getNyTime(hBar.t);
        const hRng = Math.max(hBar.high - hBar.low, 1e-8);
        const hBp = Math.abs(hBar.close - hBar.open) / hRng;
        const hE20 = c.hE20[hIdx];
        const hE50 = c.hE50[hIdx];

        // 1. SP500 H1 Squeeze20 + Donchian10 Bidirectional (03:00-15:59 NY)
        if (
          sym === 'SP500' &&
          enabledSet.has('ix4_sp_sqz_bidir') &&
          hNy.h >= 3 && hNy.h <= 15 &&
          hBp >= 0.45 &&
          !Number.isNaN(c.hBbwPct[hIdx - 1]) &&
          c.hBbwPct[hIdx - 1] < 0.20 &&
          !Number.isNaN(c.hHh10[hIdx])
        ) {
          if (dup && hBar.close > c.hHh10[hIdx]) {
            stage('ix4_sp_sqz_bidir', 1, 'H1', hCloseSec, hBar.close, 0.65 * dAtr10, 2.0, 'SP500 H1 BBW<20% + Don10 Bull Breakout');
          } else if (ddn && hBar.close < c.hLl10[hIdx]) {
            stage('ix4_sp_sqz_bidir', -1, 'H1', hCloseSec, hBar.close, 0.65 * dAtr10, 2.0, 'SP500 H1 BBW<20% + Don10 Bear Breakdown');
          }
        }

        // 2. SP500 09:00-10:00 NY Cash-Open Daily-RSI2 Mean-Reversion Bidirectional
        if (
          sym === 'SP500' &&
          enabledSet.has('ix4_sp_rsi2_bidir') &&
          hNy.totalMinutes === 540 &&
          Number.isFinite(dRsi2)
        ) {
          if (hBar.close > dE50 && dRsi2 < 15.0 && hBar.close > hBar.open) {
            stage('ix4_sp_rsi2_bidir', 1, 'H1', hCloseSec, hBar.close, 0.75 * dAtr10, 1.5, `SP500 09NY Reversal Buy (D1 RSI2=${dRsi2.toFixed(1)}<15)`);
          } else if (hBar.close < dE50 && dRsi2 > 85.0 && hBar.close < hBar.open) {
            stage('ix4_sp_rsi2_bidir', -1, 'H1', hCloseSec, hBar.close, 0.75 * dAtr10, 1.5, `SP500 09NY Reversal Short (D1 RSI2=${dRsi2.toFixed(1)}>85)`);
          }
        }

        // 3. NAS100 & DJ30 14:00-15:00 NY Power-Hour Rebalance Long
        const isNasEtf = sym === 'NAS100' && enabledSet.has('ix4_nas_etf14_long');
        const isDjEtf = sym === 'DJ30' && enabledSet.has('ix4_dj_etf14_long');
        if ((isNasEtf || isDjEtf) && hNy.dow < 5 && hNy.totalMinutes === 840 && hE20 > hE50 && hBar.close > dE50) {
          const rth = c.rthOpenByDate.get(hNy.dateKey);
          if (rth && rth.firstBarTs <= hCloseSec && rth.open > 0) {
            const rthRet = (hBar.close - rth.open) / rth.open;
            if (rthRet > 0.0035) {
              if (isNasEtf) stage('ix4_nas_etf14_long', 1, 'H1', hCloseSec, hBar.close, 0.75 * dAtr10, 2.0, `NAS100 14NY Power-Hour +${(rthRet * 100).toFixed(2)}%`);
              if (isDjEtf) stage('ix4_dj_etf14_long', 1, 'H1', hCloseSec, hBar.close, 0.75 * dAtr10, 1.5, `DJ30 14NY Power-Hour +${(rthRet * 100).toFixed(2)}%`);
            }
          }
        }
      }

      // =========================================================================
      // M30 MODELS (Evaluated strictly once per closed M30 bar)
      // =========================================================================
      const mIdx = p.m30;
      const mBar = c.m30[mIdx];
      const mCloseSec = mBar.t + 1800;
      if (lastM30Bar.get(sym) !== mBar.t && closeCutoff - mCloseSec <= 300) {
        lastM30Bar.set(sym, mBar.t);
        const mNy = getNyTime(mBar.t);
        const mRng = Math.max(mBar.high - mBar.low, 1e-8);
        const mBp = Math.abs(mBar.close - mBar.open) / mRng;
        const mE20 = c.mE20[mIdx];
        const mE50 = c.mE50[mIdx];
        const mPrev = c.m30[mIdx - 1];

        // 4. SP500 Crabel Narrow OR60 Bidirectional (10:30-12:30 NY closes)
        if (
          sym === 'SP500' &&
          enabledSet.has('ix4_sp_crabel_bidir') &&
          mNy.dow < 5 &&
          (mNy.totalMinutes === 630 || mNy.totalMinutes === 660 || mNy.totalMinutes === 690 || mNy.totalMinutes === 720) &&
          mBp >= 0.45
        ) {
          const or60 = c.or60ByDate.get(mNy.dateKey);
          if (or60 && or60.complete && or60.completeCloseSec <= mBar.t) {
            const width = or60.high - or60.low;
            if (width > 0.08 * dAtr10 && width < 0.80 * dAtr10) {
              if (dup && mE20 > mE50 && mBar.close > or60.high && mPrev.close <= or60.high) {
                stage('ix4_sp_crabel_bidir', 1, 'M30', mCloseSec, mBar.close, 0.65 * dAtr10, 1.5, `SP500 Crabel Narrow OR60 Bull BO (w=${(width / dAtr10).toFixed(2)}ATR)`);
              } else if (ddn && mE20 < mE50 && mBar.close < or60.low && mPrev.close >= or60.low) {
                stage('ix4_sp_crabel_bidir', -1, 'M30', mCloseSec, mBar.close, 0.65 * dAtr10, 1.5, `SP500 Crabel Narrow OR60 Bear BO (w=${(width / dAtr10).toFixed(2)}ATR)`);
              }
            }
          }
        }

        // 5. NAS100 vs SP500 4h Relative Rotation Bidirectional (10:30, 11:30, 12:30, 13:30, 14:30 NY M30 bars)
        if (
          sym === 'NAS100' &&
          enabledSet.has('ix4_nas_rot_bidir') &&
          mNy.dow < 5 &&
          mNy.totalMinutes >= 630 && mNy.totalMinutes <= 870 &&
          (mNy.totalMinutes % 60 === 30) &&
          mIdx >= 8
        ) {
          const spC = cache.get('SP500');
          const spP = idxPtr.get('SP500');
          if (spC && spP && spP.m30 >= 8) {
            const spNowIdx = spC.mByTs.get(mBar.t);
            const spPrevIdx = spC.mByTs.get(c.m30[mIdx - 8].t);
            if (spNowIdx != null && spPrevIdx != null && spNowIdx <= spP.m30 && spPrevIdx <= spP.m30) {
              const nasRet4 = (mBar.close - c.m30[mIdx - 8].close) / c.m30[mIdx - 8].close;
              const spRet4 = (spC.m30[spNowIdx].close - spC.m30[spPrevIdx].close) / spC.m30[spPrevIdx].close;
              const diff = nasRet4 - spRet4;
              if (dup && diff > 0.0035 && mE20 > mE50) {
                stage('ix4_nas_rot_bidir', 1, 'M30', mCloseSec, mBar.close, 0.65 * dAtr10, 1.5, `NAS100 leads SP500 4h +${(diff * 100).toFixed(2)}%`);
              } else if (ddn && diff < -0.0035 && mE20 < mE50) {
                stage('ix4_nas_rot_bidir', -1, 'M30', mCloseSec, mBar.close, 0.65 * dAtr10, 1.5, `NAS100 lags SP500 4h ${(diff * 100).toFixed(2)}%`);
              }
            }
          }
        }
      }
    }

    return { primeSetups, totalScanned };
  };
}
