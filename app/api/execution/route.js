// API route: /api/execution — Multi-Account Execution Bridge Management, Presets & Manual Fleet Dispatch.
import { NextResponse } from "next/server";
import {
  listExecutionAccounts,
  listRecentCommands,
  getExecutionSettings,
  updateExecutionSettings,
  updateAccountConfig,
  deleteAccount,
  autoDetectAndApplyProfile,
  enqueueExecutionCommand,
  getBridgeToken,
  resolveAccountSymbol,
  getExecutionPresets,
  saveExecutionPreset,
  getSavedRiskProfiles,
  saveRiskProfile,
  loadRiskProfile,
  deleteRiskProfile,
} from "../../../lib/execution/bridgeStore.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [accounts, commands, settings, presetState, profileState] = await Promise.all([
      listExecutionAccounts({ onlyOnline: false }),
      listRecentCommands(80),
      getExecutionSettings(),
      getExecutionPresets(),
      getSavedRiskProfiles(),
    ]);
    return NextResponse.json({
      ok: true,
      accounts,
      commands,
      settings,
      presetState,
      profileState,
      bridgeToken: getBridgeToken(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[GET /api/execution error]", err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

async function dispatchPositionManagement({ actionType, accountKey = null, accountKeys = null, closeFraction = 0.5 }) {
  const accounts = await listExecutionAccounts();
  const keySet = Array.isArray(accountKeys) && accountKeys.length ? new Set(accountKeys) : null;
  const targets = accountKey
    ? accounts.filter((a) => a.accountKey === accountKey)
    : keySet
    ? accounts.filter((a) => keySet.has(a.accountKey) && (a.positions?.length || 0) > 0)
    : accounts.filter((a) => (a.positions?.length || 0) > 0);

  const dispatched = [];
  for (const acc of targets) {
    for (const pos of acc.positions || []) {
      const sym = String(pos.symbol || "");
      const cmdAction = actionType === "BE_SL" ? "MODIFY_POSITION" : "PARTIAL_CLOSE";
      const res = await enqueueExecutionCommand({
        targetAccountKey: acc.accountKey,
        platform: acc.platform,
        tradeId: `MGT_${Date.now()}`,
        action: cmdAction,
        symbol: sym,
        mappedSymbol: sym,
        side: pos.side || "BUY",
        slPrice: actionType === "BE_SL" ? Number(pos.openPrice || 0) : 0,
        tpPrice: Number(pos.tp || 0),
        closeFraction: actionType === "PARTIAL_TP" ? closeFraction : 1.0,
        brokerTicket: pos.ticket ? String(pos.ticket) : "",
        comment: pos.comment || "TradeSpace",
        ttlSeconds: 120,
      });
      dispatched.push({ accountKey: acc.accountKey, symbol: sym, ok: res.ok });
    }
  }
  return dispatched;
}

export async function POST(req) {
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "").trim();

    if (action === "update_account") {
      if (!body.accountKey) return NextResponse.json({ ok: false, error: "accountKey required" }, { status: 400 });
      const updated = await updateAccountConfig(body.accountKey, body.patch || {});
      return NextResponse.json({ ok: true, account: updated });
    }

    if (action === "bulk_update_accounts") {
      const updates = Array.isArray(body.updates) ? body.updates : [];
      const updated = [];
      for (const u of updates) {
        if (u?.accountKey && u?.patch) {
          updated.push(await updateAccountConfig(u.accountKey, u.patch));
        }
      }
      return NextResponse.json({ ok: true, updatedCount: updated.length });
    }

    if (action === "auto_detect_account" || action === "auto_detect_all") {
      const targetKey = action === "auto_detect_account" ? body.accountKey : null;
      const detected = await autoDetectAndApplyProfile(targetKey);
      return NextResponse.json({ ok: true, detectedCount: detected.length, detected });
    }

    if (action === "delete_account") {
      if (!body.accountKey) return NextResponse.json({ ok: false, error: "accountKey required" }, { status: 400 });
      await deleteAccount(body.accountKey);
      return NextResponse.json({ ok: true });
    }

    if (action === "update_settings") {
      const settings = await updateExecutionSettings(body.settings || body.patch || {});
      return NextResponse.json({ ok: true, settings });
    }

    if (action === "save_preset") {
      const presetState = await saveExecutionPreset({
        activePresetId: body.activePresetId,
        presets: body.presets,
      });
      return NextResponse.json({ ok: true, presetState });
    }

    if (action === "save_risk_profile") {
      const profileState = await saveRiskProfile({
        profileId: body.profileId || null,
        name: body.name,
        description: body.description || "",
        globalSettings: body.globalSettings || null,
        accountsSnapshot: body.accountsSnapshot || null,
      });
      return NextResponse.json({ ok: true, profileState });
    }

    if (action === "load_risk_profile") {
      const loaded = await loadRiskProfile(body.profileId);
      return NextResponse.json(loaded);
    }

    if (action === "delete_risk_profile") {
      const profileState = await deleteRiskProfile(body.profileId);
      return NextResponse.json({ ok: true, profileState });
    }

    if (action === "transmit_fleet") {
      const orders = Array.isArray(body.orders) ? body.orders : [];
      if (!orders.length) {
        return NextResponse.json({ ok: false, error: "No armed accounts or valid sizes to transmit" }, { status: 400 });
      }
      const tradeBatchId = `MAN_${Date.now()}`;
      const dispatched = [];
      for (const ord of orders) {
        const useFixedUsd =
          String(ord?.sizingMode || "").toUpperCase() === "FIXED_USD" && Number(ord?.fixedRiskUsd) > 0;
        if (!ord?.targetAccountKey || (!useFixedUsd && !(Number(ord?.qty) > 0))) continue;
        const orderAction = String(ord.orderType || "MARKET").toUpperCase() === "LIMIT" ? "PLACE_LIMIT" : "PLACE_MARKET";
        const res = await enqueueExecutionCommand({
          targetAccountKey: ord.targetAccountKey,
          platform: ord.platform || "MT5",
          tradeId: tradeBatchId,
          action: orderAction,
          symbol: ord.canonicalSymbol || ord.symbol,
          mappedSymbol: ord.mappedSymbol || ord.symbol,
          side: String(ord.side || "BUY").toUpperCase(),
          orderType: orderAction === "PLACE_LIMIT" ? "LIMIT" : "MARKET",
          entryPrice: Number(ord.entryPrice || 0),
          slPrice: Number(ord.slPrice || 0),
          tpPrice: Number(ord.tpPrice || 0),
          slDist: Number(ord.slDist || 0),
          tpDist: Number(ord.tpDist || 0),
          anchorTf: ord.anchorTf ? String(ord.anchorTf) : "",
          eTime: Number(ord.eTime || 0),
          eField: ord.eField ? String(ord.eField) : "",
          ePad: Number(ord.ePad || 0),
          sTime: Number(ord.sTime || 0),
          sField: ord.sField ? String(ord.sField) : "",
          sPad: Number(ord.sPad || 0),
          tTime: Number(ord.tTime || 0),
          tField: ord.tField ? String(ord.tField) : "",
          tPad: Number(ord.tPad || 0),
          sizingMode: useFixedUsd ? "FIXED_USD" : "FIXED_SIZE",
          fixedRiskUsd: useFixedUsd ? Number(ord.fixedRiskUsd) : 0,
          fixedSize: Number(ord.qty || 0),
          contractPreference: ord.contractPreference || "MICRO",
          comment: `TS_MAN_${String(ord.canonicalSymbol || ord.symbol).slice(0, 8)}_${tradeBatchId.slice(-5)}`,
          ttlSeconds: 300,
        });
        dispatched.push({
          accountKey: ord.targetAccountKey,
          qty: ord.qty,
          sizingMode: useFixedUsd ? "FIXED_USD" : "FIXED_SIZE",
          ok: res.ok,
        });
      }
      return NextResponse.json({ ok: true, dispatchedCount: dispatched.length, dispatched });
    }

    if (action === "fleet_be_sl" || action === "account_be_sl") {
      const dispatched = await dispatchPositionManagement({
        actionType: "BE_SL",
        accountKey: action === "account_be_sl" ? body.accountKey : null,
        accountKeys: Array.isArray(body.accountKeys) ? body.accountKeys : null,
      });
      return NextResponse.json({ ok: true, dispatchedCount: dispatched.length, dispatched });
    }

    if (action === "fleet_partial_tp" || action === "account_partial_tp") {
      const dispatched = await dispatchPositionManagement({
        actionType: "PARTIAL_TP",
        accountKey: action === "account_partial_tp" ? body.accountKey : null,
        accountKeys: Array.isArray(body.accountKeys) ? body.accountKeys : null,
        closeFraction: Number(body.closeFraction || 0.5),
      });
      return NextResponse.json({ ok: true, dispatchedCount: dispatched.length, dispatched });
    }

    if (action === "test_order") {
      const accounts = await listExecutionAccounts();
      const target = accounts.find((a) => a.accountKey === body.accountKey);
      if (!target) return NextResponse.json({ ok: false, error: "Account not found" }, { status: 404 });

      const symbol = String(body.symbol || "NAS100").toUpperCase();
      const side = String(body.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
      const res = await enqueueExecutionCommand({
        targetAccountKey: target.accountKey,
        platform: target.platform,
        tradeId: `TEST_${Date.now()}`,
        action: "PLACE_MARKET",
        symbol,
        mappedSymbol: resolveAccountSymbol(target, symbol),
        side,
        orderType: "MARKET",
        entryPrice: 0,
        slPrice: 0,
        tpPrice: 0,
        sizingMode: "FIXED_SIZE",
        fixedSize: target.platform === "NT8" ? 1 : 0.01,
        contractPreference: target.contractPreference || "MICRO",
        comment: "TS_BRIDGE_PING",
        ttlSeconds: 120,
      });
      return NextResponse.json({ ok: true, dispatched: 1, command: res.command });
    }

    if (action === "flatten_all" || action === "account_flatten") {
      const accounts = await listExecutionAccounts();
      const targets = body.accountKey
        ? accounts.filter((a) => a.accountKey === body.accountKey)
        : accounts.filter((a) => a.enabled || a.selected || a.openPositionsCount > 0 || a.pendingOrdersCount > 0);

      const dispatched = [];
      for (const acc of targets) {
        const res = await enqueueExecutionCommand({
          targetAccountKey: acc.accountKey,
          platform: acc.platform,
          tradeId: `FLATTEN_${Date.now()}`,
          action: "FLATTEN_ALL",
          symbol: body.symbol || "ALL",
          mappedSymbol: body.symbol || "ALL",
          comment: "TS_EMERGENCY_FLATTEN",
          ttlSeconds: 120,
        });
        dispatched.push({ accountKey: acc.accountKey, ok: res.ok });
      }
      return NextResponse.json({ ok: true, dispatchedCount: dispatched.length, dispatched });
    }

    return NextResponse.json({ ok: false, error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err) {
    console.error("[POST /api/execution error]", err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
