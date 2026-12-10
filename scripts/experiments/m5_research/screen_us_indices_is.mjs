import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { US_INDEX_V1_IDS, UsIndexV1State, evaluateUsIndexV1 } from './strategies_us_indices_v1.js';

const JOBS = [
  { sym: 'DJ30', year: 2018 }, { sym: 'DJ30', year: 2019 }, { sym: 'DJ30', year: 2020 },
  { sym: 'DJ30', year: 2021 }, { sym: 'DJ30', year: 2022 }, { sym: 'DJ30', year: 2023 }, { sym: 'DJ30', year: 2024 },
  { sym: 'NAS100', year: 2021 }, { sym: 'NAS100', year: 2022 }, { sym: 'NAS100', year: 2023 }, { sym: 'NAS100', year: 2024 },
  { sym: 'SP500', year: 2022 }, { sym: 'SP500', year: 2023 }, { sym: 'SP500', year: 2024 },
];
const SCRATCH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH = `${SCRATCH}/us_indices_v1_screen_is.json`;

function load1mYear(sym, year) {
  const dir = KNOWN_ASSET_SPECS[sym].dir;
  const tickPath = `R:/TradeSpace/tick-data/${dir}/${dir.toLowerCase()}_1m_${year}.json`;
  const scratchPath = `${SCRATCH}/${dir.toLowerCase()}_1m_${year}.json`;
  const fp = fs.existsSync(tickPath) ? tickPath : scratchPath;
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  return raw.map(b => ({
    t: b.t ?? b.time, time: b.t ?? b.time,
    open: b.o ?? b.open, high: b.h ?? b.high, low: b.l ?? b.low, close: b.c ?? b.close,
    volume: b.v ?? b.volume ?? 1, closed: true, timestampSemantics: 'UTC_INSTANT',
  })).sort((a, b) => a.t - b.t);
}

function loadWarmupTail(sym, year) {
  const dir = sym.toLowerCase();
  if (sym === 'DJ30' && year === 2018) return JSON.parse(fs.readFileSync(`${SCRATCH}/dj30_1m_2017_q4.json`, 'utf8')).map(b => ({ t: b.t, time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: 1, closed: true, timestampSemantics: 'UTC_INSTANT' })).sort((a, b) => a.t - b.t);
  if (sym === 'DJ30' && year === 2022) return JSON.parse(fs.readFileSync(`${SCRATCH}/dj30_1m_2021_q4.json`, 'utf8')).map(b => ({ t: b.t, time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: 1, closed: true, timestampSemantics: 'UTC_INSTANT' })).sort((a, b) => a.t - b.t);
  if (sym === 'NAS100' && year === 2022) return JSON.parse(fs.readFileSync(`${SCRATCH}/nas100_1m_2021_q4.json`, 'utf8')).map(b => ({ t: b.t, time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: 1, closed: true, timestampSemantics: 'UTC_INSTANT' })).sort((a, b) => a.t - b.t);
  if ((sym === 'NAS100' && year === 2021) || (sym === 'SP500' && year === 2022)) return [];
  return load1mYear(sym, year - 1).slice(-110000);
}

function loadPre(sym, year) {
  const warm = loadWarmupTail(sym, year);
  const curr = load1mYear(sym, year);
  const firstCurrT = curr[0].t;
  const all = [...warm.filter(b => b.t < firstCurrT), ...curr];
  const spec = KNOWN_ASSET_SPECS[sym];
  return {
    activeSymbols: [sym],
    masterFrames: {
      [sym]: {
        M5: resampleBars(all, 300),
        M15: resampleBars(all, 900),
        M30: resampleBars(all, 1800),
        H1: resampleBars(all, 3600),
        H4: resampleBars(all, 14400),
        D1: resampleBars(all, 86400),
      },
    },
    barMaps: { [sym]: new Map(curr.map(b => [b.t, b])) },
    paperSpecs: { [sym]: { symbol: sym, ...spec, volume_min: 0.1, volume_max: 100, volume_step: 0.1 } },
    startDate: warm.length ? `${year}-01-02T00:00:00Z` : `${year}-03-20T00:00:00Z`,
    endT: curr[curr.length - 1].t,
  };
}

