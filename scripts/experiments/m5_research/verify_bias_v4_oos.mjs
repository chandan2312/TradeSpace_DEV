import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { BIAS_V4_IDS, CausalBiasV4State, evaluateBiasV4Strategies } from './strategies_bias_v4_2024.js';
import { getTradingDateString } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40'];
const YEARS   = [2025, 2026];
const CACHE_DIR = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';
const OUT_PATH  = `${CACHE_DIR}/bias_v4_oos_2025_2026.json`;

function summarize(trades, comm = 0.04, daysDiv = 252) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, peak = 0, dd = 0;
  const monthlyR = {};
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - comm;
    cum += r; if (cum > peak) peak = cum; if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += Math.abs(r); } else { if (r >= 0) gw += r; else gl += Math.abs(r); }
    const dk = getTradingDateString(new Date(t.closedAt));
    const mk = dk.slice(0, 7);
    monthlyR[mk] = +((monthlyR[mk] || 0) + r).toFixed(2);
  }
  const n = sorted.length, netR = +(gw - gl).toFixed(2), pf = gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0);
  const wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, w, l, wr, netR, pf, maxDdR: +dd.toFixed(2), expR: n ? +(netR / n).toFixed(3) : 0, perDay: +(n / daysDiv).toFixed(2), monthlyR };
}

function simProp100k(trades, riskPct = 0.50, targetPct = 8.0, comm = 0.04) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let curEquity = 100, peakEquity = 100, maxTotalDd = 0, maxDailyLoss = 0;
  let dayKey = null, dayStartEq = 100, dayStopped = false;
  let phase1Cycles = 0, totalPayoutUSD = 0, cycleEq = 100, worstCycleDd = 0;
  for (const t of sorted) {
    const dk = getTradingDateString(new Date(t.closedAt));
    if (dk !== dayKey) { dayKey = dk; dayStartEq = curEquity; dayStopped = false; }
    if (dayStopped) continue;
    const pnlPct = ((Number(t.realizedR || 0) - comm) * riskPct);
    curEquity += pnlPct; cycleEq += pnlPct;
    if (curEquity > peakEquity) peakEquity = curEquity;
    const dd = peakEquity - curEquity; if (dd > maxTotalDd) maxTotalDd = dd;
    const dLoss = dayStartEq - curEquity; if (dLoss > maxDailyLoss) maxDailyLoss = dLoss;
    if (dLoss >= 2.0) dayStopped = true;
    const cDd = 100 - cycleEq; if (cDd > worstCycleDd) worstCycleDd = cDd;
    if (cycleEq >= 100 + targetPct) {
      phase1Cycles++;
      totalPayoutUSD += (cycleEq - 100) * 1000 * 0.80;
      cycleEq = 100;
    }
  }
  return { riskPct, totRetPct: +(curEquity - 100).toFixed(1), maxDdPct: +maxTotalDd.toFixed(1), maxDailyLossPct: +maxDailyLoss.toFixed(1), payouts8Pct: phase1Cycles, estPayoutUSD: Math.round(totalPayoutUSD), worstCycleDdPct: +worstCycleDd.toFixed(1) };
}

