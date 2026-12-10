import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { STRUCTURAL_DETECTOR_IDS, StructuralDetectorState, evaluateStructuralDetectors } from './audit_structural_detectors.js';
import { getTradingDateString } from '../../../lib/time.js';

const SYMBOLS = process.env.SD_DRY === '1'
  ? ['SP500']
  : ['NAS100', 'SP500', 'DJ30', 'GER40', 'BTCUSD', 'XAUUSD', 'EURUSD', 'USDJPY'];
const YEARS = process.env.SD_DRY === '1' ? [2024] : [2022, 2023, 2024];
const OUT_PATH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/structural_audit_2022_2024.json';

function summarize(trades, comm = 0.04) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, be = 0, cum = 0, peak = 0, dd = 0;
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - comm;
    cum += r; if (cum > peak) peak = cum; if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; }
    else if (r < -0.15) { l++; gl += Math.abs(r); }
    else { be++; if (r >= 0) gw += r; else gl += Math.abs(r); }
  }
  const n = sorted.length, netR = +(gw - gl).toFixed(2), pf = gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0);
  const wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, w, l, be, wr, netR, pf, maxDdR: +dd.toFixed(2) };
}

async function runAllDetectorsPass(sym, year, pre, usePartials) {
  const state = new StructuralDetectorState(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
  const m15 = pre.masterFrames[sym].M15;
  const startDate = `${year}-01-15T00:00:00Z`;
  const endDate   = new Date((m15[m15.length - 1].t - 60) * 1000).toISOString();
  const enabledModels = Object.fromEntries(STRUCTURAL_DETECTOR_IDS.map(id => [id, true]));
  const res = await runDigitalTwinReplay({
    symbols: [sym], startDate, endDate, preloadedData: pre, initialBalance: 250000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 900,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: 10,
      exactRestingFills: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: usePartials,
      retailTrapMaxTp1RR: usePartials ? 1.50 : 999,
      breakevenTriggerR: usePartials ? 1.50 : 999,
      enableHalfRiskCushion: false,
      enforceSymbolSessions: false, maxDailyLossPct: 100,
      vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
      enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 900) * 900;
        const primeSetups = [];
        for (const s of activeSymbols) {
          const idx = getCausalIndices(s, cc);
          primeSetups.push(...evaluateStructuralDetectors({
            sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now,
            enabledIds: STRUCTURAL_DETECTOR_IDS, targetRR: 2.0, usePartials,
          }));
        }
        return { ok: true, primeSetups, totalScanned: activeSymbols.length, rankedPairs: [] };
      },
    },
  });
  const byId = Object.fromEntries(STRUCTURAL_DETECTOR_IDS.map(id => [id, []]));
  for (const d of (res.rawDocs || [])) {
    if (d.realizedR != null && byId[d.modelId]) {
      byId[d.modelId].push({
        year, symbol: d.symbol, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0),
        closedAt: d.closedAt, filledAt: d.filledAt, eventsCount: d.events?.length || 0,
      });
    }
  }
  return byId;
}

async function runWorker() {
  const sym = process.env.SD_SYM, year = Number(process.env.SD_YEAR);
  const t0 = Date.now();
  const pre = preloadSymbolData([sym], year);
  const solo2R = await runAllDetectorsPass(sym, year, pre, false);
  const soloPartials = await runAllDetectorsPass(sym, year, pre, true);
  process.send({ sym, year, solo2R, soloPartials, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const jobs = [];
  for (const year of YEARS) for (const sym of SYMBOLS) jobs.push({ year, sym });
  const results = {};
  let idx = 0;
  console.log(`=== MULTI-REGIME STRUCTURAL DETECTOR AUDIT (${YEARS.join(',')} | ${SYMBOLS.length} ASSETS | ExactResting=true | -0.04R Comm) ===`);
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= jobs.length) return resolve();
      const { year, sym } = jobs[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, SD_W: '1', SD_SYM: sym, SD_YEAR: String(year) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${year} ${sym}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${year} ${sym} ${code}`));
        (results[year] ||= {})[sym] = msg;
        const p2 = summarize(STRUCTURAL_DETECTOR_IDS.flatMap(id => msg.solo2R[id]));
        const pp = summarize(STRUCTURAL_DETECTOR_IDS.flatMap(id => msg.soloPartials[id]));
        console.log(`[${year} ${sym.padEnd(6)}] (${msg.sec}s) | 2R: N=${p2.n} ${p2.wr}% ${p2.netR>=0?'+':''}${p2.netR}R pf${p2.pf} | Partials(40/30/30): N=${pp.n} ${pp.wr}% ${pp.netR>=0?'+':''}${pp.netR}R pf${pp.pf}`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);

  for (const [archLbl, key] of [['ARCHITECTURE X: PURE 2.0R STRUCTURAL SL', 'solo2R'], ['ARCHITECTURE Y: 40/30/30 R-PARTIALS (1.5R BE / 2.5R / 4.0R)', 'soloPartials']]) {
    console.log(`\n==================== ${archLbl} ====================`);
    for (const id of STRUCTURAL_DETECTOR_IDS) {
      const all = YEARS.flatMap(y => SYMBOLS.flatMap(s => results[y][s][key][id]));
      const st = summarize(all);
      const yStr = YEARS.map(y => {
        const sy = summarize(SYMBOLS.flatMap(s => results[y][s][key][id]));
        return `${y}:${sy.netR>=0?'+':''}${sy.netR}R(pf${sy.pf})`;
      }).join(' | ');
      const ind4 = summarize(YEARS.flatMap(y => ['NAS100','SP500','DJ30','GER40'].filter(s=>SYMBOLS.includes(s)).flatMap(s => results[y][s][key][id])));
      console.log(`${id.padEnd(21)} | ALL: N=${String(st.n).padStart(4)} WR=${st.wr}% BE=${st.be} NET=${st.netR>=0?'+':''}${st.netR}R PF=${st.pf} DD=${st.maxDdR}R | IND4: ${ind4.netR>=0?'+':''}${ind4.netR}R(pf${ind4.pf}) | ${yStr}`);
    }
  }
  if (process.env.SD_DRY !== '1') fs.writeFileSync(OUT_PATH, JSON.stringify({ results }, null, 2));
}
if (process.env.SD_W === '1') runWorker();
else runCoord();
