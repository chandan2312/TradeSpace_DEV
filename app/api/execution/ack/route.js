// API route: /api/execution/ack — Order ticket, fill price, partial exit, and error acknowledgements from MT5 EA & NT8 AddOn.
import { NextResponse } from "next/server";
import { ackExecutionCommand, verifyBridgeToken, extractBridgeToken } from "../../../../lib/execution/bridgeStore.js";
import { broadcast } from "../../../../lib/realtime.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const token = extractBridgeToken(request, body);
    if (!verifyBridgeToken(token)) {
      return NextResponse.json({ ok: false, error: "Invalid bridge token" }, { status: 403 });
    }

    if (!body.requestId) {
      return NextResponse.json({ ok: false, error: "requestId is required" }, { status: 400 });
    }

    const res = await ackExecutionCommand({
      requestId: body.requestId,
      platform: body.platform || "MT5",
      accountId: body.accountId || "",
      ok: body.ok !== false,
      brokerTicket: body.brokerTicket || body.ticket || "",
      fillPrice: body.fillPrice || body.openPrice || 0,
      fillVolume: body.fillVolume || body.lots || body.quantity || 0,
      slippagePts: body.slippagePts || 0,
      latencyMs: body.latencyMs || 0,
      error: body.error || "",
    });

    broadcast({ type: "execution_update", reason: "http_ack", requestId: body.requestId, ok: body.ok !== false });
    return NextResponse.json(res);
  } catch (err) {
    console.error("[Execution Ack Error]", err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
