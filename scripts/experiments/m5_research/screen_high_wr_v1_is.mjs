/**
 * screen_high_wr_v1_is.mjs
 *
 * Strictly In-Sample (2022-01-02 to 2024-12-31, < 2025-01-01) Digital Twin Validation
 * for ALL 9 High-WR Negative-RR / Partial-BE IS candidates across SP500, DJ30, NAS100, BTCUSD, GER40.
 * Zero 2025-2026 OOS data read or loaded.
 */

import fs from 'fs';
import path from 'path';
import {
  KNOWN_ASSET_SPECS,
  resampleBars,
  runDigitalTwinReplay,
} from './experimental_replayDriver.js';
import {
  ALL_IS_CANDIDATE_IDS,
  precomputeHighWrV1Cache,
  buildHighWrV1ExperimentalScanner,
} from './strategies_high_wr_v1.js';

const SCRATCH_DIR = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;
const LOG_PATH = path.join(SCRATCH_DIR, 'out_hw_dt_is.txt');
fs.writeFileSync(LOG_PATH, '');
function log(msg = '') {
  console.log(msg);
  fs.appendFileSync(LOG_PATH, msg + '\n');
}

const SYMBOLS = ['SP500', 'DJ30', 'NAS100', 'BTCUSD', 'GER40'];
const SYM_PREFIX = {
  SP500: 'sp500',
  DJ30: 'dj30',
  NAS100: 'nas100',
  BTCUSD: 'btcusd',
  GER40: 'ger40',
};

