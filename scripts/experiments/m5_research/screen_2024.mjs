import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { STRATEGY_IDS, CausalSymbolState, evaluateStrategiesForSymbol } from './strategies_2024.js';
import { getTradingDateString } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40', 'XAUUSD', 'BTCUSD', 'EURUSD'];
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';
const OUT_PATH   = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/m5_screen_2024.json';
const TRADING_DAYS_2024 = 252; // Jan 15 - Dec 31 approx 252 trading days (BTC 350+)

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
  return {
    n, w, l, be, wr, netR, pf,
    maxDdR: +dd.toFixed(2),
    expR: n ? +(netR / n).toFixed(3) : 0,
    perDay: +(n / daysDiv).toFixed(2),
    dailyR,
  };
}

async function runWorker() {
  const sym = process.env.SCREEN_SYMBOL;
  const pre = preloadSymbolData([sym], 2024);
  const out = {};

  for (const stratId of STRATEGY_IDS) {
    const state = new CausalSymbolState(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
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
            const setups = evaluateStrategiesForSymbol({
              sym: s,
              master: masterFrames[s],
              indices,
              state,
              closeCutoff,
              now,
              enabledStrategyIds: [stratId],
            });
            primeSetups.push(...setups);
          }
          return { ok: true, primeSetups, totalScanned: activeSymbols.length, rankedPairs: [] };
        },
      },
    });
    const closed = (res.rawDocs || []).filter(
      d => ['closed_sl', 'closed_tp', 'closed_be', 'closed_manual', 'closed_timeout'].includes(d.status) || d.realizedR != null
    ).map(d => ({
      symbol: d.symbol,
      modelId: d.modelId,
      dir: d.dir,
      status: d.status,
      orderType: d.orderType,
      realizedR: Number(d.realizedR || 0),
      createdAt: d.createdAt,
      filledAt: d.filledAt,
      closedAt: d.closedAt,
      exitReason: d.exitReason,
      peakR: d.peakR,
      maxDrawdownR: d.maxDrawdownR,
    }));
    const st = summarizeTrades(closed, 0.04, sym === 'BTCUSD' ? 351 : 252);
    out[stratId] = {
      runtimeSec: +((Date.now() - t0) / 1000).toFixed(2),
      stagedCount: (res.rawDocs || []).length,
      closedTrades: closed,
      summary: { ...st, dailyR: undefined },
      dailyR: st.dailyR,
    };
  }
  process.send({ sym, results: out });
}

function pearson(vecA, vecB, keys) {
  let n = keys.length;
  if (n < 10) return 0;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const k of keys) {
    const x = vecA[k] || 0;
    const y = vecB[k] || 0;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
  }
  const den = Math.sqrt(Math.max(0, (n * sxx - sx * sx) * (n * syy - sy * sy)));
  return den > 0 ? +( (n * sxy - sx * sy) / den ).toFixed(2) : 0;
}

async function runCoordinator() {
  const scriptPath = fileURLToPath(import.meta.url);
  const allBySym = {};
  let idx = 0;
  const conc = 2;

  console.log(`=== 2024 IN-SAMPLE M5 STRATEGY SCREEN (7 Assets x 6 Strategies, -0.04R Comm + Exact Spread) ===`);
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
        const line = STRATEGY_IDS.map(id => {
          const s = msg.results[id].summary;
          return `${id.slice(0, 4)}:${s.n}(${s.netR >= 0 ? '+' : ''}${s.netR}R,pf${s.pf})`;
        }).join(' | ');
        console.log(`[${sym.padEnd(6)}] ${line}`);
        next();
      });
    };
    next();
  });

  await Promise.all(Array.from({ length: conc }, () => worker()));

  console.log('\n=== PER-STRATEGY AGGREGATE ACROSS ALL 7 ASSETS (2024 IS) ===');
  const stratDaily = {};
  const allDayKeys = new Set();
  for (const id of STRATEGY_IDS) {
    const allTrades = [];
    const dailyAgg = {};
    for (const sym of SYMBOLS) {
      allTrades.push(...allBySym[sym][id].closedTrades);
      for (const [d, r] of Object.entries(allBySym[sym][id].dailyR || {})) {
        dailyAgg[d] = (dailyAgg[d] || 0) + r;
        allDayKeys.add(d);
      }
    }
    stratDaily[id] = dailyAgg;
    const raw = summarizeTrades(allTrades, 0, TRADING_DAYS_2024 * 7);
    const net = summarizeTrades(allTrades, 0.04, TRADING_DAYS_2024 * 7);
    console.log(
      `${id.padEnd(30)} | N=${String(net.n).padStart(4)} (${net.perDay}/a/d) | WR=${String(net.wr).padStart(5)}% | RAW=${raw.netR >= 0 ? '+' : ''}${String(raw.netR).padStart(7)}R (PF ${raw.pf}) | NET=${net.netR >= 0 ? '+' : ''}${String(net.netR).padStart(7)}R (PF ${net.pf}) | MaxDD=${net.maxDdR}R | Exp=${net.expR}R`
    );
  }

  console.log('\n=== PER-STRATEGY ACROSS CORE 5 ASSETS (NAS100,SP500,DJ30,GER40,XAUUSD) ===');
  const CORE5 = ['NAS100', 'SP500', 'DJ30', 'GER40', 'XAUUSD'];
  for (const id of STRATEGY_IDS) {
    const coreTrades = CORE5.flatMap(sym => allBySym[sym][id].closedTrades);
    const net = summarizeTrades(coreTrades, 0.04, TRADING_DAYS_2024 * CORE5.length);
    console.log(
      `${id.padEnd(30)} | N=${String(net.n).padStart(4)} (${net.perDay}/a/d) | WR=${String(net.wr).padStart(5)}% | NET=${net.netR >= 0 ? '+' : ''}${String(net.netR).padStart(7)}R (PF ${net.pf}) | MaxDD=${net.maxDdR}R | Exp=${net.expR}R`
    );
  }

  const keys = Array.from(allDayKeys).sort();
  console.log('\n=== PAIRWISE DAILY RETURN CORRELATION MATRIX (ALL 7 ASSETS) ===');
  for (const a of STRATEGY_IDS) {
    const row = STRATEGY_IDS.map(b => String(pearson(stratDaily[a], stratDaily[b], keys)).padStart(5)).join(' ');
    console.log(`${a.padEnd(30)}: ${row}`);
  }

  fs.writeFileSync(OUT_PATH, JSON.stringify({ allBySym }, null, 2));
  console.log(`\nSaved full 2024 IS dataset -> ${OUT_PATH}`);
}

if (process.env.SCREEN_WORKER === '1') runWorker();
else runCoordinator();
