import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { STRATEGY_V2_IDS, CausalV2State, evaluateStrategiesV2 } from './strategies_v2_2024.js';
import { getTradingDateString } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40', 'XAUUSD', 'BTCUSD', 'EURUSD'];
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';
const OUT_PATH   = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/m5_screen_v2_2024.json';
const TRADING_DAYS_2024 = 252;

function summarizeTrades(trades, comm = 0.04, daysDiv = TRADING_DAYS_2024) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt || a.createdAt) - new Date(b.closedAt || b.createdAt));
  let gw = 0, gl = 0, w = 0, l = 0, be = 0, cum = 0, peak = 0, dd = 0;
  const dailyR = {};
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - comm;
    cum += r;
    if (cum > peak) peak = cum;
    if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; }
    else if (r < -0.15) { l++; gl += Math.abs(r); }
    else { be++; if (r >= 0) gw += r; else gl += Math.abs(r); }
    const dKey = getTradingDateString(new Date(t.closedAt || t.createdAt));
    dailyR[dKey] = (dailyR[dKey] || 0) + r;
  }
  const n = sorted.length;
  const netR = +(gw - gl).toFixed(2);
  const pf = gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0);
  const wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, w, l, be, wr, netR, pf, maxDdR: +dd.toFixed(2), expR: n ? +(netR / n).toFixed(3) : 0, perDay: +(n / daysDiv).toFixed(2), dailyR };
}

async function runWorker() {
  const sym = process.env.SCREEN_SYMBOL;
  const pre = preloadSymbolData([sym], 2024);
  const out = {};

  for (const stratId of STRATEGY_V2_IDS) {
    const state = new CausalV2State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
    const t0 = Date.now();
    const res = await runDigitalTwinReplay({
      symbols: [sym],
      startDate: START_DATE,
      endDate: END_DATE,
      preloadedData: pre,
      configOverrides: {
        quietReplay: true,
        scanStepSec: 300,
        singleTradePerModelPerSymbol: true,
        singleTradePerSymbol: true,
        exactRestingFills: true,
        skipMicroBarWickCheck: true,
        skipMitigatedFriction: true,
        usePropPartialExits: false,
        enforceSymbolSessions: false,
        maxDailyLossPct: 100,
        vetoExcessiveFriction: true,
        maxSpreadToRisk: 0.25,
        enabledModels: { [stratId]: true },
        experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
          const closeCutoff = Math.floor(Math.floor(now / 1000) / 300) * 300;
          const primeSetups = [];
          for (const s of activeSymbols) {
            const indices = getCausalIndices(s, closeCutoff);
            state.advance(masterFrames[s], indices, closeCutoff);
            primeSetups.push(...evaluateStrategiesV2({ sym: s, master: masterFrames[s], indices, state, closeCutoff, enabledStrategyIds: [stratId] }));
          }
          return { ok: true, primeSetups, totalScanned: activeSymbols.length, rankedPairs: [] };
        },
      },
    });
    const closed = (res.rawDocs || []).filter(d => ['closed_sl', 'closed_tp', 'closed_be', 'closed_manual', 'closed_timeout'].includes(d.status) || d.realizedR != null)
      .map(d => ({ symbol: d.symbol, modelId: d.modelId, dir: d.dir, status: d.status, realizedR: Number(d.realizedR || 0), createdAt: d.createdAt, filledAt: d.filledAt, closedAt: d.closedAt, exitReason: d.exitReason }));
    const st = summarizeTrades(closed, 0.04, sym === 'BTCUSD' ? 351 : 252);
    out[stratId] = { runtimeSec: +((Date.now() - t0) / 1000).toFixed(2), closedTrades: closed, summary: { ...st, dailyR: undefined }, dailyR: st.dailyR };
  }
  process.send({ sym, results: out });
}

function pearson(vecA, vecB, keys) {
  let n = keys.length;
  if (n < 10) return 0;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const k of keys) {
    const x = vecA[k] || 0, y = vecB[k] || 0;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
  }
  const den = Math.sqrt(Math.max(0, (n * sxx - sx * sx) * (n * syy - sy * sy)));
  return den > 0 ? +((n * sxy - sx * sy) / den).toFixed(2) : 0;
}

