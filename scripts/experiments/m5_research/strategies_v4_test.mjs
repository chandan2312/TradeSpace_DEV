import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { CausalV3State } from './strategies_v3_2024.js';
import { getEetTime, getTradingDayKey } from '../../../lib/time.js';

const SYMBOLS = ['NAS100', 'SP500', 'DJ30', 'GER40', 'XAUUSD', 'BTCUSD'];
const V4_IDS = ['m15_twap_reversion', 'm15_fvg_trend_pullback', 'rsi3_adx_refined', 'ldn_sweep_m15_sl'];
const NATIVE_CASH = { NAS100: [900, 1290], SP500: [900, 1290], DJ30: [900, 1290], GER40: [540, 1080], XAUUSD: [510, 1260], BTCUSD: [360, 1320] };
const START_DATE = '2024-01-15T00:00:00Z';
const END_DATE   = '2024-12-31T00:00:00Z';

function rnd(v, d) { return Number(Number(v).toFixed(d)); }
function buildGeom({ dir, entry, rawSl, atrRef, spread, targetRR, digits, minMult = 1.35, maxMult = 2.8 }) {
  const minRisk = Math.max(atrRef * minMult, spread * 7.0);
  const maxRisk = Math.max(minRisk * 1.15, atrRef * maxMult);
  let rawDist = dir === 1 ? (entry - rawSl) : (rawSl - entry);
  if (!(rawDist > 0)) rawDist = minRisk;
  const dist = Math.min(maxRisk, Math.max(minRisk, rawDist));
  if (spread / dist > 0.16) return null;
  return { entry: rnd(entry, digits), sl: rnd(entry - dir * dist, digits), tp: rnd(entry + dir * dist * targetRR, digits), dist, targetRR };
}

function makeSetup({ symbol, dir, modelId, tf, currentPrice, geom, orderType = 'market', expiryMin = 20, cooldown = 45, now }) {
  return {
    symbol, tradeableSymbol: symbol, permitted: true, dir, dirLabel: dir === 1 ? 'BUY' : 'SELL', currentPrice,
    scenario: { id: 'day', label: 'Day', horizonCode: 2 },
    entryModel: { id: modelId, name: modelId, badge: modelId.slice(0, 4).toUpperCase() },
    stagedLevel: {
      entry: geom.entry, sl: geom.sl, tp: geom.tp, targetRR: geom.targetRR, tf,
      modelId, orderType, pendingExpiryMinutes: expiryMin, closeAtEetMinutes: 1365,
      cooldownMinutes: cooldown, lossCooldownMinutes: cooldown,
      pureBracket: true, skipPropTargetResolver: true, skipLegacyPreEntry: true, skipRevalidation: true,
      skipMicroBarWickCheck: true, skipMitigatedFriction: true,
      expiresAt: orderType === 'market' ? null : new Date(now + expiryMin * 60_000),
    },
  };
}

