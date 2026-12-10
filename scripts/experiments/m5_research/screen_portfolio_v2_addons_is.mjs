import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { ADDON_XAU_IDS, ADDON_BTC_IDS, ADDON_IX_IDS, AddonPortfolioState, evaluatePortfolioV2Addons } from './strategies_portfolio_v2_addons.js';

const SCRATCH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH = `${SCRATCH}/portfolio_v2_addons_is.json`;

const JOBS = [
  ...[2018, 2019, 2020, 2021, 2022, 2023, 2024].map(year => ({ sym: 'XAUUSD', year })),
  ...[2018, 2019, 2020, 2021, 2022, 2023, 2024].map(year => ({ sym: 'BTCUSD', year })),
  ...[2018, 2019, 2020, 2021, 2022, 2023, 2024].map(year => ({ sym: 'DJ30', year })),
  ...[2021, 2022, 2023, 2024].map(year => ({ sym: 'NAS100', year })),
  ...[2022, 2023, 2024].map(year => ({ sym: 'SP500', year })),
];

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
  const d = sym.toLowerCase();
  if ((sym === 'XAUUSD' || sym === 'BTCUSD' || sym === 'DJ30') && year === 2018) {
    return JSON.parse(fs.readFileSync(`${SCRATCH}/${d}_1m_2017_q4.json`, 'utf8')).map(b => ({ t: b.t, time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: 1, closed: true, timestampSemantics: 'UTC_INSTANT' })).sort((a, b) => a.t - b.t);
  }
  if ((sym === 'XAUUSD' || sym === 'BTCUSD' || sym === 'DJ30' || sym === 'NAS100') && year === 2022) {
    return JSON.parse(fs.readFileSync(`${SCRATCH}/${d}_1m_2021_q4.json`, 'utf8')).map(b => ({ t: b.t, time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: 1, closed: true, timestampSemantics: 'UTC_INSTANT' })).sort((a, b) => a.t - b.t);
  }
  if ((sym === 'NAS100' && year === 2021) || (sym === 'SP500' && year === 2022)) return [];
  return load1mYear(sym, year - 1).slice(-120000);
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
    paperSpecs: {
      [sym]: {
        symbol: sym, ...spec,
        volume_min: (sym === 'XAUUSD' || sym === 'BTCUSD') ? 0.01 : 0.1,
        volume_max: 100,
        volume_step: (sym === 'XAUUSD' || sym === 'BTCUSD') ? 0.01 : 0.1,
      },
    },
    startDate: warm.length ? `${year}-01-02T00:00:00Z` : `${year}-03-20T00:00:00Z`,
    endT: curr[curr.length - 1].t,
  };
}

function enabledForSym(sym) {
  if (sym === 'XAUUSD') return ADDON_XAU_IDS;
  if (sym === 'BTCUSD') return ADDON_BTC_IDS;
  return ADDON_IX_IDS;
}

async function runPass(sym, year, pre, exactResting) {
  const enabledIds = enabledForSym(sym);
  const state = new AddonPortfolioState(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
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
        const primeSetups = evaluatePortfolioV2Addons({ sym, master: masterFrames[sym], indices: getCausalIndices(sym, cc), state, closeCutoff: cc, enabledIds });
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
  const sym = process.env.ADD_SYM, year = Number(process.env.ADD_YEAR);
  const t0 = Date.now();
  const pre = loadPre(sym, year);
  const exactT = await runPass(sym, year, pre, true);
  const exactF = await runPass(sym, year, pre, false);
  process.send({ sym, year, exactT, exactF, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

function summarize(tr, comm = 0.04) {
  const s = [...tr].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0;
  for (const t of s) {
    const r = t.realizedR - comm;
    cum += r; if (cum > pk) pk = cum; if (pk - cum > dd) dd = pk - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += -r; } else { if (r >= 0) gw += r; else gl += -r; }
  }
  return { n: s.length, wr: w + l ? +(w * 100 / (w + l)).toFixed(1) : 0, netR: +(gw - gl).toFixed(2), pf: gl ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0), dd: +dd.toFixed(2) };
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const rows = [];
  let idx = 0;
  console.log('=== PORTFOLIO V2 ADDONS 7-YR IN-SAMPLE DIGITAL TWIN (<2025 | exactT & exactF | -0.04R Comm) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= JOBS.length) return resolve();
      const job = JOBS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, ADD_W: '1', ADD_SYM: job.sym, ADD_YEAR: String(job.year) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${job.sym} ${job.year}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${job.sym} ${job.year} exit ${code}`));
        rows.push(msg);
        console.log(`  done ${job.sym} ${job.year} (${msg.sec}s) | exactT=${msg.exactT.length}t exactF=${msg.exactF.length}t`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  fs.writeFileSync(OUT_PATH, JSON.stringify({ rows }, null, 2));

  for (const sym of ['XAUUSD', 'BTCUSD', 'DJ30', 'NAS100', 'SP500']) {
    const symRows = rows.filter(r => r.sym === sym).sort((a, b) => a.year - b.year);
    console.log(`\n=== ${sym} DIGITAL TWIN IS (${symRows[0].year}-${symRows.at(-1).year}) ===`);
    for (const id of enabledForSym(sym)) {
      const tT = symRows.flatMap(r => r.exactT.filter(t => t.modelId === id));
      const tF = symRows.flatMap(r => r.exactF.filter(t => t.modelId === id));
      const sT = summarize(tT), sF = summarize(tF);
      const yF = symRows.map(r => `${String(r.year).slice(2)}:${summarize(r.exactF.filter(t => t.modelId === id)).netR}`).join(' ');
      console.log(`  ${id.padEnd(26)} | T:${String(sT.netR).padStart(6)}R(PF${sT.pf},DD${sT.dd},N=${sT.n}) | F:${String(sF.netR).padStart(6)}R(PF${sF.pf},DD${sF.dd}) | ${yF}`);
    }
  }
}

if (process.env.ADD_W === '1') runWorker().catch(e => { console.error(e); process.exit(1); });
else runCoord().catch(e => { console.error(e); process.exit(1); });
