/**
 * Strictly In-Sample (<= 2024-12-31) Digital Twin 1m Screen for Equity Index v2 (NAS100, SP500, DJ30)
 *
 * Tests all US_INDEX_V2_CANDIDATE_IDS on authentic 1m data strictly <= 2024-12-31:
 *  - DJ30:   2018-2024 (7 years 1m)
 *  - NAS100: 2021-2024 (4 years 1m, Q4 2020 M5 warmup)
 *  - SP500:  2022-2024 (3 years 1m, Q4 2021 M5 warmup)
 * Under BOTH exit profiles:
 *  - LADD:  1.2 / 2.0 / 3.0R partials (0.40/0.30/0.30, BE after TP1)
 *  - BRK18: Pure 1.8R bracket (pureBracket: true, no BE/partial)
 * And BOTH fill modes: exactT & exactF, -0.04R commission/trade.
 */

import fs from "node:fs";
import path from "node:path";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from "./experimental_replayDriver.js";
import { US_INDEX_V2_CANDIDATE_IDS, UsIndexV2State, evaluateUsIndexV2 } from "./strategies_us_indices_v2.js";

const PRIOR_SCRATCH = "C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch";
const OUT_DIR = "C:/Users/chand/.gemini/antigravity/brain/e191dd3b-e98e-4130-a11d-2c9804034d75/scratch";
const OUT_PATH = `${OUT_DIR}/us_indices_v2_screen_is.json`;

const TASKS = [
  ...([2018, 2019, 2020, 2021, 2022, 2023, 2024].map((year) => ({ sym: "DJ30", year }))),
  ...([2021, 2022, 2023, 2024].map((year) => ({ sym: "NAS100", year }))),
  ...([2022, 2023, 2024].map((year) => ({ sym: "SP500", year }))),
];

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
    timestampSemantics: "UTC_INSTANT",
  };
}

function load1mYear(sym, year) {
  const dirMap = { DJ30: "DJ30", NAS100: "NAS100", SP500: "SP500" };
  const lc = sym.toLowerCase();
  const pTick = `R:/TradeSpace/tick-data/${dirMap[sym]}/${lc}_1m_${year}.json`;
  const pPrior = `${PRIOR_SCRATCH}/${lc}_1m_${year}.json`;
  const fp = fs.existsSync(pTick) ? pTick : pPrior;
  if (!fs.existsSync(fp)) throw new Error(`Missing 1m file for ${sym} ${year}: ${pTick} / ${pPrior}`);
  const raw = JSON.parse(fs.readFileSync(fp, "utf8"));
  return raw.map(mapBar).sort((a, b) => a.t - b.t);
}

function loadM5TailWindow(csvPath, startIso, beforeSec) {
  const minT = Math.floor(Date.parse(startIso) / 1000);
  const txt = fs.readFileSync(csvPath, "utf8");
  const rows = [];
  for (const line of txt.split(/\r?\n/)) {
    if (!line) continue;
    const p = line.split("\t");
    if (p.length < 5) continue;
    const t = Math.floor(Date.parse(p[0].replace(" ", "T") + ":00Z") / 1000);
    if (!Number.isFinite(t) || t < minT || t >= beforeSec) continue;
    rows.push({
      t, time: t,
      open: Number(p[1]), high: Number(p[2]), low: Number(p[3]), close: Number(p[4]),
      volume: Number(p[5] || 1), closed: true, timestampSemantics: "UTC_INSTANT",
    });
  }
  rows.sort((a, b) => a.t - b.t);
  return rows;
}

function loadWarmupTail(sym, year, firstCurrT) {
  const lc = sym.toLowerCase();
  if (year === 2018 && sym === "DJ30") {
    return JSON.parse(fs.readFileSync(`${PRIOR_SCRATCH}/dj30_1m_2017_q4.json`, "utf8")).map(mapBar).sort((a, b) => a.t - b.t);
  }
  if (year === 2021 && sym === "NAS100") {
    return loadM5TailWindow("R:/TradeSpace/tick-data/NAS100/NAS100_5.csv", "2020-09-01T00:00:00Z", firstCurrT);
  }
  if (year === 2022 && sym === "SP500") {
    return loadM5TailWindow("R:/TradeSpace/tick-data/SPX500/SPX500_5.csv", "2021-09-01T00:00:00Z", firstCurrT);
  }
  const q4Path = `${PRIOR_SCRATCH}/${lc}_1m_${year - 1}_q4.json`;
  if (year === 2022 && fs.existsSync(q4Path)) {
    return JSON.parse(fs.readFileSync(q4Path, "utf8")).map(mapBar).sort((a, b) => a.t - b.t);
  }
  return load1mYear(sym, year - 1).slice(-120000);
}

