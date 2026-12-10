import { preloadSymbolData, runDigitalTwinReplay } from './experimental_replayDriver.js';
import { getEetTime, getTradingDateString } from '../../../lib/time.js';

const pre = preloadSymbolData(['NAS100'], 2024);
console.log('Preloaded NAS100 2024:', {
  M5: pre.masterFrames.NAS100.M5.length,
  M15: pre.masterFrames.NAS100.M15.length,
  H1: pre.masterFrames.NAS100.H1.length,
  spread: pre.paperSpecs.NAS100.spread,
});

// Smoke test: 2 causal toy signals across 2 distinct models on same symbol concurrently
// Model A: buy stop at 16:35 EET above M5 high; Model B: sell market at 10:05 EET
let seenDaysA = new Set();
let seenDaysB = new Set();

const t0 = Date.now();
const res = await runDigitalTwinReplay({
  symbols: ['NAS100'],
  startDate: '2024-02-01T00:00:00Z',
  endDate: '2024-03-01T00:00:00Z',
  preloadedData: pre,
  configOverrides: {
    quietReplay: true,
    scanStepSec: 300,
    singleTradePerModelPerSymbol: true,
    singleTradePerSymbol: true,
    exactRestingFills: true,
    skipMicroBarWickCheck: true,
    skipMitigatedFriction: true,
    usePropPartialExits: false,
    enforceSymbolSessions: false,
    maxDailyLossPct: 100,
    vetoExcessiveFriction: true,
    maxSpreadToRisk: 0.25,
    enabledModels: { smoke_stop_a: true, smoke_mkt_b: true },
    experimentalScanUniverse: ({ now, activeSymbols, paperSpecs, getCausalIndices }) => {
      const primeSetups = [];
      const closeCutoff = Math.floor(Math.floor(now / 1000) / 300) * 300;
      const eet = getEetTime(now);
      const dayStr = getTradingDateString(now);

      for (const sym of activeSymbols) {
        const idx = getCausalIndices(sym, closeCutoff);
        if (!idx || idx.m5Idx < 20) continue;
        const bars = idx.master.M5;
        const b = bars[idx.m5Idx];
        if (b.t + 300 > closeCutoff) throw new Error('CAUSALITY VIOLATION DETECTED!');
        const digits = paperSpecs[sym]?.digits || 2;
        const spread = paperSpecs[sym]?.spread || 1.0;

        let trSum = 0;
        for (let k = idx.m5Idx - 13; k <= idx.m5Idx; k++) {
          const cur = bars[k], prev = bars[k - 1];
          trSum += Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
        }
        const atr = trSum / 14;
        if (!(atr > spread * 3)) continue;

        if (eet.totalMinutes === 16 * 60 + 35 && !seenDaysA.has(dayStr)) {
          seenDaysA.add(dayStr);
          const entry = Number((b.high + spread).toFixed(digits));
          const risk = Math.max(atr * 1.5, spread * 5);
          const sl = Number((entry - risk).toFixed(digits));
          const tp = Number((entry + risk * 2.0).toFixed(digits));
          primeSetups.push({
            symbol: sym,
            tradeableSymbol: sym,
            permitted: true,
            dir: 1,
            dirLabel: 'BUY',
            currentPrice: b.close,
            scenario: { id: 'day', label: 'Day', horizonCode: 2 },
            entryModel: { id: 'smoke_stop_a', name: 'Smoke Stop A', badge: 'SSA' },
            stagedLevel: {
              entry, sl, tp, targetRR: 2.0, tf: 'M5',
              modelId: 'smoke_stop_a', orderType: 'stop',
              pendingExpiryMinutes: 45,
              closeAtEetMinutes: 22 * 60 + 45,
              skipPropTargetResolver: true,
              skipLegacyPreEntry: true,
              skipRevalidation: true,
              skipMicroBarWickCheck: true,
              expiresAt: new Date(now + 45 * 60_000),
            },
          });
        }

        if (eet.totalMinutes === 10 * 60 + 5 && !seenDaysB.has(dayStr)) {
          seenDaysB.add(dayStr);
          const entry = Number(b.close.toFixed(digits));
          const risk = Math.max(atr * 1.5, spread * 5);
          const sl = Number((entry + risk).toFixed(digits));
          const tp = Number((entry - risk * 2.0).toFixed(digits));
          primeSetups.push({
            symbol: sym,
            tradeableSymbol: sym,
            permitted: true,
            dir: -1,
            dirLabel: 'SELL',
            currentPrice: b.close,
            scenario: { id: 'day', label: 'Day', horizonCode: 2 },
            entryModel: { id: 'smoke_mkt_b', name: 'Smoke Mkt B', badge: 'SMB' },
            stagedLevel: {
              entry, sl, tp, targetRR: 2.0, tf: 'M5',
              modelId: 'smoke_mkt_b', orderType: 'market',
              pendingExpiryMinutes: 15,
              closeAtEetMinutes: 22 * 60 + 45,
              skipPropTargetResolver: true,
              skipLegacyPreEntry: true,
              skipRevalidation: true,
              skipMicroBarWickCheck: true,
            },
          });
        }
      }
      return { ok: true, primeSetups, totalScanned: activeSymbols.length, rankedPairs: [] };
    },
  },
});

const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
const docs = res.rawDocs || [];
const byStatus = {};
const byModel = {};
for (const d of docs) {
  byStatus[d.status] = (byStatus[d.status] || 0) + 1;
  byModel[d.modelId] = byModel[d.modelId] || { total: 0, closed: 0, eod: 0 };
  byModel[d.modelId].total++;
  if (d.realizedR != null) byModel[d.modelId].closed++;
  if (String(d.exitReason || '').includes('EOD')) byModel[d.modelId].eod++;
}
console.log(`Elapsed: ${elapsed}s | Docs: ${docs.length} | Scans: ${res.scansExecuted} | Ticks: ${res.ticksProcessed}`);
console.log('By Status:', byStatus);
console.log('By Model:', byModel);
console.log('Sample Closed:', docs.filter(d => d.realizedR != null).slice(0, 4).map(d => ({
  m: d.modelId, dir: d.dir, ot: d.orderType, ep: d.entryPrice, fp: d.filledPrice, sl: d.slPrice, tp: d.tpPrice, exit: d.exitPrice, r: d.realizedR, reason: d.exitReason, cAt: d.createdAt, fAt: d.filledAt, xAt: d.closedAt
})));
