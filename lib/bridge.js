// MT5 bridge proxy + in-memory caches (symbols list, rates).
// Caches live on globalThis so HMR in dev doesn't wipe them.
const g = globalThis;

export function getBridgeUrl() {
  return (
    g._tsBridgeUrlOverride ||
    process.env.NEXUS_MT5_REMOTE_URL ||
    process.env.AUTONOMOUS_MT5_REMOTE_URL ||
    process.env.MT5_BRIDGE_URL ||
    "http://127.0.0.1:8765"
  ).replace(/\/$/, "");
}

export const BRIDGE_URL = getBridgeUrl();

export function getBridgeToken() {
  return (
    process.env.NEXUS_MT5_REMOTE_TOKEN ||
    process.env.AUTONOMOUS_MT5_REMOTE_TOKEN ||
    process.env.MT5_TOKEN ||
    process.env.MT5_BRIDGE_TOKEN ||
    ""
  );
}

if (!g._tsBridgeCircuit) {
  g._tsBridgeCircuit = {
    isOpen: false,
    failures: 0,
    lastFailureTime: 0,
    lastSuccessTime: 0,
    lastProbeTime: 0,
    errorMessage: "",
  };
}

if (!g._tsInFlightBridge) {
  g._tsInFlightBridge = new Map();
}

const MAX_QUEUE_DEPTH = 50;
const MAX_QUEUE_WAIT_MS = 12_000;

if (!g._tsBridgeQueue || !g._tsBridgeQueue.priorityQueue) {
  g._tsBridgeQueue = {
    active: 0,
    queue: [],
    priorityQueue: [],
    _stuckSince: null,
    push(fn, isPriority = false) {
      // 1. Queue depth protection: drop excess background requests if queue is saturated
      const totalWaiting = this.queue.length + this.priorityQueue.length;
      if (totalWaiting >= MAX_QUEUE_DEPTH && !isPriority) {
        return Promise.resolve({
          ok: false,
          status: 503,
          queueSaturated: true,
          message: "bridge request queue saturated, dropping stale low-priority query",
        });
      }

      return new Promise((resolve, reject) => {
        const item = {
          fn,
          resolve,
          reject,
          enqueuedAt: Date.now(),
          isPriority,
        };
        if (isPriority) {
          this.priorityQueue.push(item);
        } else {
          this.queue.push(item);
        }
        this.dequeue();
      });
    },
    dequeue() {
      const now = Date.now();
      // Watchdog: detect stuck active count
      if (this.active >= 12) {
        if (!this._stuckSince) {
          this._stuckSince = now;
        } else if (now - this._stuckSince > 20_000) {
          console.warn(`[bridge] Watchdog: queue active slots saturated (active=${this.active}) for >20s. Forcing active slot recovery.`);
          this.active = Math.max(0, this.active - 4);
          this._stuckSince = now;
        }
        return;
      }
      this._stuckSince = null;

      // Priority requests (/ticks, /health, trade execution) use full 12-slot headroom;
      // background /rates scans cap at 3 concurrent bridge workers to avoid Wine MT5 LOCK stampedes.
      const item = this.priorityQueue.length > 0
        ? this.priorityQueue.shift()
        : (this.active < 3 ? this.queue.shift() : null);
      if (!item) return;

      // 2. Queue wait timeout: drop items that sat in queue too long (>6s)
      if (now - item.enqueuedAt > MAX_QUEUE_WAIT_MS) {
        item.resolve({
          ok: false,
          status: 504,
          queueTimeout: true,
          message: `bridge query expired in queue (${now - item.enqueuedAt}ms wait)`,
        });
        // Continue draining next item immediately
        this.dequeue();
        return;
      }

      this.active++;
      Promise.resolve()
        .then(() => item.fn())
        .then(item.resolve)
        .catch(item.reject)
        .finally(() => {
          this.active = Math.max(0, this.active - 1);
          this.dequeue();
        });
    }
  };
}

const CIRCUIT_COOLDOWN_MS = 5_000;
const PROBE_TIMEOUT_MS = 3_000;
const DEFAULT_BRIDGE_TIMEOUT_MS = 12_000;
const FAST_POLL_TIMEOUT_MS = 3_500;
const CIRCUIT_FAILURE_THRESHOLD = 8;

