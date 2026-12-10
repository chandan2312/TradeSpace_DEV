/**
 * Targeted Digital Twin 1m IS Probe (<= 2024-12-31) for ix_h1_rsi2_pb and ix_h1_mr_hl10_ny
 */
import fs from "node:fs";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from "./experimental_replayDriver.js";
import { UsIndexV2State, evaluateUsIndexV2 } from "./strategies_us_indices_v2.js";

const PRIOR_SCRATCH = "C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch";
const OUT_DIR = "C:/Users/chand/.gemini/antigravity/brain/e191dd3b-e98e-4130-a11d-2c9804034d75/scratch";
const PROBE_IDS = ["ix_h1_rsi2_pb", "ix_h1_mr_hl10_ny"];

const TASKS = [
  ...([2018, 2019, 2020, 2021, 2022, 2023, 2024].map((year) => ({ sym: "DJ30", year }))),
  ...([2021, 2022, 2023, 2024].map((year) => ({ sym: "NAS100", year }))),
  ...([2022, 2023, 2024].map((year) => ({ sym: "SP500", year }))),
];

function mapBar(b) {
  const t = Number(b.t ?? b.time);
  return { t, time: t, open: Number(b.o ?? b.open), high: Number(b.h ?? b.high), low: Number(b.l ?? b.low), close: Number(b.c ?? b.close), volume: Number(b.v ?? b.volume ?? 1), closed: true, timestampSemantics: "UTC_INSTANT" };
}
function load1mYear(sym, year) {
  const lc = sym.toLowerCase();
  const p1 = `R:/TradeSpace/tick-data/${sym}/${lc}_1m_${year}.json`;
  const p2 = `${PRIOR_SCRATCH}/${lc}_1m_${year}.json`;
  return JSON.parse(fs.readFileSync(fs.existsSync(p1) ? p1 : p2, "utf8")).map(mapBar).sort((a, b) => a.t - b.t);
}
function loadM5TailWindow(csvPath, startIso, beforeSec) {
  const minT = Math.floor(Date.parse(startIso) / 1000);
  const rows = [];
  for (const line of fs.readFileSync(csvPath, "utf8").split(/\r?\n/)) {
    const p = line.split("\t"); if (p.length < 5) continue;
    const t = Math.floor(Date.parse(p[0].replace(" ", "T") + ":00Z") / 1000);
    if (!Number.isFinite(t) || t < minT || t >= beforeSec) continue;
    rows.push({ t, time: t, open: +p[1], high: +p[2], low: +p[3], close: +p[4], volume: +(p[5] || 1), closed: true, timestampSemantics: "UTC_INSTANT" });
  }
  return rows.sort((a, b) => a.t - b.t);
}
function loadPreWithWarmup(sym, year) {
  const curr = load1mYear(sym, year);
  const firstT = curr[0].t;
  let warm;
  if (year === 2018 && sym === "DJ30") warm = JSON.parse(fs.readFileSync(`${PRIOR_SCRATCH}/dj30_1m_2017_q4.json`, "utf8")).map(mapBar);
  else if (year === 2021 && sym === "NAS100") warm = loadM5TailWindow("R:/TradeSpace/tick-data/NAS100/NAS100_5.csv", "2020-09-01T00:00:00Z", firstT);
  else if (year === 2022 && sym === "SP500") warm = loadM5TailWindow("R:/TradeSpace/tick-data/SPX500/SPX500_5.csv", "2021-09-01T00:00:00Z", firstT);
  else {
    const q4 = `${PRIOR_SCRATCH}/${sym.toLowerCase()}_1m_${year - 1}_q4.json`;
    warm = (year === 2022 && fs.existsSync(q4)) ? JSON.parse(fs.readFileSync(q4, "utf8")).map(mapBar) : load1mYear(sym, year - 1).slice(-120000);
  }
  const all = [...warm.filter((b) => b.t < firstT), ...curr];
  const spec = KNOWN_ASSET_SPECS[sym];
  return {
    activeSymbols: [sym],
    masterFrames: { [sym]: { M5: resampleBars(all, 300), M15: resampleBars(all, 900), M30: resampleBars(all, 1800), H1: resampleBars(all, 3600), H4: resampleBars(all, 14400), D1: resampleBars(all, 86400) } },
    barMaps: { [sym]: new Map(curr.map((b) => [b.t, b])) },
    paperSpecs: { [sym]: { symbol: sym, ...spec } },
    endT: Math.min(curr[curr.length - 1].t, Math.floor(Date.parse("2025-01-01T00:00:00Z") / 1000) - 60),
  };
}
async function runPass(sym, year, pre, exactResting, defaultPartials) {
  const state = new UsIndexV2State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
  const enabledModels = Object.fromEntries(PROBE_IDS.map((id) => [id, true]));
  const res = await runDigitalTwinReplay({
    symbols: [sym], startDate: `${year}-01-02T00:00:00Z`, endDate: new Date((pre.endT - 60) * 1000).toISOString(),
    preloadedData: pre, initialBalance: 250000,
    configOverrides: {
      quietReplay: true, allowAllActiveSlots: true, scanStepSec: 300, singleTradePerModelPerSymbol: true, singleTradePerSymbol: false, maxConcurrentPerSymbol: 8,
      exactRestingFills: exactResting, skipMicroBarWickCheck: true, skipMitigatedFriction: true, usePropPartialExits: true, retailTrapMaxTp1RR: 1.50, breakevenTriggerR: 1.50,
      intradayCloseMinutesEet: 0, enableHalfRiskCushion: false, enforceSymbolSessions: false, maxDailyLossPct: 100, vetoExcessiveFriction: true, maxSpreadToRisk: 0.25, enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = [];
        for (const s of activeSymbols) primeSetups.push(...evaluateUsIndexV2({ sym: s, master: masterFrames[s], indices: getCausalIndices(s, cc), state, closeCutoff: cc, now, enabledIds: PROBE_IDS, defaultPartials }));
        return { ok: true, primeSetups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });
  return (res.rawDocs || []).filter((d) => d.realizedR != null).map((d) => ({ sym, year, modelId: d.modelId, dir: d.dir, realizedR: Number(d.realizedR || 0), closedAt: d.closedAt, filledAt: d.filledAt }));
}
async function runWorker() {
  const sym = process.env.P_SYM, year = Number(process.env.P_YEAR), pre = loadPreWithWarmup(sym, year);
  process.send({
    key: `${sym}_${year}`, sym, year,
    ladd_exactT: await runPass(sym, year, pre, true, [1.2, 2.0, 3.0]),
    ladd_exactF: await runPass(sym, year, pre, false, [1.2, 2.0, 3.0]),
    brk_exactT: await runPass(sym, year, pre, true, [1.8]),
    brk_exactF: await runPass(sym, year, pre, false, [1.8]),
  });
}
function summarize(trades, comm = 0.04) {
  const s = [...trades].sort((a, b) => (a.closedAt || a.filledAt || "").localeCompare(b.closedAt || b.filledAt || ""));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0;
  for (const t of s) { const r = t.realizedR - comm; cum += r; pk = Math.max(pk, cum); dd = Math.max(dd, pk - cum); if (r > 0.15) { w++; gw += r; } else if (r < -0.15) { l++; gl += Math.abs(r); } else { if (r >= 0) gw += r; else gl += Math.abs(r); } }
  return { n: s.length, wr: +(w * 100 / Math.max(1, w + l)).toFixed(1), netR: +(gw - gl).toFixed(1), pf: gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0), dd: +dd.toFixed(1) };
}
async function runCoord() {
  const sp = fileURLToPath(import.meta.url), results = {}; let idx = 0;
  const wk = () => new Promise((res, rej) => {
    const next = () => {
      if (idx >= TASKS.length) return res();
      const { sym, year } = TASKS[idx++]; let msg = null;
      const c = fork(sp, [], { env: { ...process.env, P_W: "1", P_SYM: sym, P_YEAR: String(year) }, execArgv: ["--max-old-space-size=800"], stdio: ["ignore", "ignore", "pipe", "ipc"] });
      c.on("message", (m) => { msg = m; }); c.on("exit", (code) => { if (code !== 0 || !msg) return rej(new Error(`${sym} ${year} exit ${code}`)); results[msg.key] = msg; next(); });
    }; next();
  });
  await Promise.all([wk(), wk(), wk(), wk()]);
  fs.writeFileSync(`${OUT_DIR}/us_indices_v2_probe_is.json`, JSON.stringify({ results }, null, 2));
  const sy = { NAS100: [2021,2022,2023,2024], SP500: [2022,2023,2024], DJ30: [2018,2019,2020,2021,2022,2023,2024] };
  for (const sym of ["NAS100", "SP500", "DJ30"]) {
    const yrs = sy[sym];
    for (const [pl, fT, fF] of [["LADD [1.2/2/3]", "ladd_exactT", "ladd_exactF"], ["BRK18 [1.8 pure]", "brk_exactT", "brk_exactF"]]) {
      console.log(`\n=== ${sym} (${yrs[0]}-${yrs.at(-1)} 1m) | ${pl} ===`);
      const allT = yrs.flatMap((y) => results[`${sym}_${y}`][fT]), allF = yrs.flatMap((y) => results[`${sym}_${y}`][fF]);
      for (const id of PROBE_IDS) {
        const sT = summarize(allT.filter((t) => t.modelId === id)), sF = summarize(allF.filter((t) => t.modelId === id));
        const b = summarize(allT.filter((t) => t.modelId === id && t.dir === 1)), sr = summarize(allT.filter((t) => t.modelId === id && t.dir === -1));
        const ys = yrs.map((y) => `${y % 100}:${summarize(allT.filter((t) => t.modelId === id && t.year === y)).netR}`).join(" ");
        console.log(`  ${id.padEnd(20)} | eT: N=${String(sT.n).padStart(3)} WR=${String(sT.wr).padStart(4)}% Net=${(sT.netR>=0?"+":"")+sT.netR}R PF=${sT.pf.toFixed(2)} DD=${sT.dd}R | eF: Net=${(sF.netR>=0?"+":"")+sF.netR}R PF=${sF.pf.toFixed(2)} | B:${b.netR}(${b.pf.toFixed(2)}) S:${sr.netR}(${sr.pf.toFixed(2)}) | ${ys}`);
      }
    }
  }
}
if (process.env.P_W === "1") runWorker().catch((e) => { console.error(e); process.exit(1); });
else runCoord().catch((e) => { console.error(e); process.exit(1); });
