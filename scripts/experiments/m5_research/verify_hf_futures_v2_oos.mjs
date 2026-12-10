import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from './experimental_replayDriver.js';
import {
  LOCKED_V2_XAU_IDS,
  LOCKED_V2_BTC_IDS,
  LOCKED_V2_IX_IDS,
  LOCKED_RISK_WEIGHTS,
  HfFuturesV2State,
  evaluateHfFuturesV2,
} from './strategies_hf_futures_v2.js';

const SCRATCH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH = `${SCRATCH}/hf_futures_v2_oos.json`;

const SYMS = ['XAUUSD', 'BTCUSD', 'DJ30', 'NAS100', 'SP500'];
const JOBS = SYMS.flatMap(sym => [2025, 2026].map(year => ({ sym, year })));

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
  const dir = KNOWN_ASSET_SPECS[sym].dir;
  const fp = `R:/TradeSpace/tick-data/${dir}/${dir.toLowerCase()}_1m_${year}.json`;
  if (!fs.existsSync(fp)) throw new Error(`Missing OOS file: ${fp}`);
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const startSec = Math.floor(Date.parse(`${year}-01-01T00:00:00Z`) / 1000);
  const endSec = Math.floor(Date.parse(`${year + 1}-01-01T00:00:00Z`) / 1000);
  return raw.map(mapBar).filter(b => b.t >= startSec && b.t < endSec).sort((a, b) => a.t - b.t);
}

function loadPre(sym, year) {
  if (year !== 2025 && year !== 2026) throw new Error(`Expected OOS year 2025 or 2026, got ${year}`);
  const curr = load1mYear(sym, year);
  const firstCurrT = curr[0].t;
  const warm = load1mYear(sym, year - 1).filter(b => b.t < firstCurrT).slice(-160000);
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
    firstT: curr[0].t,
    endT: curr[curr.length - 1].t,
  };
}

function enabledForSym(sym) {
  if (sym === 'XAUUSD') return LOCKED_V2_XAU_IDS;
  if (sym === 'BTCUSD') return LOCKED_V2_BTC_IDS;
  return LOCKED_V2_IX_IDS;
}

async function runPass(sym, year, pre, exactResting) {
  const enabledIds = enabledForSym(sym);
  const state = new HfFuturesV2State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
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
        const primeSetups = evaluateHfFuturesV2({
          sym, master: masterFrames[sym], indices: getCausalIndices(sym, cc),
          state, closeCutoff: cc, enabledIds,
        });
        return { ok: true, primeSetups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter(d => d.realizedR != null && d.closedAt).map(d => ({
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
  process.send({
    sym, year,
    firstIso: new Date(pre.firstT * 1000).toISOString(),
    endIso: new Date(pre.endT * 1000).toISOString(),
    exactT, exactF,
    sec: +((Date.now() - t0) / 1000).toFixed(1),
  });
}

function summarize(tr, comm = 0.04, weights = null) {
  const s = [...tr].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0;
  const rs = [];
  for (const t of s) {
    const wt = weights ? (weights[t.modelId] ?? 1.0) : 1.0;
    const r = (t.realizedR - comm) * wt;
    rs.push(r);
    cum += r; if (cum > pk) pk = cum; if (pk - cum > dd) dd = pk - cum;
    if (r > 0) { w++; gw += r; } else { l++; gl += -r; }
  }
  const n = rs.length;
  const mean = n ? cum / n : 0;
  const sd = n > 1 ? Math.sqrt(rs.reduce((acc, x) => acc + (x - mean) ** 2, 0) / (n - 1)) : 1;
  const tstat = n > 1 && sd > 0 ? (mean / sd) * Math.sqrt(n) : 0;
  return { n, wr: w + l ? +(w * 100 / (w + l)).toFixed(1) : 0, netR: +cum.toFixed(1), pf: gl ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0), dd: +dd.toFixed(1), t: +tstat.toFixed(2) };
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const rows = [];
  let idx = 0;
  console.log(`=== BLIND OOS 2025-2026 DIGITAL TWIN REPLAY (LOCKED RP_P3_CORE | jobs=${JOBS.length} | exactT & exactF | -0.04R & -0.08R) ===`);
  console.log('Locked models:', { XAU: LOCKED_V2_XAU_IDS, BTC: LOCKED_V2_BTC_IDS, IX: LOCKED_V2_IX_IDS, WEIGHTS: LOCKED_RISK_WEIGHTS });
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= JOBS.length) return resolve();
      const job = JOBS[idx++];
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
        console.log(`  done ${job.sym.padEnd(6)} ${job.year} (${String(msg.sec).padStart(4)}s) | ${msg.firstIso.slice(0,10)}..${msg.endIso.slice(0,10)} | exactT=${String(msg.exactT.length).padStart(3)}t exactF=${String(msg.exactF.length).padStart(3)}t`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  fs.writeFileSync(OUT_PATH, JSON.stringify({ locked: { XAU: LOCKED_V2_XAU_IDS, BTC: LOCKED_V2_BTC_IDS, IX: LOCKED_V2_IX_IDS, WEIGHTS: LOCKED_RISK_WEIGHTS }, rows }, null, 2));

  console.log('\n=== BLIND OOS PER-ASSET & PER-MODEL BREAKDOWN ===');
  for (const sym of SYMS) {
    const symRows = rows.filter(r => r.sym === sym).sort((a, b) => a.year - b.year);
    for (const id of enabledForSym(sym)) {
      const tT = symRows.flatMap(r => r.exactT.filter(t => t.modelId === id));
      const tF = symRows.flatMap(r => r.exactF.filter(t => t.modelId === id));
      const sT = summarize(tT, 0.04), sT8 = summarize(tT, 0.08), sF = summarize(tF, 0.04), sF8 = summarize(tF, 0.08);
      const yT = symRows.map(r => `${r.year}:${summarize(r.exactT.filter(t => t.modelId === id), 0.04).netR}R`).join(' ');
      console.log(`  ${sym.padEnd(6)} | ${id.padEnd(24)} | T04:N=${String(sT.n).padStart(3)} WR=${String(sT.wr).padStart(4)}% Net=${String(sT.netR).padStart(6)}R (PF=${sT.pf},t=${sT.t},DD=${sT.dd}R) | T08=${sT8.netR}R | F04=${sF.netR}R (PF=${sF.pf}) | F08=${sF8.netR}R | ${yT}`);
    }
  }

  const allT = rows.flatMap(r => r.exactT);
  const allF = rows.flatMap(r => r.exactF);
  console.log('\n=== BLIND OOS PORTFOLIO SUMMARY ===');
  for (const [tag, wmap] of [['WEIGHTED RP_P3_CORE', LOCKED_RISK_WEIGHTS], ['UNWEIGHTED 1.0R', null]]) {
    console.log(`  [${tag}]`);
    console.log('    T04:', summarize(allT, 0.04, wmap), '| T08:', summarize(allT, 0.08, wmap));
    console.log('    F04:', summarize(allF, 0.04, wmap), '| F08:', summarize(allF, 0.08, wmap));
    for (const yr of [2025, 2026]) {
      console.log(`    ${yr}: T04=`, summarize(allT.filter(t => t.year === yr), 0.04, wmap), '| F08=', summarize(allF.filter(t => t.year === yr), 0.08, wmap));
    }
  }
}

if (process.env.HF_W === '1') runWorker().catch(e => { console.error(e); process.exit(1); });
else runCoord().catch(e => { console.error(e); process.exit(1); });
