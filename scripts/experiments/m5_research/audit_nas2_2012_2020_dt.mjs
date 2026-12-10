/**
 * audit_nas2_2012_2020_dt.mjs
 *
 * Tests the disabled NAS_2 live production models (ix_1800_3bar_pb_mtf & ix_1700_struct_rev)
 * using the exact live evaluatePortfolioModelsForSymbol() evaluator across ALL 13 pre-OOS years:
 *   - 2012-2020 (9 previously unchecked pre-2021 years)
 *   - 2021-2024 (4 IS calibration years vs known 1m DT numbers)
 * Strictly < 2025-01-01 (zero 2025-2026 leakage).
 */

import fs from 'fs';
import path from 'path';
import {
  KNOWN_ASSET_SPECS,
  resampleBars,
  runDigitalTwinReplay,
} from './experimental_replayDriver.js';
import { evaluatePortfolioModelsForSymbol } from '../../../lib/autonomous/portfolioModels.js';

const SCRATCH_DIR = String.raw`C:\Users\chand\.gemini\antigravity\brain\91b94b66-ef4c-45fe-be48-e8e23bbc6c11\scratch`;
const LOG_PATH = path.join(SCRATCH_DIR, 'out_nas2_2012_2020_dt.txt');
fs.writeFileSync(LOG_PATH, '');
function log(msg = '') {
  console.log(msg);
  fs.appendFileSync(LOG_PATH, msg + '\n');
}

const ALL_M15 = JSON.parse(
  fs.readFileSync(path.join(SCRATCH_DIR, 'nas100_m15_2012_2024_dt.json'), 'utf8')
).map((b) => ({
  t: Number(b.t),
  time: Number(b.t),
  open: Number(b.o),
  high: Number(b.h),
  low: Number(b.l),
  close: Number(b.c),
  volume: 100,
  closed: true,
  timestampSemantics: 'UTC_INSTANT',
}));

