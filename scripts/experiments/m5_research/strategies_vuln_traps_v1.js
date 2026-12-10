import { getEetDayOfWeek, getEetTime, getTradingDateString } from '../../../lib/time.js';

export const VULN_TRAPS_V1_IDS = [
  'vuln_xau_fb1_ts20_short',
  'vuln_xau_fb1_ts20_short_be10',
  'vuln_eur_ts_pmhl_wick',
  'vuln_eur_fb1_ts60_wick',
];

// Locked strictly from pre-2025 structural + DT IS validation before running single-shot OOS.
export const LOCKED_VULN_TRAPS_V1_IDS = [
  'vuln_xau_fb1_ts20_short',
  'vuln_eur_ts_pmhl_wick',
];

function rnd(v, d = 2) {
  return Number(Number(v).toFixed(d));
}

function calcWilderAtr10(bars) {
  if (!bars || bars.length < 15) return 0;
  let atr = Math.max(0, bars[0].high - bars[0].low);
  const a = 1.0 / 10.0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    const pc = bars[i - 1].close;
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    atr = a * tr + (1.0 - a) * atr;
  }
  return atr;
}

function makeBracketSetup({ symbol, dir, modelId, currentPrice, entry, dist, targetRR, spread, digits, cooldown = 60, useBe10 = false }) {
  if (!(dist > 0) || !(spread / dist <= 0.25)) return null;
  const ePx = rnd(entry, digits);
  const slPx = rnd(ePx - dir * dist, digits);
  const tpPx = rnd(ePx + dir * dist * (useBe10 ? 2.0 : targetRR), digits);

  const staged = {
    entry: ePx,
    sl: slPx,
    tp: tpPx,
    targetRR: useBe10 ? 2.0 : targetRR,
    tf: 'H1',
    modelId,
    orderType: 'market',
    pendingExpiryMinutes: 15,
    closeAtEetMinutes: 0,
    cooldownMinutes: cooldown,
    lossCooldownMinutes: cooldown,
    skipPropTargetResolver: true,
    skipLegacyPreEntry: true,
    skipRevalidation: true,
    skipMicroBarWickCheck: false,
    skipMitigatedFriction: true,
    expiresAt: null,
  };

  if (useBe10) {
    const tp1 = rnd(ePx + dir * dist * 1.0, digits);
    const tp2 = rnd(ePx + dir * dist * 2.0, digits);
    staged.pureBracket = false;
    staged.usePartialExits = true;
    staged.respectCustomTargets = true;
    staged.breakevenTriggerR = 1.0;
    staged.tp = tp2;
    staged.targets = [
      { id: 'tp1', price: tp1, fraction: 0.60, rr: 1.0, kind: 'partial_tp1' },
      { id: 'runner', price: tp2, fraction: 0.40, rr: 2.0, kind: 'target' },
    ];
    staged.evidence = { usePartialExits: true };
  } else {
    staged.pureBracket = true;
    staged.usePartialExits = false;
    staged.respectCustomTargets = false;
    staged.evidence = { usePartialExits: false };
  }

  return {
    symbol,
    tradeableSymbol: symbol,
    permitted: true,
    dir,
    dirLabel: dir === 1 ? 'BUY' : 'SELL',
    currentPrice,
    opportunityScore: 85,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId },
    stagedLevel: staged,
  };
}

export class VulnTrapsV1State {
  constructor(sym, digits, spread) {
    this.symbol = sym;
    this.digits = digits;
    this.spread = spread;
    this.lastD1Idx = -1;
    this.lastTodayYm = null;
    this.lastH1Idx = -1;
    this.d1Ctx = null;
  }
}

function buildD1Context(d1Bars, upToIdx, todayYm) {
  const validDays = [];
  for (let i = 0; i <= upToIdx; i++) {
    const b = d1Bars[i];
    const mid = b.t + 43200; // Noon UTC within EET bar avoids DST midnight shifts
    const wd = getEetDayOfWeek(mid);
    if (wd === 0 || wd === 6) continue;
    const dk = getTradingDateString(mid);
    validDays.push({ ...b, dk });
  }
  if (validDays.length < 70) return null;

  const dAtr10 = calcWilderAtr10(validDays);
  if (!(dAtr10 > 0)) return null;

  const n = validDays.length;
  const yest = validDays[n - 1];

  // Anchor 20D high EXCLUDING yesterday [n-21 .. n-2], plus check whether yesterday broke it
  let hh20Lag1 = -Infinity;
  for (let i = n - 21; i < n - 1; i++) {
    if (validDays[i].high > hh20Lag1) hh20Lag1 = validDays[i].high;
  }
  const yestBroke20H = yest.high > hh20Lag1;

  // Anchor 60D extreme EXCLUDING yesterday [n-61 .. n-2], plus check whether yesterday broke it
  let hh60Lag1 = -Infinity, ll60Lag1 = Infinity;
  for (let i = n - 61; i < n - 1; i++) {
    if (validDays[i].high > hh60Lag1) hh60Lag1 = validDays[i].high;
    if (validDays[i].low < ll60Lag1) ll60Lag1 = validDays[i].low;
  }
  const yestBroke60H = yest.high > hh60Lag1;
  const yestBroke60L = yest.low < ll60Lag1;

  // Prior completed EET calendar month bounds strictly < todayYm
  let prevMonth = null;
  let pmh = NaN, pml = NaN;
  for (let i = n - 1; i >= 0; i--) {
    const ym = validDays[i].dk.slice(0, 7);
    if (ym !== todayYm) {
      if (prevMonth === null) {
        prevMonth = ym;
        pmh = validDays[i].high;
        pml = validDays[i].low;
      } else if (ym === prevMonth) {
        if (validDays[i].high > pmh) pmh = validDays[i].high;
        if (validDays[i].low < pml) pml = validDays[i].low;
      } else {
        break;
      }
    }
  }

  return { dAtr10, hh20Lag1, yestBroke20H, hh60Lag1, ll60Lag1, yestBroke60H, yestBroke60L, pmh, pml };
}

