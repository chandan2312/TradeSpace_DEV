import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { Nas100V2State, evaluateNas100V2 } from './strategies_nas100_v2.js';
import { getTradingDateString } from '../../../lib/time.js';

// FROZEN LOCKED IDS (ZERO EDITS ALLOWED POST-LOCK!)
const LOCKED_IDS = [
  'nas_rsi2_open',
  'nas_pdh_accept',
  'nas_or30_1100_cont',
  'nas_gap_fail_bidir',
  'nas_1700_struct_rev',
  'nas_1200_pb_rev',
  'nas_pwr_hour_long_ov',
];
const CORE6_SET = new Set(LOCKED_IDS.slice(0, 6));
const OOS_YEARS = [2025, 2026];
const OUT_PATH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/nas100_v2_blind_oos_2025_2026.json';

function summarize(trades, weights = {}, comm = 0.04) {
  const s = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0, worstDay = 0;
  const dayR = {};
  for (const t of s) {
    const r = (Number(t.realizedR || 0) - comm) * (weights[t.modelId] ?? 1.0);
    cum += r; if (cum > pk) pk = cum; if (pk - cum > dd) dd = pk - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += -r; } else { if (r >= 0) gw += r; else gl += -r; }
    const td = getTradingDateString(new Date(t.closedAt));
    dayR[td] = (dayR[td] || 0) + r;
  }
  for (const v of Object.values(dayR)) if (v < worstDay) worstDay = v;
  return { n: s.length, w, l, wr: w + l ? +(w * 100 / (w + l)).toFixed(1) : 0, netR: +(gw - gl).toFixed(2), pf: gl ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0), dd: +dd.toFixed(2), worstDay: +worstDay.toFixed(2) };
}

function simPropFirm(trades, weights, { riskPct = 0.005, startBal = 100000, evalTarget = 0.08, maxDdPct = 0.08, dailyLimitPct = 0.04, payoutEveryPct = 0.04, split = 0.80, evalCost = 540 } = {}) {
  const s = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let phase = 'EVAL', bal = startBal, peakBal = startBal, totalPayouts = 0, payouts = 0, blown = 0, evalFees = evalCost, passedEval = 0;
  let curDay = null, dayStartBal = startBal;
  for (const t of s) {
    const td = getTradingDateString(new Date(t.closedAt));
    if (td !== curDay) { curDay = td; dayStartBal = bal; }
    const r = (Number(t.realizedR || 0) - 0.04) * (weights[t.modelId] ?? 1.0);
    bal += startBal * riskPct * r;
    if (bal > peakBal) peakBal = bal;
    if ((dayStartBal - bal) >= startBal * dailyLimitPct || (startBal - bal) >= startBal * maxDdPct || (peakBal - bal) >= startBal * maxDdPct) {
      blown++; phase = 'EVAL'; bal = startBal; peakBal = startBal; dayStartBal = startBal; evalFees += evalCost; continue;
    }
    if (phase === 'EVAL' && bal >= startBal * (1 + evalTarget)) {
      passedEval++; phase = 'FUNDED'; bal = startBal; peakBal = startBal; dayStartBal = startBal;
    } else if (phase === 'FUNDED' && bal >= startBal * (1 + payoutEveryPct)) {
      totalPayouts += (bal - startBal) * split; payouts++; bal = startBal; peakBal = startBal; dayStartBal = startBal;
    }
  }
  const leftover = phase === 'FUNDED' && bal > startBal ? (bal - startBal) * split : 0;
  return { payouts, blown, passedEval, netAfterFees: Math.round(totalPayouts + leftover - evalFees) };
}

