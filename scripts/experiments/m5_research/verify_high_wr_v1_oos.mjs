/**
 * verify_high_wr_v1_oos.mjs
 *
 * SINGLE-SHOT BLIND OUT-OF-SAMPLE (2025-01-02 to 2026-11-19) DIGITAL TWIN VERIFICATION
 * Executes strictly frozen LOCKED_HIGH_WR_V1_IDS from strategies_high_wr_v1.js:
 *   1. hw_spx_h1_rsi2_p65   (SP500 H1 RSI2<10 Panic Snapback, Pure +0.65R)
 *   2. hw_spx_etf_14ny_h75  (SP500 14:00 NY ETF Cash Harvest, Hyb 75/25)
 *   3. hw_spx_etf_15ny_p65  (SP500 15:00 NY Power-Hour Drift, Pure +0.65R)
 *   4. hw_dj30_etf_15ny_h80 (DJ30  15:00 NY Power-Hour Drift, Hyb 80/20)
 *   5. hw_nas_d1rsi2_h75    (NAS100 D1 RSI2<15 London Reclaim, Hyb 75/25)
 *   6. hw_btc_etf_15ny_h80  (BTCUSD 15:00 NY Cash Drift, Hyb 80/20)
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
  LOCKED_HIGH_WR_V1_IDS,
  precomputeHighWrV1Cache,
  buildHighWrV1ExperimentalScanner,
} from './strategies_high_wr_v1.js';

const SCRATCH_DIR = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;
const LOG_PATH = path.join(SCRATCH_DIR, 'out_hw_dt_oos.txt');
fs.writeFileSync(LOG_PATH, '');
function log(msg = '') {
  console.log(msg);
  fs.appendFileSync(LOG_PATH, msg + '\n');
}

const SYMBOLS = ['SP500', 'DJ30', 'NAS100', 'BTCUSD'];
const SYM_PREFIX = {
  SP500: 'sp500',
  DJ30: 'dj30',
  NAS100: 'nas100',
  BTCUSD: 'btcusd',
};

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
  const masterFrames = {};
  const barMaps = {};
  const paperSpecs = {};

  for (const sym of SYMBOLS) {
    const pfx = SYM_PREFIX[sym];
    const warm24 = resampleBars(
      readBarsJson(path.resolve(`tick-data/${sym}/${pfx}_1m_2024.json`), start2025 - 360 * 86400, start2025 - 1),
      900
    );
    const b25 = readBarsJson(path.resolve(`tick-data/${sym}/${pfx}_1m_2025.json`), start2025 - 7200);
    const b26 = readBarsJson(path.resolve(`tick-data/${sym}/${pfx}_1m_2026.json`));

    const bMap = new Map();
    const tgt = [];
    for (const b of b25) {
      tgt.push(b);
      bMap.set(b.t, b);
    }
    for (const b of b26) {
      if (!bMap.has(b.t)) tgt.push(b);
      bMap.set(b.t, b);
    }
    tgt.sort((a, b) => a.t - b.t);

    const combinedM15 = [...warm24, ...resampleBars(tgt, 900)].sort((a, b) => a.t - b.t);
    const m15Dedup = [];
    let lastT = -1;
    for (const b of combinedM15) {
      if (b.t !== lastT) { m15Dedup.push(b); lastT = b.t; }
    }

    masterFrames[sym] = {
      M5: resampleBars(tgt, 300),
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

async function runOosMode(exactRestingFills) {
  log(`\n======================================================================`);
  log(`BLIND OOS CONTINUOUS DIGITAL TWIN (2025-01-02 to 2026-11-19) | exact=${exactRestingFills}`);
  log(`Frozen Models (${LOCKED_HIGH_WR_V1_IDS.length}): ${LOCKED_HIGH_WR_V1_IDS.join(', ')}`);
  log(`======================================================================`);

  const t0 = Date.now();
  let preload = buildOosPreload();
  let cache = precomputeHighWrV1Cache(preload.masterFrames);
  log(`  Preload+Cache: ${((Date.now() - t0) / 1000).toFixed(2)}s | rss=${(process.memoryUsage().rss / 1048576).toFixed(0)}MB`);

  const scanner = buildHighWrV1ExperimentalScanner({
    enabledModelIds: LOCKED_HIGH_WR_V1_IDS,
    cache,
  });

  const res = await runDigitalTwinReplay({
    symbols: SYMBOLS,
    startDate: '2025-01-02T00:00:00Z',
    endDate: '2026-11-19T06:29:00Z',
    preloadedData: preload,
    initialBalance: 100000,
    onProgress: (p) => {
      if (p.scanCount % 4000 === 0) {
        log(`    ...OOS ${p.pct}% (${((Date.now() - t0) / 1000).toFixed(1)}s) staged=${p.stagedTotal} rss=${(process.memoryUsage().rss / 1048576).toFixed(0)}MB`);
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

  const trades = [...res.trades].sort((a, b) => new Date(a.filledAt).getTime() - new Date(b.filledAt).getTime());
  const ov = summarizeDtTrades(trades, 0.04);
  const partialSkips = res.rawDocs.reduce((acc, d) => acc + (d.events || []).filter((e) => e.type === 'PARTIAL_SKIP').length, 0);
  const stillOpen = res.rawDocs.filter((d) => ['active', 'armed', 'pending', 'staged'].includes(d.status)).length;
  log(`  DONE in ${((Date.now() - t0) / 1000).toFixed(1)}s | staged=${res.meta.stagedCount} closed=${ov.N} openEnd=${stillOpen} partialSkips=${partialSkips}`);
  log(`  OOS PORTFOLIO (22.6mo): N=${ov.N} (${(ov.N / 22.6).toFixed(1)}/mo) WR=${ov.WR}% EV=${ov.EV >= 0 ? '+' : ''}${ov.EV}R Net04=${ov.Net >= 0 ? '+' : ''}${ov.Net}R PF=${ov.PF} t=${ov.t >= 0 ? '+' : ''}${ov.t} DD=${ov.DD}R Net08=${ov.Net08 >= 0 ? '+' : ''}${ov.Net08}R`);

  for (const y of [2025, 2026]) {
    const sub = trades.filter((t) => new Date(t.filledAt).getUTCFullYear() === y);
    const ys = summarizeDtTrades(sub, 0.04);
    log(`    Year ${y}: N=${String(ys.N).padStart(3)} WR=${ys.WR}% Net04=${ys.Net >= 0 ? '+' : ''}${ys.Net}R PF=${ys.PF} DD=${ys.DD}R Net08=${ys.Net08 >= 0 ? '+' : ''}${ys.Net08}R`);
  }

  log('\n  Per-Model Blind OOS Breakdown:');
  for (const id of LOCKED_HIGH_WR_V1_IDS) {
    const sub = trades.filter((t) => t.modelId === id);
    const ms = summarizeDtTrades(sub, 0.04);
    const yStr = [2025, 2026].map((y) => {
      const yr = sub.filter((t) => new Date(t.filledAt).getUTCFullYear() === y).reduce((s, t) => s + Number(t.realizedR || 0) - 0.04, 0);
      return `${y}:${yr >= 0 ? '+' : ''}${yr.toFixed(2)}`;
    }).join(' ');
    log(`    ${id.padEnd(24)} | N=${String(ms.N).padStart(3)} WR=${String(ms.WR).padStart(4)}% EV=${ms.EV >= 0 ? '+' : ''}${ms.EV.toFixed(3)} Net04=${ms.Net >= 0 ? '+' : ''}${ms.Net.toFixed(2)}R PF=${ms.PF.toFixed(2)} t=${ms.t >= 0 ? '+' : ''}${ms.t.toFixed(2)} DD=${ms.DD.toFixed(2)}R Net08=${ms.Net08 >= 0 ? '+' : ''}${ms.Net08.toFixed(2)}R | ${yStr}`);
  }

  preload = null;
  cache = null;
  return trades;
}

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const ONLY_MODE = args.mode || null;

if (!ONLY_MODE || ONLY_MODE === 'F') {
  const oosF = await runOosMode(false);
  fs.writeFileSync(path.join(SCRATCH_DIR, 'high_wr_v1_oos_exactF.json'), JSON.stringify(oosF, null, 2));
}
if (!ONLY_MODE || ONLY_MODE === 'T') {
  const oosT = await runOosMode(true);
  fs.writeFileSync(path.join(SCRATCH_DIR, 'high_wr_v1_oos_exactT.json'), JSON.stringify(oosT, null, 2));
}
log('\nDone Blind OOS Verification.');
