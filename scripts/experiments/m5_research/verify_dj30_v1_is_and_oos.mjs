/**
 * verify_dj30_v1_is_and_oos.mjs
 *
 * Canonical Digital Twin Replay Runner (Rule 1.8) for Locked DJ30 V1 Candidate (`dj30_14ny_flow_bidir`):
 *   --mode=is   -> Runs strictly 2021-2024 In-Sample (1m exact, exactT & exactF, -0.04R & -0.08R)
 *   --mode=oos  -> Single-shot Blind OOS 2025-2026 (22.6m) ONLY after IS verification locks cleanly!
 */
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { getEetDayOfWeek, getTradingDayKey } from '../../../lib/time.js';
import { DJ30_V1_MODEL_IDS, Dj30V1State, evaluateDj30V1 } from './strategies_dj30_v1.js';

const SCRATCH = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;

function mapBar(b) {
  const t = Number(b.t ?? b.time);
  return {
    t, time: t,
    open: Number(b.o ?? b.open), high: Number(b.h ?? b.high),
    low: Number(b.l ?? b.low), close: Number(b.c ?? b.close),
    volume: Number(b.v ?? b.volume ?? 1), closed: true, timestampSemantics: 'UTC_INSTANT',
  };
}

function load1mYear(year) {
  const fp = year <= 2021
    ? path.join(SCRATCH, `dj30_1m_${year}.json`)
    : path.resolve(`tick-data/DJ30/dj30_1m_${year}.json`);
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const arr = Array.isArray(raw) ? raw : raw.bars || [];
  return arr.map(mapBar).sort((a, b) => a.t - b.t);
}

function buildEetDailyBars(m15) {
  const eetDays = [];
  let cur = null;
  for (const b of m15) {
    const dk = getTradingDayKey(b.t);
    const dow = getEetDayOfWeek(b.t);
    if (dow === 0 || dow === 6) continue;
    if (!cur || cur.dayKey !== dk) {
      if (cur) eetDays.push({ ...cur, closeTime: b.t });
      cur = { dayKey: dk, t: b.t, time: b.t, open: b.open, high: b.high, low: b.low, close: b.close, v: b.volume || 1 };
    } else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
    }
  }
  if (cur) eetDays.push({ ...cur, closeTime: cur.t + 86400 });
  return eetDays;
}

function loadPre(year) {
  const warm = load1mYear(year - 1);
  const curr = load1mYear(year);
  const firstT = curr[0].t;
  const all1m = [...warm.filter((b) => b.t < firstT), ...curr];
  const m5 = resampleBars(curr, 300);
  const m15 = resampleBars(all1m, 900);
  const h1 = resampleBars(all1m, 3600);
  const h4 = resampleBars(all1m, 14400);
  const eetD1 = buildEetDailyBars(m15);
  const spec = KNOWN_ASSET_SPECS.DJ30;
  return {
    activeSymbols: ['DJ30'],
    masterFrames: { DJ30: { M5: m5, M15: m15, M30: [], H1: h1, H4: h4, D1: eetD1 } },
    barMaps: { DJ30: new Map(curr.map((b) => [b.t, b])) },
    paperSpecs: { DJ30: { ...spec, symbol: 'DJ30', volume_min: 0.1, volume_max: 100.0, volume_step: 0.1 } },
    startDate: `${year}-01-02T00:00:00Z`,
    endDate: new Date((curr[curr.length - 1].t - 60) * 1000).toISOString(),
  };
}

function advanceClosedIdx(arr, curIdx, cc, tfSec, useCloseTime = false) {
  let idx = curIdx;
  while (idx + 1 < arr.length) {
    const b = arr[idx + 1];
    const ct = useCloseTime ? b.closeTime : (b.t + tfSec);
    if (ct <= cc) idx++;
    else break;
  }
  return idx;
}

