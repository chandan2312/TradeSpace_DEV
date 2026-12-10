/**
 * verify_us_idx_v4_is_and_oos.mjs
 *
 * Canonical Digital Twin Runner (Rule 1.8) for US Equity Index Suite V4 (`NAS100`, `SP500`, `DJ30`):
 *   --mode=is   -> Runs strictly 2022-01-02 .. 2024-12-31 (36m continuous 1m Digital Twin IS, zero >= 2025 files!)
 *   --mode=oos  -> Single-shot Blind OOS 2025-01-02 .. 2026-11-19 (22.6m) ONLY after IS lock is frozen!
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  KNOWN_ASSET_SPECS,
  resampleBars,
  runDigitalTwinReplay,
} from './experimental_replayDriver.js';
import {
  LOCKED_US_IDX_V4_IDS,
  buildEetDailyBars,
  precomputeUsIdxV4Cache,
  buildUsIdxV4Scanner,
} from './strategies_us_idx_v4.js';

const SCRATCH_DIR = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;
const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'is';
const exitVariant = process.argv.find((a) => a.startsWith('--exit='))?.split('=')[1] || 'base';
if (modeArg !== 'is' && modeArg !== 'oos') {
  throw new Error(`Invalid --mode=${modeArg}; use is or oos`);
}

function mapBar(b) {
  const t = Number(b.t ?? b.time);
  return {
    t,
    time: t,
    open: Number(b.o ?? b.open),
    high: Number(b.h ?? b.high),
    low: Number(b.l ?? b.low),
    close: Number(b.c ?? b.close),
    volume: Number(b.v ?? b.volume ?? 1),
    closed: true,
    timestampSemantics: 'UTC_INSTANT',
  };
}

function load1mJson(fp, minT = 0, maxT = Infinity) {
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const arr = Array.isArray(raw) ? raw : raw.bars || [];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const b = arr[i];
    const t = Number(b.t ?? b.time);
    if (t < minT || t > maxT) continue;
    out.push(mapBar(b));
  }
  return out;
}

function loadCsv5mRange(fp, minT, maxT) {
  const txt = fs.readFileSync(fp, 'utf8');
  const lines = txt.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln || ln.length < 18) continue;
    const p = ln.split('\t');
    if (p.length < 5) continue;
    const tsMs = Date.parse(p[0].replace(' ', 'T') + ':00Z');
    if (!Number.isFinite(tsMs)) continue;
    const t = Math.floor(tsMs / 1000);
    if (t < minT || t >= maxT) continue;
    out.push({
      t,
      time: t,
      open: Number(p[1]),
      high: Number(p[2]),
      low: Number(p[3]),
      close: Number(p[4]),
      volume: Number(p[5] ?? 1),
      closed: true,
      timestampSemantics: 'UTC_INSTANT',
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

const SYM_CONF = {
  NAS100: { dir: 'NAS100', prefix: 'nas100_1m', csv5: 'NAS100/NAS100_5.csv' },
  SP500:  { dir: 'SP500',  prefix: 'sp500_1m',  csv5: 'SPX500/SPX500_5.csv' },
  DJ30:   { dir: 'DJ30',   prefix: 'dj30_1m',   csv5: 'DJ30/DJ30_5.csv' },
};

function buildPreload(mode) {
  const activeSymbols = ['SP500', 'NAS100', 'DJ30'];
  const masterFrames = {};
  const barMaps = {};
  const paperSpecs = {};

  if (mode === 'is') {
    const jan2021 = Math.floor(new Date('2021-01-01T00:00:00Z').getTime() / 1000);
    const jan2022 = Math.floor(new Date('2022-01-01T00:00:00Z').getTime() / 1000);
    const dec2024End = Math.floor(new Date('2024-12-31T23:59:59Z').getTime() / 1000);

    for (const sym of activeSymbols) {
      const cf = SYM_CONF[sym];
      const warm5m = loadCsv5mRange(path.resolve('tick-data', cf.csv5), jan2021, jan2022);
      const b22 = load1mJson(path.resolve(`tick-data/${cf.dir}/${cf.prefix}_2022.json`), jan2022, dec2024End);
      const b23 = load1mJson(path.resolve(`tick-data/${cf.dir}/${cf.prefix}_2023.json`), jan2022, dec2024End);
      const b24 = load1mJson(path.resolve(`tick-data/${cf.dir}/${cf.prefix}_2024.json`), jan2022, dec2024End);
      const bars1m = [...b22, ...b23, ...b24].sort((a, b) => a.t - b.t);
      const bm = new Map();
      for (const b of bars1m) bm.set(b.t, b);
      barMaps[sym] = bm;

      const m30All = [...resampleBars(warm5m, 1800), ...resampleBars(bars1m, 1800)].sort((a, b) => a.t - b.t);
      const h1All = [...resampleBars(warm5m, 3600), ...resampleBars(bars1m, 3600)].sort((a, b) => a.t - b.t);
      const m15All = [...resampleBars(warm5m, 900), ...resampleBars(bars1m, 900)].sort((a, b) => a.t - b.t);
      const d1All = buildEetDailyBars(m15All);

      masterFrames[sym] = {
        M5: resampleBars(bars1m, 300),
        M15: m15All,
        M30: m30All,
        H1: h1All,
        H4: resampleBars(h1All, 14400),
        D1: d1All,
      };
      const sp = KNOWN_ASSET_SPECS[sym];
      paperSpecs[sym] = { ...sp, symbol: sym };
    }
    return {
      activeSymbols,
      masterFrames,
      barMaps,
      paperSpecs,
      startDate: '2022-01-03T00:00:00Z',
      endDate: '2024-12-31T21:59:00Z',
    };
  }

  // OOS mode: strictly >= 2025-01-02 (with 2024 warmup < 2025-01-01)
  const jan2024 = Math.floor(new Date('2024-01-01T00:00:00Z').getTime() / 1000);
  const jan2025 = Math.floor(new Date('2025-01-01T00:00:00Z').getTime() / 1000);
  for (const sym of activeSymbols) {
    const cf = SYM_CONF[sym];
    const b24 = load1mJson(path.resolve(`tick-data/${cf.dir}/${cf.prefix}_2024.json`), jan2024, jan2025 - 1);
    const b25 = load1mJson(path.resolve(`tick-data/${cf.dir}/${cf.prefix}_2025.json`), jan2025 - 7200);
    const b26 = load1mJson(path.resolve(`tick-data/${cf.dir}/${cf.prefix}_2026.json`));
    const bars1m = [...b25, ...b26].sort((a, b) => a.t - b.t);
    const bm = new Map();
    for (const b of bars1m) bm.set(b.t, b);
    barMaps[sym] = bm;

    const all1mForFrames = [...b24.filter((b) => b.t < bars1m[0].t), ...bars1m];
    const m15All = resampleBars(all1mForFrames, 900);
    masterFrames[sym] = {
      M5: resampleBars(bars1m, 300),
      M15: m15All,
      M30: resampleBars(all1mForFrames, 1800),
      H1: resampleBars(all1mForFrames, 3600),
      H4: resampleBars(all1mForFrames, 14400),
      D1: buildEetDailyBars(m15All),
    };
    const sp = KNOWN_ASSET_SPECS[sym];
    paperSpecs[sym] = { ...sp, symbol: sym };
  }
  const endTs = Math.min(...activeSymbols.map((s) => {
    const k = Array.from(barMaps[s].keys());
    return k[k.length - 1];
  }));
  return {
    activeSymbols,
    masterFrames,
    barMaps,
    paperSpecs,
    startDate: '2025-01-02T00:00:00Z',
    endDate: new Date((endTs - 120) * 1000).toISOString(),
  };
}

function summarize(trades, comm = 0.04, weightsMap = null) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  if (!sorted.length) return { N: 0, WR: 0, Net04: 0, PF: 0, t: 0, DD: 0, Net08: 0, B: 0, S: 0, nB: 0, nS: 0 };
  const rs = [];
  let gw = 0, gl = 0, won = 0, cum = 0, pk = 0, dd = 0, net08 = 0, bR = 0, sR = 0, nB = 0, nS = 0;
  for (const t of sorted) {
    const w = weightsMap ? Number(weightsMap[t.modelId] ?? 1.0) : 1.0;
    const r04 = w * (Number(t.realizedR || 0) - comm);
    const r08 = w * (Number(t.realizedR || 0) - 0.08);
    rs.push(r04);
    cum += r04;
    net08 += r08;
    if (cum > pk) pk = cum;
    if (pk - cum > dd) dd = pk - cum;
    if (r04 > 0.05 * w) { won++; gw += r04; } else { gl += Math.abs(r04); }
    const d = t.dir === 1 || t.dir === 'BUY' ? 1 : -1;
    if (d === 1) { nB++; bR += r04; } else { nS++; sR += r04; }
  }
  const n = rs.length;
  const mean = cum / n;
  const sd = n > 1 ? Math.sqrt(rs.reduce((s, r) => s + (r - mean) ** 2, 0) / (n - 1)) : 0;
  const tstat = sd > 0 ? mean / (sd / Math.sqrt(n)) : 0;
  return {
    N: n,
    WR: Number(((won / n) * 100).toFixed(1)),
    Net04: Number(cum.toFixed(2)),
    PF: Number((gl > 0 ? gw / gl : 99).toFixed(2)),
    t: Number(tstat.toFixed(2)),
    DD: Number(dd.toFixed(2)),
    Net08: Number(net08.toFixed(2)),
    B: Number(bR.toFixed(1)),
    S: Number(sR.toFixed(1)),
    nB,
    nS,
  };
}

function loadXau5Trades(mode) {
  const raw = JSON.parse(fs.readFileSync(path.join(SCRATCH_DIR, 'xau5_vs_xau7_concurrent_2018_2026.json'), 'utf8'));
  const yrSet = mode === 'is' ? new Set([2022, 2023, 2024]) : new Set([2025, 2026]);
  return raw.rows.filter((r) => yrSet.has(r.year)).flatMap((r) => r.x5F.trades);
}

function monthlyCorr(trA, trB, startYm, endYm, weightsA = null) {
  const ymList = [];
  let [y, m] = startYm.split('-').map(Number);
  const [ey, em] = endYm.split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) {
    ymList.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  const agg = (tr, wMap) => {
    const mp = new Map(ymList.map((k) => [k, 0]));
    for (const t of tr) {
      const k = new Date(t.closedAt).toISOString().slice(0, 7);
      if (mp.has(k)) mp.set(k, mp.get(k) + (wMap ? Number(wMap[t.modelId] ?? 1.0) : 1.0) * (Number(t.realizedR || 0) - 0.04));
    }
    return ymList.map((k) => mp.get(k));
  };
  const a = agg(trA, weightsA), b = agg(trB, null);
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da > 0 && db > 0 ? Number((num / Math.sqrt(da * db)).toFixed(3)) : 0;
}

const EXIT_CONFIGS = {
  base: {},
  etf_be10: { ix4_nas_etf14_long: 'BE10_60', ix4_dj_etf14_long: 'BE10_60', ix4_sp_rsi2_bidir: 'BE10_60' },
  be_all_10: {
    ix4_sp_sqz_bidir: 'BE10_60',
    ix4_sp_crabel_bidir: 'BE10_60',
    ix4_sp_rsi2_bidir: 'BE10_60',
    ix4_nas_rot_bidir: 'BE10_60',
    ix4_nas_etf14_long: 'BE10_60',
    ix4_dj_etf14_long: 'BE10_60',
  },
};

if (modeArg === 'oos' && exitVariant !== 'base') {
  throw new Error('OOS must only use the locked configuration after IS verification.');
}

console.log(`Loading continuous ${modeArg.toUpperCase()} 1m data (SP500, NAS100, DJ30)...`);
const preload = buildPreload(modeArg);
const cache = precomputeUsIdxV4Cache(preload.masterFrames);
for (const sym of preload.activeSymbols) {
  const mf = preload.masterFrames[sym];
  console.log(`  Preloaded ${sym}: M5=${mf.M5.length} M30=${mf.M30.length} H1=${mf.H1.length} D1=${mf.D1.length}`);
}

const xauTrades = loadXau5Trades(modeArg);
const monthsTotal = modeArg === 'is' ? 36.0 : 22.6;
const ymRange = modeArg === 'is' ? ['2022-01', '2024-12'] : ['2025-01', '2026-11'];

async function runReplay(exactRestingFills, exitCfg) {
  const t0 = Date.now();
  const scanner = buildUsIdxV4Scanner({
    enabledModelIds: LOCKED_US_IDX_V4_IDS,
    cache,
    paperSpecs: preload.paperSpecs,
    exitModes: exitCfg,
    scanStepSec: 1800,
  });

  const res = await runDigitalTwinReplay({
    symbols: preload.activeSymbols,
    startDate: preload.startDate,
    endDate: preload.endDate,
    preloadedData: preload,
    initialBalance: 100000,
    configOverrides: {
      quietReplay: true,
      scanStepSec: 1800,
      allowAllActiveSlots: true,
      enforceSymbolSessions: false,
      exactRestingFills,
      singleTradePerModelPerSymbol: true,
      singleTradePerSymbol: false,
      maxConcurrentPerSymbol: 5,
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
      breakevenTriggerR: 999,
      intradayCloseMinutesEet: 0,
      enableHalfRiskCushion: false,
      experimentalScanUniverse: scanner,
    },
  });

  const trades = (res.rawDocs || [])
    .filter((d) => d.realizedR != null && d.closedAt)
    .map((d) => ({
      sym: d.symbol,
      modelId: d.modelId,
      dir: d.dir,
      realizedR: Number(d.realizedR),
      entryPrice: Number(d.filledPrice ?? d.entryPrice ?? d.levelDetails?.entry ?? 0),
      slPrice: Number(d.initialSlPrice ?? d.slPrice ?? 0),
      tpPrice: Number(d.tpPrice ?? 0),
      filledAt: d.filledAt,
      closedAt: d.closedAt,
      closeReason: d.closeReason || d.status || '',
    }));

  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  const ov = summarize(trades, 0.04);
  const cx = monthlyCorr(trades, xauTrades, ymRange[0], ymRange[1]);
  console.log(`\n=====================================================================================`);
  console.log(`${modeArg.toUpperCase()} DT | exit=${exitVariant} | exact=${exactRestingFills} (${sec}s) | partialSkips=${res.partialExitSkipCount || 0}`);
  console.log(`ALL ${LOCKED_US_IDX_V4_IDS.length} LOCKED (1.0R): N=${ov.N} (${(ov.N / monthsTotal).toFixed(1)}/mo) WR=${ov.WR}% Net04=${ov.Net04 >= 0 ? '+' : ''}${ov.Net04}R PF=${ov.PF} t=${ov.t >= 0 ? '+' : ''}${ov.t} DD=${ov.DD}R Net08=${ov.Net08 >= 0 ? '+' : ''}${ov.Net08}R | B/S=${ov.B}/${ov.S} | CorrXAU5=${cx}`);
  console.log(`-------------------------------------------------------------------------------------`);

  const yrs = modeArg === 'is' ? [2022, 2023, 2024] : [2025, 2026];
  for (const id of LOCKED_US_IDX_V4_IDS) {
    const sub = trades.filter((t) => t.modelId === id);
    const ms = summarize(sub, 0.04);
    const mCx = monthlyCorr(sub, xauTrades, ymRange[0], ymRange[1]);
    const yStr = yrs.map((yy) => {
      const yt = sub.filter((t) => new Date(t.closedAt).getUTCFullYear() === yy);
      const yrNet = yt.reduce((s, t) => s + t.realizedR - 0.04, 0);
      return `${yy}:${yrNet >= 0 ? '+' : ''}${yrNet.toFixed(1)}(${yt.length})`;
    }).join(' ');
    console.log(`  ${id.padEnd(21)} | N=${String(ms.N).padStart(3)} (${(ms.N / monthsTotal).toFixed(1)}/m) WR=${String(ms.WR).padStart(4)}% Net=${(ms.Net04 >= 0 ? '+' : '') + ms.Net04.toFixed(1).padStart(5)}R PF=${ms.PF.toFixed(2)} t=${(ms.t >= 0 ? '+' : '') + ms.t.toFixed(2)} DD=${ms.DD.toFixed(1).padStart(4)} Net08=${(ms.Net08 >= 0 ? '+' : '') + ms.Net08.toFixed(1).padStart(5)} Cx=${mCx >= 0 ? '+' : ''}${mCx.toFixed(2)} B/S:${ms.B}/${ms.S} | ${yStr}`);
  }

  for (const yy of yrs) {
    const yt = trades.filter((t) => new Date(t.closedAt).getUTCFullYear() === yy);
    const ys = summarize(yt, 0.04);
    console.log(`  Year ${yy}: N=${ys.N} WR=${ys.WR}% Net04=${ys.Net04 >= 0 ? '+' : ''}${ys.Net04}R PF=${ys.PF} DD=${ys.DD}R Net08=${ys.Net08 >= 0 ? '+' : ''}${ys.Net08}R`);
  }

  // Test Basket Risk-Weighted Allocation (ETF14 legs weighted 0.50R each so NAS+DJ Power-Hour = max 1.0R combined!)
  const basketWeights = {
    ix4_sp_sqz_bidir: 1.0,
    ix4_sp_crabel_bidir: 1.0,
    ix4_sp_rsi2_bidir: 1.0,
    ix4_nas_rot_bidir: 1.0,
    ix4_nas_etf14_long: 0.50,
    ix4_dj_etf14_long: 0.50,
  };
  const bw = summarize(trades, 0.04, basketWeights);
  const bcx = monthlyCorr(trades, xauTrades, ymRange[0], ymRange[1], basketWeights);
  console.log(`  RISK-WEIGHTED BASKET (ETF14=0.50R ea): Net04=${bw.Net04 >= 0 ? '+' : ''}${bw.Net04}R PF=${bw.PF} t=${bw.t >= 0 ? '+' : ''}${bw.t} DD=${bw.DD}R Net08=${bw.Net08 >= 0 ? '+' : ''}${bw.Net08}R | CorrXAU5=${bcx}`);

  return trades;
}

const cfgEx = EXIT_CONFIGS[exitVariant] || EXIT_CONFIGS.base;
const trF = await runReplay(false, cfgEx);
const trT = await runReplay(true, cfgEx);

const suffix = `${modeArg}_${exitVariant}`;
fs.writeFileSync(path.join(SCRATCH_DIR, `us_idx_v4_${suffix}_exactF.json`), JSON.stringify(trF, null, 2));
fs.writeFileSync(path.join(SCRATCH_DIR, `us_idx_v4_${suffix}_exactT.json`), JSON.stringify(trT, null, 2));
console.log(`\nSaved DT logs to scratch/us_idx_v4_${suffix}_exact{F,T}.json`);
