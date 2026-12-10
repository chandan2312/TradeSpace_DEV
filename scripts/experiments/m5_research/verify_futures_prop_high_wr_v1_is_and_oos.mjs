/**
 * verify_futures_prop_high_wr_v1_is_and_oos.mjs
 *
 * Canonical Golden 1m Digital Twin Runner (Rule 1.8) for `FUTURES_PROP_HIGH_WR_V1` (`HW6_CLEAN`):
 *   Assets: NAS100, SP500, DJ30 (close 16:05 NY), XAUUSD (close 16:45 NY)
 *   --mode=is   -> Runs 2022-2024 continuous 1m DT IS (zero >= 2025 data touched)
 *   --mode=oos  -> Runs single-shot Blind OOS 2025-2026 ONLY after IS DT verification passes
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  KNOWN_ASSET_SPECS,
  resampleBars,
  runDigitalTwinReplay,
} from './experimental_replayDriver.js';
import {
  FUTURES_PROP_HIGH_WR_V1_SPECS,
  LOCKED_FUTURES_PROP_HIGH_WR_V1_IDS,
  buildEetDailyBars,
  precomputeFuturesPropHighWrV1Signals,
  buildFuturesPropHighWrV1Scanner,
} from './strategies_futures_prop_high_wr_v1.js';

const SCRATCH_DIR = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;
const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'is';
if (modeArg !== 'is' && modeArg !== 'oos') {
  throw new Error(`Invalid --mode=${modeArg}; use is or oos`);
}

const SYM_CONF = {
  NAS100: { dir: 'NAS100', prefix: 'nas100_1m', csv5: 'NAS100/NAS100_5.csv' },
  SP500:  { dir: 'SP500',  prefix: 'sp500_1m',  csv5: 'SPX500/SPX500_5.csv' },
  DJ30:   { dir: 'DJ30',   prefix: 'dj30_1m',   csv5: 'DJ30/DJ30_5.csv' },
  XAUUSD: { dir: 'XAUUSD', prefix: 'xauusd_1m', csv5: 'XAUUSD/XAUUSD_5.csv' },
};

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
  return out.sort((a, b) => a.t - b.t);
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

function loadPreloadForYear(year) {
  const activeSymbols = ['NAS100', 'SP500', 'DJ30', 'XAUUSD'];
  const masterFrames = {};
  const barMaps = {};
  const paperSpecs = {};
  const yrStart = Math.floor(new Date(`${year}-01-01T00:00:00Z`).getTime() / 1000);
  const warmStart = Math.floor(new Date(`${year - 1}-01-01T00:00:00Z`).getTime() / 1000);

  for (const sym of activeSymbols) {
    const cf = SYM_CONF[sym];
    const curr = load1mJson(path.resolve(`tick-data/${cf.dir}/${cf.prefix}_${year}.json`), yrStart);
    const prevWarm = (year === 2022)
      ? loadCsv5mRange(path.resolve('tick-data', cf.csv5), warmStart, yrStart)
      : load1mJson(path.resolve(`tick-data/${cf.dir}/${cf.prefix}_${year - 1}.json`), warmStart, yrStart - 1);

    const warmCutoff = curr[0].t;
    const prevFiltered = prevWarm.filter((b) => b.t < warmCutoff);
    const prevM15Warm = resampleBars(prevFiltered, 900);
    const currM15 = resampleBars(curr, 900);
    const m15All = [...prevM15Warm, ...currM15].sort((a, b) => a.t - b.t);
    const d1All = buildEetDailyBars(m15All);

    barMaps[sym] = new Map(curr.map((b) => [b.t, b]));
    masterFrames[sym] = {
      M5: resampleBars(curr, 300),
      M15: m15All,
      M30: [],
      H1: [],
      H4: [],
      D1: d1All,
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
    startDate: `${year}-01-02T00:00:00Z`,
    endDate: new Date((endTs - 120) * 1000).toISOString(),
    yrStart,
  };
}

function summarize(trades, comm = 0.04, useWeights = false) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  if (!sorted.length) {
    return { N: 0, nonLoss: 0, bigWin: 0, fullLoss: 0, Net04: 0, PF: 0, t: 0, DD: 0, Net08: 0, B: 0, S: 0, eodPct: 0, maxHoldH: 0, over16h: 0 };
  }
  const rs = [];
  let gw = 0, gl = 0, nonL = 0, bigW = 0, fullL = 0, cum = 0, pk = 0, dd = 0, net08 = 0, bR = 0, sR = 0, eodCnt = 0, maxHoldH = 0, over16h = 0;
  for (const t of sorted) {
    const w = useWeights ? Number(t.weight ?? 1.0) : 1.0;
    const raw = Number(t.realizedR || 0);
    const r04 = w * (raw - comm);
    const r08 = w * (raw - 0.08);
    rs.push(r04);
    cum += r04;
    net08 += r08;
    if (cum > pk) pk = cum;
    if (pk - cum > dd) dd = pk - cum;
    if (raw > -0.02) nonL++;
    if (raw >= 0.45) bigW++;
    if (raw <= -0.50) fullL++;
    if (r04 > 0) gw += r04; else gl += Math.abs(r04);
    if (t.dir === 1 || t.dir === 'BUY') bR += r04; else sR += r04;
    if (String(t.closeReason).toLowerCase().includes('eod') || String(t.status).toLowerCase().includes('eod')) eodCnt++;
    const holdH = (new Date(t.closedAt) - new Date(t.filledAt)) / 3600000;
    if (holdH > maxHoldH) maxHoldH = holdH;
    if (holdH > 16.0) over16h++;
  }
  const n = rs.length;
  const mean = cum / n;
  const sd = n > 1 ? Math.sqrt(rs.reduce((s, r) => s + (r - mean) ** 2, 0) / (n - 1)) : 0;
  const tstat = sd > 0 ? mean / (sd / Math.sqrt(n)) : 0;
  return {
    N: n,
    nonLoss: Number(((nonL / n) * 100).toFixed(1)),
    bigWin: Number(((bigW / n) * 100).toFixed(1)),
    fullLoss: Number(((fullL / n) * 100).toFixed(1)),
    Net04: Number(cum.toFixed(2)),
    PF: Number((gl > 0 ? gw / gl : 99).toFixed(2)),
    t: Number(tstat.toFixed(2)),
    DD: Number(dd.toFixed(2)),
    Net08: Number(net08.toFixed(2)),
    B: Number(bR.toFixed(1)),
    S: Number(sR.toFixed(1)),
    eodPct: Number(((eodCnt / n) * 100).toFixed(0)),
    maxHoldH: Number(maxHoldH.toFixed(1)),
    over16h,
  };
}

async function runYears(years, exactRestingFills) {
  const t0 = Date.now();
  const allTrades = [];

  for (const year of years) {
    const pre = loadPreloadForYear(year);
    const signalMap = precomputeFuturesPropHighWrV1Signals(pre.masterFrames, pre.paperSpecs, pre.yrStart);
    const scanner = buildFuturesPropHighWrV1Scanner(signalMap);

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
        breakevenTriggerR: 0.72,
        intradayCloseMinutesEet: 0,
        enableHalfRiskCushion: false,
        experimentalScanUniverse: scanner,
      },
    });

    for (const d of (res.rawDocs || [])) {
      if (d.realizedR == null || !d.closedAt) continue;
      const spec = FUTURES_PROP_HIGH_WR_V1_SPECS[d.modelId] || {};
      allTrades.push({
        sym: d.symbol,
        year,
        modelId: d.modelId,
        dir: d.dir,
        weight: spec.weight ?? 1.0,
        realizedR: Number(d.realizedR),
        entry: Number(d.filledPrice ?? d.entryPrice ?? d.levelDetails?.entry ?? 0),
        sl: Number(d.initialSlPrice ?? d.slPrice ?? 0),
        tp: Number(d.tpPrice ?? 0),
        filledAt: d.filledAt,
        closedAt: d.closedAt,
        closeReason: d.closeReason || d.status || '',
        status: d.status || '',
      });
    }
  }

  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  const wSum = summarize(allTrades, 0.04, true);
  const months = modeArg === 'is' ? 36.0 : 22.6;

  console.log(`\n=====================================================================================`);
  console.log(`${modeArg.toUpperCase()} DT (1m) | exact=${exactRestingFills} (${sec}s) | HW6_CLEAN (High-WR 0.9R-1.0R + 0.72R BE)`);
  console.log(`TOTAL : N=${wSum.N} (${(wSum.N / months).toFixed(1)}/mo) NonL=${wSum.nonLoss}% BigW=${wSum.bigWin}% FL=${wSum.fullLoss}% Net04=${wSum.Net04 >= 0 ? '+' : ''}${wSum.Net04}R PF=${wSum.PF} t=${wSum.t >= 0 ? '+' : ''}${wSum.t} DD=${wSum.DD}R Net08=${wSum.Net08 >= 0 ? '+' : ''}${wSum.Net08}R | B/S=${wSum.B}/${wSum.S} | EOD%=${wSum.eodPct}% MaxH=${wSum.maxHoldH}h (>16h=${wSum.over16h})`);
  console.log(`-------------------------------------------------------------------------------------`);

  for (const id of LOCKED_FUTURES_PROP_HIGH_WR_V1_IDS) {
    const sub = allTrades.filter((t) => t.modelId === id);
    const ms = summarize(sub, 0.04, false);
    const ys = years.map((y) => {
      const yNet = summarize(sub.filter((t) => t.year === y), 0.04, false).Net04;
      return `${y}:${yNet >= 0 ? '+' : ''}${yNet}R`;
    }).join('  ');
    console.log(`  ${id.padEnd(16)} | N=${String(ms.N).padStart(3)} NonL=${String(ms.nonLoss).padStart(4)}% FL=${String(ms.fullLoss).padStart(4)}% Net04=${(ms.Net04 >= 0 ? '+' : '') + ms.Net04}R PF=${ms.PF} DD=${ms.DD}R MaxH=${ms.maxHoldH}h | ${ys}`);
  }
  for (const y of years) {
    const ys = summarize(allTrades.filter((t) => t.year === y), 0.04, true);
    console.log(`  YEAR ${y}: N=${ys.N} NonL=${ys.nonLoss}% FL=${ys.fullLoss}% Net04=${ys.Net04 >= 0 ? '+' : ''}${ys.Net04}R PF=${ys.PF} DD=${ys.DD}R B/S=${ys.B}/${ys.S}`);
  }
  return allTrades;
}

const years = modeArg === 'is' ? [2022, 2023, 2024] : [2025, 2026];
const tradesF = await runYears(years, false);
const tradesT = await runYears(years, true);

const outFile = path.join(SCRATCH_DIR, `dt_futures_prop_high_wr_v1_${modeArg}_trades.json`);
fs.writeFileSync(outFile, JSON.stringify({ mode: modeArg, years, exactFalse: tradesF, exactTrue: tradesT }, null, 2));
console.log(`\nSaved DT trades -> ${outFile}`, modeArg === 'is' ? '(READY FOR IS PROP AUDIT)' : '(BLIND OOS COMPLETE)');