function loadPreWithWarmup(sym, year) {
  const curr = load1mYear(sym, year);
  const firstCurrT = curr[0].t;
  const warm = loadWarmupTail(sym, year, firstCurrT).filter((b) => b.t < firstCurrT);
  const all = [...warm, ...curr];
  const spec = KNOWN_ASSET_SPECS[sym];
  return {
    activeSymbols: [sym],
    masterFrames: {
      [sym]: {
        M5: resampleBars(all, 300),
        M15: resampleBars(all, 900),
        M30: resampleBars(all, 1800),
        H1: resampleBars(all, 3600),
        H4: resampleBars(all, 14400),
        D1: resampleBars(all, 86400),
      },
    },
    barMaps: { [sym]: new Map(curr.map((b) => [b.t, b])) },
    paperSpecs: { [sym]: { symbol: sym, ...spec } },
    endT: Math.min(curr[curr.length - 1].t, Math.floor(Date.parse("2025-01-01T00:00:00Z") / 1000) - 60),
  };
}

async function runPass(sym, year, pre, exactResting, defaultPartials) {
  const state = new UsIndexV2State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
  const startDate = `${year}-01-02T00:00:00Z`;
  const endDate = new Date((pre.endT - 60) * 1000).toISOString();
  const enabledModels = Object.fromEntries(US_INDEX_V2_CANDIDATE_IDS.map((id) => [id, true]));

  const res = await runDigitalTwinReplay({
    symbols: [sym],
    startDate,
    endDate,
    preloadedData: pre,
    initialBalance: 250000,
    configOverrides: {
      quietReplay: true,
      allowAllActiveSlots: true,
      scanStepSec: 300,
      singleTradePerModelPerSymbol: true,
      singleTradePerSymbol: false,
      maxConcurrentPerSymbol: 12,
      exactRestingFills: exactResting,
      skipMicroBarWickCheck: true,
      skipMitigatedFriction: true,
      usePropPartialExits: true,
      retailTrapMaxTp1RR: 1.50,
      breakevenTriggerR: 1.50,
      intradayCloseMinutesEet: 0,
      enableHalfRiskCushion: false,
      enforceSymbolSessions: false,
      maxDailyLossPct: 100,
      vetoExcessiveFriction: true,
      maxSpreadToRisk: 0.25,
      enabledModels,
      experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 300) * 300;
        const primeSetups = [];
        for (const s of activeSymbols) {
          primeSetups.push(...evaluateUsIndexV2({
            sym: s,
            master: masterFrames[s],
            indices: getCausalIndices(s, cc),
            state,
            closeCutoff: cc,
            now,
            enabledIds: US_INDEX_V2_CANDIDATE_IDS,
            defaultPartials,
          }));
        }
        return { ok: true, primeSetups, totalScanned: 1, rankedPairs: [] };
      },
    },
  });

  return (res.rawDocs || [])
    .filter((d) => d.realizedR != null)
    .map((d) => ({
      sym,
      year,
      modelId: d.modelId,
      dir: d.dir,
      realizedR: Number(d.realizedR || 0),
      closedAt: d.closedAt,
      filledAt: d.filledAt,
    }));
}

async function runWorker() {
  const sym = process.env.IX2_SYM;
  const year = Number(process.env.IX2_YEAR);
  const t0 = Date.now();
  const pre = loadPreWithWarmup(sym, year);
  const ladd_exactT = await runPass(sym, year, pre, true, [1.2, 2.0, 3.0]);
  const ladd_exactF = await runPass(sym, year, pre, false, [1.2, 2.0, 3.0]);
  const brk_exactT = await runPass(sym, year, pre, true, [1.8]);
  const brk_exactF = await runPass(sym, year, pre, false, [1.8]);
  process.send({
    key: `${sym}_${year}`,
    sym,
    year,
    ladd_exactT,
    ladd_exactF,
    brk_exactT,
    brk_exactF,
    sec: +((Date.now() - t0) / 1000).toFixed(1),
  });
}

