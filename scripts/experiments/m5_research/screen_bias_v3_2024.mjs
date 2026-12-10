import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { BIAS_V3_IDS, CausalBiasV3State, evaluateBiasV3Strategies } from './strategies_bias_v3_2024.js';
import { getTradingDateString } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40', 'BTCUSD'];
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';
const CACHE_DIR  = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH   = `${CACHE_DIR}/bias_v3_screen_2024.json`;

function summarize(trades, comm = 0.04, daysDiv = 252) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, peak = 0, dd = 0;
  const dailyR = {};
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - comm;
    cum += r; if (cum > peak) peak = cum; if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += Math.abs(r); } else { if (r >= 0) gw += r; else gl += Math.abs(r); }
    const dk = getTradingDateString(new Date(t.closedAt));
    dailyR[dk] = (dailyR[dk] || 0) + r;
  }
  const n = sorted.length, netR = +(gw - gl).toFixed(2), pf = gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0);
  const wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, w, l, wr, netR, pf, maxDdR: +dd.toFixed(2), expR: n ? +(netR / n).toFixed(3) : 0, perDay: +(n / daysDiv).toFixed(2), dailyR };
}

async function runCfg(sym, pre, biasCache, ids, opts) {
  const state = new CausalBiasV3State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread, biasCache);
  const enabledModels = Object.fromEntries(ids.map(id => [id, true]));
  const res = await runDigitalTwinReplay({
    symbols: [sym], startDate: START_DATE, endDate: END_DATE, preloadedData: pre,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true,
      singleTradePerSymbol: false,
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
          primeSetups.push(...evaluateBiasV3Strategies({
            sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now,
            enabledStrategyIds: ids, ...opts,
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
  const sym = process.env.BV3_SYM;
  const pre = preloadSymbolData([sym], 2024);
  const biasCache = JSON.parse(fs.readFileSync(`${CACHE_DIR}/bias_cache_2024_${sym}.json`, 'utf8'));

  // Fast 3-tier pareto check on 7 Bias V3 strategies:
  // Tier A (Strict Value + Opp>=70 + !Shallow on M5 EMA/iFVG): High WR & PF
  // Tier B (Balanced Multi + Opp>=62 + !Shallow on M5 + RR 1.8): More frequency
  // Tier C (Relaxed Shallow Allowed on M5 + Opp>=68 + RR 1.8): Frontier frequency test
  const tA = await runCfg(sym, pre, biasCache, BIAS_V3_IDS, { minOppScore: 70, targetRR: 2.0, cooldown: 35, blockShallowOnM5: true, requireFullExtFilter: true, maxConc: 4 });
  const tB = await runCfg(sym, pre, biasCache, BIAS_V3_IDS, { minOppScore: 62, targetRR: 1.8, cooldown: 25, blockShallowOnM5: true, requireFullExtFilter: true, maxConc: 4 });
  const tC = await runCfg(sym, pre, biasCache, BIAS_V3_IDS, { minOppScore: 68, targetRR: 1.8, cooldown: 25, blockShallowOnM5: false, requireFullExtFilter: true, maxConc: 5 });
  // Also solo check for bias_m5_ifvg_reclaim cleanly
  const sIfvg = await runCfg(sym, pre, biasCache, ['bias_m5_ifvg_reclaim'], { minOppScore: 60, targetRR: 2.0, cooldown: 35, blockShallowOnM5: false, requireFullExtFilter: true, maxConc: 2 });

  process.send({ sym, tA, tB, tC, sIfvg });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const bySym = {}; let idx = 0;
  console.log('=== 2024 IN-SAMPLE BIAS V3 MULTI-STRATEGY PARETO CHECK (Fixed ExtFilter + Calibrated ScoreV3, -0.04R Comm) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= SYMBOLS.length) return resolve();
      const sym = SYMBOLS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, BV3_W: '1', BV3_SYM: sym }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${sym}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${sym} ${code}`));
        bySym[sym] = msg;
        const a = summarize(msg.tA, 0.04, 252), b = summarize(msg.tB, 0.04, 252), tc = summarize(msg.tC, 0.04, 252);
        console.log(`[${sym.padEnd(6)}] A(70+,2R): N=${a.n}(${a.perDay}/d) ${a.wr}% ${a.netR>=0?'+':''}${a.netR}R pf${a.pf} dd${a.maxDdR} | B(62+,1.8R): N=${b.n}(${b.perDay}/d) ${b.wr}% ${b.netR>=0?'+':''}${b.netR}R pf${b.pf} | C(AllM5,68+): N=${tc.n}(${tc.perDay}/d) ${tc.wr}% ${tc.netR>=0?'+':''}${tc.netR}R pf${tc.pf}`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);

  for (const [lbl, k] of [['TIER A (OppV3>=70, !ShallowM5, 2.0R)', 'tA'], ['TIER B (OppV3>=62, !ShallowM5, 1.8R)', 'tB'], ['TIER C (OppV3>=68, ShallowOK, 1.8R)', 'tC'], ['SOLO iFVG (Opp>=60)', 'sIfvg']]) {
    const t4 = ['NAS100','SP500','DJ30','GER40'].flatMap(s => bySym[s][k]);
    const t5 = SYMBOLS.flatMap(s => bySym[s][k]);
    const s4 = summarize(t4, 0.04, 252*4), s5 = summarize(t5, 0.04, 252*5);
    console.log(`\n=== ${lbl} ===`);
    console.log(`  IND4: N=${s4.n} (${s4.perDay}/a/d, ${(s4.n/252).toFixed(1)}/d) WR=${s4.wr}% NET=${s4.netR>=0?'+':''}${s4.netR}R PF=${s4.pf} DD=${s4.maxDdR}R`);
    console.log(`  ALL5: N=${s5.n} (${s5.perDay}/a/d, ${(s5.n/252).toFixed(1)}/d) WR=${s5.wr}% NET=${s5.netR>=0?'+':''}${s5.netR}R PF=${s5.pf} DD=${s5.maxDdR}R`);
    if (k !== 'sIfvg') {
      for (const id of BIAS_V3_IDS) {
        const m4 = summarize(t4.filter(t => t.modelId === id), 0.04, 252*4);
        console.log(`    ${id.padEnd(28)}: N=${String(m4.n).padStart(4)} WR=${m4.wr}% NET=${m4.netR>=0?'+':''}${m4.netR}R PF=${m4.pf}`);
      }
    }
  }
  fs.writeFileSync(OUT_PATH, JSON.stringify({ bySym }, null, 2));
}
if (process.env.BV3_W === '1') runWorker();
else runCoord();
