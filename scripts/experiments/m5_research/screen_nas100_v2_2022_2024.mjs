import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { NAS100_V2_IDS, Nas100V2State, evaluateNas100V2 } from './strategies_nas100_v2.js';

const YEARS = [2022, 2023, 2024];
const OUT_PATH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/nas100_v2_screen_2022_2024.json';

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

async function runYearPass(year, pre, exactResting) {
  const state = new Nas100V2State('NAS100', pre.paperSpecs.NAS100.digits, pre.paperSpecs.NAS100.spread);
  const m15 = pre.masterFrames.NAS100.M15;
  const startDate = `${year}-01-10T00:00:00Z`;
  const endDate = new Date((m15[m15.length - 1].t - 60) * 1000).toISOString();
  const enabledModels = Object.fromEntries(NAS100_V2_IDS.map(id => [id, true]));
  const res = await runDigitalTwinReplay({
    symbols: ['NAS100'], startDate, endDate, preloadedData: pre, initialBalance: 250000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: 10,
      exactRestingFills: exactResting, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: true,
      retailTrapMaxTp1RR: 1.50,
      breakevenTriggerR: 1.50,
      intradayCloseMinutesEet: 0,
      enableHalfRiskCushion: false,
      enforceSymbolSessions: false, maxDailyLossPct: 100,
      vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
      enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = [];
        for (const s of activeSymbols) {
          const idx = getCausalIndices(s, cc);
          primeSetups.push(...evaluateNas100V2({
            sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now,
            enabledIds: NAS100_V2_IDS, usePartials: true,
          }));
        }
        return { ok: true, primeSetups, totalScanned: activeSymbols.length, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({
    year, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0),
    closedAt: d.closedAt, filledAt: d.filledAt, evidence: d.levelDetails?.evidence || d.evidence || {},
    exitReason: d.exitReason,
  }));
}

async function runWorker() {
  const year = Number(process.env.NV2_YEAR);
  const t0 = Date.now();
  const pre = preloadSymbolData(['NAS100'], year);
  const exactT = await runYearPass(year, pre, true);
  const exactF = await runYearPass(year, pre, false);
  process.send({ year, exactT, exactF, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const results = {};
  let idx = 0;
  console.log(`=== NAS100 V2 DIGITAL TWIN SCREEN (2022-2024 | exactResting true vs false | -0.04R Comm) ===`);
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= YEARS.length) return resolve();
      const year = YEARS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, NV2_W: '1', NV2_YEAR: String(year) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${year}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${year} exit ${code}`));
        results[year] = msg;
        console.log(`  done ${year} (${msg.sec}s)`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  fs.writeFileSync(OUT_PATH, JSON.stringify({ results }, null, 2));

  for (const mode of ['exactT', 'exactF']) {
    console.log(`\n=== ${mode === 'exactT' ? 'EXACT_RESTING=TRUE' : 'EXACT_RESTING=FALSE (Conservative 1m)'} ===`);
    for (const m of NAS100_V2_IDS) {
      const all = YEARS.flatMap(y => results[y][mode].filter(t => t.modelId === m));
      const s = summarize(all);
      const ys = YEARS.map(y => { const sy = summarize(results[y][mode].filter(t => t.modelId === m)); return `${y}:${sy.netR}R(${sy.wr}%,N=${sy.n})`; }).join(' | ');
      console.log(`  ${m.padEnd(22)}: TOT=${String(s.netR).padStart(6)}R PF=${s.pf} WR=${s.wr}% N=${String(s.n).padStart(3)} DD=${s.maxDdR}R | ${ys}`);
    }
  }
}

if (process.env.NV2_W === '1') runWorker(); else runCoord();
