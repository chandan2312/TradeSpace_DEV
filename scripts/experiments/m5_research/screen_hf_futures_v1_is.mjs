import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { HF_XAU_IDS, HF_BTC_IDS, HF_IX_IDS, HfFuturesState, evaluateHfFutures } from './strategies_hf_futures_v1.js';

const SCRATCH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH = `${SCRATCH}/hf_futures_v1_is.json`;
const IS_CUTOFF_SEC = Math.floor(Date.parse('2025-01-01T00:00:00Z') / 1000);

const JOBS = [
  ...[2018, 2019, 2020, 2021, 2022, 2023, 2024].map(year => ({ sym: 'XAUUSD', year })),
  ...[2018, 2019, 2020, 2021, 2022, 2023, 2024].map(year => ({ sym: 'BTCUSD', year })),
  ...[2018, 2019, 2020, 2021, 2022, 2023, 2024].map(year => ({ sym: 'DJ30', year })),
  ...[2021, 2022, 2023, 2024].map(year => ({ sym: 'NAS100', year })),
  ...[2022, 2023, 2024].map(year => ({ sym: 'SP500', year })),
];

function mapBar(b) {
  const t = Number(b.t ?? b.time);
  return {
    t, time: t,
    open: Number(b.o ?? b.open), high: Number(b.h ?? b.high),
    low: Number(b.l ?? b.low), close: Number(b.c ?? b.close),
    volume: Number(b.v ?? b.volume ?? 1), closed: true, timestampSemantics: 'UTC_INSTANT',
  };
}

function load1mYear(sym, year) {
  if (year >= 2025) throw new Error(`OOS LEAKAGE BLOCKED: ${sym} ${year}`);
  const dir = KNOWN_ASSET_SPECS[sym].dir;
  const tickPath = `R:/TradeSpace/tick-data/${dir}/${dir.toLowerCase()}_1m_${year}.json`;
  const scratchPath = `${SCRATCH}/${dir.toLowerCase()}_1m_${year}.json`;
  const fp = fs.existsSync(tickPath) ? tickPath : scratchPath;
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const bars = raw.map(mapBar).filter(b => b.t < IS_CUTOFF_SEC).sort((a, b) => a.t - b.t);
  return bars;
}

function loadM5TailWindow(csvPath, afterIso, beforeSec) {
  const minT = Math.floor(Date.parse(afterIso) / 1000);
  const txt = fs.readFileSync(csvPath, 'utf8');
  const rows = [];
  for (const line of txt.split(/\r?\n/)) {
    if (!line) continue;
    const p = line.split('\t');
    if (p.length < 5) continue;
    const t = Math.floor(Date.parse(p[0].replace(' ', 'T') + ':00Z') / 1000);
    if (!Number.isFinite(t) || t < minT || t >= beforeSec) continue;
    rows.push({
      t, time: t,
      open: Number(p[1]), high: Number(p[2]), low: Number(p[3]), close: Number(p[4]),
      volume: Number(p[5] || 1), closed: true, timestampSemantics: 'UTC_INSTANT',
    });
  }
  rows.sort((a, b) => a.t - b.t);
  return rows;
}

function loadWarmupTail(sym, year, firstCurrT) {
  const lc = KNOWN_ASSET_SPECS[sym].dir.toLowerCase();
  if ((sym === 'XAUUSD' || sym === 'BTCUSD' || sym === 'DJ30') && year === 2018) {
    return JSON.parse(fs.readFileSync(`${SCRATCH}/${lc}_1m_2017_q4.json`, 'utf8')).map(mapBar).sort((a, b) => a.t - b.t);
  }
  if ((sym === 'XAUUSD' || sym === 'BTCUSD' || sym === 'DJ30' || sym === 'NAS100') && year === 2022) {
    return JSON.parse(fs.readFileSync(`${SCRATCH}/${lc}_1m_2021_q4.json`, 'utf8')).map(mapBar).sort((a, b) => a.t - b.t);
  }
  if (sym === 'NAS100' && year === 2021) {
    return loadM5TailWindow('R:/TradeSpace/tick-data/NAS100/NAS100_5.csv', '2020-08-15T00:00:00Z', firstCurrT);
  }
  if (sym === 'SP500' && year === 2022) {
    return loadM5TailWindow('R:/TradeSpace/tick-data/SPX500/SPX500_5.csv', '2021-08-15T00:00:00Z', firstCurrT);
  }
  return load1mYear(sym, year - 1).slice(-160000);
}

function loadPre(sym, year) {
  const curr = load1mYear(sym, year);
  const firstCurrT = curr[0].t;
  const warm = loadWarmupTail(sym, year, firstCurrT).filter(b => b.t < firstCurrT);
  const all = [...warm, ...curr];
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
    paperSpecs: {
      [sym]: {
        symbol: sym, ...spec,
        volume_min: (sym === 'XAUUSD' || sym === 'BTCUSD') ? 0.01 : 0.1,
        volume_max: 100,
        volume_step: (sym === 'XAUUSD' || sym === 'BTCUSD') ? 0.01 : 0.1,
      },
    },
    startDate: `${year}-01-02T00:00:00Z`,
    endT: Math.min(curr[curr.length - 1].t, IS_CUTOFF_SEC - 60),
  };
}

function enabledForSym(sym) {
  if (sym === 'XAUUSD') return HF_XAU_IDS;
  if (sym === 'BTCUSD') return HF_BTC_IDS;
  return HF_IX_IDS;
}

