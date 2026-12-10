/**
 * screen_nas100_v3_is.mjs
 *
 * Strictly In-Sample (2021-01-04 to 2024-12-31, < 2025-01-01) Digital Twin Validation
 * Unbuffered logging + per-year sequential execution keeping RSS < 300MB.
 */

import fs from 'fs';
import path from 'path';
import {
  KNOWN_ASSET_SPECS,
  resampleBars,
  runDigitalTwinReplay,
} from './experimental_replayDriver.js';
import {
  LOCKED_NAS100_V3_IDS,
  precomputeNas100V3Cache,
  buildNas100V3ExperimentalScanner,
} from './strategies_nas100_v3.js';

const SCRATCH_DIR = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;
const LOG_PATH = path.join(SCRATCH_DIR, 'out_nas_dt_is.txt');
fs.writeFileSync(LOG_PATH, '');
function log(msg = '') {
  console.log(msg);
  fs.appendFileSync(LOG_PATH, msg + '\n');
}

function readBarsJson(fp, minT = 0) {
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const arr = Array.isArray(raw) ? raw : raw.bars || [];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const b = arr[i];
    const t = Number(b.t ?? b.time);
    if (t >= 1735689600 || t < minT) continue; // Hard firewall: strictly < 2025-01-01T00:00:00Z!
    out.push({
      t,
      time: t,
      open: Number(b.o ?? b.open),
      high: Number(b.h ?? b.high),
      low: Number(b.l ?? b.low),
      close: Number(b.c ?? b.close),
      volume: Number(b.v ?? b.volume ?? 1),
      closed: true,
      timestampSemantics: 'UTC_INSTANT',
    });
  }
  return out;
}

function loadYearPreload({ startSec, warmNasFiles, nasTargetFiles, warmSpxFiles, spxTargetFiles }) {
  const warmMinSec = startSec - 310 * 86400;

  const nasWarmM15 = [];
  for (const fp of warmNasFiles) {
    const bars = readBarsJson(fp, warmMinSec);
    for (const b of resampleBars(bars, 900)) nasWarmM15.push(b);
  }

  const nasTarget = [];
  const nasBarMap = new Map();
  for (const fp of nasTargetFiles) {
    const bars = readBarsJson(fp);
    for (const b of bars) {
      nasTarget.push(b);
      nasBarMap.set(b.t, b);
    }
  }
  nasTarget.sort((a, b) => a.t - b.t);

  const nasForH1D1 = [...nasWarmM15, ...resampleBars(nasTarget, 900)].sort((a, b) => a.t - b.t);
  const nasDedup = [];
  let lastT = -1;
  for (const b of nasForH1D1) {
    if (b.t !== lastT) { nasDedup.push(b); lastT = b.t; }
  }

  const spxAll = [];
  for (const fp of [...warmSpxFiles, ...spxTargetFiles]) {
    const bars = readBarsJson(fp, startSec - 60 * 86400);
    for (const b of resampleBars(bars, 900)) spxAll.push(b);
  }
  spxAll.sort((a, b) => a.t - b.t);
  const spxDedup = [];
  lastT = -1;
  for (const b of spxAll) {
    if (b.t !== lastT) { spxDedup.push(b); lastT = b.t; }
  }

  const specNas = KNOWN_ASSET_SPECS.NAS100;
  const specSpx = KNOWN_ASSET_SPECS.SP500;
  return {
    activeSymbols: ['NAS100'],
    masterFrames: {
      NAS100: {
        M5: resampleBars(nasTarget, 300),
        M15: nasDedup,
        M30: [],
        H1: resampleBars(nasDedup, 3600),
        H4: [],
        D1: resampleBars(nasDedup, 86400),
      },
      SP500: {
        M5: [],
        M15: spxDedup,
        M30: [],
        H1: resampleBars(spxDedup, 3600),
        H4: [],
        D1: resampleBars(spxDedup, 86400),
      },
    },
    barMaps: { NAS100: nasBarMap },
    paperSpecs: {
      NAS100: { ...specNas, symbol: 'NAS100', trade_contract_size: specNas.trade_contract_size || 1 },
      SP500: { ...specSpx, symbol: 'SP500', trade_contract_size: specSpx.trade_contract_size || 1 },
    },
  };
}

