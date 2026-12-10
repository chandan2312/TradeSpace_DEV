import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { liquidityMap, detectQML } from '../../../lib/bias/liquidity.js';
import { detectSetup } from '../../../lib/bias/playbook.js';
import { grindThenDisplacement } from '../../../lib/bias/reversals.js';
import { avgRange } from '../../../lib/patterns/core.js';
import { getEetTime, getEetDayOfWeek } from '../../../lib/time.js';

const CUTOFF_SEC = Math.floor(Date.parse('2025-01-01T00:00:00Z') / 1000);

function parseTabCsv(fp) {
  const txt = fs.readFileSync(fp, 'utf8');
  const rows = [];
  for (const line of txt.split(/\r?\n/)) {
    if (!line) continue;
    const p = line.split('\t');
    if (p.length < 5) continue;
    const t = Math.floor(Date.parse(p[0].replace(' ', 'T') + ':00Z') / 1000);
    if (!Number.isFinite(t) || t >= CUTOFF_SEC) continue;
    rows.push({
      t, time: t,
      open: Number(p[1]), high: Number(p[2]), low: Number(p[3]), close: Number(p[4]),
      volume: Number(p[5] || 1), closed: true,
    });
  }
  rows.sort((a, b) => a.t - b.t);
  return rows;
}

