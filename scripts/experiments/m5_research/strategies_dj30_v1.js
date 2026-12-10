/**
 * strategies_dj30_v1.js
 *
 * Permanently Frozen Single Candidate Specification (`dj30_14ny_flow_long`):
 * Discovered & verified strictly across 2017-2024 (< 2025-01-01) In-Sample:
 *  - 8-Yr 5m IS (2017-2024): N=81, WR=45.7%, +27.5R, PF=1.64, t=+2.03, DD=4.6R, CorrXAU=+0.03
 *  - 4-Yr 1m Golden DT IS (2021-2024): N=38, 4/4 positive yrs, +16.9R PF=1.77 exactF / +17.7R PF=1.84 exactT, DD=4.3-4.6R
 *
 * Rules (100% Rule 1.7 & Rule 1.8):
 *  - America/New_York (DST-safe IANA) 14:00->15:00 NY bar close (Mon-Thu NY only -> zero Friday close/gap risk)
 *  - Completed EET D1 EMA50 + H1 EMA20 > H1 EMA50 + 4h afternoon push > +0.35%
 *  - SL = max(16 * spread, 0.75 * D1_ATR10); Pure 2.2R Bracket (`pendingExpiryMinutes: 5`)
 */

import { getTradingDayKey } from '../../../lib/time.js';

export const DJ30_V1_MODEL_IDS = Object.freeze(['dj30_14ny_flow_long']);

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

const DOW_MAP = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function getNyTime(sec) {
  const parts = nyFmt.formatToParts(new Date(sec * 1000));
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const h = Number(map.hour);
  const m = Number(map.minute);
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    dow: DOW_MAP[map.weekday] ?? -1,
    h,
    m,
    totalMinutes: h * 60 + m,
  };
}

function rnd(v, d = 1) {
  return Number(Number(v).toFixed(d));
}

function calcEmaSeries(bars, span) {
  const k = 2 / (span + 1);
  let e = null;
  const out = new Array(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const c = bars[i].close;
    e = e == null ? c : (c * k + e * (1 - k));
    out[i] = e;
  }
  return out;
}

function calcD1Atr10Smoothed(d1Bars) {
  if (d1Bars.length < 11) return 0;
  let sum = 0;
  const initLen = Math.min(10, d1Bars.length);
  for (let i = 1; i < initLen; i++) {
    const b = d1Bars[i];
    const pc = d1Bars[i - 1].close;
    sum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  let atr = initLen > 1 ? sum / (initLen - 1) : (d1Bars[0].high - d1Bars[0].low);
  for (let i = initLen; i < d1Bars.length; i++) {
    const b = d1Bars[i];
    const pc = d1Bars[i - 1].close;
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    atr = atr * 0.9 + tr * 0.1;
  }
  return atr;
}

export class Dj30V1State {
  constructor(sym = 'DJ30', digits = 1, spread = 2.5) {
    this.sym = sym;
    this.digits = digits;
    this.spread = spread;
    this.lastH1ScannedT = -1;
    this.lastNyDayFired = null;
  }
}

export function evaluateDj30V1({ sym, master, indices, state, closeCutoff }) {
  if (!indices || indices.h1Idx < 55 || indices.d1Idx < 60) return [];
  const d1 = master.D1.slice(0, indices.d1Idx + 1);
  const h1 = master.H1.slice(0, indices.h1Idx + 1);
  const hBar = h1[h1.length - 1];
  if (!hBar || hBar.t <= state.lastH1ScannedT) return [];
  state.lastH1ScannedT = hBar.t;

  const hCloseSec = hBar.t + 3600;
  if (closeCutoff - hCloseSec > 300) return [];

  // 14:00->15:00 NY bar close (15:00 NY market execution), Mon-Thu NY only
  const ny = getNyTime(hBar.t);
  if (ny.totalMinutes !== 840) return [];
  if (ny.dow < 1 || ny.dow > 4) return [];
  if (state.lastNyDayFired === ny.dateKey) return [];

  const dE50Series = calcEmaSeries(d1, 50);
  const dE50 = dE50Series[dE50Series.length - 1];
  const dAtr10 = calcD1Atr10Smoothed(d1);
  if (!(dE50 > 0 && dAtr10 > 0)) return [];

  const hE20Series = calcEmaSeries(h1, 20);
  const hE50Series = calcEmaSeries(h1, 50);
  const hE20 = hE20Series[hE20Series.length - 1];
  const hE50 = hE50Series[hE50Series.length - 1];

  const c = hBar.close;
  const c4 = h1[h1.length - 5].close;
  if (!(c > 0 && c4 > 0)) return [];

  const mom4h = (c - c4) / c4;
  if (!(c > dE50 && hE20 > hE50 && mom4h > 0.0035)) return [];

  const rawRisk = Math.max(16 * state.spread, 0.75 * dAtr10);
  const minRisk = 4 * state.spread;
  if (rawRisk < minRisk || state.spread / rawRisk > 0.15) return [];

  const entry = rnd(c, state.digits);
  const sl = rnd(entry - rawRisk, state.digits);
  const tp = rnd(entry + 2.2 * rawRisk, state.digits);

  state.lastNyDayFired = ny.dateKey;
  const m15Bar = master.M15[indices.m15Idx];
  const currentPrice = m15Bar ? m15Bar.close : c;

  return [{
    symbol: sym,
    canonicalSymbol: sym,
    tradeableSymbol: sym,
    permitted: true,
    dir: 1,
    dirLabel: 'BUY',
    currentPrice,
    opportunityScore: 90,
    scenario: { id: 'day', label: 'Day', badge: 'H1', horizonCode: 2, tf: 'H1' },
    entryModel: {
      id: 'dj30_14ny_flow_long',
      name: 'DJ30 14:00 NY Rebalance Flow (Long)',
      badge: 'DJ1 · 14NY FLOW',
      type: 'dj30_v1',
    },
    stagedLevel: {
      entry,
      sl,
      tp,
      targetRR: 2.2,
      tf: 'H1',
      modelId: 'dj30_14ny_flow_long',
      entryOrderType: 'market',
      orderType: 'market',
      pendingExpiryMinutes: 5,
      closeAtEetMinutes: 0,
      allowWeekendHold: true,
      cooldownMinutes: 720,
      lossCooldownMinutes: 720,
      respectCustomTargets: true,
      skipPropTargetResolver: true,
      skipLegacyPreEntry: true,
      skipRevalidation: true,
      skipMicroBarWickCheck: true,
      skipMitigatedFriction: true,
      pureBracket: true,
      usePartialExits: false,
      signalBarTime: hBar.t,
      signalDayKey: getTradingDayKey(hBar.t),
      expiresAt: null,
      targets: [
        { id: 'tp1', price: tp, fraction: 1.0, rr: 2.2, kind: 'target', name: 'Portfolio Bracket (+2.2R · 100%)' },
      ],
      evidence: {
        portfolioModel: true,
        portfolioGroup: 'dj30_v1',
        usePartialExits: false,
        pureBracket: true,
        mom4hPct: Number((mom4h * 100).toFixed(3)),
        nyDate: ny.dateKey,
      },
    },
  }];
}