async function runCfg(sym, year, pre, biasCache, opts) {
  const state = new CausalBiasV4State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread, biasCache);
  const enabledModels = Object.fromEntries(BIAS_V4_IDS.map(id => [id, true]));
  const m15 = pre.masterFrames[sym].M15;
  const startDate = `${year}-01-15T00:00:00Z`;
  const endDate   = new Date((m15[m15.length - 1].t - 60) * 1000).toISOString();
  const res = await runDigitalTwinReplay({
    symbols: [sym], startDate, endDate, preloadedData: pre,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300,
      singleTradePerModelPerSymbol: true, singleTradePerSymbol: false,
      maxConcurrentPerSymbol: opts.maxConc,
      exactRestingFills: opts.exact,
      skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      usePropPartialExits: false, enforceSymbolSessions: false, maxDailyLossPct: 100,
      vetoExcessiveFriction: true, maxSpreadToRisk: 0.25, enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = [];
        for (const s of activeSymbols) {
          const idx = getCausalIndices(s, cc);
          state.advance(masterFrames[s], idx, cc);
          primeSetups.push(...evaluateBiasV4Strategies({
            sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now,
            enabledStrategyIds: BIAS_V4_IDS, targetRR: opts.targetRR, oppShift: 0, useAdxTrendOnFvg: true,
          }));
        }
        return { ok: true, primeSetups, totalScanned: activeSymbols.length, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter(d => d.realizedR != null).map(d => ({
    year, symbol: d.symbol, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0),
    oppScore: d.opportunityScore || 0, createdAt: d.createdAt, filledAt: d.filledAt, closedAt: d.closedAt,
  }));
}

async function runWorker() {
  const sym = process.env.OOS_SYM;
  const year = Number(process.env.OOS_YEAR);
  const pre = preloadSymbolData([sym], year);
  const biasCache = JSON.parse(fs.readFileSync(`${CACHE_DIR}/bias_cache_${year}_${sym}.json`, 'utf8'));
  const l18Exact   = await runCfg(sym, year, pre, biasCache, { targetRR: 1.8, maxConc: 4, exact: true });
  const l18NoExact = await runCfg(sym, year, pre, biasCache, { targetRR: 1.8, maxConc: 4, exact: false });
  const l20Exact   = await runCfg(sym, year, pre, biasCache, { targetRR: 2.0, maxConc: 3, exact: true });
  process.send({ sym, year, l18Exact, l18NoExact, l20Exact });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const jobs = [];
  for (const year of YEARS) for (const sym of SYMBOLS) jobs.push({ year, sym });
  const results = { 2025: {}, 2026: {} };
  let idx = 0;
  console.log('=== BLIND OUT-OF-SAMPLE VERIFICATION: LOCKED BIAS V4 PORTFOLIO (2025 & 2026, -0.04R Comm) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= jobs.length) return resolve();
      const { year, sym } = jobs[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, OOS_W: '1', OOS_SYM: sym, OOS_YEAR: String(year) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${year} ${sym}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${year} ${sym} ${code}`));
        results[year][sym] = msg;
        const a = summarize(msg.l18Exact, 0.04, year === 2026 ? 215 : 252);
        const b = summarize(msg.l18NoExact, 0.04, year === 2026 ? 215 : 252);
        const d = summarize(msg.l20Exact, 0.04, year === 2026 ? 215 : 252);
        console.log(`[${year} ${sym.padEnd(6)}] L18(Ex): N=${a.n} ${a.wr}% ${a.netR>=0?'+':''}${a.netR}R pf${a.pf} dd${a.maxDdR} | L18(NoEx): N=${b.n} ${b.wr}% ${b.netR>=0?'+':''}${b.netR}R pf${b.pf} | L20(Ex): N=${d.n} ${d.wr}% ${d.netR>=0?'+':''}${d.netR}R pf${d.pf}`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);

  for (const [lbl, k] of [['LOCK-18 exactResting=true', 'l18Exact'], ['LOCK-18 exactResting=false (Slippage Stress)', 'l18NoExact'], ['LOCK-20 exactResting=true', 'l20Exact']]) {
    console.log(`\n==================== ${lbl} ====================`);
    for (const scope of [['2025 OOS', [2025]], ['2026 OOS', [2026]], ['COMBINED 2025-2026 OOS', [2025, 2026]]]) {
      const tr = scope[1].flatMap(y => SYMBOLS.flatMap(s => results[y][s][k]));
      const div = scope[1].reduce((a, y) => a + (y === 2026 ? 215 : 252), 0) * 4;
      const st = summarize(tr, 0.04, div);
      const exPoi = summarize(tr.filter(t => t.modelId !== 'bias_htf_poi_reaction'), 0.04, div);
      console.log(`${scope[0].padEnd(23)}: N=${st.n} (${st.perDay}/a/d) | WR=${st.wr}% | NET=${st.netR>=0?'+':''}${st.netR}R | PF=${st.pf} | DD=${st.maxDdR}R | ExPOI=${exPoi.netR>=0?'+':''}${exPoi.netR}R(pf${exPoi.pf})`);
      if (scope[0] === 'COMBINED 2025-2026 OOS') {
        for (const s of SYMBOLS) {
          const ms = summarize(tr.filter(t => t.symbol === s), 0.04, 467);
          console.log(`  ASSET ${s.padEnd(7)}: N=${ms.n} WR=${ms.wr}% NET=${ms.netR>=0?'+':''}${ms.netR}R PF=${ms.pf} DD=${ms.maxDdR}R`);
        }
        for (const id of BIAS_V4_IDS) {
          const ms = summarize(tr.filter(t => t.modelId === id), 0.04, div);
          console.log(`  MODEL ${id.padEnd(28)}: N=${String(ms.n).padStart(4)} WR=${ms.wr}% NET=${ms.netR>=0?'+':''}${ms.netR}R PF=${ms.pf} DD=${ms.maxDdR}R`);
        }
        for (const rp of [0.35, 0.50]) console.log(`  Prop $100K @ ${rp}% risk (2025-2026 OOS):`, JSON.stringify(simProp100k(tr, rp, 8.0)));
      }
    }
  }
  fs.writeFileSync(OUT_PATH, JSON.stringify({ results }, null, 2));
}
if (process.env.OOS_W === '1') runWorker();
else runCoord();
