import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { BTCUSD_V1_IDS, BtcusdV1State, evaluateBtcusdV1 } from './strategies_btcusd_v1.js';

const YEARS = [2018, 2019, 2020, 2021, 2022, 2023, 2024];
const SCRATCH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH = `${SCRATCH}/btcusd_v1_screen_7yr_is.json`;

function load1mYear(year) {
  const tickPath = `R:/TradeSpace/tick-data/BTCUSD/btcusd_1m_${year}.json`;
  const scratchPath = `${SCRATCH}/btcusd_1m_${year}.json`;
  const fp = fs.existsSync(tickPath) ? tickPath : scratchPath;
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  return raw.map(b => ({
    t: b.t ?? b.time, time: b.t ?? b.time,
    open: b.o ?? b.open, high: b.h ?? b.high, low: b.l ?? b.low, close: b.c ?? b.close,
    volume: b.v ?? b.volume ?? 1, closed: true, timestampSemantics: 'UTC_INSTANT',
  })).sort((a, b) => a.t - b.t);
}

function loadWarmupTail(year) {
  if (year === 2018) return JSON.parse(fs.readFileSync(`${SCRATCH}/btcusd_1m_2017_q4.json`, 'utf8')).map(b => ({
    t: b.t, time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: 1, closed: true, timestampSemantics: 'UTC_INSTANT',
  })).sort((a, b) => a.t - b.t);
  if (year === 2022) return JSON.parse(fs.readFileSync(`${SCRATCH}/btcusd_1m_2021_q4.json`, 'utf8')).map(b => ({
    t: b.t, time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: 1, closed: true, timestampSemantics: 'UTC_INSTANT',
  })).sort((a, b) => a.t - b.t);
  return load1mYear(year - 1).slice(-130000);
}

function loadPreWithWarmup(year) {
  const warm = loadWarmupTail(year);
  const curr = load1mYear(year);
  const firstCurrT = curr[0].t;
  const all = [...warm.filter(b => b.t < firstCurrT), ...curr];
  const spec = KNOWN_ASSET_SPECS.BTCUSD;
  return {
    activeSymbols: ['BTCUSD'],
    masterFrames: {
      BTCUSD: {
        M5: resampleBars(all, 300),
        M15: resampleBars(all, 900),
        M30: resampleBars(all, 1800),
        H1: resampleBars(all, 3600),
        H4: resampleBars(all, 14400),
        D1: resampleBars(all, 86400),
      },
    },
    barMaps: { BTCUSD: new Map(curr.map(b => [b.t, b])) },
    paperSpecs: { BTCUSD: { symbol: 'BTCUSD', ...spec, volume_min: 0.01, volume_max: 100, volume_step: 0.01 } },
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

async function runYearPass(year, pre, exactResting) {
  const state = new BtcusdV1State('BTCUSD', pre.paperSpecs.BTCUSD.digits, pre.paperSpecs.BTCUSD.spread);
  const startDate = `${year}-01-02T00:00:00Z`;
  const endDate = new Date((pre.endT - 60) * 1000).toISOString();
  const enabledModels = Object.fromEntries(BTCUSD_V1_IDS.map(id => [id, true]));
  const res = await runDigitalTwinReplay({
    symbols: ['BTCUSD'], startDate, endDate, preloadedData: pre, initialBalance: 250000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: 12,
      exactRestingFills: exactResting, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: true, retailTrapMaxTp1RR: 1.50, breakevenTriggerR: 1.50,
      intradayCloseMinutesEet: 0, enableHalfRiskCushion: false, enforceSymbolSessions: false,
      maxDailyLossPct: 100, vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
      enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = [];
        for (const s of activeSymbols) {
          primeSetups.push(...evaluateBtcusdV1({
            sym: s, master: masterFrames[s], indices: getCausalIndices(s, cc), state, closeCutoff: cc, now,
            enabledIds: BTCUSD_V1_IDS, usePartials: true,
          }));
        }
        return { ok: true, primeSetups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({
    year, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0),
    closedAt: d.closedAt, filledAt: d.filledAt,
  }));
}

async function runWorker() {
  const year = Number(process.env.BV1_YEAR);
  const t0 = Date.now();
  const pre = loadPreWithWarmup(year);
  const exactT = await runYearPass(year, pre, true);
  const exactF = await runYearPass(year, pre, false);
  process.send({ year, exactT, exactF, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const results = {};
  let idx = 0;
  console.log(`=== BTCUSD V1 DIGITAL TWIN SCREEN (2018-2024 WARMED UP | exactT & exactF | -0.04R Comm) ===`);
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= YEARS.length) return resolve();
      const year = YEARS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, BV1_W: '1', BV1_YEAR: String(year) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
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
    console.log(`\n--- MODE: ${mode} (ALL 7 IS YEARS 2018-2024 | -0.04R comm) ---`);
    const all = YEARS.flatMap(y => results[y][mode]);
    for (const id of BTCUSD_V1_IDS) {
      const sub = all.filter(t => t.modelId === id);
      const s = summarize(sub);
      const yrs = YEARS.map(y => `${y % 100}:${summarize(sub.filter(t => t.year === y)).netR >= 0 ? '+' : ''}${summarize(sub.filter(t => t.year === y)).netR}`).join(' ');
      const b = summarize(sub.filter(t => t.dir === 1));
      const sr = summarize(sub.filter(t => t.dir === -1));
      console.log(`  ${id.padEnd(23)} | N=${String(s.n).padStart(4)} WR=${String(s.wr).padStart(4)}% Net=${(s.netR >= 0 ? '+' : '') + s.netR.toFixed(1).padStart(6)}R PF=${s.pf.toFixed(2)} DD=${s.maxDdR.toFixed(1)}R | B:${b.netR >= 0 ? '+' : ''}${b.netR.toFixed(1)} S:${sr.netR >= 0 ? '+' : ''}${sr.netR.toFixed(1)} | ${yrs}`);
    }
    const combos = {
      EMPIRICAL_4MOD: new Set(['btc_pdh_pdl_sweep_wkdy', 'btc_d1_nr4_bo_wkdy', 'btc_h1_sqz_bo_d1', 'btc_1700_ny_cont_d1']),
      STRUCT_4MOD: new Set(['btc_struct_qml', 'btc_struct_playbook_a', 'btc_struct_playbook_b', 'btc_struct_grind_disp']),
      UNIFIED_ALL_HYBRID: new Set(['btc_pdh_pdl_sweep_wkdy', 'btc_d1_nr4_bo_wkdy', 'btc_h1_sqz_bo_d1', 'btc_struct_qml', 'btc_struct_playbook_a', 'btc_struct_grind_disp']),
    };
    console.log('  --- CANDIDATE BTC PORTFOLIOS ---');
    for (const [k, set] of Object.entries(combos)) {
      const sub = all.filter(t => set.has(t.modelId));
      const s = summarize(sub);
      const yrs = YEARS.map(y => `${y % 100}:${summarize(sub.filter(t => t.year === y)).netR >= 0 ? '+' : ''}${summarize(sub.filter(t => t.year === y)).netR}`).join(' ');
      console.log(`  ${k.padEnd(23)} | N=${String(s.n).padStart(4)} WR=${String(s.wr).padStart(4)}% Net=${(s.netR >= 0 ? '+' : '') + s.netR.toFixed(1).padStart(6)}R PF=${s.pf.toFixed(2)} DD=${s.maxDdR.toFixed(1)}R | ${yrs}`);
    }
  }
}

if (process.env.BV1_W === '1') runWorker().catch(e => { console.error(e); process.exit(1); });
else runCoord().catch(e => { console.error(e); process.exit(1); });
