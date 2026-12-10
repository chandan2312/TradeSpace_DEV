import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { BIAS_V4_IDS, CausalBiasV4State, evaluateBiasV4Strategies } from './strategies_bias_v4_2024.js';
import { getTradingDateString } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40'];
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';
const CACHE_DIR  = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH   = `${CACHE_DIR}/bias_v4_portfolio_2024.json`;

function summarize(trades, comm = 0.04, daysDiv = 252) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, peak = 0, dd = 0;
  const dailyR = {}, monthlyR = {};
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - comm;
    cum += r; if (cum > peak) peak = cum; if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += Math.abs(r); } else { if (r >= 0) gw += r; else gl += Math.abs(r); }
    const dk = getTradingDateString(new Date(t.closedAt));
    dailyR[dk] = (dailyR[dk] || 0) + r;
    const mk = dk.slice(0, 7);
    monthlyR[mk] = +((monthlyR[mk] || 0) + r).toFixed(2);
  }
  const n = sorted.length, netR = +(gw - gl).toFixed(2), pf = gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0);
  const wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, w, l, wr, netR, pf, maxDdR: +dd.toFixed(2), expR: n ? +(netR / n).toFixed(3) : 0, perDay: +(n / daysDiv).toFixed(2), dailyR, monthlyR };
}

function pearson(a, b, keys) {
  const n = keys.length; if (n < 10) return 0;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const k of keys) { const x = a[k] || 0, y = b[k] || 0; sx += x; sy += y; sxx += x*x; syy += y*y; sxy += x*y; }
  const den = Math.sqrt(Math.max(0, (n * sxx - sx * sx) * (n * syy - sy * sy)));
  return den > 0 ? +((n * sxy - sx * sy) / den).toFixed(2) : 0;
}

function simProp100k(trades, riskPct = 0.50, targetPct = 8.0, comm = 0.04) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let curEquity = 100, peakEquity = 100, maxTotalDd = 0, maxDailyLoss = 0;
  let dayKey = null, dayStartEq = 100, dayStopped = false;
  let phase1Cycles = 0, phase1StartIdx = 0, totalPayoutUSD = 0, cycleEq = 100, worstCycleDd = 0;

  for (const t of sorted) {
    const dk = getTradingDateString(new Date(t.closedAt));
    if (dk !== dayKey) {
      dayKey = dk; dayStartEq = curEquity; dayStopped = false;
    }
    if (dayStopped) continue;
    const pnlPct = ((Number(t.realizedR || 0) - comm) * riskPct);
    curEquity += pnlPct;
    cycleEq += pnlPct;
    if (curEquity > peakEquity) peakEquity = curEquity;
    const dd = peakEquity - curEquity; if (dd > maxTotalDd) maxTotalDd = dd;
    const dLoss = dayStartEq - curEquity; if (dLoss > maxDailyLoss) maxDailyLoss = dLoss;
    if (dLoss >= 2.0) dayStopped = true;
    const cDd = 100 - cycleEq; if (cDd > worstCycleDd) worstCycleDd = cDd;
    if (cycleEq >= 100 + targetPct) {
      phase1Cycles++;
      totalPayoutUSD += (cycleEq - 100) * 1000 * 0.80;
      cycleEq = 100;
    }
  }
  return {
    riskPct,
    totRetPct: +(curEquity - 100).toFixed(1),
    maxDdPct: +maxTotalDd.toFixed(1),
    maxDailyLossPct: +maxDailyLoss.toFixed(1),
    payouts8Pct: phase1Cycles,
    estPayoutUSD: Math.round(totalPayoutUSD),
    worstCycleDdPct: +worstCycleDd.toFixed(1),
  };
}

async function runCfg(sym, pre, biasCache, opts) {
  const state = new CausalBiasV4State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread, biasCache);
  const enabledModels = Object.fromEntries(BIAS_V4_IDS.map(id => [id, true]));
  const res = await runDigitalTwinReplay({
    symbols: [sym], startDate: START_DATE, endDate: END_DATE, preloadedData: pre,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false,
      maxConcurrentPerSymbol: opts.maxConc ?? 4,
      exactRestingFills: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: false, enforceSymbolSessions: false, maxDailyLossPct: 100,
      vetoExcessiveFriction: true, maxSpreadToRisk: 0.25, enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = [];
        for (const s of activeSymbols) {
          const idx = getCausalIndices(s, cc);
          state.advance(masterFrames[s], idx, cc);
          primeSetups.push(...evaluateBiasV4Strategies({
            sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now,
            enabledStrategyIds: BIAS_V4_IDS, ...opts,
          }));
        }
        return { ok: true, primeSetups, totalScanned: activeSymbols.length, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({
    symbol: d.symbol, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0),
    oppScore: d.opportunityScore || 0, createdAt: d.createdAt, filledAt: d.filledAt, closedAt: d.closedAt,
  }));
}

