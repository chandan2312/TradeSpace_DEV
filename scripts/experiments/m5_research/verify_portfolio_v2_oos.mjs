import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { XAUUSD_LOCKED_IDS, XauusdV2State, evaluateXauusdV2 } from './strategies_xauusd_v2.js';
import { BTCUSD_LOCKED_IDS, BtcusdV1State, evaluateBtcusdV1 } from './strategies_btcusd_v1.js';
import { UsIndexV1State, evaluateUsIndexV1 } from './strategies_us_indices_v1.js';
import {
  LOCKED_ADDON_XAU_IDS,
  LOCKED_ADDON_BTC_IDS,
  LOCKED_ADDON_NAS_IDS,
  AddonPortfolioState,
  evaluatePortfolioV2Addons,
} from './strategies_portfolio_v2_addons.js';

const SCRATCH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH = `${SCRATCH}/portfolio_v2_blind_oos_2025_2026.json`;
const BASE_NAS_BIDIR = ['ix_1800_3bar_pb_mtf', 'ix_1700_struct_rev'];

const JOBS = [
  { sym: 'XAUUSD', year: 2025 }, { sym: 'XAUUSD', year: 2026 },
  { sym: 'BTCUSD', year: 2025 }, { sym: 'BTCUSD', year: 2026 },
  { sym: 'NAS100', year: 2025 }, { sym: 'NAS100', year: 2026 },
];

function load1mYear(sym, year) {
  const dir = KNOWN_ASSET_SPECS[sym].dir;
  const fp = `R:/TradeSpace/tick-data/${dir}/${dir.toLowerCase()}_1m_${year}.json`;
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  return raw.map(b => ({
    t: b.t ?? b.time, time: b.t ?? b.time,
    open: b.o ?? b.open, high: b.h ?? b.high, low: b.l ?? b.low, close: b.c ?? b.close,
    volume: b.v ?? b.volume ?? 1, closed: true, timestampSemantics: 'UTC_INSTANT',
  })).sort((a, b) => a.t - b.t);
}

function loadPreCausalOos(sym, year) {
  const prevTail = load1mYear(sym, year - 1).slice(-120000);
  const curr = load1mYear(sym, year);
  const firstCurrT = curr[0].t;
  const all = [...prevTail.filter(b => b.t < firstCurrT), ...curr];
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
    endT: curr[curr.length - 1].t,
  };
}

async function runUnifiedPass(sym, year, pre, exactResting) {
  const spec = pre.paperSpecs[sym];
  const addonState = new AddonPortfolioState(sym, spec.digits, spec.spread);
  let baseState, enabledIds, evalFn;

  if (sym === 'XAUUSD') {
    baseState = new XauusdV2State(sym, spec.digits, spec.spread);
    enabledIds = [...XAUUSD_LOCKED_IDS, ...LOCKED_ADDON_XAU_IDS];
    evalFn = ({ master, indices, closeCutoff, now }) => [
      ...evaluateXauusdV2({ sym, master, indices, state: baseState, closeCutoff, now, enabledIds: XAUUSD_LOCKED_IDS, usePartials: true }),
      ...evaluatePortfolioV2Addons({ sym, master, indices, state: addonState, closeCutoff, enabledIds: LOCKED_ADDON_XAU_IDS }),
    ];
  } else if (sym === 'BTCUSD') {
    baseState = new BtcusdV1State(sym, spec.digits, spec.spread);
    enabledIds = [...BTCUSD_LOCKED_IDS, ...LOCKED_ADDON_BTC_IDS];
    evalFn = ({ master, indices, closeCutoff, now }) => [
      ...evaluateBtcusdV1({ sym, master, indices, state: baseState, closeCutoff, now, enabledIds: BTCUSD_LOCKED_IDS, usePartials: true, asymLongOnly: true }),
      ...evaluatePortfolioV2Addons({ sym, master, indices, state: addonState, closeCutoff, enabledIds: LOCKED_ADDON_BTC_IDS }),
    ];
  } else {
    baseState = new UsIndexV1State(sym, spec.digits, spec.spread);
    enabledIds = [...BASE_NAS_BIDIR, ...LOCKED_ADDON_NAS_IDS];
    evalFn = ({ master, indices, closeCutoff, now }) => [
      ...evaluateUsIndexV1({ sym, master, indices, state: baseState, closeCutoff, now, enabledIds: BASE_NAS_BIDIR, usePartials: true }),
      ...evaluatePortfolioV2Addons({ sym, master, indices, state: addonState, closeCutoff, enabledIds: LOCKED_ADDON_NAS_IDS }),
    ];
  }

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
        const primeSetups = evalFn({ master: masterFrames[sym], indices: getCausalIndices(sym, cc), closeCutoff: cc, now });
        return { ok: true, primeSetups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });

  return (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({
    sym, year, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0),
    closedAt: d.closedAt, filledAt: d.filledAt,
  }));
}

function summarize(trades, comm = 0.04) {
  const s = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0;
  for (const t of s) {
    const r = t.realizedR - comm;
    cum += r; if (cum > pk) pk = cum; if (pk - cum > dd) dd = pk - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += -r; } else { if (r >= 0) gw += r; else gl += -r; }
  }
  return { n: s.length, wr: w + l ? +(w * 100 / (w + l)).toFixed(1) : 0, netR: +(gw - gl).toFixed(2), pf: gl ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0), dd: +dd.toFixed(2) };
}

async function runWorker() {
  const sym = process.env.V2_SYM, year = Number(process.env.V2_YEAR);
  const t0 = Date.now();
  const pre = loadPreCausalOos(sym, year);
  const exactT = await runUnifiedPass(sym, year, pre, true);
  const exactF = await runUnifiedPass(sym, year, pre, false);
  process.send({ sym, year, exactT, exactF, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord() {
  const sp = fileURLToPath(import.meta.url);
  const rows = [];
  let idx = 0;
  console.log('=== PORTFOLIO V2 UNIFIED BLIND 2025-2026 OOS VERIFICATION (CONCURRENT SLOT AUDIT | exactT & exactF | -0.04R Comm) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= JOBS.length) return resolve();
      const job = JOBS[idx++];
      let msg = null;
      const c = fork(sp, [], { env: { ...process.env, V2_W: '1', V2_SYM: job.sym, V2_YEAR: String(job.year) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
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

  for (const mode of ['exactT', 'exactF']) {
    const all = rows.flatMap(r => r[mode]);
    console.log(`\n==================== UNIFIED V2 BLIND OOS 2025-2026 (${mode}) ====================`);
    for (const sym of ['XAUUSD', 'BTCUSD', 'NAS100']) {
      const sub = all.filter(t => t.sym === sym);
      console.log(`-- ${sym}: TOTAL`, summarize(sub));
      for (const id of [...new Set(sub.map(t => t.modelId))].sort()) {
        const ms = sub.filter(t => t.modelId === id);
        const y25 = summarize(ms.filter(t => t.year === 2025)).netR;
        const y26 = summarize(ms.filter(t => t.year === 2026)).netR;
        console.log(`    ${id.padEnd(26)}:`, summarize(ms), `| 25:${y25} 26:${y26}`);
      }
    }
  }
}

if (process.env.V2_W === '1') runWorker().catch(e => { console.error(e); process.exit(1); });
else runCoord().catch(e => { console.error(e); process.exit(1); });
