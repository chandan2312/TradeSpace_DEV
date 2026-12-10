import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { Nas100V2State, evaluateNas100V2 } from './strategies_nas100_v2.js';

const SYMS = ['SP500', 'DJ30', 'XAUUSD', 'BTCUSD'];
const YEARS = [2022, 2023, 2024, 2025, 2026];
const LOCKED_IDS = [
  'nas_rsi2_open', 'nas_pdh_accept', 'nas_or30_1100_cont',
  'nas_gap_fail_bidir', 'nas_1700_struct_rev', 'nas_1200_pb_rev', 'nas_pwr_hour_long_ov',
];
const CORE6 = new Set(LOCKED_IDS.slice(0, 6));
const OUT_PATH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch/futures_basket_portability.json';

function summarize(trades, weights = {}) {
  const s = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0;
  for (const t of s) {
    const r = (Number(t.realizedR || 0) - 0.04) * (weights[t.modelId] ?? 1.0);
    cum += r; if (cum > pk) pk = cum; if (pk - cum > dd) dd = pk - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += -r; } else { if (r >= 0) gw += r; else gl += -r; }
  }
  return { n: s.length, wr: w + l ? +(w * 100 / (w + l)).toFixed(1) : 0, netR: +(gw - gl).toFixed(2), pf: gl ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0), dd: +dd.toFixed(2) };
}

async function runJob(sym, year) {
  const pre = preloadSymbolData([sym], year);
  const st = new Nas100V2State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
  const m15 = pre.masterFrames[sym].M15;
  const res = await runDigitalTwinReplay({
    symbols: [sym], startDate: `${year}-01-10T00:00:00Z`, endDate: new Date((m15[m15.length - 1].t - 60) * 1000).toISOString(),
    preloadedData: pre, initialBalance: 250000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: 10,
      exactRestingFills: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true,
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
    sym, year, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0), closedAt: d.closedAt, filledAt: d.filledAt,
  }));
}

async function worker() {
  const sym = process.env.FB_SYM, year = Number(process.env.FB_Y);
  const t0 = Date.now();
  const trades = await runJob(sym, year);
  process.send({ sym, year, trades, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function coord() {
  const sp = fileURLToPath(import.meta.url);
  const jobs = [];
  for (const y of YEARS) for (const s of SYMS) jobs.push({ s, y });
  const results = {};
  let idx = 0;
  console.log('=== FUTURES BASKET PORTABILITY CHECK (SP500, DJ30, XAUUSD, BTCUSD | 2022-2026) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= jobs.length) return resolve();
      const { s, y } = jobs[idx++];
      let msg = null;
      const c = fork(sp, [], { env: { ...process.env, FB_W: '1', FB_SYM: s, FB_Y: String(y) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${s} ${y} exit ${code}`));
        (results[s] ||= {})[y] = msg.trades;
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  fs.writeFileSync(OUT_PATH, JSON.stringify({ results }, null, 2));

  for (const s of SYMS) {
    const tr2224 = [2022, 2023, 2024].flatMap(y => results[s][y]);
    const tr2526 = [2025, 2026].flatMap(y => results[s][y]);
    console.log(`\n-- ${s} --`);
    console.log('  CORE6 IS(22-24):', summarize(tr2224.filter(t => CORE6.has(t.modelId))), '| OOS(25-26):', summarize(tr2526.filter(t => CORE6.has(t.modelId))));
    console.log('  SUITE7 IS(22-24):', summarize(tr2224, { nas_pwr_hour_long_ov: 0.5 }), '| OOS(25-26):', summarize(tr2526, { nas_pwr_hour_long_ov: 0.5 }));
    for (const id of LOCKED_IDS) {
      const iS = summarize(tr2224.filter(t => t.modelId === id)), oS = summarize(tr2526.filter(t => t.modelId === id));
      console.log(`    ${id.padEnd(20)}: IS=${String(iS.netR).padStart(6)}R(PF${iS.pf},N=${iS.n}) | OOS=${String(oS.netR).padStart(6)}R(PF${oS.pf},N=${oS.n})`);
    }
  }
}

if (process.env.FB_W === '1') worker(); else coord();
