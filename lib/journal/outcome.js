/**
 * Canonical journal outcome classifier shared by server normalization, KPIs, and UI views.
 *
 * Important: `trade.isBreakeven` is a management lifecycle flag indicating SL was moved to entry;
 * it must NOT override a trade that subsequently closed at TP (`closed_tp`, +R) or SL (`closed_sl`, -R).
 */
export function resolveTradeEffectiveR(t) {
  if (!t) return 0;
  const raw =
    t.realizedR != null
      ? t.realizedR
      : t.actualR != null
      ? t.actualR
      : t.status === "closed_tp"
      ? (t.targetRR || 2.0)
      : t.status === "closed_sl"
      ? -1.0
      : 0;
  const num = Number(raw);
  return Number.isFinite(num) ? num : 0;
}

export function classifyJournalOutcome(t) {
  if (!t) return "CANCELLED";

  const isUnexecuted =
    ["staged", "armed", "pending", "placing", "cancelled", "invalidated", "expired", "dismissed"].includes(t.status) ||
    ["CANCELLED", "INVALIDATED", "DISMISSED", "STAGED"].includes(t.outcome);

  if (isUnexecuted) {
    return t.status === "staged" ? "STAGED" : "CANCELLED";
  }

  const isClosed =
    ["closed_tp", "closed_sl", "closed_be", "closed"].includes(t.status) ||
    Boolean(t.closedAt) ||
    Boolean(t.closeTime) ||
    ["WIN", "LOSS", "BREAKEVEN"].includes(t.outcome);

  if (!isClosed) {
    if (["active", "managing", "closing"].includes(t.status) || Boolean(t.filledAt && !t.closedAt)) {
      return "OPEN";
    }
    return "CANCELLED";
  }

  const r = resolveTradeEffectiveR(t);

  // Explicit breakeven exit, or trade closed within ±0.25R broker spread/commission band
  if (
    t.status === "closed_be" ||
    t.closeReason === "breakeven" ||
    (t.outcome === "BREAKEVEN" && r >= -0.25 && r <= 0.25) ||
    (r >= -0.25 && r <= 0.25)
  ) {
    return "BREAKEVEN";
  }

  if (r > 0.25 || (t.status === "closed_tp" && r >= 0)) {
    return "WIN";
  }

  return "LOSS";
}