function resample(bars, stepSec) {
  const out = [];
  let cur = null, curB = -1;
  for (const b of bars) {
    const buck = Math.floor(b.t / stepSec) * stepSec;
    if (buck !== curB) {
      if (cur) out.push(cur);
      curB = buck;
      cur = { t: buck, time: buck, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, closed: true };
    } else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function evalM5Trades(sigs, m5, spread, partials = [1.2, 2.0, 3.0], frac = [0.4, 0.3, 0.3], comm = 0.04) {
  const m5t = m5.map(b => b.t);
  const res = [];
  let avail = 0;
  for (const s of sigs) {
    if (s.cts < avail) continue;
    // binary search k0 >= s.cts
    let lo = 0, hi = m5t.length - 1, k0 = m5t.length;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (m5t[mid] >= s.cts) { k0 = mid; hi = mid - 1; } else lo = mid + 1; }
    if (k0 >= m5.length - 3) continue;
    const d = s.dir;
    const fill = d === 1 ? (m5[k0].open + 0.5 * spread) : (m5[k0].open - 0.5 * spread);
    const risk = s.risk;
    const sl = s.epx - d * risk;
    const useP = partials.length === 3;
    const tp1 = s.epx + d * partials[0] * risk;
    const tp2 = useP ? s.epx + d * partials[1] * risk : 0;
    const tp3 = useP ? s.epx + d * partials[2] * risk : 0;
    let t1 = false, t2 = false, be = false, done = false, rp = 0;
    const endT = s.cts + 72 * 3600;
    let kk = k0;
    while (kk < m5.length && m5[kk].t <= endT) {
      const bh = m5[kk].high - 0.5 * spread, bl = m5[kk].low - 0.5 * spread;
      const ah = m5[kk].high + 0.5 * spread, al = m5[kk].low + 0.5 * spread;
      const csl = be ? fill : sl;
      if (d === 1) {
        if (bl <= csl) { const rem = t2 ? frac[2] : (t1 ? frac[1] + frac[2] : 1); rp += rem * ((csl - fill) / risk); avail = m5[kk].t + 300; done = true; break; }
        if (useP) {
          if (!t1 && bh >= tp1) { rp += frac[0] * ((tp1 - fill) / risk); t1 = true; be = true; }
          if (t1 && !t2 && bh >= tp2) { rp += frac[1] * ((tp2 - fill) / risk); t2 = true; }
          if (t1 && t2 && bh >= tp3) { rp += frac[2] * ((tp3 - fill) / risk); avail = m5[kk].t + 300; done = true; break; }
        } else {
          if (bh >= tp1) { rp += ((tp1 - fill) / risk); avail = m5[kk].t + 300; done = true; break; }
        }
      } else {
        if (ah >= csl) { const rem = t2 ? frac[2] : (t1 ? frac[1] + frac[2] : 1); rp += rem * ((fill - csl) / risk); avail = m5[kk].t + 300; done = true; break; }
        if (useP) {
          if (!t1 && al <= tp1) { rp += frac[0] * ((fill - tp1) / risk); t1 = true; be = true; }
          if (t1 && !t2 && al <= tp2) { rp += frac[1] * ((fill - tp2) / risk); t2 = true; }
          if (t1 && t2 && al <= tp3) { rp += frac[2] * ((fill - tp3) / risk); avail = m5[kk].t + 300; done = true; break; }
        } else {
          if (al <= tp1) { rp += ((fill - tp1) / risk); avail = m5[kk].t + 300; done = true; break; }
        }
      }
      kk++;
    }
    if (!done) {
      const kl = Math.min(m5.length - 1, kk - 1);
      const ex = d === 1 ? (m5[kl].close - 0.5 * spread) : (m5[kl].close + 0.5 * spread);
      const rem = t2 ? frac[2] : (t1 ? frac[1] + frac[2] : 1);
      rp += rem * (d * (ex - fill) / risk); avail = m5[kl].t + 300;
    }
    res.push({ y: s.year, d, r: rp - comm });
  }
  return res;
}

function summarize(name, rows) {
  if (rows.length < 20) return;
  let gw = 0, gl = 0, w = 0, cum = 0, pk = 0, dd = 0, bn = 0, sn = 0, bgw = 0, bgl = 0, sgw = 0, sgl = 0;
  const yrs = new Map(), eras = { E1: 0, E2: 0, E3: 0 };
  for (const r of rows) {
    if (r.r > 0) gw += r.r; else gl += Math.abs(r.r);
    if (r.r > 0.15) w++;
    cum += r.r; if (cum > pk) pk = cum; if (pk - cum > dd) dd = pk - cum;
    yrs.set(r.y, (yrs.get(r.y) || 0) + r.r);
    const ek = r.y <= 2020 ? 'E1' : (r.y <= 2022 ? 'E2' : 'E3');
    eras[ek] += r.r;
    if (r.d === 1) { bn += r.r; if (r.r > 0) bgw += r.r; else bgl += Math.abs(r.r); }
    else { sn += r.r; if (r.r > 0) sgw += r.r; else sgl += Math.abs(r.r); }
  }
  const pf = gl > 0 ? gw / gl : 99;
  const bpf = bgl > 0 ? bgw / bgl : 99;
  const spf = sgl > 0 ? sgw / sgl : 99;
  const yp = [...yrs.values()].filter(v => v > 0).length;
  console.log(
    `  ${name.padEnd(28)} | N=${String(rows.length).padStart(4)} WR=${(w*100/rows.length).toFixed(1).padStart(4)}% Net=${((gw-gl)>=0?'+':'')+(gw-gl).toFixed(1).padStart(5)}R PF=${pf.toFixed(2)} DD=${dd.toFixed(1).padStart(4)}R (${yp}/${yrs.size}y)` +
    ` | B:${(bn>=0?'+':'')+bn.toFixed(1).padStart(5)}(${bpf.toFixed(2)}) S:${(sn>=0?'+':'')+sn.toFixed(1).padStart(5)}(${spf.toFixed(2)}) | E1:${eras.E1.toFixed(1)} E2:${eras.E2.toFixed(1)} E3:${eras.E3.toFixed(1)}`
  );
}

const FILES = [
  ['SP500', 'R:/TradeSpace/tick-data/SPX500/SPX500_5.csv', 0.45],
  ['NAS100', 'R:/TradeSpace/tick-data/NAS100/NAS100_5.csv', 1.8],
  ['DJ30', 'R:/TradeSpace/tick-data/DJ30/DJ30_5.csv', 2.5],
];

for (const [sym, fp, spread] of FILES) {
  const m5 = parseTabCsv(fp);
  const m15 = resample(m5, 900);
  const h1 = resample(m5, 3600);
  const sigs = {
    M15_GRIND_DISP_RTH: [],
    M15_GRIND_DISP_ALL: [],
    M15_QML_RTH: [],
    M15_PLAYBOOK_A_RTH: [],
    M15_PLAYBOOK_AB_RTH: [],
    H1_GRIND_DISP: [],
    H1_PLAYBOOK_AB: [],
    H1_QML: [],
  };
  const seen = new Set();

  // M15 lib/bias detectors with wide ATR floor
  for (let i = 130; i < m15.length; i++) {
    const dow = getEetDayOfWeek(m15[i].t);
    if (dow === 0 || dow === 6) continue;
    const hm = getEetTime(m15[i].t).totalMinutes;
    const win = m15.slice(i - 120, i + 1);
    const avg = avgRange(win);
    if (!(avg > 0)) continue;
    const yr = new Date(m15[i].t * 1000).getUTCFullYear();
    const cts = m15[i].t + 900;
    const bar = m15[i];
    const rMin = Math.max(avg * 1.6, bar.close * 0.0022, spread * 8);
    const rMax = Math.max(rMin * 1.3, bar.close * 0.009);

    const gd = grindThenDisplacement(win, avg);
    if (gd && gd.age === 0) {
      const r = Math.min(rMax, rMin);
      sigs.M15_GRIND_DISP_ALL.push({ cts, year: yr, dir: gd.dir, epx: bar.close, risk: r });
      if (hm >= 900 && hm <= 1260) sigs.M15_GRIND_DISP_RTH.push({ cts, year: yr, dir: gd.dir, epx: bar.close, risk: r });
    }
    if (hm >= 900 && hm <= 1260) {
      const qml = detectQML(win, avg, 90);
      if (qml && !qml.mitigated && qml.age === 0) {
        const raw = Math.abs(bar.close - qml.headPrice) + 0.35 * avg;
        const r = Math.min(rMax, Math.max(rMin, raw));
        sigs.M15_QML_RTH.push({ cts, year: yr, dir: qml.dir, epx: bar.close, risk: r });
      }
      const liq = liquidityMap(win, avg);
      const pb = detectSetup(liq.sweeps, win);
      if (pb && pb.mssAgeMin === 0) {
        const k = `${pb.grade}:${pb.dir}:${pb.pool}:${Math.floor(bar.t / 14400)}`;
        if (!seen.has(k)) {
          seen.add(k);
          const rec = win.slice(-Math.min(12, pb.sweptAgo + 2));
          const ext = pb.dir === 1 ? Math.min(...rec.map(b => b.low)) : Math.max(...rec.map(b => b.high));
          const raw = Math.abs(bar.close - ext) + 0.35 * avg;
          const r = Math.min(rMax, Math.max(rMin, raw));
          if (pb.grade === 'A') sigs.M15_PLAYBOOK_A_RTH.push({ cts, year: yr, dir: pb.dir, epx: bar.close, risk: r });
          sigs.M15_PLAYBOOK_AB_RTH.push({ cts, year: yr, dir: pb.dir, epx: bar.close, risk: r });
        }
      }
    }
  }

  // H1 lib/bias detectors
  for (let i = 130; i < h1.length; i++) {
    const dow = getEetDayOfWeek(h1[i].t);
    if (dow === 0 || dow === 6) continue;
    const win = h1.slice(i - 120, i + 1);
    const avg = avgRange(win);
    if (!(avg > 0)) continue;
    const yr = new Date(h1[i].t * 1000).getUTCFullYear();
    const cts = h1[i].t + 3600;
    const bar = h1[i];
    const rMin = Math.max(avg * 1.4, bar.close * 0.0035, spread * 8);
    const rMax = Math.max(rMin * 1.3, bar.close * 0.012);

    const gd = grindThenDisplacement(win, avg);
    if (gd && gd.age === 0) {
      sigs.H1_GRIND_DISP.push({ cts, year: yr, dir: gd.dir, epx: bar.close, risk: Math.min(rMax, rMin) });
    }
    const qml = detectQML(win, avg, 90);
    if (qml && !qml.mitigated && qml.age === 0) {
      const raw = Math.abs(bar.close - qml.headPrice) + 0.35 * avg;
      sigs.H1_QML.push({ cts, year: yr, dir: qml.dir, epx: bar.close, risk: Math.min(rMax, Math.max(rMin, raw)) });
    }
    const liq = liquidityMap(win, avg);
    const pb = detectSetup(liq.sweeps, win);
    if (pb && pb.mssAgeMin === 0) {
      const rec = win.slice(-Math.min(12, pb.sweptAgo + 2));
      const ext = pb.dir === 1 ? Math.min(...rec.map(b => b.low)) : Math.max(...rec.map(b => b.high));
      const raw = Math.abs(bar.close - ext) + 0.35 * avg;
      sigs.H1_PLAYBOOK_AB.push({ cts, year: yr, dir: pb.dir, epx: bar.close, risk: Math.min(rMax, Math.max(rMin, raw)) });
    }
  }

  console.log(`\n=== ${sym} lib/bias STRUCTURAL DETECTORS (2017-2024 <2025, M5 EXACT + SPREAD ${spread} + -0.04R COMM) ===`);
  for (const [k, s] of Object.entries(sigs)) {
    summarize(k + ' (1.2/2/3)', evalM5Trades(s, m5, spread, [1.2, 2.0, 3.0]));
    summarize(k + ' (1.8 pure)', evalM5Trades(s, m5, spread, [1.8]));
  }
}
