import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { CausalV3State } from './strategies_v3_2024.js';
import { getEetTime } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40', 'BTCUSD'];
const V5_IDS = [
  'm15_fvg_trend_pullback',
  'm15_adx_pullback_limit',
  'm15_donchian_retest_limit',
  'cash_twap_pullback_limit',
  'rsi3_trend_flush_reclaim',
  'm15_squeeze_breakout_cash',
];
const NATIVE_CASH = { NAS100: [900, 1290], SP500: [900, 1290], DJ30: [900, 1290], GER40: [540, 1080], BTCUSD: [360, 1320] };
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';
const OUT_PATH   = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/portfolio_v5_2024.json';

function rnd(v, d) { return Number(Number(v).toFixed(d)); }
function buildGeom({ dir, entry, rawSl, atrRef, spread, targetRR, digits, minMult = 1.35, maxMult = 2.8 }) {
  const minRisk = Math.max(atrRef * minMult, spread * 7.0);
  const maxRisk = Math.max(minRisk * 1.15, atrRef * maxMult);
  let rawDist = dir === 1 ? (entry - rawSl) : (rawSl - entry);
  if (!(rawDist > 0)) rawDist = minRisk;
  const dist = Math.min(maxRisk, Math.max(minRisk, rawDist));
  if (spread / dist > 0.16) return null;
  return { entry: rnd(entry, digits), sl: rnd(entry - dir * dist, digits), tp: rnd(entry + dir * dist * targetRR, digits), dist, targetRR };
}

function makeSetup({ symbol, dir, modelId, tf, currentPrice, geom, orderType = 'limit', expiryMin = 60, cooldown = 60, now }) {
  return {
    symbol, tradeableSymbol: symbol, permitted: true, dir, dirLabel: dir === 1 ? 'BUY' : 'SELL', currentPrice,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId.slice(0, 4).toUpperCase() },
    stagedLevel: {
      entry: geom.entry, sl: geom.sl, tp: geom.tp, targetRR: geom.targetRR, tf,
      modelId, orderType, pendingExpiryMinutes: expiryMin, closeAtEetMinutes: 1365,
      cooldownMinutes: cooldown, lossCooldownMinutes: cooldown,
      pureBracket: true, skipPropTargetResolver: true, skipLegacyPreEntry: true, skipRevalidation: true,
      skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      expiresAt: orderType === 'market' ? null : new Date(now + expiryMin * 60_000),
    },
  };
}