function evalV4({ sym, master, indices, state, closeCutoff, now, id }) {
  if (!indices || indices.m5Idx < 40 || indices.m15Idx < 25 || indices.h1Idx < 25) return [];
  const m5Bars = master.M5, m15Bars = master.M15;
  const i = indices.m5Idx, j = indices.m15Idx;
  const b = m5Bars[i], prev = m5Bars[i - 1], m15b = m15Bars[j], m15p = m15Bars[j - 1], m15p2 = m15Bars[j - 2];
  const m5Atr = state.m5Atr14 || 0, m15Atr = state.m15AdxState.atr || 0;
  if (!(m5Atr > 0) || !(m15Atr > 0) || !(state.twap > 0)) return [];

  const cMin = getEetTime(closeCutoff).totalMinutes;
  const [w0, w1] = NATIVE_CASH[sym];
  const { digits, spread } = state;
  const setups = [];

  // 1. M15 TWAP MEAN REVERSION (M15 close reclaim inside Native Cash + ADX < 28)
  if (id === 'm15_twap_reversion' && state.newM15 && cMin >= Math.max(w0, 570) && cMin <= w1 && state.twapN >= 48 && state.sessionStd > 0 && state.m15AdxState.adx < 28) {
    const r = m15b.high - m15b.low;
    const z = (m15b.close - state.twap) / state.sessionStd;
    if (r > 0 && Math.abs(m15b.close - state.twap) >= Math.max(1.6 * m15Atr, 8 * spread)) {
      if (z <= -1.85 && z >= -4.0 && m15b.close > m15b.open && (m15b.close - m15b.low) >= 0.55 * r) {
        const geom = buildGeom({ dir: 1, entry: m15b.close, rawSl: Math.min(m15b.low, m15p.low) - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 1.8, digits });
        if (geom && (state.twap - m15b.close) >= 1.1 * geom.dist) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: id, tf: 'M15', currentPrice: m15b.close, geom, cooldown: 60, now }));
      } else if (z >= 1.85 && z <= 4.0 && m15b.close < m15b.open && (m15b.high - m15b.close) >= 0.55 * r) {
        const geom = buildGeom({ dir: -1, entry: m15b.close, rawSl: Math.max(m15b.high, m15p.high) + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 1.8, digits });
        if (geom && (m15b.close - state.twap) >= 1.1 * geom.dist) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: id, tf: 'M15', currentPrice: m15b.close, geom, cooldown: 60, now }));
      }
    }
  }

  // 2. M15 FVG DISPLACEMENT TREND PULLBACK (Limit entry on M15 Virgin FVG aligned with H1 + ADX >= 20)
  if (id === 'm15_fvg_trend_pullback' && state.newM15 && cMin >= w0 && cMin <= w1 && state.m15AdxState.adx >= 20) {
    const midR = m15p.high - m15p.low, midB = Math.abs(m15p.close - m15p.open);
    if (midR >= 1.0 * m15Atr && midB >= 0.50 * midR) {
      const bullGap = m15b.low - m15p2.high;
      if (bullGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close > m15p.open && state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50) {
        const geom = buildGeom({ dir: 1, entry: m15b.low - 0.20 * bullGap, rawSl: Math.min(m15p2.low, m15p.low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: id, tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 90, cooldown: 60, now }));
      }
      const bearGap = m15p2.low - m15b.high;
      if (bearGap >= Math.max(0.20 * m15Atr, spread * 1.5) && m15p.close < m15p.open && state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50) {
        const geom = buildGeom({ dir: -1, entry: m15b.high + 0.20 * bearGap, rawSl: Math.max(m15p2.high, m15p.high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: id, tf: 'M15', currentPrice: m15b.close, geom, orderType: 'limit', expiryMin: 90, cooldown: 60, now }));
      }
    }
  }

  // 3. RSI(3) FLUSH RECLAIM + ADX >= 20
  if (id === 'rsi3_adx_refined' && cMin >= w0 && cMin <= w1 && state.m5RsiN >= 5 && state.m15AdxState.adx >= 20) {
    const r = b.high - b.low;
    if (r > 0 && state.h1Ema20 > state.h1Ema50 && state.m15Ema20 > state.m15Ema50 && b.close > state.h1Ema50) {
      if (state.prevM5Rsi3 <= 18 && b.close > b.open && b.close > prev.high && (b.close - b.low) >= 0.55 * r) {
        const geom = buildGeom({ dir: 1, entry: b.close, rawSl: Math.min(b.low, prev.low, m5Bars[i - 2].low) - 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: 1, modelId: id, tf: 'M5', currentPrice: b.close, geom, cooldown: 45, now }));
      }
    } else if (r > 0 && state.h1Ema20 < state.h1Ema50 && state.m15Ema20 < state.m15Ema50 && b.close < state.h1Ema50) {
      if (state.prevM5Rsi3 >= 82 && b.close < b.open && b.close < prev.low && (b.high - b.close) >= 0.55 * r) {
        const geom = buildGeom({ dir: -1, entry: b.close, rawSl: Math.max(b.high, prev.high, m5Bars[i - 2].high) + 0.2 * m15Atr, atrRef: m15Atr, spread, targetRR: 2.0, digits, minMult: 1.4 });
        if (geom) setups.push(makeSetup({ symbol: sym, dir: -1, modelId: id, tf: 'M5', currentPrice: b.close, geom, cooldown: 45, now }));
      }
    }
  }

  // 4. LONDON SWEEP RECLAIM WITH M15-ATR SL (08:30-13:00 EET, M15 pools only, 1.8R)
  if (id === 'ldn_sweep_m15_sl' && state.newM15 && cMin >= 510 && cMin <= 780) {
    const r = m15b.high - m15b.low;
    if (r > 0) {
      const highs = [], lows = [];
      if (state.prevDayHigh != null) highs.push({ id: 'PDH', price: state.prevDayHigh });
      if (state.prevDayLow != null) lows.push({ id: 'PDL', price: state.prevDayLow });
      if (state.asiaHigh != null) highs.push({ id: 'AH', price: state.asiaHigh });
      if (state.asiaLow != null) lows.push({ id: 'AL', price: state.asiaLow });
      const minSweep = Math.max(0.18 * m15Atr, spread * 2.0);
      if (m15b.close < m15b.open && (m15b.high - m15b.close) >= 0.55 * r) {
        for (const p of highs) {
          if (state.consumedPools.has(p.id)) continue;
          const wk = Math.max(m15b.high, m15p.high), pen = wk - p.price;
          if (pen >= minSweep && pen <= 1.8 * m15Atr && m15b.close < p.price - 0.05 * m15Atr) {
            const geom = buildGeom({ dir: -1, entry: m15b.close, rawSl: wk + 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 1.8, digits });
            if (geom) { state.consumedPools.add(p.id); setups.push(makeSetup({ symbol: sym, dir: -1, modelId: id, tf: 'M15', currentPrice: m15b.close, geom, cooldown: 60, now })); break; }
          }
        }
      } else if (m15b.close > m15b.open && (m15b.close - m15b.low) >= 0.55 * r) {
        for (const p of lows) {
          if (state.consumedPools.has(p.id)) continue;
          const wk = Math.min(m15b.low, m15p.low), pen = p.price - wk;
          if (pen >= minSweep && pen <= 1.8 * m15Atr && m15b.close > p.price + 0.05 * m15Atr) {
            const geom = buildGeom({ dir: 1, entry: m15b.close, rawSl: wk - 0.25 * m15Atr, atrRef: m15Atr, spread, targetRR: 1.8, digits });
            if (geom) { state.consumedPools.add(p.id); setups.push(makeSetup({ symbol: sym, dir: 1, modelId: id, tf: 'M15', currentPrice: m15b.close, geom, cooldown: 60, now })); break; }
          }
        }
      }
    }
  }
  return setups;
}

