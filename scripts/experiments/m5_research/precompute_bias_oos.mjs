import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData } from './experimental_replayDriver.js';
import { computeSymbolBias } from '../../../lib/bias/engine.js';
import { DEFAULT_AUTONOMOUS_CONFIG } from '../../../lib/autonomous/store.js';
import { getCurrentTimeSlot } from '../../../lib/autonomous/timeslots.js';
import { getEetTime } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40'];
const YEARS   = [2025, 2026];
const OUT_DIR = 'C:/Users/chand/.gemini/antigravity/brain/91b94b66-ef4c-45fe-be48-e8e23bbc6c11/scratch';

function norm(arr) {
  return arr.map(b => b.time != null ? b : { ...b, time: b.t });
}
function adv(arr, ptr, tfSec, cut) {
  while (ptr + 1 < arr.length && arr[ptr + 1].t + tfSec <= cut) ptr++;
  return ptr;
}

async function runWorker() {
  const sym = process.env.BC_SYM;
  const year = Number(process.env.BC_YEAR);
  const outPath = `${OUT_DIR}/bias_cache_${year}_${sym}.json`;
  const pre = preloadSymbolData([sym], year);
  const mf = pre.masterFrames[sym];
  if (!mf?.M15?.length) throw new Error(`No data for ${sym} ${year}`);
  const m5 = norm(mf.M5), m15 = norm(mf.M15), m30 = norm(mf.M30), h1 = norm(mf.H1), h4 = norm(mf.H4), d1 = norm(mf.D1);

  const startSec = Math.floor(new Date(`${year}-01-14T00:00:00Z`).getTime() / 1000);
  const endSec   = m15[m15.length - 1].t + 900;

  let pD = 0, pH4 = 0, pH1 = 0, pM30 = 0, pM5 = 0;
  const cache = {};
  let computed = 0;
  const t0 = Date.now();

  for (let j = 30; j < m15.length; j++) {
    const cut = m15[j].t + 900;
    if (cut < startSec) continue;
    if (cut > endSec) break;

    pD = adv(d1, pD, 86400, cut);
    pH4 = adv(h4, pH4, 14400, cut);
    pH1 = adv(h1, pH1, 3600, cut);
    pM30 = adv(m30, pM30, 1800, cut);
    pM5 = adv(m5, pM5, 300, cut);

    const cm = getEetTime(cut).totalMinutes;
    if (cm < 120 || cm >= 1410) continue;

    const frames = {
      D1: d1.slice(Math.max(0, pD - 59), pD + 1),
      H4: h4.slice(Math.max(0, pH4 - 99), pH4 + 1),
      H1: h1.slice(Math.max(0, pH1 - 139), pH1 + 1),
      M30: m30.slice(Math.max(0, pM30 - 139), pM30 + 1),
      M15: m15.slice(Math.max(0, j - 199), j + 1),
      M5: m5.slice(Math.max(0, pM5 - 179), pM5 + 1),
    };
    const slot = getCurrentTimeSlot(new Date(cut * 1000), DEFAULT_AUTONOMOUS_CONFIG, sym);
    const b = computeSymbolBias(sym, frames, { activeTimeSlot: slot });
    const br = b.brain || {};
    const r15 = br.retracement?.m15 || b.retracements?.M15;

    cache[m15[j].t] = {
      cut,
      score: b.score,
      conf: b.confidence,
      stab: b.stability,
      agr: b.agreement,
      damp: +((b.dampMult || 1).toFixed(3)),
      phase: b.phase,
      pillars: b.pillars,
      setup: b.setup ? { dir: b.setup.dir, pool: b.setup.pool, grade: b.setup.grade, sweptAgo: b.setup.sweptAgo, mssAgeMin: b.setup.mssAgeMin } : null,
      act: br.action || 'NONE',
      conv: br.conviction || 0,
      allowL: Boolean(br.allowedToLong),
      allowS: Boolean(br.allowedToShort),
      macroDir: br.macroCompass?.dir ?? (b.pillars?.htf > 15 ? 1 : b.pillars?.htf < -15 ? -1 : 0),
      m15Zone: br.m15Zone || null,
      h4Zone: br.h4Zone || null,
      h4Cov: br.h4CoveragePct ?? null,
      dolPx: br.targetDOL?.price ?? null,
      dolDir: br.targetDOL?.direction ?? br.targetDOL?.side ?? null,
      htfFvgRes: (b.htfFvg?.respected || []).slice(0, 3).map(g => ({ dir: g.dir, age: g.ageBars, q: g.respectQuality })),
      pois: (b.htfPois || []).slice(0, 6).map(z => ({ dir: z.dir, top: z.top, bottom: z.bottom, type: z.type })),
      retGrade: r15?.qualityGrade || r15?.grade || null,
      retStage: r15?.stage || null,
      isFreight: Boolean(r15?.isFreightTrain),
      dispValid: Boolean(br.displacement?.valid || b.displacement?.valid),
      kz: Boolean(slot?.isKillzone),
    };
    computed++;
  }

  fs.writeFileSync(outPath, JSON.stringify(cache));
  process.send({ sym, year, computed, lastCutIso: new Date(endSec * 1000).toISOString(), elapsedSec: +((Date.now() - t0) / 1000).toFixed(1) });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const jobs = [];
  for (const year of YEARS) for (const sym of SYMBOLS) jobs.push({ year, sym });
  let idx = 0;
  console.log('=== PRECOMPUTING CAUSAL BIAS ENGINE CACHE (2025 & 2026 OOS) ===');
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= jobs.length) return resolve();
      const { year, sym } = jobs[idx++];
      if (fs.existsSync(`${OUT_DIR}/bias_cache_${year}_${sym}.json`)) {
        console.log(`[${year} ${sym.padEnd(6)}] already cached`);
        return next();
      }
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, BC_W: '1', BC_SYM: sym, BC_YEAR: String(year) }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.stderr.on('data', d => { const t = d.toString().trim(); if (t) console.error(`[${year} ${sym}]`, t); });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${year} ${sym} ${code}`));
        console.log(`[${year} ${sym.padEnd(6)}] cached ${msg.computed} M15 snapshots (thru ${msg.lastCutIso}) in ${msg.elapsedSec}s`);
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  console.log('ALL 2025 & 2026 OOS BIAS CACHES COMPLETE.');
}
if (process.env.BC_W === '1') runWorker();
else runCoord();
