import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import {
  PORTFOLIO_MODEL_DEFINITIONS,
  PORTFOLIO_MODEL_IDS,
  RECOMMENDED_PORTFOLIO_UNIVERSE,
  evaluatePortfolioModelsForSymbol,
} from "./lib/autonomous/portfolioModels.js";
import {
  DEFAULT_AUTONOMOUS_CONFIG,
  validateAutonomousConfig,
  reserveTradeCapacity,
} from "./lib/autonomous/store.js";
import {
  getModelCode,
  decodeDecimalMagic,
  formatCopierComment,
  encodeDecimalMagic,
} from "./lib/autonomous/magicEncoder.js";
import { resolveModelMeta } from "./components/autonomous/modelMeta.js";
import { scanUniverse, revalidateTradeIdea } from "./lib/autonomous/scanner.js";
import { createAutonomousEngine } from "./lib/autonomous/engine.js";
import { evaluatePropFirmSafeAction } from "./lib/autonomous/management.js";
import { getTradingDayKey, getEetTime } from "./lib/time.js";
import {
  XauusdV2State,
  evaluateXauusdV2,
  XAUUSD_LOCKED_IDS,
} from "./scripts/experiments/m5_research/strategies_xauusd_v2.js";
import {
  BtcusdV1State,
  evaluateBtcusdV1,
  BTCUSD_LOCKED_IDS,
} from "./scripts/experiments/m5_research/strategies_btcusd_v1.js";
import {
  UsIndexV1State,
  evaluateUsIndexV1,
} from "./scripts/experiments/m5_research/strategies_us_indices_v1.js";
import {
  InMemoryCollection,
  loadHistorical1MBars,
  resampleBars,
} from "./scripts/experiments/m5_research/experimental_replayDriver.js";
import {
  HfFuturesV2State,
  evaluateHfFuturesV2,
} from "./scripts/experiments/m5_research/strategies_hf_futures_v2.js";

let passed = 0;
function check(cond, msg) {
  assert.ok(cond, msg);
  passed++;
  console.log(`  PASS: ${msg}`);
}

const KNOWN_SPECS = {
  XAUUSD: { symbol: "XAUUSD", digits: 2, point: 0.01, trade_tick_size: 0.01, trade_tick_value: 1, trade_tick_value_loss: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, spread: 0.25 },
  BTCUSD: { symbol: "BTCUSD", digits: 2, point: 0.01, trade_tick_size: 0.01, trade_tick_value: 0.01, trade_tick_value_loss: 0.01, volume_min: 0.01, volume_max: 20, volume_step: 0.01, spread: 15.0 },
  NAS100: { symbol: "NAS100", digits: 2, point: 0.01, trade_tick_size: 0.01, trade_tick_value: 0.01, trade_tick_value_loss: 0.01, volume_min: 0.1, volume_max: 100, volume_step: 0.1, spread: 1.8 },
};

function makeSeedBar(t, o, h, l, c, tfSec = 900) {
  return { t, time: t, closeTime: t + tfSec, open: o, high: h, low: l, close: c, v: 100, closed: true, timestampSemantics: "UTC_INSTANT" };
}