function summarize(trades) {
  let gw=0, gl=0, w=0, l=0, cum=0, peak=0, dd=0;
  for (const t of [...trades].sort((a,b)=>new Date(a.closedAt)-new Date(b.closedAt))) {
    const r = Number(t.realizedR||0) - 0.04;
    cum += r; if (cum>peak) peak=cum; if (peak-cum>dd) dd=peak-cum;
    if (r>0.15) { w++; gw+=r; } else if (r<-0.15) { l++; gl+=Math.abs(r); } else { if (r>=0) gw+=r; else gl+=Math.abs(r); }
  }
  const n = trades.length, net = +(gw-gl).toFixed(2), pf = gl>0?+(gw/gl).toFixed(2):99, wr = (w+l)>0?+(w*100/(w+l)).toFixed(1):0;
  return { n, wr, netR: net, pf, dd: +dd.toFixed(1) };
}

async function runWorker() {
  const sym = process.env.V4_SYM;
  const pre = preloadSymbolData([sym], 2024);
  const out = {};
  for (const id of V4_IDS) {
    const state = new CausalV3State(sym, pre.paperSpecs[sym].digits, pre.paperSpecs[sym].spread);
    const r = await runDigitalTwinReplay({
      symbols: [sym], startDate: START_DATE, endDate: END_DATE, preloadedData: pre,
      configOverrides: {
        quietReplay: true, scanStepSec: 300, singleTradePerModelPerSymbol: true, singleTradePerSymbol: true,
        exactRestingFills: true, skipMicroBarWickCheck: true, skipMitigatedFriction: true, usePropPartialExits: false,
        enforceSymbolSessions: false, maxDailyLossPct: 100, vetoExcessiveFriction: true, maxSpreadToRisk: 0.25,
        enabledModels: { [id]: true },
        experimentalScanUniverse: ({ now, activeSymbols, masterFrames, getCausalIndices }) => {
          const cc = Math.floor(Math.floor(now/1000)/300)*300;
          const setups = [];
          for (const s of activeSymbols) {
            const idx = getCausalIndices(s, cc);
            state.advance(masterFrames[s], idx, cc);
            setups.push(...evalV4({ sym: s, master: masterFrames[s], indices: idx, state, closeCutoff: cc, now, id }));
          }
          return { ok: true, primeSetups: setups, totalScanned: 1, rankedPairs: [] };
        },
      },
    });
    const closed = (r.rawDocs || []).filter(d => d.realizedR != null).map(d => ({ symbol: d.symbol, modelId: d.modelId, dir: d.dir, realizedR: d.realizedR, closedAt: d.closedAt }));
    out[id] = { closed, summary: summarize(closed) };
  }
  process.send({ sym, out });
}

async function runCoord() {
  const scriptPath = fileURLToPath(import.meta.url);
  const res = {};
  let idx = 0;
  const wk = () => new Promise((resolve, reject) => {
    const next = () => {
      if (idx >= SYMBOLS.length) return resolve();
      const sym = SYMBOLS[idx++];
      let msg = null;
      const c = fork(scriptPath, [], { env: { ...process.env, V4_W: '1', V4_SYM: sym }, execArgv: ['--max-old-space-size=650'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      c.on('message', m => { msg = m; });
      c.on('exit', code => {
        if (code !== 0 || !msg) return reject(new Error(`${sym} ${code}`));
        res[sym] = msg.out;
        console.log(`[${sym.padEnd(6)}]`, V4_IDS.map(id => `${id.slice(0,8)}:${msg.out[id].summary.n}(${msg.out[id].summary.netR>=0?'+':''}${msg.out[id].summary.netR}R,pf${msg.out[id].summary.pf})`).join(' | '));
        next();
      });
    };
    next();
  });
  await Promise.all([wk(), wk()]);
  console.log('\n=== V4 AGGREGATE (IND4 vs ALL6) ===');
  for (const id of V4_IDS) {
    const all6 = SYMBOLS.flatMap(s => res[s][id].closed);
    const ind4 = ['NAS100','SP500','DJ30','GER40'].flatMap(s => res[s][id].closed);
    const s6 = summarize(all6), s4 = summarize(ind4);
    console.log(`${id.padEnd(24)} | ALL6: N=${s6.n} WR=${s6.wr}% NET=${s6.netR>=0?'+':''}${s6.netR}R PF=${s6.pf} DD=${s6.dd}R | IND4: N=${s4.n} WR=${s4.wr}% NET=${s4.netR>=0?'+':''}${s4.netR}R PF=${s4.pf}`);
  }
}
if (process.env.V4_W === '1') runWorker();
else runCoord();
