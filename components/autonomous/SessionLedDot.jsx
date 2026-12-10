"use client";

import React from "react";
import { evaluateRadarSessionAllowed } from "./modelMeta.js";

/**
 * Universal session status resolver for any asset/symbol or radar pair.
 */
export function getSessionStatus(symbol, pair = null, config = {}, now = new Date()) {
  const target = pair ? { ...pair, symbol: symbol || pair.symbol } : { symbol };
  return evaluateRadarSessionAllowed(target, config, now);
}

/**
 * Super-minimal Glowing Session LED Dot Component
 * Renders ONLY the glowing green/red circular dot (zero text labels, zero bulky frames).
 */
export default function SessionLedDot({
  symbol,
  pair = null,
  config = {},
  size = 7,
  style = {},
  className = "",
  now = null,
}) {
  const status = getSessionStatus(symbol || pair?.symbol, pair, config, now);

  return (
    <span
      className={`session-led-dot ${status.allowed ? "allowed" : "disallowed"} ${className}`}
      style={{
        width: size,
        height: size,
        minWidth: size,
        minHeight: size,
        ...style,
      }}
      title={status.tooltip}
      aria-label={status.tooltip}
    />
  );
}