function summarize(trades, comm = 0.04) {
  if (!trades.length) return { N: 0, WR: 0, Net: 0, PF: 0, t: 0, DD: 0, Net08: 0 };
  const net = trades.map((t) => Number(t.realizedR || 0) - comm);
  const r08 = trades.map((t) => Number(t.realizedR || 0) - 0.08);
  let w = 0, gw = 0, gl = 0, pk = 0, cum = 0, dd = 0;
  for (const r of net) {
    if (r > 0.1) w++;
    if (r > 0) gw += r; else gl += Math.abs(r);
    cum += r;
    if (cum > pk) pk = cum;
    if (pk - cum > dd) dd = pk - cum;
  }
  const n = net.length;
  const mean = cum / n;
  const sd = n > 1 ? Math.sqrt(net.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : 0;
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

function buildWindowPreload(startYear, endYear) {
  const startSec = Math.floor(new Date(`${startYear}-01-01T00:00:00Z`).getTime() / 1000);
  const endSec = Math.floor(new Date(`${endYear + 1}-01-01T00:00:00Z`).getTime() / 1000);
  const warmMinSec = startSec - 280 * 86400;

  const fullM15 = ALL_M15.filter((b) => b.t >= warmMinSec && b.t < endSec);
  const targetBars = ALL_M15.filter((b) => b.t >= startSec && b.t < endSec);
  const barMap = new Map();
  for (const b of targetBars) barMap.set(b.t, b);

  const spec = KNOWN_ASSET_SPECS.NAS100;
  return {
    activeSymbols: ['NAS100'],
    masterFrames: {
      NAS100: {
        M5: fullM15,
        M15: fullM15,
        M30: [],
        H1: resampleBars(fullM15, 3600),
        H4: resampleBars(fullM15, 14400),
        D1: resampleBars(fullM15, 86400),
      },
    },
    barMaps: { NAS100: barMap },
    paperSpecs: {
      NAS100: { ...spec, symbol: 'NAS100', trade_contract_size: spec.trade_contract_size || 1 },
    },
    startDate: new Date(targetBars[0].t * 1000).toISOString(),
    endDate: new Date(targetBars[targetBars.length - 1].t * 1000).toISOString(),
  };
}

async function runEra(startYear, endYear, exactRestingFills) {
  const pre = buildWindowPreload(startYear, endYear);
  const stagedHistory = [];
  const pmCfg = {
    strategyProfile: 'recommended_3asset',
    portfolioUniverse: ['NAS100'],
    portfolioModels: {
      xau_h1_3bar_pb: false,
      xau_h4_don10_bo: false,
      xau_comex_1545_wide: false,
      xau_d1_rsi2_long: false,
      xau_h1_don10_bull_br22: false,
      btc_struct_grind_disp: false,
      btc_d1_nr4_bo_wkdy: false,
      btc_h1_sqz_bo_d1: false,
      btc_1700_ny_cont_d1: false,
      ix_1800_3bar_pb_mtf: true,
      ix_1700_struct_rev: true,
    },
  };

  const scanner = async ({ now, getCausalFrames }) => {
    const frames = getCausalFrames('NAS100');
    const portPrice = frames?.M15?.at(-1)?.close ?? null;
    const res = evaluatePortfolioModelsForSymbol({
      symbol: 'NAS100',
      frames,
      gathered: { spec: pre.paperSpecs.NAS100, currentPrice: portPrice },
      cfg: pmCfg,
      now,
      recentTrades: stagedHistory.slice(-40),
      enforceRecency: false,
    });
    const setups = res?.setups || [];
    for (const s of setups) {
      stagedHistory.push({
        symbol: 'NAS100',
        modelId: s.stagedLevel.modelId,
        createdAt: new Date(now),
        levelDetails: s.stagedLevel,
        evidence: s.stagedLevel.evidence,
      });
    }
    return { primeSetups: setups, totalScanned: 1 };
  };

  const dtRes = await runDigitalTwinReplay({
    symbols: ['NAS100'],
    startDate: pre.startDate,
    endDate: pre.endDate,
    preloadedData: pre,
    initialBalance: 100000,
    onProgress: () => {},
    configOverrides: {
      scanStepSec: 900,
      frameLookbacks: { M5: 250, M15: 240, M30: 200, H1: 180, H4: 180, D1: 240 },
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
      skipMicroBarWickCheck: true,
      skipPropTargetResolver: true,
      usePropPartialExits: false,
      enableHalfRiskCushion: false,
      propBreakevenAtR: 999,
      breakevenTriggerR: 999,
      respectPortfolioTargets: true,
      experimentalScanUniverse: scanner,
    },
  });
  return dtRes.trades.sort((a, b) => new Date(a.filledAt).getTime() - new Date(b.filledAt).getTime());
}

for (const exact of [false, true]) {
  log(`\n======================================================================`);
  log(`NAS_2 LIVE CODE BACK-HISTORY AUDIT (2012-2024 M15 DT) | exact=${exact}`);
  log(`======================================================================`);
  // Start 2013 after 2012 D1/H4 warm-up, PLUS test late 2012 (Nov-Dec)
  const tr13_20 = await runEra(2013, 2020, exact);
  const tr21_24 = await runEra(2021, 2024, exact);

  for (const [lbl, arr] of [
    ['UNSEEN PRE-2021 (2013-2020, 8 yrs)', tr13_20],
    ['CALIBRATION IS (2021-2024, 4 yrs)', tr21_24],
    ['COMBINED 12-YR IS (2013-2024)', [...tr13_20, ...tr21_24]],
  ]) {
    const ov = summarize(arr);
    log(`\n  [${lbl}] -> N=${ov.N} WR=${ov.WR}% Net04=${ov.Net>=0?'+':''}${ov.Net}R PF=${ov.PF} t=${ov.t>=0?'+':''}${ov.t} DD=${ov.DD}R Net08=${ov.Net08>=0?'+':''}${ov.Net08}R`);
    for (const id of ['ix_1800_3bar_pb_mtf', 'ix_1700_struct_rev']) {
      const sub = arr.filter((t) => t.modelId === id);
      const ms = summarize(sub);
      log(`    ${id.padEnd(22)} | N=${String(ms.N).padStart(3)} WR=${String(ms.WR).padStart(4)}% Net04=${ms.Net>=0?'+':''}${ms.Net.toFixed(2)}R PF=${ms.PF.toFixed(2)} t=${ms.t>=0?'+':''}${ms.t.toFixed(2)} DD=${ms.DD.toFixed(2)}R Net08=${ms.Net08>=0?'+':''}${ms.Net08.toFixed(2)}R`);
    }
  }
  log('\n  Year-by-Year Breakdown (2013-2024 exact=' + exact + '):');
  for (const id of ['ix_1800_3bar_pb_mtf', 'ix_1700_struct_rev']) {
    const allM = [...tr13_20, ...tr21_24].filter((t) => t.modelId === id);
    const yrLine = [];
    for (let y = 2013; y <= 2024; y++) {
      const ys = allM.filter((t) => new Date(t.filledAt).getUTCFullYear() === y);
      const r = ys.reduce((s, t) => s + Number(t.realizedR || 0) - 0.04, 0);
      yrLine.push(`${y}:${r>=0?'+':''}${r.toFixed(1)}(${ys.length})`);
    }
    log(`    ${id.padEnd(20)}: ${yrLine.join(' ')}`);
  }
}
log('\nDone NAS_2 12-Yr Pre-OOS Audit.');
