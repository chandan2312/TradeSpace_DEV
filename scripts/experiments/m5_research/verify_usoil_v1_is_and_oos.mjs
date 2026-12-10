/**
 * verify_usoil_v1_is_and_oos.mjs
 *
 * Canonical Digital Twin Replay Runner (Rule 1.8) for USOIL V1:
 *   --mode=is  [--model=usoil_13ny_d1dn_rsi2_long|usoil_01ny_d1dn_rsi2_long]
 *              Strictly 2021-2024 In-Sample (1m exactT & exactF, -0.04R & -0.08R).
 *   --mode=oos [--model=...]
 *              Single-shot Blind OOS 2025-2026 ONLY after IS verification freezes!
 */
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resampleBars, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { getEetDayOfWeek, getTradingDayKey } from '../../../lib/time.js';
import { USOIL_V1_MODEL_IDS, UsoilV1State, evaluateUsoilV1 } from './strategies_usoil_v1.js';

const SCRATCH = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;

const USOIL_SPEC = {
  symbol: 'USOIL',
  digits: 3,
  point: 0.001,
  trade_tick_size: 0.01,
  trade_tick_value: 1.0,
  trade_tick_value_loss: 1.0,
  trade_contract_size: 100,
  volume_min: 0.01,
  volume_max: 50.0,
  volume_step: 0.01,
  spread: 0.04,
};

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
  const fp = path.join(SCRATCH, `usoil_1m_${year}.json`);
  if (!fs.existsSync(fp)) return [];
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
  if (!curr.length) throw new Error(`Missing usoil_1m_${year}.json`);
  const firstT = curr[0].t;
  const all1m = [...warm.filter((b) => b.t < firstT), ...curr];
  const m5 = resampleBars(curr, 300);
  const m15 = resampleBars(all1m, 900);
  const h1 = resampleBars(all1m, 3600);
  const h4 = resampleBars(all1m, 14400);
  const eetD1 = buildEetDailyBars(m15);
  return {
    activeSymbols: ['USOIL'],
    masterFrames: { USOIL: { M5: m5, M15: m15, M30: [], H1: h1, H4: h4, D1: eetD1 } },
    barMaps: { USOIL: new Map(curr.map((b) => [b.t, b])) },
    paperSpecs: { USOIL: { ...USOIL_SPEC } },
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

async function runPass(year, pre, exactResting, modelId) {
  const { M15: m15, H1: h1, D1: d1 } = pre.masterFrames.USOIL;
  const state = new UsoilV1State('USOIL', pre.paperSpecs.USOIL.digits, pre.paperSpecs.USOIL.spread, modelId);
  let m15j = -1, h1j = -1, d1j = -1;
  const res = await runDigitalTwinReplay({
    symbols: ['USOIL'],
    startDate: pre.startDate,
    endDate: pre.endDate,
    preloadedData: pre,
    initialBalance: 100000,
    configOverrides: {
      quietReplay: true,
      allowAllActiveSlots: true,
      scanStepSec: 300,
      singleTradePerModelPerSymbol: true,
      singleTradePerSymbol: true,
      maxConcurrentPerSymbol: 1,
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
      enabledModels: Object.fromEntries(USOIL_V1_MODEL_IDS.map((id) => [id, id === modelId])),
      experimentalScanUniverse: ({ now, masterFrames }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        m15j = advanceClosedIdx(m15, m15j, cc, 900, false);
        h1j = advanceClosedIdx(h1, h1j, cc, 3600, false);
        d1j = advanceClosedIdx(d1, d1j, cc, 86400, true);
        const primeSetups = evaluateUsoilV1({
          sym: 'USOIL',
          master: masterFrames.USOIL,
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
      sym: 'USOIL',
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
  let gw = 0, gl = 0, w = 0, cum = 0, pk = 0, dd = 0;
  const rs = [];
  for (const t of s) {
    const r = t.realizedR - comm;
    rs.push(r);
    cum += r; if (cum > pk) pk = cum; if (pk - cum > dd) dd = pk - cum;
    if (r > 0.05) { w++; gw += r; } else { gl += -r; }
  }
  const n = rs.length;
  const mean = n ? cum / n : 0;
  const sd = n > 1 ? Math.sqrt(rs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 1;
  const tstat = n > 1 && sd > 0 ? (mean / sd) * Math.sqrt(n) : 0;
  return { n, wr: n ? +(w * 100 / n).toFixed(1) : 0, netR: +cum.toFixed(2), pf: gl ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0), dd: +dd.toFixed(2), t: +tstat.toFixed(2) };
}

async function runWorker() {
  const year = Number(process.env.OIL_YEAR);
  const modelId = process.env.OIL_MODEL || 'usoil_13ny_d1dn_rsi2_long';
  const t0 = Date.now();
  const pre = loadPre(year);
  const rT = await runPass(year, pre, true, modelId);
  const rF = await runPass(year, pre, false, modelId);
  process.send({ year, rT, rF, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord(mode, modelId) {
  const years = mode === 'oos' ? [2025, 2026] : [2021, 2022, 2023, 2024];
  const scriptPath = fileURLToPath(import.meta.url);
  const rows = await Promise.all(years.map((year) => new Promise((resolve, reject) => {
    const child = fork(scriptPath, [], { env: { ...process.env, OIL_WORKER: '1', OIL_YEAR: String(year), OIL_MODEL: modelId } });
    child.on('message', resolve);
    child.on('exit', (c) => { if (c !== 0) reject(new Error(`worker ${year} exited ${c}`)); });
  })));
  rows.sort((a, b) => a.year - b.year);

  const label = mode === 'oos' ? 'BLIND OOS (2025-2026)' : 'IN-SAMPLE DT (2021-2024)';
  console.log(`\n=== USOIL_V1 (${modelId}) CANONICAL DIGITAL TWIN: ${label} | exactF & exactT | -0.04R & -0.08R ===`);
  for (const r of rows) {
    console.log(`  Year ${r.year} (${r.sec}s) | skips=(F:${r.rF.partialExitSkipCount}, T:${r.rT.partialExitSkipCount}) | F: N=${r.rF.trades.length} Net04=${summarize(r.rF.trades,0.04).netR} PF=${summarize(r.rF.trades,0.04).pf} | T: Net04=${summarize(r.rT.trades,0.04).netR} PF=${summarize(r.rT.trades,0.04).pf}`);
  }

  for (const [mName, key] of [['exactF', 'rF'], ['exactT', 'rT']]) {
    const allTr = rows.flatMap((r) => r[key].trades);
    const s04 = summarize(allTr, 0.04);
    const s08 = summarize(allTr, 0.08);
    const yrPos = rows.filter((r) => summarize(r[key].trades, 0.04).netR > 0).length;
    const yrStr = rows.map((r) => `${r.year}:${summarize(r[key].trades, 0.04).netR >= 0 ? '+' : ''}${summarize(r[key].trades, 0.04).netR}`).join(' ');
    console.log(`  ${mName} COMBINED: N=${s04.n} WR=${s04.wr}% | -0.04R Net=${s04.netR >= 0 ? '+' : ''}${s04.netR}R PF=${s04.pf} DD=${s04.dd}R t=${s04.t} | -0.08R Net=${s08.netR >= 0 ? '+' : ''}${s08.netR}R PF=${s08.pf} | Yrs+:${yrPos}/${rows.length} [${yrStr}]`);
  }
  const outPath = path.join(SCRATCH, `usoil_${modelId}_${mode}.json`);
  fs.writeFileSync(outPath, JSON.stringify({ modelId, mode, rows }, null, 2));
  console.log(`Saved: ${outPath}`);
}

if (process.env.OIL_WORKER === '1') {
  runWorker().catch((e) => { console.error(e); process.exit(1); });
} else {
  const modeArg = process.argv.find((a) => a.startsWith('--mode=')) || '--mode=is';
  const modelArg = process.argv.find((a) => a.startsWith('--model=')) || '--model=usoil_13ny_d1dn_rsi2_long';
  const mode = modeArg.split('=')[1];
  const modelId = modelArg.split('=')[1];
  runCoord(mode, modelId).catch((e) => { console.error(e); process.exit(1); });
}