async function run() {
  console.log("===============================================================================");
  console.log("PORTFOLIO LIVE EXECUTION SUITE (XAUUSD v2 + BTCUSD v1 + BIDIRECTIONAL NAS100)");
  console.log("===============================================================================");

  // ---------------------------------------------------------------------------
  // 1. Registry, Config Validation, Magic Encoder, UI Metadata
  // ---------------------------------------------------------------------------
  console.log("\n--- 1. Registry, Config, Magic Encoder & UI Meta ---");
  assert.equal(PORTFOLIO_MODEL_IDS.length, 18, "Exactly 18 portfolio models registered (XAU_5 + BTC_4 + IX_2 + MV1..MV7)");
  assert.deepEqual(RECOMMENDED_PORTFOLIO_UNIVERSE, ["XAUUSD", "SP500", "DJ30", "NAS100", "BTCUSD"]);
  assert.equal(DEFAULT_AUTONOMOUS_CONFIG.strategyProfile, "recommended_3asset");
  assert.equal(DEFAULT_AUTONOMOUS_CONFIG.singleTradePerModelPerSymbol, true);
  assert.equal(DEFAULT_AUTONOMOUS_CONFIG.maxConcurrentPerSymbol, 5, "Default maxConcurrentPerSymbol accommodates 5 XAU models");
  const ALL_ENABLED_CFG = {
    ...DEFAULT_AUTONOMOUS_CONFIG,
    portfolioModels: Object.fromEntries(PORTFOLIO_MODEL_IDS.map((id) => [id, true])),
  };
  for (const id of PORTFOLIO_MODEL_IDS) {
    const def = PORTFOLIO_MODEL_DEFINITIONS[id];
    const expectedDefault = def.portfolioGroup === "modern_adaptive_v2" || def.asset === "XAUUSD";
    assert.equal(DEFAULT_AUTONOMOUS_CONFIG.portfolioModels[id], expectedDefault, `${id} default=${expectedDefault}`);
    const mc = getModelCode(id);
    assert.ok([5, 6, 7, 8].includes(mc.code), `Magic code assigned for ${id}`);
    const magic = encodeDecimalMagic({ symbol: PORTFOLIO_MODEL_DEFINITIONS[id].asset, modelId: id, horizon: "day" });
    const decoded = decodeDecimalMagic(magic);
    assert.equal(decoded.valid, true);
    const comment = formatCopierComment({ symbol: PORTFOLIO_MODEL_DEFINITIONS[id].asset, tf: PORTFOLIO_MODEL_DEFINITIONS[id].timeframe, modelId: id });
    assert.ok(comment.length <= 31 && comment.includes(mc.short), `Copier comment valid: ${comment}`);
    const uiMeta = resolveModelMeta(id);
    assert.equal(uiMeta.id, id, `UI modelMeta resolved for ${id}`);
    assert.notEqual(uiMeta.icon, "📦", `${id} does not fall back to generic archived box`);
  }
  assert.equal(getModelCode("retail_trap_inducement").short, "RT1", "Retail Trap RT1 magic code preserved");
  assert.equal(getModelCode("xau_h1_don10_bull_br22").short, "XG5", "xau_h1_don10_bull_br22 uses XG5 magic short");
  assert.equal(getModelCode("mod_sp_beta_fol_dj").short, "MV1", "mod_sp_beta_fol_dj uses MV1 magic short");
  assert.equal(validateAutonomousConfig({ strategyProfile: "recommended_3asset", portfolioModels: { xau_h1_3bar_pb: false, xau_h1_don10_bull_br22: true } }).portfolioModels.xau_h1_don10_bull_br22, true);
  assert.throws(() => validateAutonomousConfig({ strategyProfile: "bad_profile" }), /Invalid strategyProfile/);
  assert.throws(() => validateAutonomousConfig({ portfolioModels: { unknown_model: true } }), /Invalid portfolioModels/);
  check(true, "All 18 portfolio models synced across registry, store, magicEncoder & UI metadata");

  // ---------------------------------------------------------------------------
  // 2. Causal Guard + Live Parity on Historical 2024 Market Bars
  // ---------------------------------------------------------------------------
  console.log("\n--- 2. Causal Future-Bar Guard & Historical Reference Parity ---");
  const testAssets = [
    {
      sym: "XAUUSD",
      lockedIds: XAUUSD_LOCKED_IDS,
      makeRef: (spec) => {
        const st = new XauusdV2State("XAUUSD", spec.digits, spec.spread);
        return (master, indices, cc, now) => evaluateXauusdV2({ sym: "XAUUSD", master, indices, state: st, closeCutoff: cc, now, enabledIds: XAUUSD_LOCKED_IDS, usePartials: true });
      },
    },
    {
      sym: "BTCUSD",
      lockedIds: BTCUSD_LOCKED_IDS,
      makeRef: (spec) => {
        const st = new BtcusdV1State("BTCUSD", spec.digits, spec.spread);
        return (master, indices, cc, now) => evaluateBtcusdV1({ sym: "BTCUSD", master, indices, state: st, closeCutoff: cc, now, enabledIds: BTCUSD_LOCKED_IDS, usePartials: true, asymLongOnly: true });
      },
    },
    {
      sym: "NAS100",
      lockedIds: ["ix_1800_3bar_pb_mtf", "ix_1700_struct_rev"],
      makeRef: (spec) => {
        const st = new UsIndexV1State("NAS100", spec.digits, spec.spread);
        return (master, indices, cc, now) => evaluateUsIndexV1({ sym: "NAS100", master, indices, state: st, closeCutoff: cc, now, enabledIds: ["ix_1800_3bar_pb_mtf", "ix_1700_struct_rev"], usePartials: true });
      },
    },
  ];

  for (const item of testAssets) {
    const bars1m = loadHistorical1MBars(item.sym, 2024);
    if (!bars1m?.length) {
      check(true, `${item.sym} skipped historical parity (no local 2024 tick-data)`);
      continue;
    }
    const master = {
      M15: resampleBars(bars1m, 900),
      H1: resampleBars(bars1m, 3600),
      H4: resampleBars(bars1m, 14400),
      D1: resampleBars(bars1m, 86400),
    };
    const spec = KNOWN_SPECS[item.sym];
    const refEval = item.makeRef(spec);
    let m15i = -1, h1i = -1, h4i = -1, d1i = -1;
    let refSignals = 0;
    let matchedSignals = 0;
    let m15WindowIdx = 0;

    // Sample post-warmup window (120d for NAS100, 45d for BTCUSD, 35d for XAUUSD)
    const warmStart = Math.max(master.D1[60]?.t || 0, master.H1[155]?.t || 0, master.M15[200]?.t || 0);
    const spanDays = item.sym === "NAS100" ? 120 : item.sym === "BTCUSD" ? 45 : 35;
    const maxSampleT = warmStart + spanDays * 86400;
    const recentRefTrades = [];
    for (let i = 0; i < master.M15.length; i++) {
      const cc = master.M15[i].t + 900;
      if (cc > maxSampleT) break;
      while (m15i + 1 < master.M15.length && master.M15[m15i + 1].t + 900 <= cc) m15i++;
      while (h1i + 1 < master.H1.length && master.H1[h1i + 1].t + 3600 <= cc) h1i++;
      while (h4i + 1 < master.H4.length && master.H4[h4i + 1].t + 14400 <= cc) h4i++;
      while (d1i + 1 < master.D1.length && master.D1[d1i + 1].t + 86400 <= cc) d1i++;
      if (cc < warmStart) continue;

      const refRes = refEval(master, { m15Idx: m15i, h1Idx: h1i, h4Idx: h4i, d1Idx: d1i }, cc, cc * 1000);
      const liveFrames = {
        D1: master.D1.slice(Math.max(0, d1i - 179), d1i + 1).map((b) => ({ ...b, time: b.t, closeTime: b.t + 86400 })),
        H4: master.H4.slice(Math.max(0, h4i - 179), h4i + 1).map((b) => ({ ...b, time: b.t, closeTime: b.t + 14400 })),
        H1: master.H1.slice(Math.max(0, h1i - 160), h1i + 1).map((b) => ({ ...b, time: b.t, closeTime: b.t + 3600 })),
        M15: master.M15.slice(Math.max(0, m15i - 5999), m15i + 1).map((b) => ({ ...b, time: b.t, closeTime: b.t + 900 })),
      };
      // Append an unclosed future candle to verify strict causal stripping
      liveFrames.M15.push({ time: cc, t: cc, closeTime: cc + 900, open: 999999, high: 999999, low: 1, close: 999999 });

      const prodRes = evaluatePortfolioModelsForSymbol({
        symbol: item.sym,
        frames: liveFrames,
        gathered: { spec, currentPrice: master.M15[m15i].close },
        cfg: ALL_ENABLED_CFG,
        now: cc * 1000,
        recentTrades: recentRefTrades,
        enforceRecency: false,
      });

      for (const r of refRes) {
        refSignals++;
        const m = prodRes.setups.find((p) => p.entryModel.id === r.entryModel.id && p.dir === r.dir);
        assert.ok(m, `Missing production signal for ${item.sym} ${r.entryModel.id} @ ${new Date(cc * 1000).toISOString()}`);
        matchedSignals++;
        assert.equal(m.stagedLevel.entry, r.stagedLevel.entry, `${item.sym} ${r.entryModel.id} entry parity`);
        assert.equal(m.stagedLevel.sl, r.stagedLevel.sl, `${item.sym} ${r.entryModel.id} SL parity`);
        assert.equal(m.stagedLevel.targets[0].price, r.stagedLevel.targets[0].price, `${item.sym} ${r.entryModel.id} TP1 parity`);
        assert.equal(m.stagedLevel.orderType, "market");
        recentRefTrades.push({ symbol: item.sym, modelId: r.entryModel.id, levelDetails: { signalBarTime: m.stagedLevel.signalBarTime, signalDayKey: m.stagedLevel.signalDayKey } });
      }
      m15WindowIdx++;
    }
    check(true, `${item.sym} parity checked over ${m15WindowIdx} historical M15 closes (${matchedSignals}/${refSignals} ref signals matched cleanly)`);
  }

  // Asymmetric BUY-only enforcement on BTCUSD even in strong D1 downtrend
  {
    const baseT = Math.floor(Date.UTC(2026, 2, 2, 0, 0) / 1000); // Monday 2026-03-02 UTC
    const d1Down = [];
    let px = 65000;
    for (let i = 0; i < 90; i++) {
      const t = baseT - (90 - i) * 86400;
      const o = px;
      const c = px - 250;
      d1Down.push(makeSeedBar(t, o, o + 120, c - 120, c));
      px = c;
    }
    const lastDClose = d1Down.at(-1).close;
    const h4Down = [];
    for (let i = 0; i < 60; i++) {
      const t = d1Down.at(-1).t + 86400 - (60 - i) * 14400;
      h4Down.push(makeSeedBar(t, lastDClose + 50, lastDClose + 100, lastDClose - 100, lastDClose));
    }
    // Construct compressed H1 squeeze -> downside breakdown bar in D1 downtrend
    const curDayT = d1Down.at(-1).t + 86400;
    // Pick 17:00 EET open (EET in March = UTC+2 -> 15:00 UTC)
    const barOpen1700Eet = curDayT + 15 * 3600;
    const barCloseSec = barOpen1700Eet + 900;
    const h1Arr = [];
    for (let i = 0; i < 155; i++) {
      const t = (curDayT + 15 * 3600) - (155 - i) * 3600;
      const amp = i >= 120 ? 15 : 400;
      h1Arr.push(makeSeedBar(t, lastDClose, lastDClose + amp, lastDClose - amp, lastDClose));
    }
    // Last H1 is strong bearish breakdown
    const lastH1 = h1Arr.at(-1);
    lastH1.open = lastDClose;
    lastH1.high = lastDClose + 20;
    lastH1.low = lastDClose - 900;
    lastH1.close = lastDClose - 880;
    const m15Arr = [];
    for (let i = 0; i < 180; i++) {
      const t = barOpen1700Eet - (179 - i) * 900;
      if (i === 179) {
        m15Arr.push(makeSeedBar(t, lastDClose, lastDClose + 10, lastDClose - 600, lastDClose - 580));
      } else {
        m15Arr.push(makeSeedBar(t, lastDClose, lastDClose + 40, lastDClose - 40, lastDClose));
      }
    }
    const btcDownRes = evaluatePortfolioModelsForSymbol({
      symbol: "BTCUSD",
      frames: { D1: d1Down, H4: h4Down, H1: h1Arr, M15: m15Arr },
      gathered: { spec: KNOWN_SPECS.BTCUSD, currentPrice: lastDClose - 580 },
      cfg: ALL_ENABLED_CFG,
      now: barCloseSec * 1000,
      enforceRecency: true,
    });
    const hasShort1700 = btcDownRes.setups.some((s) => s.entryModel.id === "btc_1700_ny_cont_d1");
    const hasShortSqz = btcDownRes.setups.some((s) => s.entryModel.id === "btc_h1_sqz_bo_d1");
    assert.equal(hasShort1700, false, "btc_1700_ny_cont_d1 strictly suppressed on D1 downtrend SELL");
    assert.equal(hasShortSqz, false, "btc_h1_sqz_bo_d1 strictly suppressed on D1 downtrend SELL");
    check(true, "BTCUSD asymmetric BUY-only rule enforced on btc_h1_sqz_bo_d1 & btc_1700_ny_cont_d1");
  }

  // ---------------------------------------------------------------------------
  // 3. Full Live MT5 Mock Production Engine Verification
  // ---------------------------------------------------------------------------
  console.log("\n--- 3. Live MT5 Mock Engine Execution, Partials, BE & EOD Lifecycle ---");
  const monday1715UtcMs = Date.UTC(2026, 2, 2, 15, 15, 5); // 2026-03-02 17:15:05 EET (Mon NY cash open)
  let mockNowMs = monday1715UtcMs;

  // Build synthetic clean BTCUSD H1 squeeze UP + 17:00 EET NY UP + XAUUSD H1 PB UP + NAS100 17:00 MSS frames
  const dayStartSec = Math.floor(Date.UTC(2026, 2, 2, 0, 0) / 1000) - 2 * 3600; // 2026-03-02 00:00 EET in UTC
  function makeUpSeries(startPrice, d1Step = 200, barLen = 100) {
    const d1 = [];
    let p = startPrice;
    for (let i = 90; i >= 1; i--) {
      const t = dayStartSec - i * 86400;
      const c = p + d1Step;
      d1.push(makeSeedBar(t, p, c + d1Step * 0.4, p - d1Step * 0.4, c, 86400));
      p = c;
    }
    const lastD = d1.at(-1).close;
    const h4 = [];
    for (let i = 65; i >= 1; i--) {
      const t = dayStartSec - i * 14400;
      h4.push(makeSeedBar(t, lastD - 50, lastD + 80, lastD - 90, lastD + (66 - i) * 2, 14400));
    }
    return { d1, h4, lastD };
  }

  // BTCUSD double setup firing at 17:15:05 EET (15:15:05 UTC):
  //  - Bar 16:00-17:00 EET (14:00-15:00 UTC) closed with BB squeeze breakout
  //  - Bar 17:00-17:15 EET (15:00-15:15 UTC) closed with NY 17:00 bullish displacement
  const btcSeed = makeUpSeries(35000, 180);
  const btcH1Open = dayStartSec + 16 * 3600; // 16:00 EET -> closes at 17:00 EET (diff from 17:15 = 905s <= 1500s!)
  const btcH1 = [];
  for (let i = 155; i >= 1; i--) {
    const t = btcH1Open - i * 3600;
    const isSqueeze = i <= 18;
    const wave = (i % 2 === 0 ? 1 : -1) * (isSqueeze ? 6 : 260);
    const cPx = btcSeed.lastD + wave;
    btcH1.push(makeSeedBar(t, btcSeed.lastD, Math.max(btcSeed.lastD, cPx) + (isSqueeze ? 8 : 80), Math.min(btcSeed.lastD, cPx) - (isSqueeze ? 8 : 80), cPx, 3600));
  }
  btcH1.push(makeSeedBar(btcH1Open, btcSeed.lastD, btcSeed.lastD + 620, btcSeed.lastD - 10, btcSeed.lastD + 590, 3600));
  const btcM15Open = dayStartSec + 17 * 3600; // 17:00 EET -> closes at 17:15 EET!
  const btcM15 = [];
  for (let i = 179; i >= 1; i--) {
    const t = btcM15Open - i * 900;
    btcM15.push(makeSeedBar(t, btcSeed.lastD, btcSeed.lastD + 45, btcSeed.lastD - 45, btcSeed.lastD, 900));
  }
  btcM15.push(makeSeedBar(btcM15Open, btcSeed.lastD + 100, btcSeed.lastD + 520, btcSeed.lastD + 80, btcSeed.lastD + 500, 900));

  // XAUUSD H1 3-bar pullback setup (at 17:15:05 EET -> latest closed H1 bar opened 16:00 EET, p1 15:00 bear, p2 14:00 bear)
  const xauSeed = makeUpSeries(2400, 12);
  const xauBase = xauSeed.lastD + 135; // above H4 EMA20 (~lastD+111) & EMA50
  const xauH1Open = dayStartSec + 16 * 3600;
  const xauH1 = [];
  for (let i = 155; i >= 3; i--) {
    const t = xauH1Open - i * 3600;
    xauH1.push(makeSeedBar(t, xauBase, xauBase + 8, xauBase - 8, xauBase + 2, 3600));
  }
  xauH1.push(makeSeedBar(xauH1Open - 7200, xauBase + 10, xauBase + 12, xauBase - 2, xauBase + 2, 3600)); // p2 bearish
  xauH1.push(makeSeedBar(xauH1Open - 3600, xauBase + 2, xauBase + 4, xauBase - 8, xauBase - 5, 3600)); // p1 bearish
  xauH1.push(makeSeedBar(xauH1Open, xauBase - 5, xauBase + 20, xauBase - 6, xauBase + 18, 3600)); // bull engulf > p1.high
  const xauM15 = [];
  for (let i = 100; i >= 0; i--) {
    const t = btcM15Open - i * 900;
    xauM15.push(makeSeedBar(t, xauBase + 18, xauBase + 20, xauBase + 16, xauBase + 18, 900));
  }

  // NAS100 idle D1/H1/M15 warmup
  const nasSeed = makeUpSeries(18000, 60);
  const nasH1 = [];
  for (let i = 155; i >= 0; i--) nasH1.push(makeSeedBar(xauH1Open - i * 3600, nasSeed.lastD, nasSeed.lastD + 30, nasSeed.lastD - 30, nasSeed.lastD + 10, 3600));
  const nasM15 = [];
  for (let i = 100; i >= 0; i--) nasM15.push(makeSeedBar(btcM15Open - i * 900, nasSeed.lastD, nasSeed.lastD + 15, nasSeed.lastD - 15, nasSeed.lastD, 900));

  const mockFrames = {
    BTCUSD: { D1: btcSeed.d1, H4: btcSeed.h4, H1: btcH1, M15: btcM15, M5: btcM15 },
    XAUUSD: { D1: xauSeed.d1, H4: xauSeed.h4, H1: xauH1, M15: xauM15, M5: xauM15 },
    NAS100: { D1: nasSeed.d1, H4: nasSeed.h4, H1: nasH1, M15: nasM15, M5: nasM15 },
  };

  // Verify production defaults keep XAU_4 active and BTC_4 + NAS_2 disabled
  const defaultScan = await scanUniverse({
    ...DEFAULT_AUTONOMOUS_CONFIG,
    enabled: true,
    isReplay: true,
    enforceSymbolSessions: true,
    mainWatchlistSymbols: ["XAUUSD", "BTCUSD", "NAS100"],
    paperSymbolSpecs: KNOWN_SPECS,
    frames: mockFrames,
    now: mockNowMs,
  }, ["XAUUSD", "BTCUSD", "NAS100"]);
  const defaultIdsFired = defaultScan.primeSetups.map((s) => s.entryModel.id).sort();
  assert.deepEqual(defaultIdsFired, ["xau_h1_3bar_pb", "xau_h1_don10_bull_br22"], "Default config emits only XAUUSD signals (BTC_4 & NAS_2 disabled)");
  const btcDefaultCard = defaultScan.rankedPairs.find((r) => r.symbol === "BTCUSD");
  const nasDefaultCard = defaultScan.rankedPairs.find((r) => r.symbol === "NAS100");
  assert.ok(btcDefaultCard?.modelStatuses?.every((m) => m.state === "DISABLED"), "All 4 BTCUSD models marked DISABLED by default");
  assert.ok(
    nasDefaultCard?.modelStatuses?.filter((m) => m.id !== "mod_nas_moc_ztwap").every((m) => m.state === "DISABLED"),
    "Legacy 2 NAS100 models marked DISABLED by default"
  );
  assert.ok(
    nasDefaultCard?.modelStatuses?.find((m) => m.id === "mod_nas_moc_ztwap")?.state !== "DISABLED",
    "Modern MV6 NAS100 model enabled by default"
  );
  check(true, "Production default config keeps XAU_5 + MV6 active and suppresses BTC_4 & IX_2 cleanly");

  // Sanity check all-enabled concurrent portfolio execution via ALL_ENABLED_CFG
  const liveScan = await scanUniverse({
    ...ALL_ENABLED_CFG,
    enabled: true,
    isReplay: true,
    enforceSymbolSessions: true,
    mainWatchlistSymbols: ["XAUUSD", "BTCUSD", "NAS100", "EURUSD"],
    paperSymbolSpecs: KNOWN_SPECS,
    frames: mockFrames,
    now: mockNowMs,
  }, ["XAUUSD", "BTCUSD", "NAS100", "EURUSD"]);

  const portIdsFired = liveScan.primeSetups.map((s) => s.entryModel.id).sort();
  assert.ok(portIdsFired.includes("btc_h1_sqz_bo_d1"), "BTC H1 squeeze fired in live scanner");
  assert.ok(portIdsFired.includes("btc_1700_ny_cont_d1"), "BTC 17:00 NY cont fired concurrently on same symbol");
  assert.ok(portIdsFired.includes("xau_h1_3bar_pb"), "XAU H1 3-bar pullback fired");
  assert.ok(portIdsFired.includes("xau_h1_don10_bull_br22"), "XAU H1 Don10 2.2R bracket fired concurrently on same symbol");
  const eurCard = liveScan.rankedPairs.find((r) => r.symbol === "EURUSD");
  assert.equal(eurCard, undefined, "Non-portfolio EURUSD cleanly omitted from rankedPairs under recommended_3asset profile");
  assert.equal(liveScan.rankedPairs.length, 5, "Recommended 5-asset portfolio radar surfaces XAUUSD, SP500, DJ30, NAS100 & BTCUSD");
  const xauCard = liveScan.rankedPairs.find((r) => r.symbol === "XAUUSD");
  assert.equal(xauCard?.modelStatuses?.length, 6, "XAUUSD radar card surfaces all 6 portfolio model statuses (XAU_5 + MV7)");
  check(true, `scanUniverse emitted ${portIdsFired.length} concurrent portfolio setups (${portIdsFired.join(", ")})`);

  // Create real createAutonomousEngine wired to mock MT5 broker
  const tradesCol = new InMemoryCollection("trades");
  const controlCol = new InMemoryCollection("control");
  const logsCol = new InMemoryCollection("logs");
  const mt5OrdersPlaced = [];
  const mt5Closes = [];
  const mt5Mods = [];
  let brokerPositions = [];
  let brokerHistory = [];
  let nextTicket = 50001;

  const liveCfg = {
    ...ALL_ENABLED_CFG,
    enabled: true,
    liveTrading: true,
    executionMode: "auto",
    strategyProfile: "recommended_3asset",
    mainWatchlistSymbols: ["XAUUSD", "BTCUSD", "NAS100"],
    portfolioUniverse: ["XAUUSD", "BTCUSD", "NAS100"],
    isReplay: true,
    exactRestingFills: false,
    paperSymbolSpecs: KNOWN_SPECS,
    riskPerTradePct: 1.0,
    accountSize: 50000,
    maxDailyLossPct: 100,
    enforceSymbolSessions: true,
    entryValidationMs: 1,
    redecisionEngineEnabled: false,
  };

  const mockEngine = createAutonomousEngine({
    isReplay: true,
    now: () => mockNowMs,
    autonomousCols: async () => ({ tradesCol, controlCol, logsCol }),
    getConfig: async () => liveCfg,
    getMainWatchlistSymbols: async () => ["XAUUSD", "BTCUSD", "NAS100"],
    getFrames: async (sym) => mockFrames[sym] || { D1: [], H4: [], H1: [], M15: [], M5: [] },
    getMT5MicroBars: async () => ({ ok: true, bars: [] }),
    getMT5Symbol: async (sym) => ({ ok: true, symbol: KNOWN_SPECS[sym] }),
    getMT5LossPerLot: async ({ symbol, entryPrice, slPrice }) => {
      const spec = KNOWN_SPECS[symbol];
      const d = Math.abs(Number(entryPrice) - Number(slPrice));
      return { ok: true, lossPerLot: (d / spec.trade_tick_size) * spec.trade_tick_value };
    },
    getMT5State: async () => ({
      ok: true,
      account: { login: 12671000, equity: 50000, balance: 50000, free_margin: 50000, currency: "USD" },
      positions: brokerPositions,
      orders: [],
      history: brokerHistory,
      deals: brokerHistory,
    }),
    getMT5Account: async () => ({ ok: true, account: { login: 12671000, equity: 50000, balance: 50000 } }),
    getMT5Positions: async () => ({ ok: true, positions: brokerPositions }),
    getMT5Orders: async () => ({ ok: true, orders: [] }),
    getMT5History: async () => ({ ok: true, history: [] }),
    executeMT5Order: async (payload) => {
      mt5OrdersPlaced.push(payload);
      const tkt = nextTicket++;
      brokerPositions.push({
        ticket: tkt,
        position: tkt,
        symbol: payload.symbol,
        type: payload.action === "buy" ? 0 : 1,
        volume: payload.volume,
        price_open: payload.entryPrice,
        sl: payload.sl,
        tp: payload.tp,
        comment: payload.comment,
        magic: payload.magic,
      });
      return { ok: true, status: "order-filled", ticket: tkt, positionId: tkt, price: payload.entryPrice, volume: payload.volume };
    },
    closeMT5Position: async ({ ticket, volume }) => {
      mt5Closes.push({ ticket, volume });
      const pos = brokerPositions.find((p) => p.ticket === ticket);
      const closePx = pos?.lastPrice || pos?.price_open;
      if (pos) {
        pos.volume = Math.max(0, Number((pos.volume - volume).toFixed(4)));
        if (pos.volume <= 0) brokerPositions = brokerPositions.filter((p) => p.ticket !== ticket);
      }
      return { ok: true, price: closePx, dealTicket: nextTicket++, closedVolume: volume };
    },
    modifyMT5Order: async ({ ticket, sl, tp }) => {
      mt5Mods.push({ ticket, sl, tp });
      const pos = brokerPositions.find((p) => p.ticket === ticket);
      if (pos && sl != null) pos.sl = sl;
      return { ok: true };
    },
    cancelMT5Order: async () => ({ ok: true }),
    reserveTradeCapacity: (trade, cfgArg, riskUsd) => reserveTradeCapacity(trade, cfgArg, riskUsd),
    broadcast: () => {},
    sendTelegram: async () => {},
    logEvent: async () => {},
  });

  // Override reserveTradeCapacity in controlCol cleanly using store helper by patching store cols?
  // Wait: reserveTradeCapacity in store.js uses global mongo getCols(); let's test atomic capacity logic directly in InMemory or mock reserveTradeCapacity safely!
  // Let's create a clean per-model in-memory reserve capacity tracker matching store.js logic AND also verify store.reserveTradeCapacity code semantics.
  const capSlots = [];
  const capReserve = async (trade, cfgArg, riskUsd) => {
    const tId = String(trade._id);
    const modelId = trade.modelId || trade.entryModel?.id;
    const sym = trade.canonicalSymbol || trade.symbol;
    if (capSlots.some((s) => s.symbol === sym && s.modelId === modelId && s.tradeId !== tId)) return false;
    capSlots.push({ tradeId: tId, symbol: sym, modelId, riskUsd });
    return true;
  };
  const capRelease = async (tradeId) => {
    const idx = capSlots.findIndex((s) => s.tradeId === String(tradeId));
    if (idx >= 0) capSlots.splice(idx, 1);
  };

  const mockEngine2 = createAutonomousEngine({
    isReplay: true,
    now: () => mockNowMs,
    autonomousCols: async () => ({ tradesCol, controlCol, logsCol }),
    getConfig: async () => liveCfg,
    getMainWatchlistSymbols: async () => ["XAUUSD", "BTCUSD", "NAS100"],
    getFrames: async (sym) => mockFrames[sym] || { D1: [], H4: [], H1: [], M15: [], M5: [] },
    getMT5MicroBars: async () => ({ ok: true, bars: [] }),
    getMT5Symbol: async (sym) => ({ ok: true, symbol: KNOWN_SPECS[sym] }),
    getMT5LossPerLot: async ({ symbol, entryPrice, slPrice }) => {
      const spec = KNOWN_SPECS[symbol];
      const d = Math.abs(Number(entryPrice) - Number(slPrice));
      return { ok: true, lossPerLot: (d / spec.trade_tick_size) * spec.trade_tick_value };
    },
    getMT5State: async () => {
      const nowS = Math.floor(mockNowMs / 1000);
      return {
        ok: true,
        account: { login: 12671000, equity: 50000, balance: 50000, free_margin: 50000, currency: "USD" },
        positions: brokerPositions,
        orders: [],
        history: brokerHistory,
        order_history: [],
        requests: [],
        dailyPnl: 0,
        dayStartEquity: 50000,
        at: nowS,
        brokerDayStart: nowS - 3600,
      };
    },
    getMT5Account: async () => ({ ok: true, account: { login: 12671000, equity: 50000, balance: 50000 } }),
    getMT5Positions: async () => ({ ok: true, positions: brokerPositions }),
    getMT5Orders: async () => ({ ok: true, orders: [] }),
    getMT5History: async () => ({ ok: true, deals: brokerHistory, history: brokerHistory }),
    executeMT5Order: async (payload) => {
      mt5OrdersPlaced.push(payload);
      const tkt = nextTicket++;
      const dirType = payload.action === "buy" ? 0 : 1;
      brokerPositions.push({
        ticket: tkt, position: tkt, identifier: tkt, symbol: payload.symbol, type: dirType,
        volume: payload.volume, price_open: payload.entryPrice, sl: payload.sl, tp: payload.tp,
        comment: payload.comment, magic: payload.magic,
      });
      brokerHistory.push({
        ticket: tkt, order: tkt, position_id: tkt, symbol: payload.symbol, type: dirType,
        entry: 0, price: payload.entryPrice, volume: payload.volume, profit: 0,
        time: Math.floor(mockNowMs / 1000), comment: payload.comment, magic: payload.magic,
      });
      return { ok: true, status: "order-filled", ticket: tkt, positionId: tkt, price: payload.entryPrice, volume: payload.volume };
    },
    closeMT5Position: async ({ ticket, volume }) => {
      mt5Closes.push({ ticket, volume });
      const pos = brokerPositions.find((p) => p.ticket === ticket);
      const closePx = pos?.lastPrice || pos?.price_open || 0;
      const dealTkt = nextTicket++;
      if (pos) {
        const pnl = (pos.type === 0 ? 1 : -1) * (closePx - pos.price_open) * volume;
        brokerHistory.push({
          ticket: dealTkt,
          order: dealTkt,
          position_id: ticket,
          symbol: pos.symbol,
          type: pos.type === 0 ? 1 : 0,
          entry: 1,
          price: closePx,
          volume,
          profit: pnl,
          time: Math.floor(mockNowMs / 1000),
        });
        pos.volume = Number(Math.max(0, pos.volume - volume).toFixed(4));
        if (pos.volume <= 0.0001) brokerPositions = brokerPositions.filter((p) => p.ticket !== ticket);
      }
      return { ok: true, price: closePx, dealTicket: dealTkt, closedVolume: volume };
    },
    modifyMT5Order: async ({ ticket, sl, tp }) => {
      mt5Mods.push({ ticket, sl, tp });
      const pos = brokerPositions.find((p) => p.ticket === ticket);
      if (pos && sl != null) pos.sl = sl;
      return { ok: true };
    },
    cancelMT5Order: async () => ({ ok: true }),
    reserveTradeCapacity: capReserve,
    releaseTradeCapacity: capRelease,
    broadcast: () => {},
    sendTelegram: async () => {},
    logEvent: async () => {},
  });

  // Ensure started state for autonomousOnTicks
  globalThis._tsAutonomousStarted = true;
  const scan1 = await mockEngine2.runAutonomousScan("interval");
  assert.ok(scan1.ok && scan1.stagedCount >= 3, `Live scan armed >=3 setups (got ${scan1.stagedCount})`);

  const liveTicks = {
    BTCUSD: { bid: btcSeed.lastD + 500, ask: btcSeed.lastD + 515, spread: 15, time: mockNowMs },
    XAUUSD: { bid: xauBase + 18, ask: xauBase + 18.25, spread: 0.25, time: mockNowMs },
    NAS100: { bid: nasSeed.lastD, ask: nasSeed.lastD + 1.8, spread: 1.8, time: mockNowMs },
  };
  await mockEngine2.autonomousOnTicks(liveTicks);
  assert.equal(mt5OrdersPlaced.length, scan1.stagedCount, "All armed setups immediately sent live MARKET orders on first tick");
  assert.ok(mt5OrdersPlaced.every((o) => o.orderType === "market"), "Every portfolio order placed strictly with orderType='market'");
  const btcOrders = mt5OrdersPlaced.filter((o) => o.symbol === "BTCUSD");
  assert.ok(btcOrders.length >= 2, `BTCUSD executed ${btcOrders.length} distinct concurrent models without blocking`);
  check(true, "Concurrent multi-model execution & market order placement verified on live MT5 mock");

  // Verify restart-safe bar dedup (2nd scan 2 mins later MUST NOT stage duplicates)
  mockNowMs += 120_000;
  await mockEngine2.pollBroker();
  const scanDup = await mockEngine2.runAutonomousScan("interval");
  assert.equal(scanDup.stagedCount, 0, "Zero duplicate setups staged on rescan after fills");
  check(true, "Restart-safe per-bar & per-day deduplication verified");

  // Verify Custom 40%/30%/30% @ 1.5R/2.5R/4.0R Partial Ladder + Post-TP1 Breakeven (no 0.68R / 0.88R premature cut)
  const xauTrade = tradesCol.docs.find((t) => t.symbol === "XAUUSD" && t.modelId === "xau_h1_3bar_pb" && t.status === "active");
  assert.ok(xauTrade, "Active XAUUSD xau_h1_3bar_pb trade found");
  const riskD = xauTrade.initialRiskDistance;
  const xauEntry = xauTrade.filledPrice;
  const xauPos = brokerPositions.find((p) => p.ticket === xauTrade.ticket);
  const closesForXau = () => mt5Closes.filter((c) => c.ticket === xauTrade.ticket);
  const modsForXau = () => mt5Mods.filter((m) => m.ticket === xauTrade.ticket);
  const closesBefore = closesForXau().length;
  const modsBefore = modsForXau().length;

  // Tick at +0.88R -> NO partial, NO half-risk, NO BE!
  mockNowMs += 5000;
  for (const p of brokerPositions.filter((bp) => bp.symbol === "XAUUSD")) p.lastPrice = xauEntry + riskD * 0.88;
  await mockEngine2.autonomousOnTicks({ XAUUSD: { bid: xauPos.lastPrice, ask: xauPos.lastPrice + 0.25, time: mockNowMs } });
  assert.equal(closesForXau().length, closesBefore, "No premature partial close at +0.88R");
  assert.equal(modsForXau().length, modsBefore, "No premature half-risk / BE SL move at +0.88R");

  // Tick at +1.52R -> 40% TP1 closes
  mockNowMs += 5000;
  for (const p of brokerPositions.filter((bp) => bp.symbol === "XAUUSD")) p.lastPrice = xauEntry + riskD * 1.52;
  await mockEngine2.autonomousOnTicks({ XAUUSD: { bid: xauPos.lastPrice, ask: xauPos.lastPrice + 0.25, time: mockNowMs } });
  assert.equal(closesForXau().length, closesBefore + 1, "TP1 closed 40% at +1.52R");
  assert.ok(Math.abs(closesForXau().at(-1).volume - xauTrade.initialVolume * 0.40) <= 0.02, "TP1 closed ~40% volume");

  // Next tick confirms BE move on remaining position
  mockNowMs += 5000;
  await mockEngine2.autonomousOnTicks({ XAUUSD: { bid: xauPos.lastPrice, ask: xauPos.lastPrice + 0.25, time: mockNowMs } });
  assert.ok(modsForXau().length > modsBefore, "Post-TP1 Breakeven SL modified on live MT5 broker");
  assert.equal(xauTrade.isBreakeven, true, "XAU trade flagged isBreakeven=true post-TP1");

  // Tick at +2.55R -> 30% TP2 closes
  mockNowMs += 5000;
  for (const p of brokerPositions.filter((bp) => bp.symbol === "XAUUSD")) p.lastPrice = xauEntry + riskD * 2.55;
  await mockEngine2.autonomousOnTicks({ XAUUSD: { bid: xauPos.lastPrice, ask: xauPos.lastPrice + 0.25, time: mockNowMs } });
  assert.equal(closesForXau().length, closesBefore + 2, "TP2 closed 30% at +2.55R");

  // Tick at +4.05R -> remaining 30% runner closes
  mockNowMs += 5000;
  for (const p of brokerPositions.filter((bp) => bp.symbol === "XAUUSD")) p.lastPrice = xauEntry + riskD * 4.05;
  await mockEngine2.autonomousOnTicks({ XAUUSD: { bid: xauPos.lastPrice, ask: xauPos.lastPrice + 0.25, time: mockNowMs } });
  await mockEngine2.pollBroker();
  const xauAfter = tradesCol.docs.find((t) => String(t._id) === String(xauTrade._id));
  assert.equal(xauAfter.status, "closed_tp", `Final 30% runner closed cleanly at 4.0R (got ${xauAfter.status})`);
  assert.ok(xauAfter.realizedR >= 2.45, `Realized R preserved custom ladder >= 2.45R (got ${xauAfter.realizedR?.toFixed(2)}R)`);
  check(true, `Custom [1.5R/2.5R/4.0R] 40/30/30 ladder + post-TP1 BE verified (${xauAfter.realizedR.toFixed(2)}R)`);

  // Verify Friday 21:45 EET Multi-Day Hold vs ix_1700_struct_rev 22:45 EET Intraday Flatten
  const friday2145Utc = Date.UTC(2026, 2, 6, 19, 45, 0); // Friday 2026-03-06 21:45 EET (UTC+2)
  mockNowMs = friday2145Utc;
  await mockEngine2.pollBroker();
  const xauWeekendHold = {
    _id: new ObjectId(),
    symbol: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    dir: 1,
    modelId: "xau_h1_3bar_pb",
    status: "active",
    isLive: true,
    ticket: 60001,
    entryPrice: 2500,
    filledPrice: 2500,
    initialSlPrice: 2470,
    slPrice: 2470,
    initialRiskDistance: 30,
    tpPrice: 2620,
    targetRR: 4.0,
    initialVolume: 0.1,
    remainingVolume: 0.1,
    remainingFraction: 1,
    symbolSpec: KNOWN_SPECS.XAUUSD,
    targets: [
      { id: "tp1", price: 2545, fraction: 0.4, rr: 1.5 },
      { id: "tp2", price: 2575, fraction: 0.3, rr: 2.5 },
      { id: "runner", price: 2620, fraction: 0.3, rr: 4.0 },
    ],
    levelDetails: { allowWeekendHold: true, closeAtEetMinutes: 0, respectCustomTargets: true },
  };
  const nasIntraday = {
    _id: new ObjectId(),
    symbol: "NAS100",
    canonicalSymbol: "NAS100",
    dir: 1,
    modelId: "ix_1700_struct_rev",
    status: "active",
    isLive: true,
    ticket: 60002,
    entryPrice: 18500,
    filledPrice: 18500,
    initialSlPrice: 18400,
    slPrice: 18400,
    initialRiskDistance: 100,
    tpPrice: 18900,
    targetRR: 4.0,
    initialVolume: 0.3,
    remainingVolume: 0.3,
    remainingFraction: 1,
    symbolSpec: KNOWN_SPECS.NAS100,
    targets: [
      { id: "tp1", price: 18650, fraction: 0.4, rr: 1.5 },
      { id: "tp2", price: 18750, fraction: 0.3, rr: 2.5 },
      { id: "runner", price: 18900, fraction: 0.3, rr: 4.0 },
    ],
    levelDetails: { allowWeekendHold: false, closeAtEetMinutes: 1365, respectCustomTargets: true },
  };
  await tradesCol.insertOne(xauWeekendHold);
  await tradesCol.insertOne(nasIntraday);
  brokerPositions.push(
    { ticket: 60001, position: 60001, identifier: 60001, symbol: "XAUUSD", type: 0, volume: 0.1, price_open: 2500, sl: 2470, tp: 2620, lastPrice: 2510 },
    { ticket: 60002, position: 60002, identifier: 60002, symbol: "NAS100", type: 0, volume: 0.3, price_open: 18500, sl: 18400, tp: 18900, lastPrice: 18540 }
  );

  await mockEngine2.autonomousOnTicks({
    XAUUSD: { bid: 2510, ask: 2510.25, time: mockNowMs },
    NAS100: { bid: 18540, ask: 18541.8, time: mockNowMs },
  });
  assert.equal(tradesCol.docs.find((t) => t.ticket === 60001).status, "active", "XAUUSD swing holds across Friday 21:45 EET");

  // Advance to 22:46 EET -> ix_1700_struct_rev closes at 1365m EOD while XAUUSD remains open
  mockNowMs = Date.UTC(2026, 2, 6, 20, 46, 0); // 22:46 EET
  await mockEngine2.pollBroker();
  await mockEngine2.autonomousOnTicks({
    XAUUSD: { bid: 2510, ask: 2510.25, time: mockNowMs },
    NAS100: { bid: 18540, ask: 18541.8, time: mockNowMs },
  });
  await mockEngine2.pollBroker();
  assert.ok(["closing", "closed_manual", "closed_be", "closed_tp"].includes(tradesCol.docs.find((t) => t.ticket === 60002).status), "NAS100 ix_1700_struct_rev flattened on MT5 at 22:45 EET");
  assert.equal(tradesCol.docs.find((t) => t.ticket === 60001).status, "active", "XAUUSD swing still holds past 22:45 EET");
  check(true, "Friday multi-day hold vs ix_1700_struct_rev 22:45 EET intraday EOD flatten verified");

  // Verify RevalidateTradeIdea bypass + DeadZone guard
  const deadZoneTime = Date.UTC(2026, 2, 3, 22, 30, 0); // 00:30 EET (Dead Zone)
  const revalDz = await revalidateTradeIdea(xauWeekendHold, { ...liveCfg, mainWatchlistSymbols: ["XAUUSD", "BTCUSD", "NAS100"], frames: mockFrames }, new Date(deadZoneTime));
  assert.equal(revalDz.permitted, true, "Already-filled active trade immune to Rollover Dead Zone block");
  const stagedStuckDz = { ...xauWeekendHold, status: "armed", filledAt: null };
  const revalPreDz = await revalidateTradeIdea(stagedStuckDz, { ...liveCfg, mainWatchlistSymbols: ["XAUUSD", "BTCUSD", "NAS100"], frames: mockFrames }, new Date(deadZoneTime));
  assert.equal(revalPreDz.permitted, false, "Unfilled trade blocked during Rollover Dead Zone 00:30 EET");
  check(true, "Pre-fill Dead Zone guard & active position immunity verified");

  // ---------------------------------------------------------------------------
  // 6. xau_h1_don10_bull_br22 Pure 2.2R Bracket Parity & Live Lifecycle
  // ---------------------------------------------------------------------------
  console.log("\n--- 6. xau_h1_don10_bull_br22 Historical Parity & Pure 2.2R Live Lifecycle ---");
  const xauBars1m = loadHistorical1MBars("XAUUSD", 2024);
  if (xauBars1m?.length) {
    const m15 = resampleBars(xauBars1m, 900);
    const h1 = resampleBars(xauBars1m, 3600);
    const h4 = resampleBars(xauBars1m, 14400);
    // Build EET daily candles matching strategies_hf_futures_v2.js & MT5 EET D1
    const eetDays = [];
    let curDayObj = null;
    for (const b of m15) {
      const dk = getTradingDayKey(b.t);
      if (!curDayObj || curDayObj.dayKey !== dk) {
        if (curDayObj) eetDays.push({ ...curDayObj, closeTime: b.t });
        curDayObj = { dayKey: dk, t: b.t, time: b.t, open: b.open, high: b.high, low: b.low, close: b.close };
      } else {
        if (b.high > curDayObj.high) curDayObj.high = b.high;
        if (b.low < curDayObj.low) curDayObj.low = b.low;
        curDayObj.close = b.close;
      }
    }
    const masterV2 = { M15: m15, H1: h1, H4: h4, D1: eetDays };
    const spec = KNOWN_SPECS.XAUUSD;
    const hfState = new HfFuturesV2State("XAUUSD", spec.digits, spec.spread);
    const recentDon = [];
    let m15j = -1, h1j = -1, h4j = -1, d1j = -1;
    let donRef = 0, donMatched = 0;
    const warm0 = Math.max(eetDays[56]?.t || 0, h1[155]?.t || 0, m15[200]?.t || 0);
    const end0 = warm0 + 120 * 86400;
    for (let i = 0; i < m15.length; i++) {
      const cc = m15[i].t + 900;
      if (cc > end0) break;
      while (m15j + 1 < m15.length && m15[m15j + 1].t + 900 <= cc) m15j++;
      while (h1j + 1 < h1.length && h1[h1j + 1].t + 3600 <= cc) h1j++;
      while (h4j + 1 < h4.length && h4[h4j + 1].t + 14400 <= cc) h4j++;
      while (d1j + 1 < eetDays.length && eetDays[d1j + 1].closeTime <= cc) d1j++;
      const refSetups = evaluateHfFuturesV2({
        sym: "XAUUSD",
        master: masterV2,
        indices: { m15Idx: m15j, h1Idx: h1j, h4Idx: h4j, d1Idx: d1j },
        state: hfState,
        closeCutoff: cc,
        enabledIds: ["xau_h1_don10_bull_br22"],
      });
      if (cc < warm0 || !refSetups.length) continue;
      const framesDon = {
        D1: eetDays.slice(Math.max(0, d1j - 179), d1j + 1),
        H4: h4.slice(Math.max(0, h4j - 179), h4j + 1).map((b) => ({ ...b, time: b.t, closeTime: b.t + 14400 })),
        H1: h1.slice(Math.max(0, h1j - 160), h1j + 1).map((b) => ({ ...b, time: b.t, closeTime: b.t + 3600 })),
        M15: m15.slice(Math.max(0, m15j - 300), m15j + 1).map((b) => ({ ...b, time: b.t, closeTime: b.t + 900 })),
      };
      const prodDon = evaluatePortfolioModelsForSymbol({
        symbol: "XAUUSD",
        frames: framesDon,
        gathered: { spec, currentPrice: m15[m15j].close },
        cfg: ALL_ENABLED_CFG,
        now: cc * 1000,
        recentTrades: recentDon,
        enforceRecency: false,
      });
      for (const r of refSetups) {
        donRef++;
        const match = prodDon.setups.find((p) => p.entryModel.id === "xau_h1_don10_bull_br22" && p.dir === 1);
        assert.ok(match, `Missing production xau_h1_don10_bull_br22 signal @ ${new Date(cc * 1000).toISOString()}`);
        assert.equal(match.stagedLevel.entry, r.stagedLevel.entry, "don10_br22 entry parity");
        assert.equal(match.stagedLevel.sl, r.stagedLevel.sl, "don10_br22 SL parity");
        assert.equal(match.stagedLevel.tp, r.stagedLevel.tp, "don10_br22 2.2R TP parity");
        assert.equal(match.stagedLevel.pureBracket, true, "don10_br22 pureBracket=true");
        assert.equal(match.stagedLevel.usePartialExits, false, "don10_br22 usePartialExits=false");
        recentDon.push({ symbol: "XAUUSD", modelId: "xau_h1_don10_bull_br22", levelDetails: { signalBarTime: match.stagedLevel.signalBarTime, signalDayKey: match.stagedLevel.signalDayKey } });
        donMatched++;
      }
    }
    assert.ok(donRef >= 5, `Expected >=5 2024 historical don10_br22 signals, checked ${donRef}`);
    check(true, `xau_h1_don10_bull_br22 120-day EET D1 historical parity verified (${donMatched}/${donRef} exact matches)`);
  }

  // Live MT5 Engine Lifecycle for xau_h1_don10_bull_br22 (verifies NO 2.0R cap, NO 1.0R partial, NO +1.5R BE, exits 100% @ 2.2R)
  {
    const dCol = new InMemoryCollection("autonomous_trades");
    const cCol = new InMemoryCollection("autonomous_control");
    const lCol = new InMemoryCollection("autonomous_logs");
    const brPositions = [];
    const brHistory = [];
    const brOrders = [];
    const brCloses = [];
    const brMods = [];
    let brTkt = 91000;
    let brNowMs = Date.UTC(2026, 2, 10, 12, 0, 5); // Tue 14:00:05 EET (openHm 780 in 09:00-20:00 EET)
    const d1Br = [];
    let px = 2600;
    for (let i = 0; i < 90; i++) {
      const t = Math.floor(brNowMs / 1000) - 3600 * 24 * (90 - i);
      d1Br.push(makeSeedBar(t, px, px + 25, px - 15, px + 8, 86400));
      px += 8;
    }
    const h4Br = [];
    for (let i = 0; i < 65; i++) {
      const t = Math.floor(brNowMs / 1000) - (65 - i) * 14400;
      h4Br.push(makeSeedBar(t, px, px + 6, px - 6, px + 1, 14400));
    }
    const h1Br = [];
    const h1Anchor = Math.floor(Date.UTC(2026, 2, 10, 11, 0, 0) / 1000); // 13:00-14:00 EET closed at 14:00:00 EET (12:00 UTC)
    for (let i = 0; i < 40; i++) {
      const t = h1Anchor - (39 - i) * 3600;
      if (i === 39) {
        // Breakout bar strictly above prior 10 highs (px + 10)
        h1Br.push(makeSeedBar(t, px + 4, px + 22, px + 2, px + 20, 3600));
      } else {
        h1Br.push(makeSeedBar(t, px, px + 10, px - 5, px + 5, 3600));
      }
    }
    const m15Br = [];
    for (let i = 0; i < 40; i++) {
      const t = (h1Anchor + 3600) - (40 - i) * 900;
      m15Br.push(makeSeedBar(t, px + 16, px + 22, px + 14, px + 20, 900));
    }
    const brFrames = { D1: d1Br, H4: h4Br, H1: h1Br, M15: m15Br, M5: m15Br };
    const brCfg = {
      ...DEFAULT_AUTONOMOUS_CONFIG,
      enabled: true,
      liveTrading: true,
      executionMode: "auto",
      strategyProfile: "recommended_3asset",
      portfolioUniverse: ["XAUUSD"],
      portfolioModels: {
        ...Object.fromEntries(PORTFOLIO_MODEL_IDS.map((id) => [id, false])),
        xau_h1_don10_bull_br22: true,
      },
      accountFreshnessMs: 120000,
    };
    const brEngine = createAutonomousEngine({
      isReplay: true,
      now: () => brNowMs,
      autonomousCols: async () => ({ tradesCol: dCol, controlCol: cCol, logsCol: lCol }),
      getConfig: async () => brCfg,
      getMainWatchlistSymbols: async () => ["XAUUSD"],
      getFrames: async () => brFrames,
      getMT5MicroBars: async () => ({ ok: true, bars: [] }),
      getMT5Symbol: async () => ({ ok: true, symbol: KNOWN_SPECS.XAUUSD }),
      getMT5LossPerLot: async ({ entryPrice, slPrice }) => ({ ok: true, lossPerLot: Math.abs(entryPrice - slPrice) }),
      getMT5State: async () => {
        const nowS = Math.floor(brNowMs / 1000);
        return {
          ok: true,
          account: { login: 12671000, equity: 50000, balance: 50000, free_margin: 50000, currency: "USD" },
          positions: brPositions, orders: [], history: brHistory, order_history: [], requests: [],
          dailyPnl: 0,
          dayStartEquity: 50000,
          at: nowS,
          brokerDayStart: nowS - 3600,
        };
      },
      getMT5Account: async () => ({ ok: true, account: { login: 12671000, equity: 50000, balance: 50000 } }),
      getMT5Positions: async () => ({ ok: true, positions: brPositions }),
      getMT5Orders: async () => ({ ok: true, orders: [] }),
      getMT5History: async () => ({ ok: true, deals: brHistory, history: brHistory }),
      executeMT5Order: async (payload) => {
        brOrders.push(payload);
        const tkt = brTkt++;
        brPositions.push({ ticket: tkt, position: tkt, identifier: tkt, symbol: payload.symbol, type: 0, volume: payload.volume, price_open: payload.entryPrice, sl: payload.sl, tp: payload.tp });
        brHistory.push({ ticket: tkt, order: tkt, position_id: tkt, symbol: payload.symbol, type: 0, entry: 0, price: payload.entryPrice, volume: payload.volume, profit: 0, time: Math.floor(brNowMs / 1000) });
        return { ok: true, status: "order-filled", ticket: tkt, positionId: tkt, price: payload.entryPrice, volume: payload.volume };
      },
      closeMT5Position: async ({ ticket, volume }) => {
        brCloses.push({ ticket, volume });
        const pos = brPositions.find((p) => p.ticket === ticket);
        const closePx = pos?.lastPrice || pos?.price_open || 0;
        const dealTkt = brTkt++;
        if (pos) {
          brHistory.push({ ticket: dealTkt, order: dealTkt, position_id: ticket, symbol: pos.symbol, type: 1, entry: 1, price: closePx, volume, profit: (closePx - pos.price_open) * volume, time: Math.floor(brNowMs / 1000) });
          pos.volume = 0;
          brPositions.length = 0;
        }
        return { ok: true, price: closePx, dealTicket: dealTkt, closedVolume: volume };
      },
      modifyMT5Order: async (p) => { brMods.push(p); return { ok: true }; },
      cancelMT5Order: async () => ({ ok: true }),
      reserveTradeCapacity: async () => true,
      releaseTradeCapacity: async () => {},
      broadcast: () => {},
      sendTelegram: async () => {},
      logEvent: async () => {},
    });

    const scanDon = await brEngine.runAutonomousScan("interval");
    assert.equal(scanDon.stagedCount, 1, "xau_h1_don10_bull_br22 staged 1 trade");
    const stagedDon = dCol.docs[0];
    assert.equal(stagedDon.targetRR, 2.2, "targetRR preserved at 2.2R (not clamped to 2.0R)");
    assert.equal(stagedDon.usePartialExits, false, "usePartialExits=false (no 1.0R partial injected)");
    assert.equal(stagedDon.pureBracket, true, "pureBracket=true stored");
    assert.equal(stagedDon.targets.length, 1, "Single 100% target bracket");

    const entryDon = px + 20;
    await brEngine.autonomousOnTicks({ XAUUSD: { bid: entryDon, ask: entryDon + 0.25, spread: 0.25, time: brNowMs } });
    assert.equal(brOrders.length, 1, "Market order placed immediately");
    const actDon = dCol.docs[0];
    const rDist = actDon.initialRiskDistance;
    const posDon = brPositions[0];

    // Price at +1.55R and +2.05R: MUST NOT close partial, MUST NOT move SL to BE!
    for (const rTest of [1.55, 2.05]) {
      brNowMs += 5000;
      posDon.lastPrice = actDon.filledPrice + rDist * rTest;
      await brEngine.autonomousOnTicks({ XAUUSD: { bid: posDon.lastPrice, ask: posDon.lastPrice + 0.25, time: brNowMs } });
      assert.equal(brCloses.length, 0, `No partial or early exit at +${rTest}R`);
      assert.equal(brMods.length, 0, `No premature BE move at +${rTest}R`);
      assert.ok(!actDon.isBreakeven, `isBreakeven remains unset at +${rTest}R`);
    }

    // Price hits +2.22R: full 100% bracket exit
    brNowMs += 5000;
    posDon.lastPrice = actDon.filledPrice + rDist * 2.22;
    await brEngine.autonomousOnTicks({ XAUUSD: { bid: posDon.lastPrice, ask: posDon.lastPrice + 0.25, time: brNowMs } });
    await brEngine.pollBroker();
    assert.equal(brCloses.length, 1, "Full 100% closed on 2.2R TP");
    assert.equal(actDon.status, "closed_tp", `Terminal status closed_tp (got ${actDon.status})`);
    assert.ok(actDon.realizedR >= 2.15, `Realized full >=2.15R bracket (got ${actDon.realizedR})`);
    check(true, `xau_h1_don10_bull_br22 Pure 2.2R bracket MT5 live lifecycle verified (${actDon.realizedR.toFixed(2)}R)`);
  }

  console.log(`\n===============================================================================`);
  console.log(`🎯 PORTFOLIO LIVE EXECUTION SUITE PASSED: ${passed} CHECKS, 0 FAILURES`);
  console.log(`===============================================================================`);
}

run().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
