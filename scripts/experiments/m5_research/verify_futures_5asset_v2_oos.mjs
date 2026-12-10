/**
 * Single-Shot Blind Out-Of-Sample (2025-2026) Digital Twin Verification
 * Portfolio: XAUUSD v2 + BTCUSD v1 + Equity Indices v2 (NAS100, SP500, DJ30)
 *
 * Strictly uses pre-frozen IS rules (zero OOS peeking/tuning):
 *  - XAUUSD_LOCKED_IDS (strategies_xauusd_v2.js)
 *  - BTCUSD_LOCKED_IDS (strategies_btcusd_v1.js, BUY-only on sqz_bo_d1 & 1700_ny_cont_d1)
 *  - US_INDEX_V2_LOCKED_BY_SYM + US_INDEX_V2_PARTIALS_BY_SYM (strategies_us_indices_v2.js)
 * Evaluates full unified 5-asset execution under BOTH exactT and exactF (-0.04R comm).
 */

import fs from "node:fs";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from "./experimental_replayDriver.js";
import { XAUUSD_LOCKED_IDS, XauusdV2State, evaluateXauusdV2 } from "./strategies_xauusd_v2.js";
import { BTCUSD_LOCKED_IDS, BtcusdV1State, evaluateBtcusdV1 } from "./strategies_btcusd_v1.js";
import {
  US_INDEX_V2_LOCKED_BY_SYM,
  US_INDEX_V2_PARTIALS_BY_SYM,
  US_INDEX_V2_LOCKED_IDS,
  UsIndexV2State,
  evaluateUsIndexV2,
} from "./strategies_us_indices_v2.js";

const SYMBOLS = ["XAUUSD", "BTCUSD", "NAS100", "SP500", "DJ30"];
const OOS_YEARS = [2025, 2026];
const BTC_BUY_ONLY = new Set(["btc_h1_sqz_bo_d1", "btc_1700_ny_cont_d1"]);
const OUT_DIR = "C:/Users/chand/.gemini/antigravity/brain/e191dd3b-e98e-4130-a11d-2c9804034d75/scratch";
const OUT_PATH = `${OUT_DIR}/futures_5asset_v2_oos_2025_2026.json`;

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
  const lc = sym.toLowerCase();
  const fp = `R:/TradeSpace/tick-data/${sym}/${lc}_1m_${year}.json`;
  if (!fs.existsSync(fp)) throw new Error(`Missing OOS/warmup 1m file: ${fp}`);
  return JSON.parse(fs.readFileSync(fp, "utf8")).map(mapBar).sort((a, b) => a.t - b.t);
}

function loadPre5Assets(year) {
  const masterFrames = {};
  const barMaps = {};
  const paperSpecs = {};
  let minEndT = Infinity;

  for (const sym of SYMBOLS) {
    const curr = load1mYear(sym, year);
    const firstCurrT = curr[0].t;
    const warm = load1mYear(sym, year - 1).slice(-120000).filter((b) => b.t < firstCurrT);
    const all = [...warm, ...curr];
    const spec = KNOWN_ASSET_SPECS[sym];
    masterFrames[sym] = {
      M5: resampleBars(all, 300),
      M15: resampleBars(all, 900),
      M30: resampleBars(all, 1800),
      H1: resampleBars(all, 3600),
      H4: resampleBars(all, 14400),
      D1: resampleBars(all, 86400),
    };
    barMaps[sym] = new Map(curr.map((b) => [b.t, b]));
    paperSpecs[sym] = {
      symbol: sym,
      ...spec,
      volume_min: spec.volume_min || 0.01,
      volume_max: spec.volume_max || 100,
      volume_step: spec.volume_step || 0.01,
    };
    if (curr[curr.length - 1].t < minEndT) minEndT = curr[curr.length - 1].t;
  }
  return { activeSymbols: SYMBOLS, masterFrames, barMaps, paperSpecs, endT: minEndT };
}

async function runOosPass(year, pre, exactResting) {
  const xauState = new XauusdV2State("XAUUSD", pre.paperSpecs.XAUUSD.digits, pre.paperSpecs.XAUUSD.spread);
  const btcState = new BtcusdV1State("BTCUSD", pre.paperSpecs.BTCUSD.digits, pre.paperSpecs.BTCUSD.spread);
  const ixStates = {
    NAS100: new UsIndexV2State("NAS100", pre.paperSpecs.NAS100.digits, pre.paperSpecs.NAS100.spread),
    SP500: new UsIndexV2State("SP500", pre.paperSpecs.SP500.digits, pre.paperSpecs.SP500.spread),
    DJ30: new UsIndexV2State("DJ30", pre.paperSpecs.DJ30.digits, pre.paperSpecs.DJ30.spread),
  };

  const startDate = `${year}-01-02T00:00:00Z`;
  const endDate = new Date((pre.endT - 60) * 1000).toISOString();
  const enabledModels = Object.fromEntries(
    [...XAUUSD_LOCKED_IDS, ...BTCUSD_LOCKED_IDS, ...US_INDEX_V2_LOCKED_IDS].map((id) => [id, true])
  );

  const res = await runDigitalTwinReplay({
    symbols: SYMBOLS,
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
          const indices = getCausalIndices(s, cc);
          if (s === "XAUUSD") {
            primeSetups.push(...evaluateXauusdV2({
              sym: s, master: masterFrames[s], indices, state: xauState, closeCutoff: cc, now,
              enabledIds: XAUUSD_LOCKED_IDS, usePartials: true,
            }));
          } else if (s === "BTCUSD") {
            const btcSetups = evaluateBtcusdV1({
              sym: s, master: masterFrames[s], indices, state: btcState, closeCutoff: cc, now,
              enabledIds: BTCUSD_LOCKED_IDS, usePartials: true,
            });
            for (const bSetup of btcSetups) {
              const mid = bSetup.entryModel?.id || bSetup.modelId;
              if (BTC_BUY_ONLY.has(mid) && bSetup.dir !== 1) continue;
              primeSetups.push(bSetup);
            }
          } else if (ixStates[s]) {
            primeSetups.push(...evaluateUsIndexV2({
              sym: s, master: masterFrames[s], indices, state: ixStates[s], closeCutoff: cc, now,
              enabledIds: US_INDEX_V2_LOCKED_BY_SYM[s],
              partialsById: US_INDEX_V2_PARTIALS_BY_SYM[s],
              defaultPartials: [1.2, 2.0, 3.0],
            }));
          }
        }
        return { ok: true, primeSetups, totalScanned: activeSymbols.length, rankedPairs: [] };
      },
    },
  });

  return (res.rawDocs || [])
    .filter((d) => d.realizedR != null)
    .map((d) => ({
      sym: d.symbol || d.canonicalSymbol,
      year,
      modelId: d.modelId,
      dir: d.dir,
      realizedR: Number(d.realizedR || 0),
      filledAt: d.filledAt,
      closedAt: d.closedAt,
      entryPrice: d.filledPrice || d.entryPrice,
      slPrice: d.initialSlPrice || d.slPrice,
      tpPrice: d.tpPrice,
    }));
}

