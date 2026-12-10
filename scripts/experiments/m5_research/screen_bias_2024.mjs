import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { BIAS_STRATEGY_IDS, CausalBiasFeatureState, evaluateBiasStrategies } from './strategies_bias_2024.js';
import { getTradingDateString } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40', 'BTCUSD', 'XAUUSD'];
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';
const CACHE_DIR  = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH   = `${CACHE_DIR}/bias_screen_2024.json`;

function summarize(trades, comm = 0.04, daysDiv = 252) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, peak = 0, dd = 0;
  const dailyR = {};
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - comm;
    cum += r; if (cum > peak) peak = cum; if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += Math.abs(r); } else { if (r >= 0) gw += r; else gl += Math.abs(r); }
    const dKey = getTradingDateString(new Date(t.closedAt));
    dailyR[dKey] = (dailyR[dKey] || 0) + r;
  }
  const n = sorted.length, netR = +(gw - gl).toFixed(2), pf = gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0);
  const wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, w, l, wr, netR, pf, maxDdR: +dd.toFixed(2), expR: n ? +(netR / n).toFixed(3) : 0, perDay: +(n / daysDiv).toFixed(2), dailyR };
}

async function runWorker() {
  const sym = process.env.BS_SYM;
  const pre = preloadSymbolData([sym], 2024);
  const biasCache = JSON.parse(fs.readFileSync(`${CACHE_DIR}/bias_cache_2024_${sym}.json`, 'utf8'));
  const out = {};

  for (const id of BIAS_STRATEGY_IDS) {
    const state = new CausalBiasFeatureState(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread, biasCache);
    const res = await runDigitalTwinReplay({
      symbols: [sym], startDate: START_DATE, endDate: END_DATE, preloadedData: pre,
      configOverrides: {
        quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
        singleTradePerModelPerSymbol: true, singleTradePerSymbol: true,
        exactRestingFills: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
        usePropPartialExits: false, enforceSymbolSessions: false, maxDailyLossPct: 100,
        vetoExcessiveFriction: true, maxSpreadToRisk: 0.25, enabledModels: { [id]: true },
        experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
          const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
          const primeSetups = [];
          for (const s of activeSymbols) {
            const indices = getCausalIndices(s, cc);
            state.advance(masterFrames[s], indices, cc);
            primeSetups.push(...evaluateBiasStrategies({ sym: s, master: masterFrames[s], indices, state, closeCutoff: cc, now, enabledStrategyIds: [id], minOppScore: 35 }));
          }
          return { ok: true, primeSetups, totalScanned: activeSymbols.length, rankedPairs: [] };
        },
      },
    });
    const closed = (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({
      symbol: d.symbol, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0),
      oppScore: d.opportunityScore || d.stagedLevel?.confluenceScore || 0,
      createdAt: d.createdAt, filledAt: d.filledAt, closedAt: d.closedAt,
    }));
    const st = summarize(closed, 0.04, 252);
    out[id] = { closedTrades: closed, summary: { ...st, dailyR: undefined }, dailyR: st.dailyR };
  }
  process.send({ sym, results: out });
}

function pearson(vecA, vecB, keys) {
  let n = keys.length; if (n < 10) return 0;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const k of keys) { const x = vecA[k] || 0, y = vecB[k] || 0; sx += x; sy += y; sxx += x*x; syy += y*y; sxy += x*y; }
  const den = Math.sqrt(Math.max(0, (n * sxx - sx * sx) * (n * syy - sy * sy)));
  return den > 0 ? +((n * sxy - sx * sy) / den).toFixed(2) : 0;
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const allBySym = {}; let idx = 0;
  console.log('=== 2024 IN-SAMPLE BIAS & SCORING ENGINE 6-STRATEGY SCREEN (Fixed Harness, Weekdays, -0.04R Comm) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= SYMBOLS.length) return resolve();
      const sym = SYMBOLS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, BS_W: '1', BS_SYM: sym }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${sym}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${sym} ${code}`));
        allBySym[sym] = msg.results;
        console.log(`[${sym.padEnd(6)}]`, BIAS_STRATEGY_IDS.map(id => `${id.slice(5, 13)}:${msg.results[id].summary.n}(${msg.results[id].summary.netR>=0?'+':''}${msg.results[id].summary.netR}R,pf${msg.results[id].summary.pf})`).join(' | '));
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);

  console.log('\n=== AGGREGATE ACROSS IND4 (NAS,SP,DJ,GER) vs ALL5 (exXAU) vs ALL6 ===');
  const stratDaily = {}, allDayKeys = new Set();
  for (const id of BIAS_STRATEGY_IDS) {
    const t6 = SYMBOLS.flatMap(s => allBySym[s][id].closedTrades);
    const t5 = ['NAS100','SP500','DJ30','GER40','BTCUSD'].flatMap(s => allBySym[s][id].closedTrades);
    const t4 = ['NAS100','SP500','DJ30','GER40'].flatMap(s => allBySym[s][id].closedTrades);
    const s6 = summarize(t6, 0.04, 252*6), s5 = summarize(t5, 0.04, 252*5), s4 = summarize(t4, 0.04, 252*4);
    const aggD = {};
    for (const sym of SYMBOLS) for (const [d, r] of Object.entries(allBySym[sym][id].dailyR || {})) { aggD[d] = (aggD[d]||0)+r; allDayKeys.add(d); }
    stratDaily[id] = aggD;
    console.log(`${id.padEnd(32)} | IND4: N=${String(s4.n).padStart(4)} (${s4.perDay}/a/d) WR=${s4.wr}% NET=${s4.netR>=0?'+':''}${s4.netR}R PF=${s4.pf} DD=${s4.maxDdR}R | ALL5: N=${s5.n} NET=${s5.netR>=0?'+':''}${s5.netR}R PF=${s5.pf} | ALL6: NET=${s6.netR>=0?'+':''}${s6.netR}R`);
  }

  console.log('\n=== BIAS OPPORTUNITY SCORE BUCKET MONOTONICITY CHECK (IND4 + BTCUSD) ===');
  const allTrades = ['NAS100','SP500','DJ30','GER40','BTCUSD'].flatMap(s => BIAS_STRATEGY_IDS.flatMap(id => allBySym[s][id].closedTrades));
  for (const [label, lo, hi] of [['< 50', 0, 49], ['50 - 59', 50, 59], ['60 - 69', 60, 69], ['70+', 70, 100]]) {
    const st = summarize(allTrades.filter(t => t.oppScore >= lo && t.oppScore <= hi), 0.04, 252*5);
    console.log(`  Score ${label.padEnd(8)}: N=${String(st.n).padStart(4)} | WR=${String(st.wr).padStart(5)}% | NET=${st.netR>=0?'+':''}${String(st.netR).padStart(7)}R | PF=${st.pf} | Exp=${st.expR}R`);
  }

  const keys = Array.from(allDayKeys).sort();
  console.log('\n=== PAIRWISE DAILY RETURN CORRELATION MATRIX ===');
  for (const a of BIAS_STRATEGY_IDS) console.log(`${a.padEnd(32)}: ${BIAS_STRATEGY_IDS.map(b => String(pearson(stratDaily[a], stratDaily[b], keys)).padStart(5)).join(' ')}`);

  fs.writeFileSync(OUT_PATH, JSON.stringify({ allBySym }, null, 2));
}
if (process.env.BS_W === '1') runWorker();
else runCoord();