function summarize(trades, comm = 0.04) {
  const sorted = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, peak = 0, dd = 0;
  for (const t of sorted) {
    const r = Number(t.realizedR || 0) - comm;
    cum += r;
    if (cum > peak) peak = cum;
    if (peak - cum > dd) dd = peak - cum;
    if (r > 0.15) { w++; gw += r; }
    else if (r < -0.15) { l++; gl += Math.abs(r); }
    else { if (r >= 0) gw += r; else gl += Math.abs(r); }
  }
  const n = sorted.length;
  const netR = +(gw - gl).toFixed(2);
  const pf = gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0);
  const wr = (w + l) > 0 ? +(w * 100 / (w + l)).toFixed(1) : 0;
  return { n, wr, netR, pf, maxDdR: +dd.toFixed(2) };
}

async function runCoord() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const scriptPath = fileURLToPath(import.meta.url);
  const results = {};
  let idx = 0;
  console.log("=== EQUITY INDEX V2 DIGITAL TWIN 1M SCREEN (STRICTLY <= 2024-12-31 | -0.04R COMM) ===");
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= TASKS.length) return resolve();
      const { sym, year } = TASKS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], {
        env: { ...process.env, IX2_W: "1", IX2_SYM: sym, IX2_YEAR: String(year) },
        execArgv: ["--max-old-space-size=800"],
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
      c.on("message", (m) => { msg = m; });
      c.stderr.on("data", (d) => { const t = d.toString().trim(); if (t) console.error(`[${sym} ${year}]`, t); });
      c.on("exit", (code) => {
        if (code !== 0 || !msg) return reject(new Error(`${sym} ${year} exit ${code}`));
        results[msg.key] = msg;
        console.log(`  done ${sym} ${year} (${msg.sec}s)`);
        next();
      });
    };
    next();
  });

  await Promise.all([wk(), wk(), wk(), wk()]);
  fs.writeFileSync(OUT_PATH, JSON.stringify({ results }, null, 2));
  console.log(`\nSaved raw results -> ${OUT_PATH}`);

  const symYears = {
    NAS100: [2021, 2022, 2023, 2024],
    SP500: [2022, 2023, 2024],
    DJ30: [2018, 2019, 2020, 2021, 2022, 2023, 2024],
  };

  for (const sym of ["NAS100", "SP500", "DJ30"]) {
    const yrsList = symYears[sym];
    for (const [profileLabel, fieldT, fieldF] of [
      ["LADD [1.2/2/3]", "ladd_exactT", "ladd_exactF"],
      ["BRK18 [1.8 pure]", "brk_exactT", "brk_exactF"],
    ]) {
      console.log(`\n==================== ${sym} (${yrsList[0]}-${yrsList.at(-1)} 1m) | ${profileLabel} ====================`);
      const allT = yrsList.flatMap((y) => results[`${sym}_${y}`][fieldT]);
      const allF = yrsList.flatMap((y) => results[`${sym}_${y}`][fieldF]);
      for (const id of US_INDEX_V2_CANDIDATE_IDS) {
        const subT = allT.filter((t) => t.modelId === id);
        const subF = allF.filter((t) => t.modelId === id);
        const sT = summarize(subT);
        const sF = summarize(subF);
        const bT = summarize(subT.filter((t) => t.dir === 1));
        const rS = summarize(subT.filter((t) => t.dir === -1));
        const yStr = yrsList.map((y) => {
          const ys = summarize(subT.filter((t) => t.year === y));
          return `${y % 100}:${ys.netR >= 0 ? "+" : ""}${ys.netR.toFixed(1)}`;
        }).join(" ");
        console.log(
          `  ${id.padEnd(21)} | eT: N=${String(sT.n).padStart(3)} WR=${String(sT.wr).padStart(4)}% Net=${(sT.netR >= 0 ? "+" : "") + sT.netR.toFixed(1).padStart(5)}R PF=${sT.pf.toFixed(2)} DD=${sT.maxDdR.toFixed(1)}R` +
          ` | eF: Net=${(sF.netR >= 0 ? "+" : "") + sF.netR.toFixed(1).padStart(5)}R PF=${sF.pf.toFixed(2)}` +
          ` | B:${(bT.netR >= 0 ? "+" : "") + bT.netR.toFixed(1)}(${bT.pf.toFixed(2)}) S:${(rS.netR >= 0 ? "+" : "") + rS.netR.toFixed(1)}(${rS.pf.toFixed(2)}) | ${yStr}`
        );
      }
    }
  }
}

if (process.env.IX2_W === "1") runWorker().catch((e) => { console.error(e); process.exit(1); });
else runCoord().catch((e) => { console.error(e); process.exit(1); });