function readBarsJson(fp, minT = 0) {
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const arr = Array.isArray(raw) ? raw : raw.bars || [];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const b = arr[i];
    const t = Number(b.t ?? b.time);
    if (t >= 1735689600 || t < minT) continue; // Strict IS Firewall: < 2025-01-01T00:00:00Z!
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

function loadMultiAssetYearPreload(year) {
  const masterFrames = {};
  const barMaps = {};
  const paperSpecs = {};
  const startSec = Math.floor(new Date(`${year}-01-02T00:00:00Z`).getTime() / 1000);
  const warmMinSec = startSec - 360 * 86400;

  for (const sym of SYMBOLS) {
    const pfx = SYM_PREFIX[sym];
    const warmFp = year === 2022
      ? path.join(SCRATCH_DIR, `${pfx}_m15_2021_is_warm.json`)
      : path.resolve(`tick-data/${sym}/${pfx}_1m_${year - 1}.json`);
    const targetFp = path.resolve(`tick-data/${sym}/${pfx}_1m_${year}.json`);

    const warmBars = readBarsJson(warmFp, warmMinSec);
    const warmM15 = year === 2022 ? warmBars : resampleBars(warmBars, 900);

    const targetBars = readBarsJson(targetFp, 0);
    targetBars.sort((a, b) => a.t - b.t);
    const bMap = new Map();
    for (const b of targetBars) bMap.set(b.t, b);

    const combinedM15 = [...warmM15, ...resampleBars(targetBars, 900)].sort((a, b) => a.t - b.t);
    const m15Dedup = [];
    let lastT = -1;
    for (const b of combinedM15) {
      if (b.t !== lastT) { m15Dedup.push(b); lastT = b.t; }
    }

    masterFrames[sym] = {
      M5: resampleBars(targetBars, 300),
      M15: m15Dedup,
      M30: [],
      H1: resampleBars(m15Dedup, 3600),
      H4: [],
      D1: resampleBars(m15Dedup, 86400),
    };
    barMaps[sym] = bMap;
    const spec = KNOWN_ASSET_SPECS[sym];
    paperSpecs[sym] = { ...spec, symbol: sym, trade_contract_size: spec.trade_contract_size || 1 };
  }

  return { activeSymbols: SYMBOLS, masterFrames, barMaps, paperSpecs };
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
  { year: 2022, startDate: '2022-01-02T00:00:00Z', endDate: '2022-12-31T21:15:00Z' },
  { year: 2023, startDate: '2023-01-02T00:00:00Z', endDate: '2023-12-31T21:15:00Z' },
  { year: 2024, startDate: '2024-01-02T00:00:00Z', endDate: '2024-12-31T21:13:00Z' },
];

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const ONLY_MODE = args.mode || null;

async function runMode(exactRestingFills) {
  log(`\n======================================================================`);
  log(`HIGH-WR V1 DIGITAL TWIN IS REPLAY (2022-2024) | exactRestingFills=${exactRestingFills}`);
  log(`======================================================================`);
  const allTrades = [];

  for (const ch of CHUNKS) {
    const t0 = Date.now();
    let preload = loadMultiAssetYearPreload(ch.year);
    let cache = precomputeHighWrV1Cache(preload.masterFrames);
    log(`  [${ch.year}] preload+cache=${((Date.now() - t0)/1000).toFixed(2)}s rss=${(process.memoryUsage().rss/1048576).toFixed(0)}MB`);
    const scanner = buildHighWrV1ExperimentalScanner({
      enabledModelIds: ALL_IS_CANDIDATE_IDS,
      cache,
    });

    const res = await runDigitalTwinReplay({
      symbols: SYMBOLS,
      startDate: ch.startDate,
      endDate: ch.endDate,
      preloadedData: preload,
      initialBalance: 100000,
      onProgress: (p) => {
        if (p.scanCount % 2500 === 0) {
          log(`    ...[${ch.year}] ${p.pct}% (${((Date.now() - t0)/1000).toFixed(1)}s) staged=${p.stagedTotal} rss=${(process.memoryUsage().rss/1048576).toFixed(0)}MB`);
        }
      },
      configOverrides: {
        scanStepSec: 3600,
        allowAllActiveSlots: true,
        enforceSymbolSessions: false,
        exactRestingFills,
        singleTradePerModelPerSymbol: true,
        singleTradePerSymbol: false,
        maxConcurrentPerSymbol: 6,
        maxConcurrentTrades: 14,
        exhaustedIdeaScope: 'none',
        enforceDollarRiskCaps: false,
        maxDailyLossR: 999,
        riskPerTradePct: 1.0,
        allowMinLotFallback: true,
        vetoExcessiveFriction: false,
        skipMicroBarWickCheck: false,
        skipPropTargetResolver: true,
        usePropPartialExits: false,
        enableHalfRiskCushion: false,
        propBreakevenAtR: 999,
        breakevenTriggerR: 999,
        respectPortfolioTargets: true,
        experimentalScanUniverse: scanner,
      },
    });

    const st = summarizeDtTrades(res.trades, 0.04);
    const partialSkips = res.rawDocs.reduce((acc, d) => acc + (d.events || []).filter((e) => e.type === 'PARTIAL_SKIP').length, 0);
    log(`  [${ch.year}] ${((Date.now() - t0)/1000).toFixed(1)}s | N=${st.N} WR=${st.WR}% Net04=${st.Net>=0?'+':''}${st.Net}R PF=${st.PF} DD=${st.DD}R Net08=${st.Net08>=0?'+':''}${st.Net08}R | staged=${res.meta.stagedCount} partialSkips=${partialSkips}`);
    allTrades.push(...res.trades);
    preload = null;
    cache = null;
  }

  allTrades.sort((a, b) => new Date(a.filledAt).getTime() - new Date(b.filledAt).getTime());
  log('\n  Per-Candidate DT IS Breakdown (2022-2024):');
  for (const id of ALL_IS_CANDIDATE_IDS) {
    const sub = allTrades.filter((t) => t.modelId === id);
    const ms = summarizeDtTrades(sub, 0.04);
    const yStr = [2022, 2023, 2024].map((y) => {
      const ys = sub.filter((t) => new Date(t.filledAt).getUTCFullYear() === y);
      const yr = ys.reduce((s, t) => s + Number(t.realizedR || 0) - 0.04, 0);
      return `${y}:${yr>=0?'+':''}${yr.toFixed(2)}`;
    }).join(' ');
    log(`    ${id.padEnd(24)} | N=${String(ms.N).padStart(3)} WR=${String(ms.WR).padStart(4)}% EV=${ms.EV>=0?'+':''}${ms.EV.toFixed(3)} Net04=${ms.Net>=0?'+':''}${ms.Net.toFixed(2)}R PF=${ms.PF.toFixed(2)} t=${ms.t>=0?'+':''}${ms.t.toFixed(2)} DD=${ms.DD.toFixed(2)}R Net08=${ms.Net08>=0?'+':''}${ms.Net08.toFixed(2)}R | ${yStr}`);
  }
  return allTrades;
}

if (!ONLY_MODE || ONLY_MODE === 'F') {
  const tradesF = await runMode(false);
  fs.writeFileSync(path.join(SCRATCH_DIR, 'high_wr_v1_is_all9_exactF.json'), JSON.stringify(tradesF, null, 2));
}
if (!ONLY_MODE || ONLY_MODE === 'T') {
  const tradesT = await runMode(true);
  fs.writeFileSync(path.join(SCRATCH_DIR, 'high_wr_v1_is_all9_exactT.json'), JSON.stringify(tradesT, null, 2));
}
log('\nDone High-WR V1 IS DT screening.');
