/**
 * verify_nas100_v3_oos.mjs
 *
 * SINGLE-SHOT BLIND OUT-OF-SAMPLE (2025-01-02 to 2026-11-19) DIGITAL TWIN VERIFICATION
 * Executes strictly frozen LOCKED_NAS100_V3_IDS from strategies_nas100_v3.js:
 *   - nas_v3_lead_spx_pb (Cross-Index Tech Leadership Pullback)
 *   - nas_v3_ibs25_rec   (Institutional EOD De-Risking Morning Reclaim)
 *   - nas_v3_etf_14ny    (Leveraged-ETF TQQQ/SQQQ 14:00 NY Rebalance Flow)
 * ZERO parameter tuning after OOS inspection.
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
const LOG_PATH = path.join(SCRATCH_DIR, 'out_nas_dt_oos.txt');
fs.writeFileSync(LOG_PATH, '');
function log(msg = '') {
  console.log(msg);
  fs.appendFileSync(LOG_PATH, msg + '\n');
}

function readBarsJson(fp, minT = 0, maxT = Infinity) {
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const arr = Array.isArray(raw) ? raw : raw.bars || [];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const b = arr[i];
    const t = Number(b.t ?? b.time);
    if (t < minT || t > maxT) continue;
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

function buildOosPreload() {
  const start2025 = Math.floor(new Date('2025-01-01T00:00:00Z').getTime() / 1000);
  const nasWarm24 = resampleBars(readBarsJson(path.resolve('tick-data/NAS100/nas100_1m_2024.json'), start2025 - 310 * 86400, start2025 - 1), 900);
  const nas25 = readBarsJson(path.resolve('tick-data/NAS100/nas100_1m_2025.json'), start2025 - 7200);
  const nas26 = readBarsJson(path.resolve('tick-data/NAS100/nas100_1m_2026.json'));

  const nasBarMap = new Map();
  const nasTgt = [];
  for (const b of nas25) {
    nasTgt.push(b);
    nasBarMap.set(b.t, b);
  }
  for (const b of nas26) {
    if (!nasBarMap.has(b.t)) nasTgt.push(b);
    nasBarMap.set(b.t, b);
  }
  nasTgt.sort((a, b) => a.t - b.t);

  const nasForH1D1 = [...nasWarm24, ...resampleBars(nasTgt, 900)].sort((a, b) => a.t - b.t);
  const nasDed = [];
  let lastT = -1;
  for (const b of nasForH1D1) {
    if (b.t !== lastT) { nasDed.push(b); lastT = b.t; }
  }

  const spxWarm24 = resampleBars(readBarsJson(path.resolve('tick-data/SP500/sp500_1m_2024.json'), start2025 - 60 * 86400, start2025 - 1), 900);
  const spx25 = resampleBars(readBarsJson(path.resolve('tick-data/SP500/sp500_1m_2025.json'), start2025 - 7200), 900);
  const spx26 = resampleBars(readBarsJson(path.resolve('tick-data/SP500/sp500_1m_2026.json')), 900);
  const spxAll = [...spxWarm24, ...spx25, ...spx26].sort((a, b) => a.t - b.t);
  const spxDed = [];
  lastT = -1;
  for (const b of spxAll) {
    if (b.t !== lastT) { spxDed.push(b); lastT = b.t; }
  }

  const specNas = KNOWN_ASSET_SPECS.NAS100;
  const specSpx = KNOWN_ASSET_SPECS.SP500;
  return {
    activeSymbols: ['NAS100'],
    masterFrames: {
      NAS100: {
        M5: resampleBars(nasTgt, 300),
        M15: nasDed,
        M30: [],
        H1: resampleBars(nasDed, 3600),
        H4: [],
        D1: resampleBars(nasDed, 86400),
      },
      SP500: {
        M5: [],
        M15: spxDed,
        M30: [],
        H1: resampleBars(spxDed, 3600),
        H4: [],
        D1: resampleBars(spxDed, 86400),
      },
    },
    barMaps: { NAS100: nasBarMap },
    paperSpecs: {
      NAS100: { ...specNas, symbol: 'NAS100', trade_contract_size: specNas.trade_contract_size || 1 },
      SP500: { ...specSpx, symbol: 'SP500', trade_contract_size: specSpx.trade_contract_size || 1 },
    },
  };
}

log('Loading continuous 2025-01-02 .. 2026-11-19 blind OOS 1m data...');
const preload = buildOosPreload();
const cache = precomputeNas100V3Cache(preload.masterFrames);
log(`Preload complete. NAS100 H1=${preload.masterFrames.NAS100.H1.length} M5=${preload.masterFrames.NAS100.M5.length} rss=${(process.memoryUsage().rss / 1048576).toFixed(0)}MB`);

async function runOosMode(exactRestingFills) {
  log(`\n======================================================================`);
  log(`BLIND OOS DIGITAL TWIN (2025-01-02 .. 2026-11-19) | exactRestingFills=${exactRestingFills}`);
  log(`Locked Models: ${LOCKED_NAS100_V3_IDS.join(', ')}`);
  log(`======================================================================`);

  const t0 = Date.now();
  const scanner = buildNas100V3ExperimentalScanner({
    enabledModelIds: LOCKED_NAS100_V3_IDS,
    cache,
    digits: 2,
  });

  const res = await runDigitalTwinReplay({
    symbols: ['NAS100'],
    startDate: '2025-01-02T00:00:00Z',
    endDate: '2026-11-19T06:29:00Z',
    preloadedData: preload,
    initialBalance: 100000,
    onProgress: (p) => {
      if (p.scanCount % 4000 === 0) {
        log(`    ...[OOS] ${p.pct}% (${((Date.now() - t0) / 1000).toFixed(1)}s) scans=${p.scanCount} staged=${p.stagedTotal} rss=${(process.memoryUsage().rss / 1048576).toFixed(0)}MB`);
      }
    },
    configOverrides: {
      scanStepSec: 3600,
      allowAllActiveSlots: true,
      enforceSymbolSessions: false,
      exactRestingFills,
      singleTradePerModelPerSymbol: true,
      singleTradePerSymbol: false,
      maxConcurrentPerSymbol: 3,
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

  const stillOpen = res.rawDocs.filter((d) => ['active', 'armed', 'pending', 'staged'].includes(d.status)).length;
  const inv = res.rawDocs.filter((d) => ['invalidated', 'cancelled', 'expired'].includes(d.status)).length;
  const st = summarizeDtTrades(res.trades, 0.04);
  log(`  Elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s | staged=${res.meta.stagedCount} closed=${st.N} openEnd=${stillOpen} exp/inv=${inv}`);
  log(`  OVERALL OOS (22.6 mo, exact=${exactRestingFills}): N=${st.N} (${(st.N / 22.6).toFixed(1)}/mo), WR=${st.WR}%, EV=${st.EV >= 0 ? '+' : ''}${st.EV}R, Net04=${st.Net >= 0 ? '+' : ''}${st.Net}R, PF=${st.PF}, t=${st.t >= 0 ? '+' : ''}${st.t}, DD=${st.DD}R, Net08=${st.Net08 >= 0 ? '+' : ''}${st.Net08}R`);

  log('\n  Per-Model OOS Breakdown (2025 vs 2026):');
  for (const id of LOCKED_NAS100_V3_IDS) {
    const sub = res.trades.filter((t) => t.modelId === id);
    const ms = summarizeDtTrades(sub, 0.04);
    const y25 = sub.filter((t) => new Date(t.filledAt).getUTCFullYear() === 2025);
    const y26 = sub.filter((t) => new Date(t.filledAt).getUTCFullYear() === 2026);
    const r25 = y25.reduce((s, t) => s + Number(t.realizedR || 0) - 0.04, 0);
    const r26 = y26.reduce((s, t) => s + Number(t.realizedR || 0) - 0.04, 0);
    log(`    ${id.padEnd(22)} | N=${String(ms.N).padStart(3)} WR=${String(ms.WR).padStart(4)}% EV=${ms.EV >= 0 ? '+' : ''}${ms.EV.toFixed(3)} Net04=${ms.Net >= 0 ? '+' : ''}${ms.Net.toFixed(2)}R PF=${ms.PF.toFixed(2)} t=${ms.t >= 0 ? '+' : ''}${ms.t.toFixed(2)} DD=${ms.DD.toFixed(2)}R Net08=${ms.Net08 >= 0 ? '+' : ''}${ms.Net08.toFixed(2)}R | 2025:${r25 >= 0 ? '+' : ''}${r25.toFixed(1)} (${y25.length}) 2026:${r26 >= 0 ? '+' : ''}${r26.toFixed(1)} (${y26.length})`);
  }

  for (const y of [2025, 2026]) {
    const sub = res.trades.filter((t) => new Date(t.filledAt).getUTCFullYear() === y);
    const ms = summarizeDtTrades(sub, 0.04);
    log(`  Year ${y}: N=${ms.N}, WR=${ms.WR}%, Net04=${ms.Net >= 0 ? '+' : ''}${ms.Net}R, PF=${ms.PF}, DD=${ms.DD}R, Net08=${ms.Net08 >= 0 ? '+' : ''}${ms.Net08}R`);
  }

  return res.trades;
}

const oosF = await runOosMode(false);
const oosT = await runOosMode(true);
fs.writeFileSync(path.join(SCRATCH_DIR, 'nas100_v3_oos_dt_exactF.json'), JSON.stringify(oosF, null, 2));
fs.writeFileSync(path.join(SCRATCH_DIR, 'nas100_v3_oos_dt_exactT.json'), JSON.stringify(oosT, null, 2));
log('\nSaved blind OOS DT trade logs to scratch.');
