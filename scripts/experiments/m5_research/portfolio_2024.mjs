import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { CausalV3State, evaluateStrategiesV3 } from './strategies_v3_2024.js';
import { getEetTime, getTradingDateString } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40', 'BTCUSD'];
const PORTFOLIO_IDS = [
  'm15_fvg_trend_pullback',
  'm15_donchian_pullback_adx',
  'rsi3_trend_flush_reclaim',
  'm15_squeeze_breakout_cash',
  'cash_twap_trend_pullback',
  'm15_donchian_breakout',
];
const NATIVE_CASH = { NAS100: [900, 1290], SP500: [900, 1290], DJ30: [900, 1290], GER40: [540, 1080], BTCUSD: [360, 1320] };
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';
const OUT_PATH   = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/portfolio_2024.json';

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

function evalM15Fvg({ sym, master, indices, state, closeCutoff, now }) {
  if (!indices || indices.m15Idx < 25 || indices.h1Idx < 25 || !state.newM15) return [];
  const m15Bars = master.M15, j = indices.m15Idx;
  const m15b = m15Bars[j], m15p = m15Bars[j - 1], m15p2 = m15Bars[j - 2];
  const m15Atr = state.m15AdxState.atr || 0;
  if (!(m15Atr > 0) || state.m15AdxState.adx < 20) return [];
  const cMin = getEetTime(closeCutoff).totalMinutes;
  const [w0, w1] = NATIVE_CASH[sym];
  if (cMin < w0 || cMin > w1) return [];
  const { digits, spread } = state;
  const midR = m15p.high - m15p.low, midB = Math.abs(m15p.close - m15p.open);
  if (midR < 1.0 * m15Atr || midB < 0.50 * midR) return [];

  const setups = [];
  const bullGap = m15b.low - m15p2.high;
  if (bullGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close > m15p.open && state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50) {
    const geom = buildGeom({ dir: 1, entry: m15b.low - 0.20 * bullGap, rawSl: Math.min(m15p2.low, m15p.low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
    if (geom) {
      setups.push({
        symbol: sym, tradeableSymbol: sym, permitted: true, dir: 1, dirLabel: 'BUY', currentPrice: m15b.close,
        scenario: { id: 'day', label: 'Day', horizonCode: 2 },
        entryModel: { id: 'm15_fvg_trend_pullback', name: 'M15 FVG Trend Pullback', badge: 'FVG15' },
        stagedLevel: {
          entry: geom.entry, sl: geom.sl, tp: geom.tp, targetRR: 2.0, tf: 'M15',
          modelId: 'm15_fvg_trend_pullback', orderType: 'limit', pendingExpiryMinutes: 90,
          closeAtEetMinutes: 1365, cooldownMinutes: 60, lossCooldownMinutes: 60,
          pureBracket: true, skipPropTargetResolver: true, skipLegacyPreEntry: true, skipRevalidation: true,
          skipMicroBarWickCheck: true, skipMitigatedFriction: true,
          expiresAt: new Date(now + 90 * 60_000),
        },
      });
    }
  }
  const bearGap = m15p2.low - m15b.high;
  if (bearGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close < m15p.open && state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50) {
    const geom = buildGeom({ dir: -1, entry: m15b.high + 0.20 * bearGap, rawSl: Math.max(m15p2.high, m15p.high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
    if (geom) {
      setups.push({
        symbol: sym, tradeableSymbol: sym, permitted: true, dir: -1, dirLabel: 'SELL', currentPrice: m15b.close,
        scenario: { id: 'day', label: 'Day', horizonCode: 2 },
        entryModel: { id: 'm15_fvg_trend_pullback', name: 'M15 FVG Trend Pullback', badge: 'FVG15' },
        stagedLevel: {
          entry: geom.entry, sl: geom.sl, tp: geom.tp, targetRR: 2.0, tf: 'M15',
          modelId: 'm15_fvg_trend_pullback', orderType: 'limit', pendingExpiryMinutes: 90,
          closeAtEetMinutes: 1365, cooldownMinutes: 60, lossCooldownMinutes: 60,
          pureBracket: true, skipPropTargetResolver: true, skipLegacyPreEntry: true, skipRevalidation: true,
          skipMicroBarWickCheck: true, skipMitigatedFriction: true,
          expiresAt: new Date(now + 90 * 60_000),
        },
      });
    }
  }
  return setups;
}

function summarize(trades, comm = 0.04, daysDiv = 252) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt || a.createdAt) - new Date(b.closedAt || b.createdAt));
  let gw = 0, gl = 0, w = 0, l = 0, be = 0, cum = 0, peak = 0, dd = 0;
  const monthly = {};
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - comm;
    cum += r; if (cum > peak) peak = cum; if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += Math.abs(r); } else { be++; if (r >= 0) gw += r; else gl += Math.abs(r); }
    const m = String(t.closedAt || t.createdAt).slice(0, 7);
    monthly[m] = +((monthly[m] || 0) + r).toFixed(2);
  }
  const n = sorted.length, netR = +(gw - gl).toFixed(2), pf = gl > 0 ? +(gw / gl).toFixed(2) : 99, wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, w, l, be, wr, netR, pf, maxDdR: +dd.toFixed(2), expR: n ? +(netR / n).toFixed(3) : 0, perDay: +(n / daysDiv).toFixed(2), monthly };
}