async function runCoordinator() {
  const scriptPath = fileURLToPath(import.meta.url);
  const allBySym = {};
  let idx = 0;
  console.log(`=== 2024 IN-SAMPLE V2 STRATEGY SCREEN (7 Assets x 6 Regime/Session Models, -0.04R Comm + Exact Spread) ===`);
  const worker = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= SYMBOLS.length) return resolve();
      const sym = SYMBOLS[idx++];
      let msg = null;
      const child = fork(scriptPath, [], {
        env: { ...process.env, SCREEN_WORKER: '1', SCREEN_SYMBOL: sym },
        execArgv: ['--max-old-space-size=650'],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });
      child.on('message', m => { msg = m; });
      child.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${sym}]`, t); });
      child.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`Worker ${sym} exited ${code}`));
        allBySym[sym] = msg.results;
        const line = STRATEGY_V2_IDS.map(id => {
          const s = msg.results[id].summary;
          return `${id.slice(0, 6)}:${s.n}(${s.netR >= 0 ? '+' : ''}${s.netR}R,pf${s.pf})`;
        }).join(' | ');
        console.log(`[${sym.padEnd(6)}] ${line}`);
        next();
      });
    };
    next();
  });
  await Promise.all([worker(), worker()]);

  console.log('\n=== V2 PER-STRATEGY AGGREGATE (ALL 7 ASSETS, 2024 IS) ===');
  const stratDaily = {}, allDayKeys = new Set();
  for (const id of STRATEGY_V2_IDS) {
    const allTrades = [], dailyAgg = {};
    for (const sym of SYMBOLS) {
      allTrades.push(...allBySym[sym][id].closedTrades);
      for (const [d, r] of Object.entries(allBySym[sym][id].dailyR || {})) { dailyAgg[d] = (dailyAgg[d] || 0) + r; allDayKeys.add(d); }
    }
    stratDaily[id] = dailyAgg;
    const raw = summarizeTrades(allTrades, 0, TRADING_DAYS_2024 * 7);
    const net = summarizeTrades(allTrades, 0.04, TRADING_DAYS_2024 * 7);
    console.log(`${id.padEnd(26)} | N=${String(net.n).padStart(4)} (${net.perDay}/a/d) | WR=${String(net.wr).padStart(5)}% | RAW=${raw.netR >= 0 ? '+' : ''}${String(raw.netR).padStart(7)}R (PF ${raw.pf}) | NET=${net.netR >= 0 ? '+' : ''}${String(net.netR).padStart(7)}R (PF ${net.pf}) | MaxDD=${net.maxDdR}R | Exp=${net.expR}R`);
  }

  console.log('\n=== V2 PER-STRATEGY EX-EURUSD (6 LIQUID ASSETS, 2024 IS) ===');
  const LIQ6 = ['NAS100', 'SP500', 'DJ30', 'GER40', 'XAUUSD', 'BTCUSD'];
  for (const id of STRATEGY_V2_IDS) {
    const t6 = LIQ6.flatMap(sym => allBySym[sym][id].closedTrades);
    const net = summarizeTrades(t6, 0.04, TRADING_DAYS_2024 * 6);
    console.log(`${id.padEnd(26)} | N=${String(net.n).padStart(4)} (${net.perDay}/a/d) | WR=${String(net.wr).padStart(5)}% | NET=${net.netR >= 0 ? '+' : ''}${String(net.netR).padStart(7)}R (PF ${net.pf}) | MaxDD=${net.maxDdR}R | Exp=${net.expR}R`);
  }

  const keys = Array.from(allDayKeys).sort();
  console.log('\n=== V2 DAILY RETURN CORRELATIONS ===');
  for (const a of STRATEGY_V2_IDS) {
    console.log(`${a.padEnd(26)}: ${STRATEGY_V2_IDS.map(b => String(pearson(stratDaily[a], stratDaily[b], keys)).padStart(5)).join(' ')}`);
  }

  fs.writeFileSync(OUT_PATH, JSON.stringify({ allBySym }, null, 2));
}
if (process.env.SCREEN_WORKER === '1') runWorker();
else runCoordinator();