function summarizeDtTrades(trades, comm = 0.04) {
  if (!trades.length) return { N: 0, WR: 0, EV: 0, Net: 0, PF: 0, t: 0, DD: 0, Net08: 0 };
  const netArr = trades.map((t) => Number(t.realizedR || 0) - comm);
  const r08Arr = trades.map((t) => Number(t.realizedR || 0) - 0.08);
  let won = 0, gw = 0, gl = 0, peak = 0, cum = 0, dd = 0;
  for (const r of netArr) {
    if (r > 0) { won++; gw += r; } else { gl += Math.abs(r); }
    cum += r;
    if (cum > peak) peak = cum;
    if (peak - cum > dd) dd = peak - cum;
  }
  const n = netArr.length;
  const mean = netArr.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(netArr.reduce((s, r) => s + (r - mean) ** 2, 0) / (n - 1)) : 0;
  const tStat = sd > 0 ? mean / (sd / Math.sqrt(n)) : 0;
  return {
    N: n,
    WR: Number(((won / n) * 100).toFixed(1)),
    EV: Number(mean.toFixed(3)),
    Net: Number(cum.toFixed(2)),
    PF: Number((gl > 0 ? gw / gl : 99).toFixed(2)),
    t: Number(tStat.toFixed(2)),
    DD: Number(dd.toFixed(2)),
    Net08: Number(r08Arr.reduce((a, b) => a + b, 0).toFixed(2)),
  };
}

const CHUNKS = [
  {
    label: '2021',
    startDate: '2021-01-04T00:00:00Z',
    endDate: '2021-12-31T21:15:00Z',
    warmNasFiles: [path.join(SCRATCH_DIR, 'nas100_m15_2020_is_warm.json')],
    nasTargetFiles: [path.join(SCRATCH_DIR, 'nas100_1m_2021.json')],
    warmSpxFiles: [],
    spxTargetFiles: [path.join(SCRATCH_DIR, 'sp500_m15_2021_is_warm.json')],
  },
  {
    label: '2022',
    startDate: '2022-01-02T00:00:00Z',
    endDate: '2022-12-31T21:15:00Z',
    warmNasFiles: [path.join(SCRATCH_DIR, 'nas100_1m_2021.json')],
    nasTargetFiles: [path.resolve('tick-data/NAS100/nas100_1m_2022.json')],
    warmSpxFiles: [path.join(SCRATCH_DIR, 'sp500_m15_2021_is_warm.json')],
    spxTargetFiles: [path.resolve('tick-data/SP500/sp500_1m_2022.json')],
  },
  {
    label: '2023',
    startDate: '2023-01-02T00:00:00Z',
    endDate: '2023-12-31T21:15:00Z',
    warmNasFiles: [path.resolve('tick-data/NAS100/nas100_1m_2022.json')],
    nasTargetFiles: [path.resolve('tick-data/NAS100/nas100_1m_2023.json')],
    warmSpxFiles: [path.resolve('tick-data/SP500/sp500_1m_2022.json')],
    spxTargetFiles: [path.resolve('tick-data/SP500/sp500_1m_2023.json')],
  },
  {
    label: '2024',
    startDate: '2024-01-02T00:00:00Z',
    endDate: '2024-12-31T21:13:00Z',
    warmNasFiles: [path.resolve('tick-data/NAS100/nas100_1m_2023.json')],
    nasTargetFiles: [path.resolve('tick-data/NAS100/nas100_1m_2024.json')],
    warmSpxFiles: [path.resolve('tick-data/SP500/sp500_1m_2023.json')],
    spxTargetFiles: [path.resolve('tick-data/SP500/sp500_1m_2024.json')],
  },
];

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const ONLY_YEAR = args.year || null;
const ONLY_MODE = args.mode || null;

