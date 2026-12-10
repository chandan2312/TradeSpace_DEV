// API route: /api/execution/sync — Live account telemetry, balance, positions, and pending orders sync from MT5 EA & NT8 AddOn.
import { NextResponse } from "next/server";
import { upsertAccountHeartbeat, verifyBridgeToken, extractBridgeToken } from "../../../../lib/execution/bridgeStore.js";
import { broadcast } from "../../../../lib/realtime.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const token = extractBridgeToken(request, body);
    if (!verifyBridgeToken(token)) {
      return NextResponse.json({ ok: false, error: "Invalid bridge token" }, { status: 403 });
    }

    // NT8 AddOn can push an array of connected accounts in one call, or single account payload
    const accountsPayload = Array.isArray(body.accounts) ? body.accounts : [body];
    const synced = [];

    for (const item of accountsPayload) {
      if (!item?.accountId) continue;
      const doc = await upsertAccountHeartbeat({
        platform: item.platform || body.platform || "MT5",
        accountId: item.accountId,
        accountName: item.accountName,
        brokerOrConnection: item.brokerOrConnection || item.broker || item.connection,
        machineId: item.machineId || body.machineId,
        currency: item.currency || "USD",
        balance: item.balance,
        equity: item.equity,
        marginFree: item.marginFree,
        floatingPnl: item.floatingPnl,
        positions: item.positions || [],
        orders: item.orders || [],
        symbolSpecs: item.symbolSpecs || body.symbolSpecs || null,
        vpsQuoteOverride: item.vpsQuotes || body.vpsQuotes || null,
        pingMs: item.pingMs ?? body.pingMs,
        bridgeVersion: item.bridgeVersion || body.bridgeVersion,
      });
      synced.push({
        accountKey: doc.accountKey,
        enabled: doc.enabled,
        riskPct: doc.riskPct,
        sizingMode: doc.sizingMode,
      });
    }

    if (synced.length) {
      const g = globalThis;
      const now = Date.now();
      if (now - (g._tsLastHttpSyncBroadcast || 0) > 2000) {
        g._tsLastHttpSyncBroadcast = now;
        broadcast({ type: "execution_update", reason: "http_sync" });
      }
    }

    return NextResponse.json({ ok: true, syncedCount: synced.length, synced });
  } catch (err) {
    console.error("[Execution Sync Error]", err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
