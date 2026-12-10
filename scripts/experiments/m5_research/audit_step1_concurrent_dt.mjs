/**
 * audit_step1_concurrent_dt.mjs
 *
 * TRUE CONCURRENT DIGITAL TWIN VERIFICATION (2018-2026: 9 Years Continuous IS + Blind OOS):
 *   1. LIVE XAU_5 (XG1..XG5 directly via lib/autonomous/portfolioModels.js evaluatePortfolioModelsForSymbol)
 *      under maxConcurrentPerSymbol: 5
 *   2. UPGRADED XAU_7 (XAU_5 + xau_h1_pdhl_2bar_acc_br2 + xau_h1_wk_low_swp_long)
 *      under maxConcurrentPerSymbol: 7
 * Tests BOTH exactRestingFills=true (exactT) and exactRestingFills=false (exactF) using real 1m XAUUSD bars
 * and strict Rule-1.7 Europe/Athens D1 daily candles.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  KNOWN_ASSET_SPECS,
  resampleBars,
  runDigitalTwinReplay,
} from './experimental_replayDriver.js';
import {
  evaluatePortfolioModelsForSymbol,
  PORTFOLIO_MODEL_IDS,
} from '../../../lib/autonomous/portfolioModels.js';
import { getEetDayOfWeek, getTradingDayKey } from '../../../lib/time.js';
import {
  AddonPortfolioState,
  evaluatePortfolioV2Addons,
} from './strategies_portfolio_v2_addons.js';

const SCRATCH = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;
const OUT_JSON = path.join(SCRATCH, 'xau5_vs_xau7_concurrent_2018_2026.json');
const LOG_PATH = path.join(SCRATCH, 'out_step1_xau_concurrent_dt.txt');

const YEARS = [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const XAU5_IDS = ['xau_h1_3bar_pb', 'xau_h4_don10_bo', 'xau_comex_1545_wide', 'xau_d1_rsi2_long', 'xau_h1_don10_bull_br22'];
const ADDON_IDS = ['xau_h1_pdhl_2bar_acc_br2', 'xau_h1_wk_low_swp_long'];

function resolve1mFile(year) {
  if (year === 2017) return path.join(SCRATCH, 'xauusd_1m_2017_q4.json');
  if (year <= 2021) return path.join(SCRATCH, `xauusd_1m_${year}.json`);
  return path.resolve(`tick-data/XAUUSD/xauusd_1m_${year}.json`);
}

function load1mYear(year) {
  const fp = resolve1mFile(year);
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const arr = Array.isArray(raw) ? raw : raw.bars || [];
  return arr.map((b) => {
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
  }).sort((a, b) => a.t - b.t);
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

function buildYearPreload(year) {
  const warmBars = load1mYear(year - 1);
  const currBars = load1mYear(year);
  const firstCurrT = currBars[0].t;
  const all1m = [...warmBars.filter((b) => b.t < firstCurrT), ...currBars];

  const m5 = resampleBars(currBars, 300);
  const m15 = resampleBars(all1m, 900);
  const h1 = resampleBars(all1m, 3600);
  const h4 = resampleBars(all1m, 14400);
  const eetD1 = buildEetDailyBars(m15);

  const spec = KNOWN_ASSET_SPECS.XAUUSD;
  const paperSpec = {
    ...spec,
    symbol: 'XAUUSD',
    volume_min: 0.01,
    volume_max: 100.0,
    volume_step: 0.01,
    trade_contract_size: spec.trade_contract_size || 100,
  };

  return {
    activeSymbols: ['XAUUSD'],
    masterFrames: {
      XAUUSD: { M5: m5, M15: m15, M30: [], H1: h1, H4: h4, D1: eetD1 },
    },
    barMaps: { XAUUSD: new Map(currBars.map((b) => [b.t, b])) },
    paperSpecs: { XAUUSD: paperSpec },
    startDate: `${year}-01-02T00:00:00Z`,
    endDate: new Date((currBars[currBars.length - 1].t - 60) * 1000).toISOString(),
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

async function runSinglePass(year, pre, { exactRestingFills, includeAddons }) {
  const spec = pre.paperSpecs.XAUUSD;
  const { M15: m15, H1: h1, H4: h4, D1: d1 } = pre.masterFrames.XAUUSD;
  const stagedHistory = [];
  const addonState = includeAddons ? new AddonPortfolioState('XAUUSD', spec.digits, spec.spread) : null;

  const pmMap = Object.fromEntries(PORTFOLIO_MODEL_IDS.map((id) => [id, XAU5_IDS.includes(id)]));
  const pmCfg = {
    strategyProfile: 'recommended_3asset',
    portfolioUniverse: ['XAUUSD'],
    portfolioModels: pmMap,
    paperSymbolSpecs: { XAUUSD: spec },
  };

  let m15j = -1, h1j = -1, h4j = -1, d1j = -1;

  const scanner = async ({ now }) => {
    const cc = Math.floor(now / 1000);
    m15j = advanceClosedIdx(m15, m15j, cc, 900, false);
    h1j = advanceClosedIdx(h1, h1j, cc, 3600, false);
    h4j = advanceClosedIdx(h4, h4j, cc, 14400, false);
    d1j = advanceClosedIdx(d1, d1j, cc, 86400, true);
    if (m15j < 60 || h1j < 51 || h4j < 51 || d1j < 52) {
      return { primeSetups: [], totalScanned: 1 };
    }

    const framesSlice = {
      D1: d1.slice(Math.max(0, d1j - 229), d1j + 1),
      H4: h4.slice(Math.max(0, h4j - 189), h4j + 1).map((b) => ({ ...b, closeTime: b.t + 14400 })),
      H1: h1.slice(Math.max(0, h1j - 169), h1j + 1).map((b) => ({ ...b, closeTime: b.t + 3600 })),
      M15: m15.slice(Math.max(0, m15j - 199), m15j + 1).map((b) => ({ ...b, closeTime: b.t + 900 })),
    };

    const prodRes = evaluatePortfolioModelsForSymbol({
      symbol: 'XAUUSD',
      frames: framesSlice,
      gathered: { spec, currentPrice: m15[m15j].close },
      cfg: pmCfg,
      now,
      recentTrades: stagedHistory.slice(-120),
      enforceRecency: true,
    });
    const primeSetups = [...(prodRes?.setups || [])];
    for (const s of primeSetups) {
      stagedHistory.push({
        symbol: 'XAUUSD',
        modelId: s.stagedLevel.modelId,
        createdAt: new Date(now),
        levelDetails: s.stagedLevel,
        evidence: s.stagedLevel.evidence,
      });
    }

    if (includeAddons && addonState) {
      const addonSetups = evaluatePortfolioV2Addons({
        sym: 'XAUUSD',
        master: { M15: m15, H1: h1, H4: h4, D1: d1 },
        indices: { m15Idx: m15j, h1Idx: h1j, h4Idx: h4j, d1Idx: d1j },
        state: addonState,
        closeCutoff: cc,
        enabledIds: ADDON_IDS,
      });
      for (const s of addonSetups) {
        s.stagedLevel.respectCustomTargets = true;
        s.stagedLevel.evidence = {
          ...(s.stagedLevel.evidence || {}),
          portfolioModel: true,
          respectCustomTargets: true,
        };
        primeSetups.push(s);
      }
    }

    return { primeSetups, totalScanned: 1 };
  };

  const maxSlots = includeAddons ? 7 : 5;
  const res = await runDigitalTwinReplay({
    symbols: ['XAUUSD'],
    startDate: pre.startDate,
    endDate: pre.endDate,
    preloadedData: pre,
    initialBalance: 100000,
    onProgress: () => {},
    configOverrides: {
      quietReplay: true,
      scanStepSec: 900,
      allowAllActiveSlots: true,
      enforceSymbolSessions: false,
      exactRestingFills,
      singleTradePerModelPerSymbol: true,
      singleTradePerSymbol: false,
      maxConcurrentPerSymbol: maxSlots,
      maxConcurrentTrades: maxSlots + 3,
      exhaustedIdeaScope: 'none',
      enforceDollarRiskCaps: false,
      maxDailyLossR: 999,
      riskPerTradePct: 1.0,
      allowMinLotFallback: true,
      vetoExcessiveFriction: false,
      skipMicroBarWickCheck: true,
      skipMitigatedFriction: true,
      skipPropTargetResolver: true,
      usePropPartialExits: false,
      enableHalfRiskCushion: false,
      propBreakevenAtR: 999,
      breakevenTriggerR: 999,
      respectPortfolioTargets: true,
      experimentalScanUniverse: scanner,
    },
  });

  const partialSkips = (res.rawDocs || []).reduce(
    (acc, d) => acc + (d.events || []).filter((e) => e.type === 'PARTIAL_SKIP').length,
    0
  );
  const trades = (res.trades || []).map((t) => ({
    year,
    sym: 'XAUUSD',
    modelId: t.modelId,
    dir: t.dir,
    entryPrice: t.entryPrice,
    slPrice: t.slPrice,
    tpPrice: t.tpPrice,
    realizedR: Number(t.realizedR || 0),
    filledAt: t.filledAt,
    closedAt: t.closedAt || t.updatedAt || t.filledAt,
  }));
  return { trades, partialSkips, stagedCount: res.meta?.stagedCount || 0 };
}

function summarize(trades, comm = 0.04) {
  if (!trades.length) return { N: 0, WR: 0, Net: 0, PF: 0, t: 0, DD: 0, Net08: 0 };
  const s = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  const net = s.map((t) => t.realizedR - comm);
  const r08 = s.map((t) => t.realizedR - 0.08);
  let w = 0, gw = 0, gl = 0, pk = 0, cum = 0, dd = 0;
  for (const r of net) {
    if (r > 0.1) w++;
    if (r > 0) gw += r; else gl += Math.abs(r);
    cum += r;
    if (cum > pk) pk = cum;
    if (pk - cum > dd) dd = pk - cum;
  }
  const n = net.length, mean = cum / n;
  const sd = n > 1 ? Math.sqrt(net.reduce((acc, x) => acc + (x - mean) ** 2, 0) / (n - 1)) : 0;
  return {
    N: n,
    WR: Number(((w / n) * 100).toFixed(1)),
    Net: Number(cum.toFixed(2)),
    PF: Number((gl > 0 ? gw / gl : 99).toFixed(2)),
    t: Number((sd > 0 ? mean / (sd / Math.sqrt(n)) : 0).toFixed(2)),
    DD: Number(dd.toFixed(2)),
    Net08: Number(r08.reduce((a, b) => a + b, 0).toFixed(2)),
  };
}

async function runWorker() {
  const year = Number(process.env.W_YEAR);
  const t0 = Date.now();
  const pre = buildYearPreload(year);
  const x5T = await runSinglePass(year, pre, { exactRestingFills: true, includeAddons: false });
  const x5F = await runSinglePass(year, pre, { exactRestingFills: false, includeAddons: false });
  const x7T = await runSinglePass(year, pre, { exactRestingFills: true, includeAddons: true });
  const x7F = await runSinglePass(year, pre, { exactRestingFills: false, includeAddons: true });
  process.send({ year, x5T, x5F, x7T, x7F, sec: Number(((Date.now() - t0) / 1000).toFixed(1)) });
}

async function runCoord() {
  fs.writeFileSync(LOG_PATH, '');
  const log = (msg = '') => { console.log(msg); fs.appendFileSync(LOG_PATH, msg + '\n'); };
  log('=== CONCURRENT XAU_5 vs XAU_7 DIGITAL TWIN AUDIT (2018-2026 | exactT & exactF | -0.04R & -0.08R) ===');
  const scriptPath = fileURLToPath(import.meta.url);
  const rows = [];
  let idx = 0;

  const spawnNext = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= YEARS.length) return resolve();
      const y = YEARS[idx++];
      let msg = null;
      const child = fork(scriptPath, [], {
        env: { ...process.env, W_MODE: '1', W_YEAR: String(y) },
        execArgv: ['--max-old-space-size=900'],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });
      child.on('message', (m) => { msg = m; });
      child.stderr.on('data', (d) => { const txt = d.toString().trim(); if (txt) console.error(`[${y}]`, txt); });
      child.on('exit', (code) => {
        if (code !== 0 || !msg) return reject(new Error(`Year ${y} exited ${code}`));
        rows.push(msg);
        log(`  done ${y} (${msg.sec}s) | X5_F=${msg.x5F.trades.length}t X7_F=${msg.x7F.trades.length}t skips=(${msg.x5F.partialSkips},${msg.x7F.partialSkips})`);
        next();
      });
    };
    next();
  });

  await Promise.all([spawnNext(), spawnNext(), spawnNext()]);
  rows.sort((a, b) => a.year - b.year);
  fs.writeFileSync(OUT_JSON, JSON.stringify({ rows }, null, 2));

  for (const [cfgName, key] of [['XAU_5 LIVE (exactF)', 'x5F'], ['XAU_5 LIVE (exactT)', 'x5T'], ['XAU_7 CONCURRENT (exactF)', 'x7F'], ['XAU_7 CONCURRENT (exactT)', 'x7T']]) {
    const all = rows.flatMap((r) => r[key].trades);
    const isT = all.filter((t) => t.year <= 2024);
    const oosT = all.filter((t) => t.year >= 2025);
    log(`\n==================== ${cfgName} ====================`);
    for (const [lbl, set, mos] of [['IS 2018-24', isT, 84.0], ['Blind OOS 2025-26', oosT, 22.6], ['FULL 2018-26', all, 106.6]]) {
      const s = summarize(set);
      log(`  ${lbl.padEnd(18)}: N=${String(s.N).padStart(4)} (${(s.N/mos).toFixed(1)}/m) WR=${s.WR}% Net04=${s.Net>=0?'+':''}${s.Net}R PF=${s.PF} t=${s.t>=0?'+':''}${s.t} DD=${s.DD}R Net08=${s.Net08>=0?'+':''}${s.Net08}R`);
    }
    const yStr = YEARS.map((y) => {
      const ys = summarize(all.filter((t) => t.year === y));
      return `${y}:${ys.Net>=0?'+':''}${ys.Net.toFixed(1)}(${ys.N})`;
    }).join(' ');
    log(`  Years: ${yStr}`);
    if (key.endsWith('F')) {
      log('  Per-Model (9y Full | OOS 25-26):');
      for (const mid of [...XAU5_IDS, ...(key.startsWith('x7') ? ADDON_IDS : [])]) {
        const sAll = summarize(all.filter((t) => t.modelId === mid));
        const sOos = summarize(oosT.filter((t) => t.modelId === mid));
        log(`    ${mid.padEnd(24)} | 9y: N=${String(sAll.N).padStart(3)} WR=${String(sAll.WR).padStart(4)}% Net04=${sAll.Net>=0?'+':''}${sAll.Net.toFixed(1)}R PF=${sAll.PF.toFixed(2)} | OOS: N=${String(sOos.N).padStart(2)} WR=${String(sOos.WR).padStart(4)}% Net04=${sOos.Net>=0?'+':''}${sOos.Net.toFixed(1)}R PF=${sOos.PF.toFixed(2)}`);
      }
    }
  }
}

if (process.env.W_MODE === '1') runWorker().catch((e) => { console.error(e); process.exit(1); });
else runCoord().catch((e) => { console.error(e); process.exit(1); });