async function runMode(exactRestingFills) {
  log(`\n======================================================================`);
  log(`DIGITAL TWIN IS REPLAY (${ONLY_YEAR || '2021-2024'}) | exactRestingFills=${exactRestingFills}`);
  log(`======================================================================`);

  const targetChunks = ONLY_YEAR ? CHUNKS.filter((c) => c.label === ONLY_YEAR) : CHUNKS;
  const allTrades = [];
  for (const ch of targetChunks) {
    const t0 = Date.now();
    const startSec = Math.floor(new Date(ch.startDate).getTime() / 1000);
    let preload = loadYearPreload({ ...ch, startSec });
    const tPre = ((Date.now() - t0)/1000).toFixed(2);
    let cache = precomputeNas100V3Cache(preload.masterFrames);
    const tCache = ((Date.now() - t0)/1000).toFixed(2);
    log(`  [${ch.label}] preload=${tPre}s cache=${tCache}s (H1=${preload.masterFrames.NAS100.H1.length} M5=${preload.masterFrames.NAS100.M5.length}) rss=${(process.memoryUsage().rss/1048576).toFixed(0)}MB`);
    const scanner = buildNas100V3ExperimentalScanner({
      enabledModelIds: LOCKED_NAS100_V3_IDS,
      cache,
      digits: 2,
    });

    const res = await runDigitalTwinReplay({
      symbols: ['NAS100'],
      startDate: ch.startDate,
      endDate: ch.endDate,
      preloadedData: preload,
      initialBalance: 100000,
      onProgress: (p) => {
        if (p.scanCount % 2000 === 0) {
          log(`    ...[${ch.label}] ${p.pct}% (${((Date.now() - t0)/1000).toFixed(1)}s) scans=${p.scanCount} ticks=${p.tickCount} staged=${p.stagedTotal} rss=${(process.memoryUsage().rss/1048576).toFixed(0)}MB`);
        }
      },
      configOverrides: {
        scanStepSec: 3600,
        allowAllActiveSlots: true,
        enforceSymbolSessions: false,
        exactRestingFills,
        singleTradePerModelPerSymbol: true,
        singleTradePerSymbol: false,
        maxConcurrentPerSymbol: 4,
        maxConcurrentTrades: 10,
        exhaustedIdeaScope: 'none',
        enforceDollarRiskCaps: false,
        maxDailyLossR: 999,
        riskPerTradePct: 1.0,
        allowMinLotFallback: true,
        vetoExcessiveFriction: false,
        skipMicroBarWickCheck: false,
        skipPropTargetResolver: true,
        usePropPartialExits: false,
        experimentalScanUniverse: scanner,
      },
    });
    const st = summarizeDtTrades(res.trades, 0.04);
    const stillOpen = res.rawDocs.filter((d) => ['active', 'armed', 'pending', 'staged'].includes(d.status)).length;
    const inv = res.rawDocs.filter((d) => ['invalidated', 'cancelled', 'expired'].includes(d.status)).length;
    const rssMb = (process.memoryUsage().rss / 1048576).toFixed(0);
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    log(`  [${ch.label}] ${sec}s rss=${rssMb}MB | N=${st.N} WR=${st.WR}% Net04=${st.Net >= 0 ? '+' : ''}${st.Net}R PF=${st.PF} DD=${st.DD}R Net08=${st.Net08 >= 0 ? '+' : ''}${st.Net08}R | staged=${res.meta.stagedCount} openEnd=${stillOpen} exp/inv=${inv}`);
    allTrades.push(...res.trades);
    preload = null;
    cache = null;
    if (global.gc) global.gc();
  }

  allTrades.sort((a, b) => new Date(a.filledAt).getTime() - new Date(b.filledAt).getTime());
  const overall = summarizeDtTrades(allTrades, 0.04);
  log(`\n  OVERALL 2021-2024 DT (exact=${exactRestingFills}): N=${overall.N} (${(overall.N / 48).toFixed(1)}/mo), WR=${overall.WR}%, EV=${overall.EV}R, Net04=${overall.Net}R, PF=${overall.PF}, t=${overall.t}, DD=${overall.DD}R, Net08=${overall.Net08}R`);

  log('\n  Per-Model DT IS Breakdown (2021-2024):');
  for (const id of LOCKED_NAS100_V3_IDS) {
    const sub = allTrades.filter((t) => t.modelId === id);
    const ms = summarizeDtTrades(sub, 0.04);
    const yStr = [2021, 2022, 2023, 2024].map((y) => {
      const ys = sub.filter((t) => new Date(t.filledAt).getUTCFullYear() === y);
      const yr = ys.reduce((s, t) => s + Number(t.realizedR || 0) - 0.04, 0);
      return `${y}:${yr >= 0 ? '+' : ''}${yr.toFixed(1)}`;
    }).join(' ');
    log(`    ${id.padEnd(22)} | N=${String(ms.N).padStart(3)} WR=${String(ms.WR).padStart(4)}% EV=${ms.EV >= 0 ? '+' : ''}${ms.EV.toFixed(3)} Net04=${ms.Net >= 0 ? '+' : ''}${ms.Net.toFixed(1)}R PF=${ms.PF.toFixed(2)} t=${ms.t >= 0 ? '+' : ''}${ms.t.toFixed(2)} DD=${ms.DD.toFixed(1)}R Net08=${ms.Net08 >= 0 ? '+' : ''}${ms.Net08.toFixed(1)}R | ${yStr}`);
  }

  return allTrades;
}

if (!ONLY_MODE || ONLY_MODE === 'F') {
  const tradesF = await runMode(false);
  if (!ONLY_YEAR) fs.writeFileSync(path.join(SCRATCH_DIR, 'nas100_v3_is_dt_exactF.json'), JSON.stringify(tradesF, null, 2));
}
if (!ONLY_MODE || ONLY_MODE === 'T') {
  const tradesT = await runMode(true);
  if (!ONLY_YEAR) fs.writeFileSync(path.join(SCRATCH_DIR, 'nas100_v3_is_dt_exactT.json'), JSON.stringify(tradesT, null, 2));
}
log('\nDone IS DT replay.');