async function runPass(sym, year, pre, exactResting) {
  const enabledIds = enabledForSym(sym);
  const state = new HfFuturesState(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
  const endDate = new Date((pre.endT - 60) * 1000).toISOString();
  const res = await runDigitalTwinReplay({
    symbols: [sym], startDate: pre.startDate, endDate, preloadedData: pre, initialBalance: 250000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: 12,
      exactRestingFills: exactResting, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: true, retailTrapMaxTp1RR: 1.50, breakevenTriggerR: 1.50,
      intradayCloseMinutesEet: 0, enableHalfRiskCushion: false, enforceSymbolSessions: false,
      maxDailyLossPct: 100, vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
      enabledModels: Object.fromEntries(enabledIds.map(id => [id, true])),
      experimentalScanUniverse: ({ now, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = evaluateHfFutures({
          sym, master: masterFrames[sym], indices: getCausalIndices(sym, cc),
          state, closeCutoff: cc, enabledIds,
        });
        return { ok: true, primeSetups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({
    sym, year, modelId: d.modelId, dir: d.dir,
    realizedR: Number(d.realizedR || 0),
    peakR: Number(d.peakR ?? 0),
    maxDrawdownR: Number(d.maxDrawdownR ?? 0),
    entry: Number(d.levelDetails?.entry ?? d.entryPrice ?? 0),
    sl: Number(d.levelDetails?.sl ?? d.slPrice ?? 0),
    tp: Number(d.levelDetails?.tp ?? d.tpPrice ?? 0),
    filledAt: d.filledAt, closedAt: d.closedAt,
    exitReason: d.closeReason || d.status || '',
  }));
}

async function runWorker() {
  const sym = process.env.HF_SYM, year = Number(process.env.HF_YEAR);
  const t0 = Date.now();
  const pre = loadPre(sym, year);
  const exactT = await runPass(sym, year, pre, true);
  const exactF = await runPass(sym, year, pre, false);
  process.send({ sym, year, exactT, exactF, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

function summarize(tr, comm = 0.04) {
  const s = [...tr].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0;
  const rs = [];
  for (const t of s) {
    const r = t.realizedR - comm;
    rs.push(r);
    cum += r; if (cum > pk) pk = cum; if (pk - cum > dd) dd = pk - cum;
    if (r > 0.05) { w++; gw += r; } else if (r < -0.05) { l++; gl += -r; } else { if (r >= 0) gw += r; else gl += -r; }
  }
  const n = rs.length;
  const mean = n ? cum / n : 0;
  const sd = n > 1 ? Math.sqrt(rs.reduce((acc, x) => acc + (x - mean) ** 2, 0) / (n - 1)) : 1;
  const tstat = n > 1 && sd > 0 ? (mean / sd) * Math.sqrt(n) : 0;
  return { n, wr: w + l ? +(w * 100 / (w + l)).toFixed(1) : 0, netR: +cum.toFixed(1), pf: gl ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0), dd: +dd.toFixed(1), t: +tstat.toFixed(2) };
}

async function runCoord() {
  const smokeOnly = process.argv.includes('--smoke');
  const jobs = smokeOnly ? [{ sym: 'XAUUSD', year: 2024 }] : JOBS;
  const scriptPath = fileURLToPath(import.meta.url);
  const rows = [];
  let idx = 0;
  console.log(`=== HF FUTURES V1 IN-SAMPLE DIGITAL TWIN (<2025 | jobs=${jobs.length} | exactT & exactF | -0.04R & -0.08R) ===`);
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= jobs.length) return resolve();
      const job = jobs[idx++];
      let msg = null;
      const c = fork(scriptPath, [], {
        env: { ...process.env, HF_W: '1', HF_SYM: job.sym, HF_YEAR: String(job.year) },
        execArgv: ['--max-old-space-size=650'],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${job.sym} ${job.year}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${job.sym} ${job.year} exit ${code}`));
        rows.push(msg);
        console.log(`  done ${job.sym.padEnd(6)} ${job.year} (${String(msg.sec).padStart(4)}s) | exactT=${String(msg.exactT.length).padStart(3)}t exactF=${String(msg.exactF.length).padStart(3)}t`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  if (!smokeOnly) fs.writeFileSync(OUT_PATH, JSON.stringify({ rows }, null, 2));

  for (const sym of (smokeOnly ? ['XAUUSD'] : ['XAUUSD', 'BTCUSD', 'DJ30', 'NAS100', 'SP500'])) {
    const symRows = rows.filter(r => r.sym === sym).sort((a, b) => a.year - b.year);
    console.log(`\n=== ${sym} DIGITAL TWIN IS (${symRows[0].year}-${symRows.at(-1).year}) ===`);
    for (const id of enabledForSym(sym)) {
      const tT = symRows.flatMap(r => r.exactT.filter(t => t.modelId === id));
      const tF = symRows.flatMap(r => r.exactF.filter(t => t.modelId === id));
      const sT = summarize(tT, 0.04), sT8 = summarize(tT, 0.08), sF = summarize(tF, 0.04);
      const yT = symRows.map(r => `${String(r.year).slice(2)}:${summarize(r.exactT.filter(t => t.modelId === id), 0.04).netR}`).join(' ');
      console.log(`  ${id.padEnd(25)} | T04:N=${String(sT.n).padStart(4)} ${String(sT.netR).padStart(6)}R(PF${sT.pf},t${sT.t},DD${sT.dd}) | T08:${String(sT8.netR).padStart(6)}R | F04:${String(sF.netR).padStart(6)}R(PF${sF.pf}) | ${yT}`);
    }
  }
}

if (process.env.HF_W === '1') runWorker().catch(e => { console.error(e); process.exit(1); });
else runCoord().catch(e => { console.error(e); process.exit(1); });
