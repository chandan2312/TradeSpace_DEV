/**
 * strategies_usoil_v1.js
 *
 * USOIL V1 Oversold Rebound Research Specification (Rule 1.7 & Rule 1.8 Compliant):
 * Discovered & plateau-verified strictly in 2021-2024 (< 2025-01-01) In-Sample:
 *  - Regime: Completed EET D1 close <= D1 EMA(50)
 *  - Trigger: Completed EET D1 Wilder RSI(2) < 15.0
 *  - Entry Clock (America/New_York DST-safe):
 *      * usoil_13ny_d1dn_rsi2_long: H1 bar 12:00->13:00 NY close (13:00 NY market entry)
 *      * usoil_01ny_d1dn_rsi2_long: H1 bar 00:00->01:00 NY close (01:00 NY market entry)
 *  - Risk / Bracket: SL = max(16 * spread, 0.85 * D1_ATR10); Pure 2.0R Bracket (allowWeekendHold: true)
 */

import { getTradingDayKey } from '../../../lib/time.js';

export const USOIL_V1_MODEL_IDS = Object.freeze([
  'usoil_13ny_d1dn_rsi2_long',
  'usoil_01ny_d1dn_rsi2_long',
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

function rnd(v, d = 3) {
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

function calcD1Rsi2Wilder(d1Bars) {
  if (d1Bars.length < 10) return NaN;
  let ag = 0;
  let al = 0;
  const a = 0.5; // 1 / 2 Wilder smoothing
  for (let i = 1; i < d1Bars.length; i++) {
    const d = d1Bars[i].close - d1Bars[i - 1].close;
    ag = a * (d > 0 ? d : 0) + (1 - a) * ag;
    al = a * (d < 0 ? -d : 0) + (1 - a) * al;
  }
  if (al < 1e-12) return 100.0;
  return 100.0 - 100.0 / (1.0 + ag / al);
}

export class UsoilV1State {
  constructor(sym = 'USOIL', digits = 3, spread = 0.04, targetModelId = 'usoil_13ny_d1dn_rsi2_long') {
    this.sym = sym;
    this.digits = digits;
    this.spread = spread;
    this.targetModelId = targetModelId;
    this.lastH1ScannedT = -1;
    this.lastNyDayFired = null;
  }
}

export function evaluateUsoilV1({ sym, master, indices, state, closeCutoff }) {
  if (!indices || indices.h1Idx < 30 || indices.d1Idx < 50) return [];
  const d1 = master.D1.slice(0, indices.d1Idx + 1);
  const h1 = master.H1.slice(0, indices.h1Idx + 1);
  const hBar = h1[h1.length - 1];
  if (!hBar || hBar.t <= state.lastH1ScannedT) return [];
  state.lastH1ScannedT = hBar.t;

  const hCloseSec = hBar.t + 3600;
  if (closeCutoff - hCloseSec > 300) return [];

  const targetOpenMinutes = state.targetModelId === 'usoil_01ny_d1dn_rsi2_long' ? 0 : 720;
  const ny = getNyTime(hBar.t);
  if (ny.totalMinutes !== targetOpenMinutes) return [];
  if (ny.dow < 1 || ny.dow > 5) return [];
  if (state.lastNyDayFired === ny.dateKey) return [];

  const dLast = d1[d1.length - 1];
  const dE50Series = calcEmaSeries(d1, 50);
  const dE50 = dE50Series[dE50Series.length - 1];
  const dAtr10 = calcD1Atr10Smoothed(d1);
  const dRsi2 = calcD1Rsi2Wilder(d1);
  if (!(dE50 > 0 && dAtr10 > 0 && Number.isFinite(dRsi2))) return [];

  if (!(dLast.close <= dE50 && dRsi2 < 15.0)) return [];

  const rawRisk = Math.max(16 * state.spread, 0.85 * dAtr10);
  const minRisk = 4 * state.spread;
  if (rawRisk < minRisk || state.spread / rawRisk > 0.15) return [];

  const rr = 2.0;
  const entry = rnd(hBar.close, state.digits);
  const sl = rnd(entry - rawRisk, state.digits);
  const tp = rnd(entry + rr * rawRisk, state.digits);

  state.lastNyDayFired = ny.dateKey;
  const m15Bar = master.M15[indices.m15Idx];
  const currentPrice = m15Bar ? m15Bar.close : hBar.close;

  const is01 = state.targetModelId === 'usoil_01ny_d1dn_rsi2_long';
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
      id: state.targetModelId,
      name: is01 ? 'USOIL 01:00 NY Oversold Rebound (Long)' : 'USOIL 13:00 NY Oversold Rebound (Long)',
      badge: is01 ? 'OIL · 01NY MR' : 'OIL · 13NY MR',
      type: 'usoil_v1',
    },
    stagedLevel: {
      entry,
      sl,
      tp,
      targetRR: rr,
      tf: 'H1',
      modelId: state.targetModelId,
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
        { id: 'tp1', price: tp, fraction: 1.0, rr, kind: 'target', name: 'Portfolio Bracket (+2.0R · 100%)' },
      ],
      evidence: {
        portfolioModel: true,
        portfolioGroup: 'usoil_v1',
        usePartialExits: false,
        pureBracket: true,
        dRsi2: Number(dRsi2.toFixed(2)),
        nyDate: ny.dateKey,
      },
    },
  }];
}