export function evaluateVulnTrapsV1({ sym, master, indices, state, closeCutoff, enabledIds = VULN_TRAPS_V1_IDS }) {
  if (!indices || indices.h1Idx < 60 || indices.d1Idx < 70) return [];
  const cutoffDow = getEetDayOfWeek(closeCutoff);
  if (cutoffDow === 0 || cutoffDow === 6) return [];

  const todayYm = getTradingDateString(closeCutoff).slice(0, 7);
  if (indices.d1Idx !== state.lastD1Idx || state.lastTodayYm !== todayYm) {
    state.lastD1Idx = indices.d1Idx;
    state.lastTodayYm = todayYm;
    state.d1Ctx = buildD1Context(master.D1, indices.d1Idx, todayYm);
  }
  const dc = state.d1Ctx;
  if (!dc) return [];

  if (indices.h1Idx === state.lastH1Idx) return [];
  state.lastH1Idx = indices.h1Idx;

  const bar = master.H1[indices.h1Idx];
  if (!bar) return [];
  if (Math.abs((bar.t + 3600) - closeCutoff) > 60) return [];

  const barDow = getEetDayOfWeek(bar.t);
  if (barDow === 0 || barDow === 6) return [];
  const hm = getEetTime(bar.t).totalMinutes;
  if (hm < 300 || hm > 1320) return [];

  const allow = (id) => enabledIds.includes(id);
  const { digits, spread } = state;
  const da = dc.dAtr10;
  const setups = [];

  // 1. XAUUSD Day-2 Failed-Breakout Short Trap:
  //    Yesterday closed after breaking prior 20D high [D-21..D-2]; today H1 sweeps above that broken ledge and closes bearishly inside.
  if (sym === 'XAUUSD' && dc.yestBroke20H) {
    const lv = dc.hh20Lag1;
    if (bar.high > lv && bar.close < lv && bar.close < bar.open && ((lv - bar.close) < 0.35 * da)) {
      const rdist = 0.75 * da;
      if (rdist >= 3.5 * spread) {
        if (allow('vuln_xau_fb1_ts20_short')) {
          const s = makeBracketSetup({
            symbol: sym, dir: -1, modelId: 'vuln_xau_fb1_ts20_short',
            currentPrice: bar.close, entry: bar.close, dist: rdist, targetRR: 1.20, spread, digits, cooldown: 60, useBe10: false,
          });
          if (s) setups.push(s);
        }
        if (allow('vuln_xau_fb1_ts20_short_be10')) {
          const s = makeBracketSetup({
            symbol: sym, dir: -1, modelId: 'vuln_xau_fb1_ts20_short_be10',
            currentPrice: bar.close, entry: bar.close, dist: rdist, targetRR: 2.0, spread, digits, cooldown: 60, useBe10: true,
          });
          if (s) setups.push(s);
        }
      }
    }
  }

  // 2. EURUSD Institutional Stop-Pool Traps (Wick-Anchored SL, 1.50R Bracket)
  if (sym === 'EURUSD') {
    const checkEurWick = (modelId, hiLv, loLv, allowShort, allowLong) => {
      if (!allow(modelId)) return;
      if (allowShort && Number.isFinite(hiLv) && bar.high > hiLv && bar.close < hiLv && bar.close < bar.open && ((hiLv - bar.close) < 0.35 * da)) {
        const rdist = Math.max(0.45 * da, Math.min(1.0 * da, (bar.high - bar.close) + 0.15 * da));
        if (rdist >= 3.5 * spread) {
          const s = makeBracketSetup({
            symbol: sym, dir: -1, modelId,
            currentPrice: bar.close, entry: bar.close, dist: rdist, targetRR: 1.50, spread, digits, cooldown: 60, useBe10: false,
          });
          if (s) setups.push(s);
        }
      } else if (allowLong && Number.isFinite(loLv) && bar.low < loLv && bar.close > loLv && bar.close > bar.open && ((bar.close - loLv) < 0.35 * da)) {
        const rdist = Math.max(0.45 * da, Math.min(1.0 * da, (bar.close - bar.low) + 0.15 * da));
        if (rdist >= 3.5 * spread) {
          const s = makeBracketSetup({
            symbol: sym, dir: 1, modelId,
            currentPrice: bar.close, entry: bar.close, dist: rdist, targetRR: 1.50, spread, digits, cooldown: 60, useBe10: false,
          });
          if (s) setups.push(s);
        }
      }
    };
    checkEurWick('vuln_eur_ts_pmhl_wick', dc.pmh, dc.pml, true, true);
    checkEurWick('vuln_eur_fb1_ts60_wick', dc.hh60Lag1, dc.ll60Lag1, dc.yestBroke60H, dc.yestBroke60L);
  }

  return setups;
}