export function getBridgeStatus() {
  const circuit = g._tsBridgeCircuit;
  const now = Date.now();
  return {
    url: getBridgeUrl(),
    isOpen: !!circuit?.isOpen,
    failures: circuit?.failures || 0,
    lastFailure: circuit?.lastFailureTime ? new Date(circuit.lastFailureTime).toISOString() : null,
    lastSuccess: circuit?.lastSuccessTime ? new Date(circuit.lastSuccessTime).toISOString() : null,
    errorMessage: circuit?.errorMessage || null,
    cooldownRemainingMs: circuit?.isOpen ? Math.max(0, CIRCUIT_COOLDOWN_MS - (now - (circuit?.lastFailureTime || 0))) : 0,
  };
}

function safeClone(val) {
  if (!val || typeof val !== "object") return val;
  try {
    return typeof structuredClone === "function" ? structuredClone(val) : JSON.parse(JSON.stringify(val));
  } catch {
    return Array.isArray(val) ? [...val] : { ...val };
  }
}

export async function bridge(method, path, payload, { timeoutMs, priority = false } = {}) {
  const isFastPoll = ["/ticks", "/health", "/status", "/ping_timeframes", "/ping-timeframes"].includes(path);
  const effectiveTimeout = timeoutMs ?? (isFastPoll ? FAST_POLL_TIMEOUT_MS : DEFAULT_BRIDGE_TIMEOUT_MS);
  const url = getBridgeUrl();
  const token = getBridgeToken();
  const circuit = g._tsBridgeCircuit;
  const now = Date.now();
  const isPriority = priority === true || isFastPoll;

  // Circuit Breaker Fast-Fail (0ms)
  if (circuit.isOpen) {
    const elapsed = now - (circuit.lastFailureTime || 0);
    const probeElapsed = now - (circuit.lastProbeTime || 0);
    const canProbe = elapsed > CIRCUIT_COOLDOWN_MS && probeElapsed > CIRCUIT_COOLDOWN_MS;

    if (!canProbe) {
      return {
        ok: false,
        status: 503,
        circuitOpen: true,
        message: `Bridge offline (${circuit.errorMessage || "circuit open"})`,
        url,
      };
    }

    // Health probe: quick 3s check to /health resets circuit immediately on recovery
    circuit.lastProbeTime = now;
    try {
      const healthRes = await fetch(`${url}/health`, {
        signal: AbortSignal.timeout(3000),
        cache: "no-store",
      });
      if (healthRes.ok) {
        const data = await healthRes.json().catch(() => null);
        if (data && data.ok === false) {
          circuit.lastFailureTime = Date.now();
          return {
            ok: false,
            status: 503,
            circuitOpen: true,
            message: `Bridge offline (${data.message || data.status || "MT5 disconnected"})`,
            url,
          };
        }
        circuit.isOpen = false;
        circuit.failures = 0;
        circuit.lastSuccessTime = Date.now();
        circuit.errorMessage = "";
      } else {
        circuit.lastFailureTime = Date.now();
        return {
          ok: false,
          status: 503,
          circuitOpen: true,
          message: "Bridge offline (/health unreachable)",
          url,
        };
      }
    } catch (e) {
      circuit.lastFailureTime = Date.now();
      return {
        ok: false,
        status: 503,
        circuitOpen: true,
        message: `Bridge offline (${e.message})`,
        url,
      };
    }
  }

  // Idempotent Read Operations In-Flight Coalescing (Single-Flight)
  // Ensures identical concurrent reads share the same active network request
  const isReadOnly =
    method === "GET" ||
    (method === "POST" &&
      [
        "/ticks",
        "/rates",
        "/bulk_rates",
        "/bulk-rates",
        "/account",
        "/state",
        "/positions",
        "/orders",
        "/history",
        "/symbols",
        "/symbol",
        "/health",
        "/ping_timeframes",
        "/ping-timeframes",
        "/calc_profit",
        "/calc-profit",
      ].includes(path));

  const flightKey = isReadOnly ? `${url}:${method}:${path}:${payload ? JSON.stringify(payload) : ""}` : null;
  if (flightKey && g._tsInFlightBridge.has(flightKey)) {
    const cached = await g._tsInFlightBridge.get(flightKey);
    return safeClone(cached);
  }

  const executeFetch = async () => {
    return g._tsBridgeQueue.push(async () => {
      try {
        const res = await fetch(`${url}${path}`, {
          method,
          headers: {
            "Content-Type": "application/json",
            "Connection": "keep-alive",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(token ? { "X-NEXUS-MT5-TOKEN": token } : {}),
          },
          body: method === "POST" ? JSON.stringify(payload || {}) : undefined,
          signal: AbortSignal.timeout(effectiveTimeout),
          cache: "no-store",
        });

        if (!res.ok) {
          const text = await res.text().catch(() => "");
          let parsed = null;
          try { parsed = JSON.parse(text); } catch {}
          return {
            ok: false,
            status: res.status,
            message: parsed?.message || parsed?.error || text || `HTTP ${res.status}`,
            url,
          };
        }

        const data = await res.json();
        // Successful response: reset circuit breaker
        circuit.isOpen = false;
        circuit.failures = 0;
        circuit.lastSuccessTime = Date.now();
        circuit.errorMessage = "";
        return data;
      } catch (err) {
        const isTimeout =
          err?.name === "TimeoutError" ||
          err?.name === "AbortError" ||
          err?.cause?.name === "TimeoutError" ||
          err?.cause?.name === "AbortError" ||
          String(err?.message || "").includes("timeout");
        const causeMsg = err?.cause?.message ? ` (${err.cause.message})` : "";
        const msg = isTimeout ? `bridge timeout (${effectiveTimeout}ms)` : `bridge fetch failed: ${err?.message || "connection error"}${causeMsg}`;
        circuit.failures += 1;
        circuit.lastFailureTime = Date.now();
        circuit.errorMessage = msg;

        // Trip circuit on 4 consecutive connection failures / timeouts to protect server event loop
        if (circuit.failures >= CIRCUIT_FAILURE_THRESHOLD) {
          circuit.isOpen = true;
        }

        return {
          ok: false,
          status: isTimeout ? 504 : 503,
          circuitOpen: circuit.isOpen,
          message: msg,
          url,
        };
      }
    }, isPriority);
  };

  if (!flightKey) return executeFetch();

  const flightPromise = executeFetch();
  g._tsInFlightBridge.set(flightKey, flightPromise);
  try {
    const data = await flightPromise;
    return safeClone(data);
  } finally {
    g._tsInFlightBridge.delete(flightKey);
  }
}

