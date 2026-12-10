import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { NAS100_V1_IDS, Nas100V1State, evaluateNas100V1 } from './strategies_nas100_v1.js';

const YEARS = process.env.NV1_DRY === '1' ? [2024] : [2022, 2023, 2024];
const OUT_PATH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/nas100_v1_screen_2022_2024.json';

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

async function runYearPass(year, pre, usePartials) {
  const state = new Nas100V1State('NAS100', pre.paperSpecs.NAS100.digits, pre.paperSpecs.NAS100.spread);
  const m15 = pre.masterFrames.NAS100.M15;
  const startDate = `${year}-01-10T00:00:00Z`;
  const endDate = new Date((m15[m15.length - 1].t - 60) * 1000).toISOString();
  const enabledModels = Object.fromEntries(NAS100_V1_IDS.map(id => [id, true]));
  const res = await runDigitalTwinReplay({
    symbols: ['NAS100'], startDate, endDate, preloadedData: pre, initialBalance: 250000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: 10,
      exactRestingFills: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: usePartials,
      retailTrapMaxTp1RR: usePartials ? 1.50 : 999,
      breakevenTriggerR: usePartials ? 1.50 : 999,
      intradayCloseMinutesEet: 0, // Each model specifies its own closeAtEetMinutes (1365 for intraday, 0 for overnight test)
      enableHalfRiskCushion: false,
      enforceSymbolSessions: false, maxDailyLossPct: 100,
      vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
      enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = [];
        for (const s of activeSymbols) {
          const idx = getCausalIndices(s, cc);
          primeSetups.push(...evaluateNas100V1({
            sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now,
            enabledIds: NAS100_V1_IDS, usePartials,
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
  const year = Number(process.env.NV1_YEAR);
  const t0 = Date.now();
  const pre = preloadSymbolData(['NAS100'], year);
  const partials = await runYearPass(year, pre, true);
  const brk2R = await runYearPass(year, pre, false);
  process.send({ year, partials, brk2R, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const results = {};
  let idx = 0;
  console.log(`=== NAS100 V1 DIGITAL TWIN SCREEN (${YEARS.join(',')} | scan=5m | ExactResting=true | -0.04R Comm) ===`);
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= YEARS.length) return resolve();
      const year = YEARS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, NV1_W: '1', NV1_YEAR: String(year) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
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

  for (const mode of ['partials', 'brk2R']) {
    console.log(`\n=== ${mode.toUpperCase()} BY MODEL (NAS100 2022-2024) ===`);
    for (const m of NAS100_V1_IDS) {
      const all = YEARS.flatMap(y => results[y][mode].filter(t => t.modelId === m));
      const s = summarize(all);
      const ys = YEARS.map(y => { const sy = summarize(results[y][mode].filter(t => t.modelId === m)); return `${y}:${sy.netR}R(${sy.wr}%,N=${sy.n})`; }).join(' | ');
      console.log(`  ${m.padEnd(20)}: TOT=${String(s.netR).padStart(6)}R PF=${s.pf} WR=${s.wr}% N=${String(s.n).padStart(3)} DD=${s.maxDdR}R | ${ys}`);
    }
    // Portfolio excluding nas_pwr_hour_ov (pure Prop-Intraday)
    const intra = YEARS.flatMap(y => results[y][mode].filter(t => t.modelId !== 'nas_pwr_hour_ov'));
    const si = summarize(intra);
    const ysi = YEARS.map(y => { const sy = summarize(results[y][mode].filter(t => t.modelId !== 'nas_pwr_hour_ov')); return `${y}:${sy.netR}R(${sy.wr}%,N=${sy.n})`; }).join(' | ');
    console.log(`  INTRADAY_PORT_ALL   : TOT=${String(si.netR).padStart(6)}R PF=${si.pf} WR=${si.wr}% N=${String(si.n).padStart(3)} DD=${si.maxDdR}R | ${ysi}`);
  }
}

if (process.env.NV1_W === '1') runWorker(); else runCoord();
