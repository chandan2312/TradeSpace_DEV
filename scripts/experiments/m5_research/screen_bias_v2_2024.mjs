import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { BIAS_V2_IDS, CausalBiasV2State, evaluateBiasV2Strategies } from './strategies_bias_v2_2024.js';
import { getTradingDateString } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40', 'BTCUSD'];
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';
const CACHE_DIR  = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH   = `${CACHE_DIR}/bias_v2_screen_2024.json`;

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

function pearson(a, b, keys) {
  const n = keys.length; if (n < 10) return 0;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const k of keys) { const x = a[k] || 0, y = b[k] || 0; sx += x; sy += y; sxx += x*x; syy += y*y; sxy += x*y; }
  const den = Math.sqrt(Math.max(0, (n * sxx - sx * sx) * (n * syy - sy * sy)));
  return den > 0 ? +((n * sxy - sx * sy) / den).toFixed(2) : 0;
}

async function runOne(sym, pre, biasCache, ids, extra = {}) {
  const state = new CausalBiasV2State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread, biasCache);
  const enabledModels = Object.fromEntries(ids.map(id => [id, true]));
  const res = await runDigitalTwinReplay({
    symbols: [sym], startDate: START_DATE, endDate: END_DATE, preloadedData: pre,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true,
      singleTradePerSymbol: extra.singleTradePerSymbol ?? false,
      maxConcurrentPerSymbol: extra.maxConc ?? 3,
      exactRestingFills: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: false, enforceSymbolSessions: false, maxDailyLossPct: 100,
      vetoExcessiveFriction: true, maxSpreadToRisk: 0.25, enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = [];
        for (const s of activeSymbols) {
          const idx = getCausalIndices(s, cc);
          state.advance(masterFrames[s], idx, cc);
          primeSetups.push(...evaluateBiasV2Strategies({
            sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now,
            enabledStrategyIds: ids,
            minOppScore: extra.minOppScore ?? 55,
            targetRR: extra.targetRR ?? 1.8,
            cooldown: extra.cooldown ?? 45,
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
  const sym = process.env.BV2_SYM;
  const pre = preloadSymbolData([sym], 2024);
  const biasCache = JSON.parse(fs.readFileSync(`${CACHE_DIR}/bias_cache_2024_${sym}.json`, 'utf8'));

  const solo = {};
  for (const id of BIAS_V2_IDS) {
    const tr = await runOne(sym, pre, biasCache, [id], { singleTradePerSymbol: false, maxConc: 2, minOppScore: 55, targetRR: 1.8 });
    const st = summarize(tr, 0.04, 252);
    solo[id] = { trades: tr, summary: { ...st, dailyR: undefined }, dailyR: st.dailyR };
  }
  const combo18 = await runOne(sym, pre, biasCache, BIAS_V2_IDS, { singleTradePerSymbol: false, maxConc: 4, minOppScore: 55, targetRR: 1.8 });
  const combo20 = await runOne(sym, pre, biasCache, BIAS_V2_IDS, { singleTradePerSymbol: false, maxConc: 4, minOppScore: 60, targetRR: 2.0 });

  process.send({ sym, solo, combo18, combo20 });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const bySym = {};
  let idx = 0;
  console.log('=== 2024 IN-SAMPLE BIAS V2 (7-MODEL SOLO + CONCURRENT PORTFOLIOS, -0.04R Comm) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= SYMBOLS.length) return resolve();
      const sym = SYMBOLS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, BV2_W: '1', BV2_SYM: sym }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${sym}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${sym} ${code}`));
        bySym[sym] = msg;
        const c18 = summarize(msg.combo18, 0.04, 252);
        const c20 = summarize(msg.combo20, 0.04, 252);
        console.log(`[${sym.padEnd(6)}] C18(conc4,opp>=55,1.8R): N=${c18.n}(${c18.perDay}/d) WR=${c18.wr}% NET=${c18.netR>=0?'+':''}${c18.netR}R PF=${c18.pf} DD=${c18.maxDdR}R | C20(opp>=60,2.0R): N=${c20.n}(${c20.perDay}/d) WR=${c20.wr}% NET=${c20.netR>=0?'+':''}${c20.netR}R PF=${c20.pf}`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);

  console.log('\n=== SOLO MODELS ACROSS IND4 & ALL5 ===');
  const stratDaily = {}, allKeys = new Set();
  for (const id of BIAS_V2_IDS) {
    const t4 = ['NAS100','SP500','DJ30','GER40'].flatMap(s => bySym[s].solo[id].trades);
    const t5 = SYMBOLS.flatMap(s => bySym[s].solo[id].trades);
    const s4 = summarize(t4, 0.04, 252*4), s5 = summarize(t5, 0.04, 252*5);
    const aggD = {};
    for (const s of SYMBOLS) for (const [k,v] of Object.entries(bySym[s].solo[id].dailyR || {})) { aggD[k] = (aggD[k]||0)+v; allKeys.add(k); }
    stratDaily[id] = aggD;
    console.log(`${id.padEnd(28)} | IND4: N=${String(s4.n).padStart(4)} (${s4.perDay}/a/d) WR=${s4.wr}% NET=${s4.netR>=0?'+':''}${s4.netR}R PF=${s4.pf} DD=${s4.maxDdR}R | ALL5: N=${s5.n} (${s5.perDay}/a/d) NET=${s5.netR>=0?'+':''}${s5.netR}R PF=${s5.pf}`);
  }

  for (const [label, key] of [['COMBO18 (1.8R, opp>=55, conc=4)', 'combo18'], ['COMBO20 (2.0R, opp>=60, conc=4)', 'combo20']]) {
    const t4 = ['NAS100','SP500','DJ30','GER40'].flatMap(s => bySym[s][key]);
    const t5 = SYMBOLS.flatMap(s => bySym[s][key]);
    const s4 = summarize(t4, 0.04, 252*4), s5 = summarize(t5, 0.04, 252*5);
    console.log(`\n${label}: IND4 N=${s4.n} (${s4.perDay}/a/d, ${(s4.n/252).toFixed(1)}/d) WR=${s4.wr}% NET=${s4.netR>=0?'+':''}${s4.netR}R PF=${s4.pf} DD=${s4.maxDdR}R | ALL5 N=${s5.n} (${s5.perDay}/a/d) WR=${s5.wr}% NET=${s5.netR>=0?'+':''}${s5.netR}R PF=${s5.pf} DD=${s5.maxDdR}R`);
    for (const [bLbl, lo, hi] of [['55-64',55,64], ['65-74',65,74], ['75-84',75,84], ['85+',85,100]]) {
      const st = summarize(t4.filter(t => t.oppScore >= lo && t.oppScore <= hi), 0.04, 252*4);
      console.log(`  IND4 OppV2 ${bLbl.padEnd(6)}: N=${String(st.n).padStart(4)} | WR=${st.wr}% | NET=${st.netR>=0?'+':''}${st.netR}R | PF=${st.pf} | Exp=${st.expR}R`);
    }
  }

  const keys = Array.from(allKeys).sort();
  console.log('\n=== PAIRWISE DAILY CORRELATION (ALL5 SOLO) ===');
  for (const a of BIAS_V2_IDS) console.log(`${a.padEnd(28)}: ${BIAS_V2_IDS.map(b => String(pearson(stratDaily[a], stratDaily[b], keys)).padStart(5)).join(' ')}`);

  fs.writeFileSync(OUT_PATH, JSON.stringify({ bySym }, null, 2));
}

if (process.env.BV2_W === '1') runWorker();
else runCoord();
