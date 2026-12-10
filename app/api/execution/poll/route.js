// API route: /api/execution/poll — High-frequency outbound command polling for local MT5 EA & NT8 AddOn.
import { NextResponse } from "next/server";
import { pollPendingCommands, verifyBridgeToken, extractBridgeToken } from "../../../../lib/execution/bridgeStore.js";

export const dynamic = "force-dynamic";

async function handlePoll(request) {
  try {
    let body = {};
    if (request.method === "POST") {
      body = await request.json().catch(() => ({}));
    }
    const token = extractBridgeToken(request, body);
    if (!verifyBridgeToken(token)) {
      return NextResponse.json({ ok: false, authorized: false, error: "Invalid bridge token" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const platform = String(body.platform || searchParams.get("platform") || "MT5").toUpperCase();
    const singleId = body.accountId || searchParams.get("accountId") || "";
    const multiIdsRaw = body.accountIds || searchParams.get("accountIds") || "";

    const idList = multiIdsRaw
      ? String(multiIdsRaw).split(",").map((s) => s.trim()).filter(Boolean)
      : singleId
      ? [String(singleId).trim()]
      : [];

    if (!idList.length) {
      return NextResponse.json({ ok: false, error: "accountId or accountIds parameter required" }, { status: 400 });
    }

    const allCommands = [];
    for (const accId of idList) {
      const cmds = await pollPendingCommands({ platform, accountId: accId });
      for (const c of cmds) {
        allCommands.push({ ...c, accountId: accId });
      }
    }

    return NextResponse.json({
      ok: true,
      authorized: true,
      platform,
      count: allCommands.length,
      commands: allCommands,
      serverTimeSec: Math.floor(Date.now() / 1000),
    });
  } catch (err) {
    console.error("[Execution Poll Error]", err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

export async function GET(request) {
  return handlePoll(request);
}

export async function POST(request) {
  return handlePoll(request);
}
