// lib/execution/bridgeSocketHub.js
// Authenticated WebSocket Push Hub & Zero-DB-Load In-Memory Pending Command Fast-Path
// for local MT5 EAs and NinjaTrader 8 AddOns connected to the TradeSpace Cloud VPS.

const g = globalThis;

if (!g._tsBridgeSockets) g._tsBridgeSockets = new Map(); // Map<accountKey, Set<ws>>
if (!g._tsExecPendingRam) {
  g._tsExecPendingRam = {
    counts: new Map(),      // Map<accountKey, number>
    hydrated: new Set(),    // Set<accountKey> — hydrated at least once from MongoDB
    lastSyncCheck: new Map(), // Map<accountKey, number> — periodic safety re-check ms
  };
}

export function getBridgeSocketsMap() {
  if (!g._tsBridgeSockets) g._tsBridgeSockets = new Map();
  return g._tsBridgeSockets;
}

export function getPendingRamState() {
  if (!g._tsExecPendingRam) {
    g._tsExecPendingRam = { counts: new Map(), hydrated: new Set(), lastSyncCheck: new Map() };
  }
  return g._tsExecPendingRam;
}

export function markPendingQueued(accountKey) {
  if (!accountKey) return;
  const st = getPendingRamState();
  st.counts.set(accountKey, (st.counts.get(accountKey) || 0) + 1);
  st.hydrated.add(accountKey);
}

export function decrementPendingRam(accountKey, delta = 1) {
  if (!accountKey) return;
  const st = getPendingRamState();
  const next = Math.max(0, (st.counts.get(accountKey) || 0) - delta);
  st.counts.set(accountKey, next);
  st.hydrated.add(accountKey);
  st.lastSyncCheck.set(accountKey, Date.now());
}

export function setPendingRamCount(accountKey, count = 0) {
  if (!accountKey) return;
  const st = getPendingRamState();
  st.counts.set(accountKey, Math.max(0, Number(count || 0)));
  st.hydrated.add(accountKey);
  st.lastSyncCheck.set(accountKey, Date.now());
}

/**
 * Returns true if we already hydrated `accountKey` from MongoDB recently and RAM shows 0 pending commands.
 * Allows `/api/execution/poll` to skip MongoDB completely during idle polling ticks.
 */
export function isAccountPendingKnownZero(accountKey, safetyReconcileMs = 45_000) {
  const st = getPendingRamState();
  if (!st.hydrated.has(accountKey)) return false;
  if ((st.counts.get(accountKey) || 0) > 0) return false;
  const lastCheck = st.lastSyncCheck.get(accountKey) || 0;
  if (Date.now() - lastCheck > safetyReconcileMs) return false;
  return true;
}

export function registerBridgeSocket(ws, accountKeys = []) {
  const map = getBridgeSocketsMap();
  ws.isExecutionBridge = true;
  ws.isBridgeAuthorized = true;
  if (!ws.bridgeAccountKeys) ws.bridgeAccountKeys = new Set();

  for (const rawKey of accountKeys) {
    const key = String(rawKey || "").trim();
    if (!key) continue;
    ws.bridgeAccountKeys.add(key);
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(ws);
  }
}

export function unregisterBridgeSocket(ws) {
  const map = getBridgeSocketsMap();
  if (!ws?.bridgeAccountKeys) return;
  for (const key of ws.bridgeAccountKeys) {
    const set = map.get(key);
    if (set) {
      set.delete(ws);
      if (set.size === 0) map.delete(key);
    }
  }
  ws.bridgeAccountKeys.clear();
}

export function hasActiveBridgeSocket(accountKey) {
  const set = getBridgeSocketsMap().get(accountKey);
  if (!set || set.size === 0) return false;
  for (const ws of set) {
    if (ws.readyState === 1 && ws.isBridgeAuthorized) return true;
  }
  return false;
}

/**
 * Push a command immediately over an active authenticated WebSocket bridge (sub-30ms dispatch).
 * Returns true ONLY if at least one active WebSocket sent the frame cleanly.
 */
export function pushCommandToBridgeSocket(accountKey, formattedCmd) {
  const set = getBridgeSocketsMap().get(accountKey);
  if (!set || set.size === 0) return false;

  const accountId = String(accountKey).includes(":")
    ? String(accountKey).split(":").slice(1).join(":")
    : String(accountKey);

  const payload = JSON.stringify({
    type: "exec_command",
    accountKey,
    accountId,
    command: { ...formattedCmd, accountId },
    serverTimeSec: Math.floor(Date.now() / 1000),
  });

  let sentAny = false;
  for (const ws of [...set]) {
    if (ws.readyState !== 1 || !ws.isBridgeAuthorized) {
      set.delete(ws);
      continue;
    }
    try {
      ws.send(payload);
      sentAny = true;
    } catch {
      try { set.delete(ws); } catch {}
    }
  }
  if (set.size === 0) getBridgeSocketsMap().delete(accountKey);
  return sentAny;
}