function summarize(trades, comm = 0.04) {
  const s = [...trades].sort((a, b) => (a.closedAt || a.filledAt || "").localeCompare(b.closedAt || b.filledAt || ""));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0;
  for (const t of s) {
    const r = t.realizedR - comm;
    cum += r;
    if (cum > pk) pk = cum;
    if (pk - cum > dd) dd = pk - cum;
    if (r > 0.15) { w++; gw += r; }
    else if (r < -0.15) { l++; gl += Math.abs(r); }
    else { if (r >= 0) gw += r; else gl += Math.abs(r); }
  }
  return {
    n: s.length,
    w,
    l,
    be: s.length - w - l,
    wr: +(w * 100 / Math.max(1, w + l)).toFixed(1),
    netR: +(gw - gl).toFixed(2),
    pf: gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0),
    dd: +dd.toFixed(2),
  };
}

async function runWorker() {
  const year = Number(process.env.OOS_YEAR);
  const t0 = Date.now();
  const pre = loadPre5Assets(year);
  const exactT = await runOosPass(year, pre, true);
  const exactF = await runOosPass(year, pre, false);
  process.send({ year, exactT, exactF, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const sp = fileURLToPath(import.meta.url);
  const results = {};
  console.log("=== SINGLE-SHOT BLIND 5-ASSET V2 OOS VERIFICATION (2025-2026 | -0.04R COMM) ===");
  await Promise.all(OOS_YEARS.map((year) => new Promise((res, rej) => {
    let msg = null;
    const c = fork(sp, [], {
      env: { ...process.env, OOS_W: "1", OOS_YEAR: String(year) },
      execArgv: ["--max-old-space-size=2048"],
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    c.on("message", (m) => { msg = m; });
    c.stderr.on("data", (d) => { const t = d.toString().trim(); if (t) console.error(`[${year}]`, t); });
    c.on("exit", (code) => {
      if (code !== 0 || !msg) return rej(new Error(`OOS ${year} exit ${code}`));
      results[year] = msg;
      console.log(`  done OOS ${year} (${msg.sec}s)`);
      res();
    });
  })));

  fs.writeFileSync(OUT_PATH, JSON.stringify({ results }, null, 2));
  console.log(`\nSaved OOS raw trades -> ${OUT_PATH}`);

  for (const mode of ["exactT", "exactF"]) {
    const all = OOS_YEARS.flatMap((y) => results[y][mode]);
    const tot = summarize(all);
    console.log(`\n=== BLIND OOS 2025-2026 | MODE: ${mode} (Equal 1.0R) ===`);
    console.log(`  PORTFOLIO TOTAL: N=${tot.n} (${tot.w}W/${tot.l}L/${tot.be}BE) WR=${tot.wr}% Net=${tot.netR >= 0 ? "+" : ""}${tot.netR}R PF=${tot.pf} DD=${tot.dd}R`);
    for (const y of OOS_YEARS) {
      const sy = summarize(all.filter((t) => t.year === y));
      console.log(`    ${y}: N=${sy.n} WR=${sy.wr}% Net=${sy.netR >= 0 ? "+" : ""}${sy.netR}R PF=${sy.pf} DD=${sy.dd}R`);
    }
    for (const sym of SYMBOLS) {
      const sub = all.filter((t) => t.sym === sym);
      const ss = summarize(sub);
      const b = summarize(sub.filter((t) => t.dir === 1));
      const sr = summarize(sub.filter((t) => t.dir === -1));
      console.log(`    ${sym.padEnd(7)}: N=${String(ss.n).padStart(3)} WR=${String(ss.wr).padStart(4)}% Net=${(ss.netR >= 0 ? "+" : "") + ss.netR.toFixed(1).padStart(5)}R PF=${ss.pf.toFixed(2)} DD=${ss.dd.toFixed(1)}R | B:${(b.netR >= 0 ? "+" : "") + b.netR.toFixed(1)}(${b.pf.toFixed(2)}) S:${(sr.netR >= 0 ? "+" : "") + sr.netR.toFixed(1)}(${sr.pf.toFixed(2)})`);
    }
  }
}

if (process.env.OOS_W === "1") runWorker().catch((e) => { console.error(e); process.exit(1); });
else runCoord().catch((e) => { console.error(e); process.exit(1); });