// Bounded LRU cache ensuring memory never clogs from historical scroll pagination or dense frame scans
export class BoundedRatesCache extends Map {
  constructor(maxSize = 250) {
    super();
    this.maxSize = maxSize;
  }

  set(key, value) {
    if (this.has(key)) {
      this.delete(key);
    } else if (this.size >= this.maxSize) {
      const now = Date.now();
      let evicted = false;
      for (const [k, v] of this.entries()) {
        const at = v?.at || 0;
        const ttl = k.includes(":history:") ? 3600_000 : (RATES_TTL_MS || 60_000);
        if (now - at > ttl) {
          this.delete(k);
          evicted = true;
          break;
        }
      }
      if (!evicted) {
        const oldestKey = this.keys().next().value;
        if (oldestKey !== undefined) this.delete(oldestKey);
      }
    }
    return super.set(key, value);
  }
}

if (!g._tsSymCache) g._tsSymCache = { at: 0, items: [] };
if (!g._tsRatesCache || !(g._tsRatesCache instanceof BoundedRatesCache)) {
  const existing = g._tsRatesCache;
  g._tsRatesCache = new BoundedRatesCache(250);
  if (existing && typeof existing.forEach === "function") {
    existing.forEach((v, k) => g._tsRatesCache.set(k, v));
  }
}

export const symbolsCache = g._tsSymCache;
export const ratesCache = g._tsRatesCache;
export const RATES_TTL_MS = 15_000;
export const SYMBOLS_TTL_MS = 5 * 60_000;
