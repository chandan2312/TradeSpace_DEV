/**
 * verify_modern_hidden_v2_wfa_oos.mjs
 *
 * Canonical Golden 1m Digital Twin Verification (AGENTS.md Rule 1.8) for `MODERN_ADAPTIVE_V2`:
 *   - Runs continuously over the exclusive Modern Era (`2024-01-02 .. 2026-11-18`, with Nov-Dec 2023 warmup)
 *   - Evaluates exact 1m execution (`exactRestingFills = false` AND `exactRestingFills = true`)
 *   - Reports Full 3-Year, Yearly (`2024 / 2025 / 2026`), All 6 Half-Year Folds (`24H1..26H2`),
 *     All 12 Quarters (`24Q1..26Q4`), and Exports Digital Twin trades + 5m MTM bars for $50k Prop ROI Verification!
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  KNOWN_ASSET_SPECS,
  resampleBars,
  runDigitalTwinReplay,
} from './experimental_replayDriver.js';
import {
  MODERN_ADAPTIVE_V2_SPECS,
  LOCKED_MODERN_ADAPTIVE_V2_IDS,
  buildEetDailyBars,
  precomputeModernAdaptiveV2Signals,
  buildModernAdaptiveV2Scanner,
} from './strategies_modern_hidden_v2.js';
import { getEetOffsetSec } from '../../../lib/time.js';

const SCRATCH_DIR = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;
const SYM_CONF = {
  NAS100: { dir: 'NAS100', prefix: 'nas100_1m' },
  SP500:  { dir: 'SP500',  prefix: 'sp500_1m' },
  DJ30:   { dir: 'DJ30',   prefix: 'dj30_1m' },
  XAUUSD: { dir: 'XAUUSD', prefix: 'xauusd_1m' },
};

function mapBar(b) {
  const t = Number(b.t ?? b.time);
  return {
    t, time: t,
    open: Number(b.o ?? b.open),
    high: Number(b.h ?? b.high),
    low: Number(b.l ?? b.low),
    close: Number(b.c ?? b.close),
    volume: Number(b.v ?? b.volume ?? 1),
    closed: true,
    timestampSemantics: 'UTC_INSTANT',
  };
}

function load1mJsonRange(fp, minT, maxT, out = []) {
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const arr = Array.isArray(raw) ? raw : raw.bars || [];
  for (let i = 0; i < arr.length; i++) {
    const b = arr[i];
    const t = Number(b.t ?? b.time);
    if (t < minT || t > maxT) continue;
    out.push(mapBar(b));
  }
  return out;
}

function eetFields(epochMs) {
  const sec = Math.floor(epochMs / 1000);
  const d = new Date((sec + getEetOffsetSec(sec)) * 1000);
  const y = d.getUTCFullYear();
  const mo = d.getUTCMonth() + 1;
  return {
    yr: y,
    hy: `${String(y).slice(2)}H${mo <= 6 ? 1 : 2}`,
    qtr: `${String(y).slice(2)}Q${Math.floor((mo - 1) / 3) + 1}`,
  };
}

function loadAllModernPreload() {
  const activeSymbols = ['NAS100', 'SP500', 'DJ30', 'XAUUSD'];
  const masterFrames = {};
  const barMaps = {};
  const paperSpecs = {};
  const warmStartSec = Math.floor(new Date('2023-11-15T00:00:00Z').getTime() / 1000);
  const evalStartSec = Math.floor(new Date('2024-01-02T00:00:00Z').getTime() / 1000);
  const maxBarSec    = Math.floor(new Date('2026-11-18T23:59:59Z').getTime() / 1000);

  for (const sym of activeSymbols) {
    const cf = SYM_CONF[sym];
    const chunks = [];
    for (const yr of [2023, 2024, 2025, 2026]) {
      load1mJsonRange(path.resolve(`tick-data/${cf.dir}/${cf.prefix}_${yr}.json`), warmStartSec, maxBarSec, chunks);
    }
    chunks.sort((a, b) => a.t - b.t);
    const bars1m = [];
    let prevT = -1;
    for (const b of chunks) {
      if (b.t !== prevT) { bars1m.push(b); prevT = b.t; }
    }
    const active1m = bars1m.filter((b) => b.t >= evalStartSec);
    const m5All = resampleBars(bars1m, 300);
    const m15All = resampleBars(bars1m, 900);
    const d1All = buildEetDailyBars(m15All);

    barMaps[sym] = new Map(active1m.map((b) => [b.t, b]));
    masterFrames[sym] = {
      M1: bars1m,
      M5: m5All,
      M15: m15All,
      M30: [],
      H1: [],
      H4: [],
      D1: d1All,
    };
    paperSpecs[sym] = { ...KNOWN_ASSET_SPECS[sym], symbol: sym };
  }

  return {
    activeSymbols, masterFrames, barMaps, paperSpecs, evalStartSec,
    startDate: '2024-01-02T00:00:00Z',
    endDate: '2026-11-18T23:55:00Z',
  };
}

function summarize(trades, comm = 0.04, useWeights = false) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  if (!sorted.length) return { N: 0, NL: 0, FL: 0, Net04: 0, PF: 0, t: 0, DD: 0, Net08: 0, B: 0, S: 0, eodPct: 0, maxHoldH: 0, over16h: 0 };
  const rs = [];
  let gw = 0, gl = 0, nonL = 0, fullSL = 0, cum = 0, pk = 0, dd = 0, net08 = 0, bR = 0, sR = 0, eodCnt = 0, maxHoldH = 0, over16h = 0;
  for (const t of sorted) {
    const w = useWeights ? Number(t.weight ?? 1.0) : 1.0;
    const rawR = Number(t.realizedR || 0);
    const r04 = w * (rawR - comm);
    const r08 = w * (rawR - 0.08);
    rs.push(r04); cum += r04; net08 += r08;
    if (cum > pk) pk = cum;
    if (pk - cum > dd) dd = pk - cum;
    if (rawR > 0.0) nonL++;
    if (rawR <= -0.50) fullSL++;
    if (r04 > 0) gw += r04; else gl += Math.abs(r04);
    if (t.dir === 1 || t.dir === 'BUY') bR += r04; else sR += r04;
    if (String(t.closeReason).toLowerCase().includes('eod') || String(t.status).toLowerCase().includes('eod')) eodCnt++;
    const holdH = (new Date(t.closedAt) - new Date(t.filledAt)) / 3600000;
    if (holdH > maxHoldH) maxHoldH = holdH;
    if (holdH > 16.0) over16h++;
  }
  const n = rs.length;
  const mean = cum / n;
  const sd = Math.sqrt(rs.reduce((a, x) => a + (x - mean) ** 2, 0) / Math.max(1, n - 1));
  return {
    N: n, NL: Number((nonL * 100 / n).toFixed(1)), FL: Number((fullSL * 100 / n).toFixed(1)),
    Net04: Number(cum.toFixed(1)), PF: Number((gl > 0 ? gw / gl : 99).toFixed(2)),
    t: Number((sd > 0 ? mean / (sd / Math.sqrt(n)) : 0).toFixed(2)), DD: Number(dd.toFixed(1)),
    Net08: Number(net08.toFixed(1)), B: Number(bR.toFixed(1)), S: Number(sR.toFixed(1)),
    eodPct: Number((eodCnt * 100 / n).toFixed(1)), maxHoldH: Number(maxHoldH.toFixed(1)), over16h,
  };
}

const tLoad = Date.now();
const pre = loadAllModernPreload();
console.log(`Loaded FULL 2024-2026 continuous 1m frames in ${((Date.now() - tLoad) / 1000).toFixed(1)}s`);

const signalMap = precomputeModernAdaptiveV2Signals(pre.masterFrames, pre.paperSpecs, pre.evalStartSec);
let totSigs = 0;
for (const arr of signalMap.values()) totSigs += arr.length;
console.log(`Precomputed ${totSigs} causal candidate bar-close signals across ${signalMap.size} timestamps.`);

const hyKeys = ['24H1', '24H2', '25H1', '25H2', '26H1', '26H2'];
const qKeys  = ['24Q1', '24Q2', '24Q3', '24Q4', '25Q1', '25Q2', '25Q3', '25Q4', '26Q1', '26Q2', '26Q3', '26Q4'];

async function runPass(exactRestingFills) {
  const t0 = Date.now();
  const scanner = buildModernAdaptiveV2Scanner(signalMap);
  const res = await runDigitalTwinReplay({
    symbols: pre.activeSymbols,
    startDate: pre.startDate,
    endDate: pre.endDate,
    preloadedData: pre,
    initialBalance: 50000,
    configOverrides: {
      quietReplay: true,
      scanStepSec: 300,
      allowAllActiveSlots: true,
      enforceSymbolSessions: false,
      exactRestingFills,
      singleTradePerModelPerSymbol: true,
      singleTradePerSymbol: false,
      maxConcurrentPerSymbol: 4,
      maxConcurrentTrades: 12,
      exhaustedIdeaScope: 'none',
      enforceDollarRiskCaps: false,
      maxDailyLossR: 999,
      maxDailyLossPct: 100,
      riskPerTradePct: 1.0,
      allowMinLotFallback: true,
      vetoExcessiveFriction: true,
      maxSpreadToRisk: 0.25,
      skipMicroBarWickCheck: false,
      skipMitigatedFriction: true,
      skipPropTargetResolver: true,
      usePropPartialExits: false,
      retailTrapMaxTp1RR: 999,
      breakevenTriggerR: 0.70,
      intradayCloseMinutesEet: 0,
      enableHalfRiskCushion: false,
      cooldownMinutes: 60,
      lossCooldownMinutes: 60,
      dedupFingerprintWindowMinutes: 60,
      cancelledDedupWindowMinutes: 240,
      experimentalScanUniverse: scanner,
    },
  });

  const allTrades = [];
  for (const d of (res.rawDocs || [])) {
    if (d.realizedR == null || !d.closedAt) continue;
    const spec = MODERN_ADAPTIVE_V2_SPECS[d.modelId] || {};
    const { yr, hy, qtr } = eetFields(new Date(d.closedAt).getTime());
    allTrades.push({
      sym: d.symbol, yr, hy, qtr,
      modelId: d.modelId, dir: d.dir, weight: spec.weight ?? 1.0,
      realizedR: Number(d.realizedR),
      entry: Number(d.filledPrice ?? d.entryPrice ?? d.levelDetails?.entry ?? 0),
      sl: Number(d.initialSlPrice ?? d.slPrice ?? 0),
      tp: Number(d.tpPrice ?? 0),
      filledAt: d.filledAt, closedAt: d.closedAt,
      closeReason: d.closeReason || d.status || '', status: d.status || '',
    });
  }

  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  const s = summarize(allTrades, 0.04, true);
  const hyStr = hyKeys.map((k) => {
    const r = allTrades.filter((t) => t.hy === k).reduce((a, x) => a + x.weight * (x.realizedR - 0.04), 0);
    return `${k}:${r >= 0 ? '+' : ''}${r.toFixed(1)}`;
  }).join(' ');
  const yrStr = [2024, 2025, 2026].map((y) => {
    const sub = allTrades.filter((t) => t.yr === y);
    const ys = summarize(sub, 0.04, true);
    return `${y}:N=${ys.N} NL=${ys.NL}% Net=${ys.Net04 >= 0 ? '+' : ''}${ys.Net04}R PF=${ys.PF}`;
  }).join(' | ');
  const qStr = qKeys.map((q) => {
    const r = allTrades.filter((t) => t.qtr === q).reduce((a, x) => a + x.weight * (x.realizedR - 0.04), 0);
    return `${q}:${r >= 0 ? '+' : ''}${r.toFixed(1)}`;
  }).join(' ');

  console.log(`\n=====================================================================================`);
  console.log(`GOLDEN 1m DT (2024-01..2026-11) | exact=${exactRestingFills} (${sec}s) | MODERN_ADAPTIVE_V2`);
  console.log(`PORTFOLIO: N=${s.N} (${(s.N / 34.6).toFixed(1)}/mo) NL=${s.NL}% FL=${s.FL}% Net04=${s.Net04 >= 0 ? '+' : ''}${s.Net04}R PF=${s.PF} t=${s.t >= 0 ? '+' : ''}${s.t} DD=${s.DD}R Net08=${s.Net08 >= 0 ? '+' : ''}${s.Net08}R | B/S=${s.B}/${s.S} | EOD=${s.eodPct}% MaxH=${s.maxHoldH}h (>16h=${s.over16h})`);
  console.log(`YEARS    : ${yrStr}`);
  console.log(`HALFYEAR : ${hyStr}`);
  console.log(`QUARTERS : ${qStr}`);
  console.log(`-------------------------------------------------------------------------------------`);

  for (const id of LOCKED_MODERN_ADAPTIVE_V2_IDS) {
    const sub = allTrades.filter((t) => t.modelId === id);
    const ms = summarize(sub, 0.04, false);
    const sb = hyKeys.map((k) => {
      const r = sub.filter((t) => t.hy === k).reduce((a, x) => a + (x.realizedR - 0.04), 0);
      return `${k}:${r >= 0 ? '+' : ''}${r.toFixed(1)}`;
    }).join(' ');
    console.log(`  ${id.padEnd(19)} (${(MODERN_ADAPTIVE_V2_SPECS[id].symbol).padEnd(6)}): N=${String(ms.N).padStart(3)} NL=${String(ms.NL).padStart(4)}% FL=${String(ms.FL).padStart(4)}% Net=${(ms.Net04 >= 0 ? '+' : '') + ms.Net04.toFixed(1).padStart(5)}R PF=${ms.PF.toFixed(2)} t=${(ms.t >= 0 ? '+' : '') + ms.t.toFixed(2)} DD=${ms.DD.toFixed(1)}R N08=${(ms.Net08 >= 0 ? '+' : '') + ms.Net08.toFixed(1)}R | ${sb}`);
  }

  const tag = exactRestingFills ? 'exactT' : 'exactF';
  fs.writeFileSync(path.join(SCRATCH_DIR, `dt_mod24v2_all_trades_${tag}.json`), JSON.stringify(allTrades));
}

await runPass(false);
await runPass(true);

const m5Export = {};
for (const sym of pre.activeSymbols) {
  m5Export[sym] = pre.masterFrames[sym].M5
    .filter((b) => b.t >= pre.evalStartSec)
    .map((b) => ({ t: b.t, h: b.high, l: b.low, c: b.close }));
}
fs.writeFileSync(path.join(SCRATCH_DIR, `dt_mod24v2_all_5m.json`), JSON.stringify(m5Export));
console.log(`Saved Golden 1m DT 2024-2026 trades & 5m MTM bars -> ${SCRATCH_DIR}`);