async function runWorker() {
  const sym = process.env.BV4_SYM;
  const pre = preloadSymbolData([sym], 2024);
  const biasCache = JSON.parse(fs.readFileSync(`${CACHE_DIR}/bias_cache_2024_${sym}.json`, 'utf8'));
  const p1 = await runCfg(sym, pre, biasCache, { targetRR: 2.0, oppShift: 0, useAdxTrendOnFvg: true, maxConc: 3 });
  const p2 = await runCfg(sym, pre, biasCache, { targetRR: 1.8, oppShift: 0, useAdxTrendOnFvg: true, maxConc: 4 });
  const p3 = await runCfg(sym, pre, biasCache, { targetRR: 1.8, oppShift: -3, useAdxTrendOnFvg: true, maxConc: 4 });
  process.send({ sym, p1, p2, p3 });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const bySym = {}; let idx = 0;
  console.log('=== 2024 IN-SAMPLE BIAS V4 LOCKED CANDIDATES (6-MODEL BIAS PORTFOLIO, IND4, -0.04R Comm) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= SYMBOLS.length) return resolve();
      const sym = SYMBOLS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, BV4_W: '1', BV4_SYM: sym }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${sym}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${sym} ${code}`));
        bySym[sym] = msg;
        const s1 = summarize(msg.p1, 0.04, 252), s2 = summarize(msg.p2, 0.04, 252), s3 = summarize(msg.p3, 0.04, 252);
        console.log(`[${sym.padEnd(6)}] L20(2R,c3): N=${s1.n}(${s1.perDay}/d) ${s1.wr}% ${s1.netR>=0?'+':''}${s1.netR}R pf${s1.pf} dd${s1.maxDdR} | L18(1.8R,c4): N=${s2.n} ${s2.wr}% ${s2.netR>=0?'+':''}${s2.netR}R pf${s2.pf} | L18(-3): N=${s3.n} ${s3.wr}% ${s3.netR>=0?'+':''}${s3.netR}R pf${s3.pf}`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);

  for (const [lbl, k] of [['LOCK-20 (2.0R, Opp>=75 M5 / 60-65 M15, conc3)', 'p1'], ['LOCK-18 (1.8R, Opp>=75 M5 / 60-65 M15, conc4)', 'p2'], ['LOCK-18M3 (1.8R, shift-3, conc4)', 'p3']]) {
    const tr = SYMBOLS.flatMap(s => bySym[s][k]);
    const st = summarize(tr, 0.04, 252*4);
    const exPoi = summarize(tr.filter(t => t.modelId !== 'bias_htf_poi_reaction'), 0.04, 252*4);
    console.log(`\n=== ${lbl} IND4 PORTFOLIO ===`);
    console.log(`6-MODEL TOTAL: N=${st.n} (${st.perDay}/a/d, ${(st.n/252).toFixed(2)}/d) | WR=${st.wr}% | NET=${st.netR>=0?'+':''}${st.netR}R | PF=${st.pf} | MaxDD=${st.maxDdR}R | Exp=${st.expR}R`);
    console.log(`5-MODEL EXPOI: N=${exPoi.n} (${exPoi.perDay}/a/d) | WR=${exPoi.wr}% | NET=${exPoi.netR>=0?'+':''}${exPoi.netR}R | PF=${exPoi.pf} | MaxDD=${exPoi.maxDdR}R`);
    console.log('Monthly R:', JSON.stringify(st.monthlyR));
    for (const id of BIAS_V4_IDS) {
      const ms = summarize(tr.filter(t => t.modelId === id), 0.04, 252*4);
      console.log(`  ${id.padEnd(28)}: N=${String(ms.n).padStart(4)} WR=${ms.wr}% NET=${ms.netR>=0?'+':''}${ms.netR}R PF=${ms.pf} DD=${ms.maxDdR}R`);
    }
    for (const rp of [0.35, 0.50]) console.log('  Prop $100K @ ' + rp + '% risk:', JSON.stringify(simProp100k(tr, rp, 8.0)));
  }

  // Pairwise daily correlation for P1
  const p1All = SYMBOLS.flatMap(s => bySym[s].p1);
  const stratD = {}, keys = new Set();
  for (const id of BIAS_V4_IDS) {
    const s = summarize(p1All.filter(t => t.modelId === id), 0.04, 252*4);
    stratD[id] = s.dailyR;
    for (const k of Object.keys(s.dailyR)) keys.add(k);
  }
  const ak = Array.from(keys).sort();
  console.log('\n=== P1 PAIRWISE DAILY CORRELATION ===');
  for (const a of BIAS_V4_IDS) console.log(`${a.padEnd(28)}: ${BIAS_V4_IDS.map(b => String(pearson(stratD[a], stratD[b], ak)).padStart(5)).join(' ')}`);

  fs.writeFileSync(OUT_PATH, JSON.stringify({ bySym }, null, 2));
}
if (process.env.BV4_W === '1') runWorker();
else runCoord();