async function runPass(year, pre, exactResting) {
  const { M15: m15, H1: h1, D1: d1 } = pre.masterFrames.DJ30;
  const state = new Dj30V1State('DJ30', pre.paperSpecs.DJ30.digits, pre.paperSpecs.DJ30.spread);
  let m15j = -1, h1j = -1, d1j = -1;
  const res = await runDigitalTwinReplay({
    symbols: ['DJ30'],
    startDate: pre.startDate,
    endDate: pre.endDate,
    preloadedData: pre,
    initialBalance: 100000,
    configOverrides: {
      quietReplay: true,
      allowAllActiveSlots: true,
      scanStepSec: 300,
      singleTradePerModelPerSymbol: true,
      singleTradePerSymbol: false,
      maxConcurrentPerSymbol: 3,
      exactRestingFills: exactResting,
      skipMicroBarWickCheck: true,
      skipMitigatedFriction: true,
      usePropPartialExits: false,
      retailTrapMaxTp1RR: 999,
      breakevenTriggerR: 999,
      intradayCloseMinutesEet: 0,
      enableHalfRiskCushion: false,
      enforceSymbolSessions: false,
      maxDailyLossPct: 100,
      vetoExcessiveFriction: true,
      maxSpreadToRisk: 0.25,
      enabledModels: Object.fromEntries(DJ30_V1_MODEL_IDS.map((id) => [id, true])),
      experimentalScanUniverse: ({ now, masterFrames }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        m15j = advanceClosedIdx(m15, m15j, cc, 900, false);
        h1j = advanceClosedIdx(h1, h1j, cc, 3600, false);
        d1j = advanceClosedIdx(d1, d1j, cc, 86400, true);
        const primeSetups = evaluateDj30V1({
          sym: 'DJ30',
          master: masterFrames.DJ30,
          indices: { m15Idx: m15j, h1Idx: h1j, d1Idx: d1j },
          state,
          closeCutoff: cc,
        });
        return { ok: true, primeSetups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  return {
    partialExitSkipCount: res.partialExitSkipCount || 0,
    trades: (res.rawDocs || []).filter((d) => d.realizedR != null && d.closedAt).map((d) => ({
      sym: 'DJ30',
      year,
      modelId: d.modelId,
      dir: d.dir,
      realizedR: Number(d.realizedR),
      entryPrice: Number(d.filledPrice ?? d.entryPrice ?? d.levelDetails?.entry ?? 0),
      slPrice: Number(d.initialSlPrice ?? d.slPrice ?? 0),
      tpPrice: Number(d.tpPrice ?? 0),
      filledAt: d.filledAt,
      closedAt: d.closedAt,
      closeReason: d.closeReason || d.status || '',
    })),
  };
}

function summarize(trades, comm = 0.04) {
  const s = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0;
  const rs = [];
  for (const t of s) {
    const r = t.realizedR - comm;
    rs.push(r);
    cum += r; if (cum > pk) pk = cum; if (pk - cum > dd) dd = pk - cum;
    if (r > 0.05) { w++; gw += r; } else { l++; gl += -r; }
  }
  const n = rs.length;
  const mean = n ? cum / n : 0;
  const sd = n > 1 ? Math.sqrt(rs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 1;
  const tstat = n > 1 && sd > 0 ? (mean / sd) * Math.sqrt(n) : 0;
  return { n, wr: n ? +(w * 100 / n).toFixed(1) : 0, netR: +cum.toFixed(2), pf: gl ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0), dd: +dd.toFixed(2), t: +tstat.toFixed(2) };
}

async function runWorker() {
  const year = Number(process.env.DJ_YEAR);
  const t0 = Date.now();
  const pre = loadPre(year);
  const rT = await runPass(year, pre, true);
  const rF = await runPass(year, pre, false);
  process.send({ year, rT, rF, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord(mode) {
  const years = mode === 'oos' ? [2025, 2026] : [2021, 2022, 2023, 2024];
  const scriptPath = fileURLToPath(import.meta.url);
  const rows = await Promise.all(years.map((year) => new Promise((resolve, reject) => {
    const child = fork(scriptPath, [], { env: { ...process.env, DJ_WORKER: '1', DJ_YEAR: String(year) } });
    child.on('message', resolve);
    child.on('exit', (c) => { if (c !== 0) reject(new Error(`worker ${year} exited ${c}`)); });
  })));
  rows.sort((a, b) => a.year - b.year);

  const label = mode === 'oos' ? 'BLIND OOS (2025-2026)' : 'IN-SAMPLE DT (2021-2024)';
  console.log(`\n=== DJ30_V1 CANONICAL DIGITAL TWIN: ${label} | exactF & exactT | -0.04R & -0.08R ===`);
  for (const r of rows) {
    console.log(`  Year ${r.year} (${r.sec}s) | skips=(F:${r.rF.partialExitSkipCount}, T:${r.rT.partialExitSkipCount}) | F: N=${r.rF.trades.length} Net04=${summarize(r.rF.trades,0.04).netR} PF=${summarize(r.rF.trades,0.04).pf} | T: Net04=${summarize(r.rT.trades,0.04).netR} PF=${summarize(r.rT.trades,0.04).pf}`);
  }

  for (const [mName, key] of [['exactF', 'rF'], ['exactT', 'rT']]) {
    const all = rows.flatMap((r) => r[key].trades);
    const buys = all.filter((t) => t.dir === 1);
    const sells = all.filter((t) => t.dir === -1);
    const s04 = summarize(all, 0.04), s08 = summarize(all, 0.08);
    const b04 = summarize(buys, 0.04), b08 = summarize(buys, 0.08);
    const sl04 = summarize(sells, 0.04), sl08 = summarize(sells, 0.08);
    console.log(`\n  [${mName}] ALL BIDIR : N=${s04.n} WR=${s04.wr}% Net04=${s04.netR}R PF=${s04.pf} t=${s04.t} DD=${s04.dd}R Net08=${s08.netR}R (PF08=${s08.pf})`);
    console.log(`  [${mName}] LONG ONLY : N=${b04.n} WR=${b04.wr}% Net04=${b04.netR}R PF=${b04.pf} t=${b04.t} DD=${b04.dd}R Net08=${b08.netR}R`);
    console.log(`  [${mName}] SHORT ONLY: N=${sl04.n} WR=${sl04.wr}% Net04=${sl04.netR}R PF=${sl04.pf} t=${sl04.t} DD=${sl04.dd}R Net08=${sl08.netR}R`);
    for (const r of rows) {
      const yAll = summarize(r[key].trades, 0.04);
      const yB = summarize(r[key].trades.filter((t) => t.dir === 1), 0.04);
      const yS = summarize(r[key].trades.filter((t) => t.dir === -1), 0.04);
      console.log(`    ${r.year}: ALL ${yAll.n}t ${yAll.netR>=0?'+':''}${yAll.netR}R PF=${yAll.pf} | L ${yB.n}t ${yB.netR>=0?'+':''}${yB.netR}R | S ${yS.n}t ${yS.netR>=0?'+':''}${yS.netR}R`);
    }
  }

  const outFp = path.join(SCRATCH, `dj30_v1_dt_${mode}.json`);
  fs.writeFileSync(outFp, JSON.stringify({ mode, rows }, null, 2));
  console.log(`\nSaved ${outFp}`);
}

if (process.env.DJ_WORKER === '1') runWorker().catch((e) => { console.error(e); process.exit(1); });
else {
  const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'is';
  runCoord(modeArg).catch((e) => { console.error(e); process.exit(1); });
}