async function runWorker() {
  const sym = process.env.P_SYM;
  const pre = preloadSymbolData([sym], 2024);
  const state = new CausalV3State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
  const enabledModels = Object.fromEntries(PORTFOLIO_IDS.map(id => [id, true]));
  const v3Subset = PORTFOLIO_IDS.filter(id => id !== 'm15_fvg_trend_pullback');

  const res = await runDigitalTwinReplay({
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
          setups.push(...evaluateStrategiesV3({ sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, enabledStrategyIds: v3Subset }));
          setups.push(...evalM15Fvg({ sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now }));
        }
        return { ok: true, primeSetups: setups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  const closed = (res.rawDocs || []).filter(d => d.realizedR != null)
    .map(d => ({ symbol: d.symbol, modelId: d.modelId, dir: d.dir, status: d.status, realizedR: Number(d.realizedR || 0), createdAt: d.createdAt, filledAt: d.filledAt, closedAt: d.closedAt }));
  process.send({ sym, closed });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const bySym = {};
  let idx = 0;
  console.log('=== STEP 3: CONCURRENT 6-STRATEGY PORTFOLIO TEST (2024 IS, 5 ASSETS, -0.04R COMM + EXACT SPREAD) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= SYMBOLS.length) return resolve();
      const sym = SYMBOLS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, P_W: '1', P_SYM: sym }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${sym} ${code}`));
        bySym[sym] = msg.closed;
        const st = summarize(msg.closed, 0.04, sym === 'BTCUSD' ? 351 : 252);
        console.log(`[${sym.padEnd(6)}] N=${st.n} (${st.perDay}/d) | WR=${st.wr}% | NET=${st.netR>=0?'+':''}${st.netR}R | PF=${st.pf} | MaxDD=${st.maxDdR}R`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);

  const all5 = SYMBOLS.flatMap(s => bySym[s]);
  const ind4 = ['NAS100', 'SP500', 'DJ30', 'GER40'].flatMap(s => bySym[s]);
  const s5 = summarize(all5, 0.04, 252 * 5);
  const s4 = summarize(ind4, 0.04, 252 * 4);
  console.log('\n=== PORTFOLIO TOTALS (2024 IS) ===');
  console.log(`ALL 5 ASSETS : N=${s5.n} (${s5.perDay}/asset/d, ${(s5.n/252).toFixed(1)}/d total) | WR=${s5.wr}% | NET=${s5.netR>=0?'+':''}${s5.netR}R | PF=${s5.pf} | MaxDD=${s5.maxDdR}R | Exp=${s5.expR}R`);
  console.log(`IND 4 ONLY   : N=${s4.n} (${s4.perDay}/asset/d, ${(s4.n/252).toFixed(1)}/d total) | WR=${s4.wr}% | NET=${s4.netR>=0?'+':''}${s4.netR}R | PF=${s4.pf} | MaxDD=${s4.maxDdR}R | Exp=${s4.expR}R`);
  console.log('ALL 5 Monthly R:', JSON.stringify(s5.monthly));
  console.log('IND 4 Monthly R:', JSON.stringify(s4.monthly));

  console.log('\n=== BY MODEL INSIDE CONCURRENT PORTFOLIO ===');
  for (const id of PORTFOLIO_IDS) {
    const m5 = summarize(all5.filter(t => t.modelId === id), 0.04, 252 * 5);
    const m4 = summarize(ind4.filter(t => t.modelId === id), 0.04, 252 * 4);
    console.log(`${id.padEnd(26)} | ALL5: N=${m5.n} WR=${m5.wr}% NET=${m5.netR>=0?'+':''}${m5.netR}R PF=${m5.pf} | IND4: N=${m4.n} WR=${m4.wr}% NET=${m4.netR>=0?'+':''}${m4.netR}R PF=${m4.pf}`);
  }
  fs.writeFileSync(OUT_PATH, JSON.stringify({ bySym }, null, 2));
}
if (process.env.P_W === '1') runWorker();
else runCoord();