function summarize(trades, comm = 0.04) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, peak = 0, dd = 0;
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - comm;
    cum += r; if (cum > peak) peak = cum; if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; }
    else if (r < -0.15) { l++; gl += Math.abs(r); }
    else { if (r >= 0) gw += r; else gl += Math.abs(r); }
  }
  const n = sorted.length, netR = +(gw - gl).toFixed(2), pf = gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0);
  const wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, wr, netR, pf, maxDdR: +dd.toFixed(2) };
}

async function runPass(sym, year, pre, exactResting) {
  const state = new UsIndexV1State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
  const endDate = new Date((pre.endT - 60) * 1000).toISOString();
  const enabledModels = Object.fromEntries(US_INDEX_V1_IDS.map(id => [id, true]));
  const res = await runDigitalTwinReplay({
    symbols: [sym], startDate: pre.startDate, endDate, preloadedData: pre, initialBalance: 250000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: 10,
      exactRestingFills: exactResting, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: true, retailTrapMaxTp1RR: 1.50, breakevenTriggerR: 1.50,
      intradayCloseMinutesEet: 0, enableHalfRiskCushion: false, enforceSymbolSessions: false,
      maxDailyLossPct: 100, vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
      enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = [];
        for (const s of activeSymbols) {
          primeSetups.push(...evaluateUsIndexV1({
            sym: s, master: masterFrames[s], indices: getCausalIndices(s, cc), state, closeCutoff: cc, now,
            enabledIds: US_INDEX_V1_IDS, usePartials: true,
          }));
        }
        return { ok: true, primeSetups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({
    sym, year, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0),
    closedAt: d.closedAt, filledAt: d.filledAt,
  }));
}

async function runWorker() {
  const sym = process.env.IX_SYM;
  const year = Number(process.env.IX_YEAR);
  const t0 = Date.now();
  const pre = loadPre(sym, year);
  const exactT = await runPass(sym, year, pre, true);
  const exactF = await runPass(sym, year, pre, false);
  process.send({ sym, year, exactT, exactF, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const rows = [];
  let idx = 0;
  console.log(`=== US EQUITY INDICES V1 DIGITAL TWIN SCREEN (NAS100/SP500/DJ30 <2025 | exactT & exactF | -0.04R Comm) ===`);
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= JOBS.length) return resolve();
      const job = JOBS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, IX_W: '1', IX_SYM: job.sym, IX_YEAR: String(job.year) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${job.sym} ${job.year}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${job.sym} ${job.year} exit ${code}`));
        rows.push(msg);
        console.log(`  done ${job.sym} ${job.year} (${msg.sec}s)`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  fs.writeFileSync(OUT_PATH, JSON.stringify({ rows }, null, 2));

  for (const mode of ['exactT', 'exactF']) {
    console.log(`\n==================== MODE: ${mode} ====================`);
    for (const sym of ['DJ30', 'NAS100', 'SP500']) {
      const symRows = rows.filter(r => r.sym === sym).sort((a, b) => a.year - b.year);
      const all = symRows.flatMap(r => r[mode]);
      const yrs = symRows.map(r => r.year);
      console.log(`--- ${sym} (${yrs[0]}-${yrs[yrs.length - 1]}) ---`);
      for (const id of US_INDEX_V1_IDS) {
        const sub = all.filter(t => t.modelId === id);
        const s = summarize(sub);
        const ys = yrs.map(y => `${y % 100}:${summarize(sub.filter(t => t.year === y)).netR >= 0 ? '+' : ''}${summarize(sub.filter(t => t.year === y)).netR}`).join(' ');
        console.log(`  ${id.padEnd(22)} | N=${String(s.n).padStart(4)} WR=${String(s.wr).padStart(4)}% Net=${(s.netR >= 0 ? '+' : '') + s.netR.toFixed(1).padStart(6)}R PF=${s.pf.toFixed(2)} DD=${s.maxDdR.toFixed(1)}R | ${ys}`);
      }
    }
  }
}

if (process.env.IX_W === '1') runWorker().catch(e => { console.error(e); process.exit(1); });
else runCoord().catch(e => { console.error(e); process.exit(1); });
