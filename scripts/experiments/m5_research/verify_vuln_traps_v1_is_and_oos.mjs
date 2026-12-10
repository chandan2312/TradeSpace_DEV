import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KNOWN_ASSET_SPECS, resampleBars, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { VULN_TRAPS_V1_IDS, LOCKED_VULN_TRAPS_V1_IDS, VulnTrapsV1State, evaluateVulnTrapsV1 } from './strategies_vuln_traps_v1.js';

const SCRATCH = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';

const DEFAULT_SPECS = {
  XAUUSD: { dir: 'XAUUSD', spread: 0.25, digits: 2, point: 0.01, trade_tick_size: 0.01, trade_tick_value: 1.0, trade_contract_size: 100, volume_min: 0.01, volume_max: 100, volume_step: 0.01 },
  EURUSD: { dir: 'EURUSD', spread: 0.00012, digits: 5, point: 0.00001, trade_tick_size: 0.00001, trade_tick_value: 1.0, trade_contract_size: 100000, volume_min: 0.01, volume_max: 100, volume_step: 0.01 },
};

function load1mYear(sym, year) {
  const dir = KNOWN_ASSET_SPECS[sym]?.dir || DEFAULT_SPECS[sym].dir;
  const fp = `R:/TradeSpace/tick-data/${dir}/${dir.toLowerCase()}_1m_${year}.json`;
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const arr = Array.isArray(raw) ? raw : (raw.bars || []);
  return arr.map((b) => ({
    t: b.t ?? b.time,
    time: b.t ?? b.time,
    open: b.o ?? b.open,
    high: b.h ?? b.high,
    low: b.l ?? b.low,
    close: b.c ?? b.close,
    volume: b.v ?? b.volume ?? 1,
    closed: true,
    timestampSemantics: 'UTC_INSTANT',
  })).sort((a, b) => a.t - b.t);
}