function evalV5({ sym, master, indices, state, closeCutoff, now }) {
  if (!indices || indices.m5Idx < 40 || indices.m15Idx < 25 || indices.h1Idx < 25) return [];
  const m5Bars = master.M5, m15Bars = master.M15;
  const i = indices.m5Idx, j = indices.m15Idx;
  const b = m5Bars[i], prev = m5Bars[i - 1], m15b = m15Bars[j], m15p = m15Bars[j - 1], m15p2 = m15Bars[j - 2];
  const m5Atr = state.m5Atr14 || 0, m15Atr = state.m15AdxState.atr || 0;
  if (!(m5Atr > 0) || !(m15Atr > 0) || !(state.twap > 0)) return [];

  const cMin = getEetTime(closeCutoff).totalMinutes;
  const [w0, w1] = NATIVE_CASH[sym];
  if (cMin < w0 || cMin > w1) return [];
  const { digits, spread } = state;
  const m15Slope = state.m15Ema20Hist.length >= 5 ? (state.m15Ema20 - state.m15Ema20Hist[state.m15Ema20Hist.length - 5]) / m15Atr : 0;
  const setups = [];

  // 1. M15 FVG TREND PULLBACK (Limit)
  if (state.newM15 && state.m15AdxState.adx >= 20) {
    const midR = m15p.high - m15p.low, midB = Math.abs(m15p.close - m15p.open);
    if (midR >= 1.0 * m15Atr && midB >= 0.50 * midR) {
      const bullGap = m15b.low - m15p2.high;
      if (bullGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close > m15p.open && state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50) {
        const geom = buildGeom({ dir: 1, entry: m15b.low - 0.20 * bullGap, rawSl: Math.min(m15p2.low, m15p.low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_fvg_trend_pullback', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 90, cooldown: 60, now }));
      }
      const bearGap = m15p2.low - m15b.high;
      if (bearGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close < m15p.open && state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50) {
        const geom = buildGeom({ dir: -1, entry: m15b.high + 0.20 * bearGap, rawSl: Math.max(m15p2.high, m15p.high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_fvg_trend_pullback', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 90, cooldown: 60, now }));
      }
    }
  }

  // 2. M15 ADX PULLBACK (50% Candle Limit Retest instead of Market Chase)
  if (state.newM15 && state.m15AdxState.adx >= 22) {
    const r = m15b.high - m15b.low;
    if (r > 0 && state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && m15Slope > 0.15) {
      if ((m15b.low <= state.m15Ema20 + 0.2 * m15Atr || m15p.low <= state.m15Ema20 + 0.15 * m15Atr) && m15b.close > m15b.open && m15b.close > state.m15Ema20 && m15b.close > m15p.close) {
        const entryPx = m15b.close - 0.35 * r;
        const geom = buildGeom({ dir: 1, entry: entryPx, rawSl: Math.min(m15b.low, m15p.low) - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_adx_pullback_limit', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 45, cooldown: 60, now }));
      }
    } else if (r > 0 && state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && m15Slope < -0.15) {
      if ((m15b.high >= state.m15Ema20 - 0.2 * m15Atr || m15p.high >= state.m15Ema20 - 0.15 * m15Atr) && m15b.close < m15b.open && m15b.close < state.m15Ema20 && m15b.close < m15p.close) {
        const entryPx = m15b.close + 0.35 * r;
        const geom = buildGeom({ dir: -1, entry: entryPx, rawSl: Math.max(m15b.high, m15p.high) + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_adx_pullback_limit', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 45, cooldown: 60, now }));
      }
    }
  }

  // 3. M15 DONCHIAN BREAKOUT RETEST (Limit at broken Donchian level!)
  if (state.newM15 && state.m15DonchianHigh20 != null && state.m15AdxState.adx >= 20) {
    const r = m15b.high - m15b.low, body = Math.abs(m15b.close - m15b.open);
    if (r >= 0.9 * m15Atr && r <= 2.8 * m15Atr && body >= 0.50 * r) {
      if (m15b.close > state.m15DonchianHigh20 && m15p.close <= state.m15DonchianHigh20 && m15b.close > state.h1Ema20 && state.h1Ema20 > state.h1Ema50) {
        const entryPx = Math.min(m15b.close - 0.20 * m15Atr, state.m15DonchianHigh20 + 0.10 * m15Atr);
        const geom = buildGeom({ dir: 1, entry: entryPx, rawSl: Math.min(m15b.low, m15p.low, state.m15Ema20) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom && entryPx < m15b.close) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_donchian_retest_limit', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 60, cooldown: 75, now }));
      } else if (m15b.close < state.m15DonchianLow20 && m15p.close >= state.m15DonchianLow20 && m15b.close < state.h1Ema20 && state.h1Ema20 < state.h1Ema50) {
        const entryPx = Math.max(m15b.close + 0.20 * m15Atr, state.m15DonchianLow20 - 0.10 * m15Atr);
        const geom = buildGeom({ dir: -1, entry: entryPx, rawSl: Math.max(m15b.high, m15p.high, state.m15Ema20) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom && entryPx > m15b.close) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_donchian_retest_limit', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 60, cooldown: 75, now }));
      }
    }
  }

  // 4. CASH TWAP TREND PULLBACK (Limit retest at 35% back into rejection candle)
  const barRange = b.high - b.low;
  if (barRange > 0) {
    const z = state.sessionStd > 0 ? (b.close - state.twap) / state.sessionStd : 0;
    if (state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && m15Slope > 0.15 && state.m5Ema20 > state.m5Ema50 && b.close > state.twap && z < 2.0) {
      const pullZone = Math.max(state.m5Ema20, state.twap);
      if ((b.low <= pullZone + 0.25 * m5Atr || prev.low <= pullZone + 0.15 * m5Atr) && b.close > b.open && b.close > state.m5Ema9 && b.close > prev.close && (b.close - b.low) >= 0.58 * barRange) {
        const entryPx = b.close - 0.35 * barRange;
        const geom = buildGeom({ dir: 1, entry: entryPx, rawSl: Math.min(b.low, prev.low, m5Bars[i - 2].low) - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'cash_twap_pullback_limit', tf: 'M5', currentPrice: b.close, geom, orderType: 'limit', expiryMin: 25, cooldown: 45, now }));
      }
    } else if (state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && m15Slope < -0.15 && state.m5Ema20 < state.m5Ema50 && b.close < state.twap && z > -2.0) {
      const pullZone = Math.min(state.m5Ema20, state.twap);
      if ((b.high >= pullZone - 0.25 * m5Atr || prev.high >= pullZone - 0.15 * m5Atr) && b.close < b.open && b.close < state.m5Ema9 && b.close < prev.close && (b.high - b.close) >= 0.58 * barRange) {
        const entryPx = b.close + 0.35 * barRange;
        const geom = buildGeom({ dir: -1, entry: entryPx, rawSl: Math.max(b.high, prev.high, m5Bars[i - 2].high) + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'cash_twap_pullback_limit', tf: 'M5', currentPrice: b.close, geom, orderType: 'limit', expiryMin: 25, cooldown: 45, now }));
      }
    }
  }

  // 5. RSI(3) TREND FLUSH RECLAIM
  if (barRange > 0 && state.m5RsiN >= 5) {
    if (state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && b.close > state.h1Ema50) {
      if (state.prevM5Rsi3 <= 18 && b.close > b.open && b.close > prev.high && (b.close - b.low) >= 0.55 * barRange) {
        const geom = buildGeom({ dir: 1, entry: b.close, rawSl: Math.min(b.low, prev.low, m5Bars[i - 2].low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'rsi3_trend_flush_reclaim', tf: 'M5', currentPrice: b.close, geom, orderType: 'market', cooldown: 45, now }));
      }
    } else if (state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && b.close < state.h1Ema50) {
      if (state.prevM5Rsi3 >= 82 && b.close < b.open && b.close < prev.low && (b.high - b.close) >= 0.55 * barRange) {
        const geom = buildGeom({ dir: -1, entry: b.close, rawSl: Math.max(b.high, prev.high, m5Bars[i - 2].high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'rsi3_trend_flush_reclaim', tf: 'M5', currentPrice: b.close, geom, orderType: 'market', cooldown: 45, now }));
      }
    }
  }

  // 6. M15 SQUEEZE EXPANSION
  if (state.newM15 && state.m15PrevSqz && state.m15BbUp) {
    const r = m15b.high - m15b.low, body = Math.abs(m15b.close - m15b.open);
    if (r >= 1.1 * m15Atr && r <= 3.0 * m15Atr && body >= 0.50 * r) {
      if (m15b.close > state.m15BbUp && m15b.close > state.h1Ema20 && m15b.close > m15b.open) {
        const geom = buildGeom({ dir: 1, entry: m15b.close, rawSl: Math.min(m15b.low, m15p.low, state.m15Ema20) - 0.15 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: 'm15_squeeze_breakout_cash', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'market', cooldown: 60, now }));
      } else if (m15b.close < state.m15BbLo && m15b.close < state.h1Ema20 && m15b.close < m15b.open) {
        const geom = buildGeom({ dir: -1, entry: m15b.close, rawSl: Math.max(m15b.high, m15p.high, state.m15Ema20) + 0.15 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: 'm15_squeeze_breakout_cash', tf: 'M15', currentPrice: m15b.close, geom, orderType: 'market', cooldown: 60, now }));
      }
    }
  }
  return setups;
}

function summarize(trades, daysDiv = 252) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw=0, gl=0, w=0, l=0, cum=0, peak=0, dd=0;
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - 0.04;
    cum += r; if (cum > peak) peak = cum; if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += Math.abs(r); } else { if (r >= 0) gw += r; else gl += Math.abs(r); }
  }
  const n = sorted.length, netR = +(gw - gl).toFixed(2), pf = gl > 0 ? +(gw / gl).toFixed(2) : 99, wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, wr, netR, pf, maxDdR: +dd.toFixed(2), perDay: +(n / daysDiv).toFixed(2) };
}

async function runWorker() {
  const sym = process.env.V5_SYM;
  const pre = preloadSymbolData([sym], 2024);
  const state = new CausalV3State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
  const enabledModels = Object.fromEntries(V5_IDS.map(id => [id, true]));
  const r = await runDigitalTwinReplay({
    symbols: [sym], startDate: START_DATE, endDate: END_DATE, preloadedData: pre,
    configOverrides: {
      quietReplay: true, scanStepSec: 300, singleTradePerModelPerSymbol: true, maxConcurrentPerSymbol: 6,
      singleTradePerSymbol: true, exactRestingFills: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: false, enforceSymbolSessions: false, maxDailyLossPct: 100, vetoExcessiveFriction: true,
      maxSpreadToRisk: 0.25, enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const setups = [];
        for (const s of activeSymbols) {
          const idx = getCausalIndices(s, cc);
          state.advance(masterFrames[s], idx, cc);
          setups.push(...evalV5({ sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now }));
        }
        return { ok: true, primeSetups: setups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  const closed = (r.rawDocs || []).filter(d => d.realizedR != null)
    .map(d => ({ symbol: d.symbol, modelId: d.modelId, dir: d.dir, realizedR: d.realizedR, closedAt: d.closedAt }));
  process.send({ sym, closed });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const bySym = {};
  let idx = 0;
  console.log('=== STEP 3 (V5): LIMIT-RETEST UPGRADED 6-STRATEGY PORTFOLIO (2024 IS) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= SYMBOLS.length) return resolve();
      const sym = SYMBOLS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, V5_W: '1', V5_SYM: sym }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${sym} ${code}`));
        bySym[sym] = msg.closed;
        const st = summarize(msg.closed, sym === 'BTCUSD' ? 351 : 252);
        console.log(`[${sym.padEnd(6)}] N=${st.n} (${st.perDay}/d) | WR=${st.wr}% | NET=${st.netR>=0?'+':''}${st.netR}R | PF=${st.pf} | MaxDD=${st.maxDdR}R`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  const all5 = SYMBOLS.flatMap(s => bySym[s]), ind4 = ['NAS100','SP500','DJ30','GER40'].flatMap(s => bySym[s]);
  const s5 = summarize(all5, 252*5), s4 = summarize(ind4, 252*4);
  console.log(`ALL5 TOTAL : N=${s5.n} (${s5.perDay}/a/d) WR=${s5.wr}% NET=${s5.netR>=0?'+':''}${s5.netR}R PF=${s5.pf} MaxDD=${s5.maxDdR}R`);
  console.log(`IND4 TOTAL : N=${s4.n} (${s4.perDay}/a/d) WR=${s4.wr}% NET=${s4.netR>=0?'+':''}${s4.netR}R PF=${s4.pf} MaxDD=${s4.maxDdR}R`);
  console.log('\n=== V5 BY MODEL ===');
  for (const id of V5_IDS) {
    const m5 = summarize(all5.filter(t => t.modelId === id), 252*5);
    const m4 = summarize(ind4.filter(t => t.modelId === id), 252*4);
    console.log(`${id.padEnd(26)} | ALL5: N=${m5.n} WR=${m5.wr}% NET=${m5.netR>=0?'+':''}${m5.netR}R PF=${m5.pf} | IND4: N=${m4.n} WR=${m4.wr}% NET=${m4.netR>=0?'+':''}${m4.netR}R PF=${m4.pf}`);
  }
  fs.writeFileSync(OUT_PATH, JSON.stringify({ bySym }, null, 2));
}
if (process.env.V5_W === '1') runWorker();
else runCoord();