async function runOosPass(year, pre, exactResting) {
  const st = new Nas100V2State('NAS100', pre.paperSpecs.NAS100.digits, pre.paperSpecs.NAS100.spread);
  const m15 = pre.masterFrames.NAS100.M15;
  const res = await runDigitalTwinReplay({
    symbols: ['NAS100'],
    startDate: `${year}-01-10T00:00:00Z`,
    endDate: new Date((m15[m15.length - 1].t - 60) * 1000).toISOString(),
    preloadedData: pre, initialBalance: 250000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: 10,
      exactRestingFills: exactResting, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: true, retailTrapMaxTp1RR: 1.50, breakevenTriggerR: 1.50, intradayCloseMinutesEet: 0,
      enableHalfRiskCushion: false, enforceSymbolSessions: false, maxDailyLossPct: 100, vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
      enabledModels: Object.fromEntries(LOCKED_IDS.map(id => [id, true])),
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = [];
        for (const s of activeSymbols) {
          primeSetups.push(...evaluateNas100V2({
            sym: s, master: masterFrames[s], indices: getCausalIndices(s, cc), state: st, closeCutoff: cc, now,
            enabledIds: LOCKED_IDS, usePartials: true,
          }));
        }
        return { ok: true, primeSetups, totalScanned: activeSymbols.length, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({
    year, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0),
    closedAt: d.closedAt, filledAt: d.filledAt, exitReason: d.exitReason,
  }));
}

async function runWorker() {
  const y = Number(process.env.NOOS_Y);
  const t0 = Date.now();
  const pre = preloadSymbolData(['NAS100'], y);
  const exactT = await runOosPass(y, pre, true);
  const exactF = await runOosPass(y, pre, false);
  process.send({ y, exactT, exactF, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord() {
  const sp = fileURLToPath(import.meta.url);
  const results = {};
  console.log('=== BLIND OUT-OF-SAMPLE VERIFICATION: LOCKED NAS100 V2 (2025 & 2026 | -0.04R Comm) ===');
  await Promise.all(OOS_YEARS.map(y => new Promise((resolve, reject) => {
    let msg = null;
    const c = fork(sp, [], { env: { ...process.env, NOOS_W: '1', NOOS_Y: String(y) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    c.on('message', m => { msg = m; });
    c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${y}]`, t); });
    c.on('exit', code => {
      if (code !== 0 || !msg) return reject(new Error(`${y} exit ${code}`));
      results[y] = msg;
      console.log(`  done OOS ${y} (${msg.sec}s)`);
      resolve();
    });
  })));
  fs.writeFileSync(OUT_PATH, JSON.stringify({ results }, null, 2));

  for (const mode of ['exactT', 'exactF']) {
    const all = OOS_YEARS.flatMap(y => results[y][mode]);
    console.log(`\n=== BLIND OOS 2025-2026 (${mode === 'exactT' ? 'EXACT_RESTING=TRUE' : 'EXACT_RESTING=FALSE Conservative 1m'}) ===`);
    for (const id of LOCKED_IDS) {
      const sub = all.filter(t => t.modelId === id);
      const s = summarize(sub);
      const ys = OOS_YEARS.map(y => { const sy = summarize(results[y][mode].filter(t => t.modelId === id)); return `${y}:${sy.netR}R(${sy.wr}%,PF${sy.pf},N=${sy.n})`; }).join(' | ');
      console.log(`  ${id.padEnd(22)}: OOS=${String(s.netR).padStart(6)}R PF=${s.pf} WR=${s.wr}% N=${String(s.n).padStart(3)} DD=${s.dd}R | ${ys}`);
    }
    for (const [name, fn, w] of [
      ['LOCK_A_CORE6_INTRADAY', t => CORE6_SET.has(t.modelId), {}],
      ['LOCK_B_SUITE7_HYBRID ', () => true, { nas_pwr_hour_long_ov: 0.5 }],
    ]) {
      const sub = all.filter(fn);
      const s = summarize(sub, w);
      const ys = OOS_YEARS.map(y => { const sy = summarize(results[y][mode].filter(fn), w); return `${y}:${sy.netR}R(PF${sy.pf},DD${sy.dd}R,N=${sy.n})`; }).join(' | ');
      const p4 = simPropFirm(sub, w, { riskPct: 0.004 });
      const p5 = simPropFirm(sub, w, { riskPct: 0.005 });
      console.log(`  ${name}: OOS=${s.netR}R PF=${s.pf} WR=${s.wr}% N=${s.n} DD=${s.dd}R WorstD=${s.worstDay}R | ${ys}`);
      console.log(`    Prop $100K (8% Trail DD, 80% Split): @0.4%=$${p4.netAfterFees} (Pay=${p4.payouts},Blow=${p4.blown}) | @0.5%=$${p5.netAfterFees} (Pay=${p5.payouts},Blow=${p5.blown})`);
    }
  }
}

if (process.env.NOOS_W === '1') runWorker(); else runCoord();