function load15mYearCsv(sym, year) {
  const dir = KNOWN_ASSET_SPECS[sym]?.dir || DEFAULT_SPECS[sym].dir;
  const fp = `R:/TradeSpace/tick-data/${dir}/${dir}_15.csv`;
  const text = fs.readFileSync(fp, 'utf8');
  const prefix = `${year}-`;
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || !line.startsWith(prefix)) continue;
    const p = line.split('\t');
    if (p.length < 5) continue;
    const t = Math.floor(Date.parse(p[0].replace(' ', 'T') + ':00Z') / 1000);
    if (!Number.isFinite(t)) continue;
    out.push({
      t, time: t,
      open: Number(p[1]), high: Number(p[2]), low: Number(p[3]), close: Number(p[4]),
      volume: Number(p[5] || 1), closed: true, timestampSemantics: 'UTC_INSTANT',
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

function loadPreCausalYear(sym, year) {
  const curr = load1mYear(sym, year);
  const firstCurrT = curr[0].t;
  // Need ~200+ trading days of causal D1 warmup for 60D HH/LL + Wilder ATR(10) + Prior Month H/L
  const prevRaw = (year === 2022) ? load15mYearCsv(sym, 2021) : load1mYear(sym, year - 1);
  const prevWarm = prevRaw.filter((b) => b.t < firstCurrT);
  const allHigher = [...prevWarm, ...curr];
  const m15Warm = prevRaw.filter((b) => b.t >= firstCurrT - 40 * 86400 && b.t < firstCurrT);
  const spec = { ...DEFAULT_SPECS[sym], ...(KNOWN_ASSET_SPECS[sym] || {}), symbol: sym, volume_min: 0.01, volume_max: 100, volume_step: 0.01 };

  return {
    activeSymbols: [sym],
    masterFrames: {
      [sym]: {
        M5: resampleBars(curr, 300),
        M15: resampleBars([...m15Warm, ...curr], 900),
        M30: resampleBars([...m15Warm, ...curr], 1800),
        H1: resampleBars(allHigher, 3600),
        H4: resampleBars(allHigher, 14400),
        D1: resampleBars(allHigher, 86400),
      },
    },
    barMaps: { [sym]: new Map(curr.map((b) => [b.t, b])) },
    paperSpecs: { [sym]: spec },
    startDate: `${year}-01-02T00:00:00Z`,
    endT: curr[curr.length - 1].t,
  };
}

async function runSinglePass(sym, year, pre, modelIds, exactResting) {
  const spec = pre.paperSpecs[sym];
  const state = new VulnTrapsV1State(sym, spec.digits, spec.spread);
  const endDate = new Date((pre.endT - 60) * 1000).toISOString();

  const res = await runDigitalTwinReplay({
    symbols: [sym],
    startDate: pre.startDate,
    endDate,
    preloadedData: pre,
    initialBalance: 250000,
    configOverrides: {
      quietReplay: true,
      allowAllActiveSlots: true,
      scanStepSec: 3600,
      singleTradePerModelPerSymbol: true,
      singleTradePerSymbol: modelIds.length === 1,
      maxConcurrentPerSymbol: 4,
      exactRestingFills: exactResting,
      skipMicroBarWickCheck: false,
      skipMitigatedFriction: true,
      skipPropTargetResolver: true,
      usePropPartialExits: false,
      intradayCloseMinutesEet: 0,
      enableHalfRiskCushion: false,
      enforceSymbolSessions: false,
      maxDailyLossPct: 100,
      vetoExcessiveFriction: true,
      maxSpreadToRisk: 0.25,
      enabledModels: Object.fromEntries(modelIds.map((id) => [id, true])),
      experimentalScanUniverse: ({ now, masterFrames, getCausalIndices }) => {
        const cc = Math.floor(Math.floor(now / 1000) / 3600) * 3600;
        const primeSetups = evaluateVulnTrapsV1({
          sym,
          master: masterFrames[sym],
          indices: getCausalIndices(sym, cc),
          state,
          closeCutoff: cc,
          enabledIds: modelIds,
        });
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
      filledAt: d.filledAt,
      closedAt: d.closedAt,
      status: d.status,
      entryPrice: d.entryPrice,
      slPrice: d.slPrice ?? d.initialSlPrice,
      tpPrice: d.tpPrice,
    }));
}

function summarize(trades, comm = 0.04) {
  const s = [...trades].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt));
  let gw = 0, gl = 0, w = 0, l = 0, cum = 0, pk = 0, dd = 0;
  const rs = [];
  for (const t of s) {
    const r = t.realizedR - comm;
    rs.push(r);
    cum += r;
    if (cum > pk) pk = cum;
    if (pk - cum > dd) dd = pk - cum;
    if (r > 0) { w++; gw += r; } else { l++; gl += -r; }
  }
  const n = rs.length;
  const mean = n ? cum / n : 0;
  const sd = n > 1 ? Math.sqrt(rs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 0;
  const tstat = sd > 0 ? +(mean / (sd / Math.sqrt(n))).toFixed(2) : 0;
  return {
    n,
    wr: n ? +((w * 100) / n).toFixed(1) : 0,
    netR: +cum.toFixed(2),
    pf: gl > 0 ? +(gw / gl).toFixed(2) : (gw > 0 ? 99 : 0),
    t: tstat,
    dd: +dd.toFixed(2),
  };
}

async function runWorker() {
  const sym = process.env.VT_SYM;
  const year = Number(process.env.VT_YEAR);
  const mode = process.env.VT_MODE || 'is';
  const t0 = Date.now();
  const pre = loadPreCausalYear(sym, year);

  const soloModels = sym === 'XAUUSD'
    ? ['vuln_xau_fb1_ts20_short', 'vuln_xau_fb1_ts20_short_be10']
    : ['vuln_eur_ts_pmhl_wick', 'vuln_eur_fb1_ts60_wick'];

  const soloExactF = {};
  const soloExactT = {};
  if (mode === 'is') {
    for (const mid of soloModels) {
      soloExactF[mid] = await runSinglePass(sym, year, pre, [mid], false);
      soloExactT[mid] = await runSinglePass(sym, year, pre, [mid], true);
    }
  }
  const lockedSymIds = LOCKED_VULN_TRAPS_V1_IDS.filter((id) =>
    (sym === 'XAUUSD' && id.startsWith('vuln_xau')) || (sym === 'EURUSD' && id.startsWith('vuln_eur'))
  );
  const lockedF = lockedSymIds.length ? await runSinglePass(sym, year, pre, lockedSymIds, false) : [];
  const lockedT = lockedSymIds.length ? await runSinglePass(sym, year, pre, lockedSymIds, true) : [];

  process.send({ sym, year, soloExactF, soloExactT, lockedF, lockedT, sec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord(mode) {
  const years = mode === 'oos' ? [2025, 2026] : [2022, 2023, 2024];
  const jobs = [];
  for (const sym of ['XAUUSD', 'EURUSD']) {
    for (const year of years) jobs.push({ sym, year });
  }

  const sp = fileURLToPath(import.meta.url);
  const rows = [];
  let idx = 0;
  console.log(`=== VULN_TRAPS_V1 GOLDEN 1m DIGITAL TWIN (${mode.toUpperCase()} | ${years.join(',')} | scanStep=3600s | NoTS) ===`);

  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= jobs.length) return resolve();
      const job = jobs[idx++];
      let msg = null;
      const c = fork(sp, [], {
        env: { ...process.env, VT_W: '1', VT_SYM: job.sym, VT_YEAR: String(job.year), VT_MODE: mode },
        execArgv: ['--max-old-space-size=900'],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });
      c.on('message', (m) => { msg = m; });
      c.stderr.on('data', (d) => { const s = d.toString().trim(); if (s) console.error(`[${job.sym} ${job.year}]`, s); });
      c.on('exit', (code) => {
        if (code !== 0 || !msg) return reject(new Error(`${job.sym} ${job.year} exit ${code}`));
        rows.push(msg);
        console.log(`  done ${job.sym} ${job.year} (${msg.sec}s) | lockedF=${msg.lockedF.length}t lockedT=${msg.lockedT.length}t`);
        next();
      });
    };
    next();
  });

  await Promise.all([wk(), wk()]);
  const outFp = `${SCRATCH}/vuln_traps_v1_dt_${mode}.json`;
  fs.writeFileSync(outFp, JSON.stringify({ mode, years, rows }, null, 2));

  if (mode === 'is') {
    for (const exKey of ['soloExactF', 'soloExactT']) {
      console.log(`\n--- SOLO MODEL AUDIT (${exKey} | -0.04R vs -0.08R) ---`);
      for (const mid of VULN_TRAPS_V1_IDS) {
        const all = rows.flatMap((r) => r[exKey][mid] || []);
        const s04 = summarize(all, 0.04);
        const s08 = summarize(all, 0.08);
        const yStr = years.map((y) => {
          const yt = all.filter((t) => t.year === y);
          const ys = summarize(yt, 0.04);
          return `${y}:${ys.n}t(${ys.netR >= 0 ? '+' : ''}${ys.netR}R)`;
        }).join(' ');
        const b = summarize(all.filter((t) => t.dir === 1), 0.04);
        const s = summarize(all.filter((t) => t.dir === -1), 0.04);
        console.log(`  ${mid.padEnd(26)} | N=${s04.n} WR=${s04.wr}% Net04=${s04.netR >= 0 ? '+' : ''}${s04.netR}R PF=${s04.pf} t=${s04.t} DD=${s04.dd}R | Net08=${s08.netR >= 0 ? '+' : ''}${s08.netR}R PF08=${s08.pf} | L:${b.netR} S:${s.netR} | ${yStr}`);
      }
    }
  }

  for (const exKey of ['lockedF', 'lockedT']) {
    const all = rows.flatMap((r) => r[exKey]);
    const s04 = summarize(all, 0.04);
    const s08 = summarize(all, 0.08);
    console.log(`\n=== LOCKED PORTFOLIO (${exKey} | ${LOCKED_VULN_TRAPS_V1_IDS.join(' + ')}) ===`);
    console.log(`  TOTAL: N=${s04.n} WR=${s04.wr}% Net04=${s04.netR >= 0 ? '+' : ''}${s04.netR}R PF=${s04.pf} t=${s04.t} DD=${s04.dd}R | Net08=${s08.netR >= 0 ? '+' : ''}${s08.netR}R (PF08=${s08.pf})`);
    for (const mid of LOCKED_VULN_TRAPS_V1_IDS) {
      const mt = all.filter((t) => t.modelId === mid);
      const ms04 = summarize(mt, 0.04), ms08 = summarize(mt, 0.08);
      const yStr = years.map((y) => {
        const yt = mt.filter((t) => t.year === y);
        const ys = summarize(yt, 0.04);
        return `${y}:${ys.n}t(${ys.netR >= 0 ? '+' : ''}${ys.netR}R PF=${ys.pf})`;
      }).join(' ');
      console.log(`    ${mid.padEnd(26)}: N=${ms04.n} WR=${ms04.wr}% Net04=${ms04.netR >= 0 ? '+' : ''}${ms04.netR}R PF=${ms04.pf} DD=${ms04.dd}R | Net08=${ms08.netR >= 0 ? '+' : ''}${ms08.netR}R | ${yStr}`);
    }
  }
  console.log(`\nSaved ${outFp}`);
}

if (process.env.VT_W === '1') runWorker().catch((e) => { console.error(e); process.exit(1); });
else {
  const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'is';
  runCoord(modeArg).catch((e) => { console.error(e); process.exit(1); });
}
