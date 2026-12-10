"use client";

import { useMemo, useState } from "react";
import {
  Activity,
  X,
  Shield,
  Target,
  Zap,
  CheckCircle2,
  ArrowRight,
  Layers,
  Sparkles,
} from "lucide-react";
import {
  BrokerTelemetry,
  TargetLadder,
  TelemetryValue,
  finiteNumber,
  formatPrice,
  formatR,
  formatUsd,
  formatIR,
  formatAR,
  IRARBadge,
  tradeRiskTelemetry,
  calculateSlDistance,
} from "./TradeTelemetry";
import ModelBadge from "./ModelBadge";
import SessionLedDot from "./SessionLedDot";
import { isPortfolioTradeRecord } from "./modelMeta.js";

// Helper: Standardized Prop-Firm Safe model for all autonomous trades
const isPropTrade = () => true;

// Helper: Resolve linked sibling from active trade list (without merging them)
function getSiblingTrade(trade, allTrades) {
  if (!trade || !Array.isArray(allTrades)) return null;
  return allTrades.find(
    (other) =>
      other !== trade &&
      other._id !== trade._id &&
      (
        (trade.groupId && other.groupId === trade.groupId) ||
        (trade.symbol === other.symbol &&
          trade.dir === other.dir &&
          Math.abs((trade.entryPrice ?? 0) - (other.entryPrice ?? 0)) < 0.0001)
      )
  );
}

export default function ActivePositions({
  activeTrades = [],
  onCloseTrade,
  ticks = {},
  pendingAction,
  strategyProfile = "recommended_3asset",
}) {
  const displayedTrades = activeTrades;

  return (
    <div
      style={{
        background: "var(--panel)",
        border: "1px solid var(--border)",
        borderRadius: 12,
        padding: 16,
        minWidth: 0,
      }}
    >
      {/* 1. Header Bar with Independent Counts & Strategy Filter */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          marginBottom: 16,
          borderBottom: "1px solid rgba(255, 255, 255, 0.06)",
          paddingBottom: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Activity size={17} style={{ color: "var(--green)" }} />
            <h2 style={{ fontSize: 15, fontWeight: 800, margin: 0, letterSpacing: "-0.01em" }}>
              Active Positions & Live Cockpit
            </h2>
          </div>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: "2px 8px",
              borderRadius: 4,
              background: "rgba(34, 197, 94, 0.15)",
              color: "var(--green)",
            }}
          >
            {activeTrades.length} Live {activeTrades.length === 1 ? "Position" : "Positions"}
          </span>
        </div>

        {/* Strategy Indicator: 10-Model Portfolio Fleet OR TradeProp */}
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            background: strategyProfile === "recommended_3asset" ? "rgba(56, 189, 248, 0.12)" : "rgba(168, 85, 247, 0.12)",
            border: `1px solid ${strategyProfile === "recommended_3asset" ? "rgba(56, 189, 248, 0.35)" : "rgba(168, 85, 247, 0.3)"}`,
            borderRadius: 8,
            padding: "4px 10px",
            fontSize: 11,
            fontWeight: 700,
            color: strategyProfile === "recommended_3asset" ? "var(--accent)" : "var(--purple, #c084fc)",
          }}
        >
          <Shield size={13} style={{ color: strategyProfile === "recommended_3asset" ? "var(--accent)" : "var(--purple, #c084fc)" }} />
          <span>
            {strategyProfile === "recommended_3asset"
              ? "Portfolio Fleet · 40/30/30 Ladder or Pure 2.2R Bracket"
              : "TradeProp Mode (Safe 1.0R–3.0R)"}
          </span>
          <span
            style={{
              fontSize: 9.5,
              padding: "1px 6px",
              borderRadius: 4,
              background: strategyProfile === "recommended_3asset" ? "rgba(56, 189, 248, 0.25)" : "rgba(168, 85, 247, 0.25)",
              color: "#fff",
              fontFamily: "monospace",
            }}
          >
            {activeTrades.length} Active
          </span>
        </div>
      </div>

      {/* 2. Position List */}
      {displayedTrades.length === 0 ? (
        <div
          style={{
            textAlign: "center",
            padding: 36,
            color: "var(--muted)",
            fontSize: 13,
            border: "1px dashed var(--border)",
            borderRadius: 8,
          }}
        >
          {strategyProfile === "recommended_3asset"
            ? "No open positions currently running. Qualified XAUUSD / BTCUSD / NAS100 setups execute at market."
            : "No open positions currently running. Qualified setups enter on broker fill."}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {displayedTrades.map((trade) => {
            const isProp = isPropTrade(trade);
            const sibling = getSiblingTrade(trade, activeTrades);
            const isClosing =
              !!pendingAction ||
              trade.status === "closing" ||
              (!!trade.operation && trade.operation.state !== "failed");

            return isProp ? (
              <StandalonePropTradeCard
                key={trade._id || trade.id || `${trade.symbol}_prop_${trade.ticket}`}
                trade={trade}
                sibling={sibling}
                ticks={ticks}
                onCloseTrade={onCloseTrade}
                isClosing={isClosing}
              />
            ) : (
              <StandaloneDefaultTradeCard
                key={trade._id || trade.id || `${trade.symbol}_def_${trade.ticket}`}
                trade={trade}
                sibling={sibling}
                ticks={ticks}
                onCloseTrade={onCloseTrade}
                isClosing={isClosing}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// STANDALONE TRADEDEFAULT CARD (Milestone 50 + Runner)
// ============================================================================
function StandaloneDefaultTradeCard({
  trade,
  sibling,
  ticks,
  onCloseTrade,
  isClosing,
}) {
  const tel = tradeRiskTelemetry(trade, ticks);
  const dir =
    trade.dir ??
    (String(trade.direction || trade.dirLabel || "").toLowerCase() === "sell"
      ? -1
      : 1);
  const targets = Array.isArray(trade.targets) ? trade.targets : [];
  const fill = tel.fill ?? trade.entryPrice;
  const mark = tel.mark;
  const target =
    targets.find((t) => t.id === "runner")?.price ??
    trade.tpPrice ??
    trade.targetPrice;
  const targetDistance =
    typeof target === "number" && typeof fill === "number"
      ? Math.abs(target - fill)
      : null;
  const targetRR =
    finiteNumber(trade.targetRR) ||
    (targetDistance && tel.initialRisk
      ? targetDistance / tel.initialRisk
      : 2.0);

  // Current Progress %
  let currentProgress = 0;
  if (targetDistance > 0 && mark !== null && fill !== null) {
    currentProgress = Math.min(
      100,
      Math.max(0, ((dir * (mark - fill)) / targetDistance) * 100)
    );
  } else if (targetRR > 0 && tel.priceR !== null) {
    currentProgress = Math.min(100, Math.max(0, (tel.priceR / targetRR) * 100));
  }

  // Peak Excursion %
  const peakPrice = tel.peakPrice ?? trade.peakPrice;
  const peakR = tel.peakR ?? trade.peakR;
  let maxExcursion = currentProgress;
  if (
    targetDistance > 0 &&
    peakPrice !== null &&
    fill !== null &&
    Number.isFinite(peakPrice)
  ) {
    const pFromPrice = Math.min(
      100,
      Math.max(0, ((dir * (peakPrice - fill)) / targetDistance) * 100)
    );
    maxExcursion = Math.max(maxExcursion, pFromPrice);
  }
  if (targetRR > 0 && peakR !== null && Number.isFinite(peakR)) {
    const pFromR = Math.min(100, Math.max(0, (peakR / targetRR) * 100));
    maxExcursion = Math.max(maxExcursion, pFromR);
  }
  maxExcursion = Math.max(currentProgress, maxExcursion);

  const isMilestoneBooked = trade.halfTargetBooked || trade.isBreakeven;

  // Horizon tag
  const isSwing =
    trade.scenario?.id === "swing" ||
    trade.scenario?.horizon === "1D-1H" ||
    trade.horizonCode === 1;
  const isDay =
    trade.scenario?.id === "day" ||
    trade.scenario?.horizon === "4H-15M" ||
    trade.horizonCode === 2;
  const horizonLabel = "4H-15M Day";

  return (
    <article
      style={{
        background: "rgba(56, 189, 248, 0.025)",
        border: "1px solid rgba(56, 189, 248, 0.3)",
        borderRadius: 12,
        padding: 16,
        display: "flex",
        flexDirection: "column",
        gap: 12,
        minWidth: 0,
        boxShadow: "0 4px 18px rgba(0, 0, 0, 0.2)",
      }}
    >
      {/* 1. Header: Symbol, Side, Prominent Strategy Badge, Tickets & Telemetry */}
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          borderBottom: "1px solid rgba(255, 255, 255, 0.06)",
          paddingBottom: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 17, fontWeight: 800, letterSpacing: "-0.01em" }}>
            {trade.symbol}
          </span>
          <SessionLedDot symbol={trade.symbol} size={7.5} />
          <span
            style={{
              padding: "2px 8px",
              borderRadius: 4,
              fontSize: 11,
              fontWeight: 800,
              background:
                dir === 1 ? "rgba(34, 197, 94, 0.2)" : "rgba(239, 68, 68, 0.2)",
              color: dir === 1 ? "var(--green)" : "var(--red)",
            }}
          >
            {trade.dirLabel || (dir === 1 ? "BUY" : "SELL")}
          </span>

          {/* Primary Strategy Identifier Badge */}
          <span
            style={{
              fontSize: 10,
              fontWeight: 800,
              padding: "2px 8px",
              borderRadius: 4,
              background: "rgba(56, 189, 248, 0.18)",
              color: "var(--accent)",
              border: "1px solid rgba(56, 189, 248, 0.45)",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            <Zap size={11} /> TRADEDEFAULT · 50% MILESTONE + RUNNER
          </span>

          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              padding: "2px 6px",
              borderRadius: 4,
              background: isSwing
                ? "rgba(168, 85, 247, 0.15)"
                : isDay
                ? "rgba(56, 189, 248, 0.15)"
                : "rgba(234, 179, 8, 0.15)",
              color: isSwing
                ? "var(--purple, #c084fc)"
                : isDay
                ? "var(--accent)"
                : "var(--orange)",
            }}
          >
            {horizonLabel}
          </span>
          <ModelBadge item={trade} size="sm" />
          <span
            style={{
              fontSize: 10,
              color: "var(--muted)",
              fontFamily: "monospace",
              background: "var(--panel-2)",
              padding: "1px 5px",
              borderRadius: 3,
              border: "1px solid var(--border)",
            }}
          >
            {trade.tf || "15M"}
          </span>
          <span
            style={{
              fontSize: 10,
              fontFamily: "monospace",
              color: "var(--muted)",
              background: "rgba(255, 255, 255, 0.05)",
              padding: "1px 6px",
              borderRadius: 3,
            }}
          >
            MT5 #{trade.ticket || trade.orderTicket || "--"} ·{" "}
            {finiteNumber(trade.remainingVolume) ?? trade.lotSize ?? trade.lot ?? "--"}L
          </span>

          {/* Sibling Link Notification (Independent reference, not combined) */}
          {sibling && (
            <span
              style={{
                fontSize: 9,
                fontWeight: 700,
                padding: "2px 6px",
                borderRadius: 4,
                background: "rgba(168, 85, 247, 0.12)",
                color: "var(--purple, #c084fc)",
                border: "1px solid rgba(168, 85, 247, 0.3)",
              }}
            >
              🔗 Sibling: TradeProp #{sibling.ticket || sibling.orderTicket || "Open"}
            </span>
          )}
        </div>

        {/* Right side: Live Telemetry & Dedicated Close Button */}
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          {trade.status === "pending" ? (
            <div style={{ textAlign: "right" }}>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  padding: "3px 8px",
                  borderRadius: 4,
                  background: "rgba(245, 158, 11, 0.2)",
                  color: "#fbbf24",
                  border: "1px solid rgba(245, 158, 11, 0.4)",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                RESTING LIMIT
              </span>
              <div style={{ fontSize: 11, color: "var(--muted)", fontFamily: "monospace", marginTop: 2 }}>
                Target: 1:{targetRR.toFixed(2)}RR
              </div>
            </div>
          ) : (
            <div style={{ textAlign: "right", fontFamily: "monospace", fontWeight: 700 }}>
              <div
                style={{
                  fontSize: 15,
                  fontWeight: 800,
                  color: (tel.actualR ?? 0) >= 0 ? "var(--green)" : "var(--red)",
                }}
              >
                Actual R {formatAR(tel.actualR)}
                <span
                  style={{
                    fontSize: 11,
                    color: "var(--muted)",
                    fontWeight: 600,
                    marginLeft: 6,
                  }}
                >
                  ({formatIR(tel.idealR)})
                </span>
              </div>
              <div style={{ color: (tel.floatingUsd ?? 0) >= 0 ? "var(--green)" : "var(--red)", fontSize: 11 }}>
                {formatUsd(tel.totalUsd ?? tel.floatingUsd)}
              </div>
            </div>
          )}

          <button
            disabled={isClosing}
            onClick={() => onCloseTrade(trade._id)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "6px 12px",
              borderRadius: 6,
              background: trade.status === "pending" ? "rgba(245, 158, 11, 0.15)" : "rgba(239, 68, 68, 0.15)",
              border: trade.status === "pending" ? "1px solid rgba(245, 158, 11, 0.35)" : "1px solid rgba(239, 68, 68, 0.35)",
              color: trade.status === "pending" ? "#fbbf24" : "var(--red)",
              fontSize: 11,
              fontWeight: 700,
              cursor: isClosing ? "wait" : "pointer",
              opacity: isClosing ? 0.5 : 1,
            }}
            title={trade.status === "pending" ? "Cancel resting limit order on broker" : "Close this TradeDefault position on broker"}
          >
            <X size={13} />
            {isClosing ? (trade.status === "pending" ? "Cancelling..." : "Closing...") : (trade.status === "pending" ? "Cancel Limit Order" : "Close TradeDefault")}
          </button>
        </div>
      </div>

      {/* 2. Strategy Logic Descriptor */}
      <div style={{ fontSize: 11, color: "var(--muted)", lineHeight: 1.4 }}>
        <strong>Execution Model:</strong> 50% target distance books 40% position & moves SL to Breakeven · Remaining 60% runner targets structural TP ({targetRR}R)
      </div>

      {/* 3. Key Telemetry Grid */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 80px), 1fr))",
          gap: 6,
          background: "var(--panel-2)",
          padding: 8,
          borderRadius: 6,
        }}
      >
        <TelemetryValue label="Fill" value={formatPrice(fill)} />
        <TelemetryValue label="Mark" value={formatPrice(mark)} color="var(--accent)" />
        <TelemetryValue
          label={(() => {
            const slDist = calculateSlDistance(trade.filledPrice ?? trade.entryPrice, trade.confirmedSlPrice ?? trade.slPrice, trade.symbol);
            if (trade.isTrailing) return `SL (Trail${slDist?.short ? ` • ${slDist.short}` : ""})`;
            if (trade.isBreakeven) return "SL (BE: 0.0p)";
            if (trade.isHalfRisk || trade.slHalfMoved) return `SL (50%${slDist?.short ? ` • ${slDist.short}` : ""})`;
            return slDist?.short ? `SL (${slDist.short})` : "SL";
          })()}
          value={formatPrice(trade.confirmedSlPrice ?? trade.slPrice)}
          color={
            trade.isTrailing || isMilestoneBooked || trade.isBreakeven
              ? "var(--green)"
              : trade.isHalfRisk
              ? "var(--orange)"
              : "var(--red)"
          }
        />
        <TelemetryValue
          label="Runner TP"
          value={formatPrice(target)}
          color="var(--green)"
        />
        <TelemetryValue
          label="Ideal R (IR)"
          value={formatR(tel.idealR)}
          color="var(--accent)"
        />
        <TelemetryValue
          label="Actual R (AR)"
          value={formatR(tel.actualR)}
          color={(tel.actualR ?? 0) >= 0 ? "var(--green)" : "var(--red)"}
        />
      </div>

      {/* 4. 50% Milestone & Runner Progress */}
      <div>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: 10,
            color: "var(--muted)",
            marginBottom: 4,
          }}
        >
          <span>{trade.halfTargetBooked ? "Runner (60% Volume) Target Progress" : "Milestone 50% Progress"}</span>
          <span style={{ fontFamily: "monospace" }}>
            {trade.halfTargetBooked ? (
              <span style={{ color: "var(--green)", fontWeight: 700 }}>
                ✓ 40% Booked · {trade.isTrailing ? `Trailing SL @ ${formatPrice(trade.confirmedSlPrice ?? trade.slPrice)}` : "SL @ BE"}
              </span>
            ) : trade.isBreakeven ? (
              <span style={{ color: "var(--green)", fontWeight: 700 }}>
                ✓ Stop at Breakeven · Risk-Free
              </span>
            ) : (
              <span>
                Live {Math.round(currentProgress)}% (Peak {Math.round(maxExcursion)}%)
              </span>
            )}
          </span>
        </div>
        <div
          style={{
            width: "100%",
            height: 7,
            borderRadius: 4,
            background: "rgba(255, 255, 255, 0.08)",
            position: "relative",
            overflow: "visible",
          }}
        >
          {maxExcursion > 0 && (
            <div
              title={`Peak Reached: ${Math.round(maxExcursion)}%`}
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: `${Math.min(100, Math.max(0, maxExcursion))}%`,
                height: "100%",
                background: "rgba(34, 197, 94, 0.28)",
                borderRadius: 4,
                transition: "width 0.3s ease",
                zIndex: 1,
              }}
            />
          )}

          {maxExcursion > 0 && (
            <div
              title={`Highest Reach Point: ${Math.round(maxExcursion)}%`}
              style={{
                position: "absolute",
                left: `calc(${Math.min(100, Math.max(0, maxExcursion))}% - 1px)`,
                top: -2,
                width: 2,
                height: 11,
                background: "#34d399",
                borderRadius: 1,
                zIndex: 2,
                boxShadow: "0 0 5px rgba(52, 211, 153, 0.9)",
              }}
            />
          )}

          <div
            title="50% Target Milestone: books 40% lot & moves SL to BE"
            style={{
              position: "absolute",
              left: "calc(50% - 1px)",
              top: -2,
              width: 2,
              height: 11,
              background: isMilestoneBooked
                ? "var(--green)"
                : "rgba(255, 255, 255, 0.4)",
              borderRadius: 1,
              zIndex: 3,
            }}
          />

          <div
            title={`Current Progress: ${Math.round(currentProgress)}%`}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: `${Math.min(100, Math.max(0, currentProgress))}%`,
              height: "100%",
              background: "var(--green)",
              borderRadius: 4,
              transition: "width 0.3s ease",
              zIndex: 4,
            }}
          />
        </div>
      </div>

      {/* 5. Spread Friction Telemetry */}
      {trade.coveredRR && (
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: 10,
            background: "var(--panel-2)",
            padding: "4px 8px",
            borderRadius: 4,
            fontFamily: "monospace",
          }}
        >
          <span style={{ color: "var(--muted)" }}>Friction Mitigation:</span>
          <span>
            <strong style={{ color: "var(--accent)" }}>{trade.coveredRR}R net</strong>
            <span style={{ color: "var(--muted)" }}>
              {" "}
              (nominal {trade.idleRR ?? trade.targetRR}R · drag -
              {trade.frictionDragR ?? "0.00"}R)
            </span>
          </span>
        </div>
      )}

      {/* 6. 50% Milestone Redecision Banner */}
      {trade.redecisionDone && (
        <div
          style={{
            background:
              trade.redecisionAction === "CLOSE_FULL_NOW"
                ? "rgba(239, 68, 68, 0.08)"
                : trade.redecisionAction === "REDUCE_TP"
                ? "rgba(56, 189, 248, 0.08)"
                : trade.redecisionAction === "EXPAND_TP"
                ? "rgba(168, 85, 247, 0.08)"
                : "rgba(34, 197, 94, 0.08)",
            border: `1px solid ${
              trade.redecisionAction === "CLOSE_FULL_NOW"
                ? "rgba(239, 68, 68, 0.3)"
                : trade.redecisionAction === "REDUCE_TP"
                ? "rgba(56, 189, 248, 0.3)"
                : trade.redecisionAction === "EXPAND_TP"
                ? "rgba(168, 85, 247, 0.3)"
                : "rgba(34, 197, 94, 0.3)"
            }`,
            borderRadius: 6,
            padding: "6px 8px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
            fontSize: 10,
            fontFamily: "monospace",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span
              style={{
                fontWeight: 800,
                color:
                  trade.redecisionAction === "CLOSE_FULL_NOW"
                    ? "var(--red)"
                    : trade.redecisionAction === "REDUCE_TP"
                    ? "var(--accent)"
                    : trade.redecisionAction === "EXPAND_TP"
                    ? "var(--purple, #c084fc)"
                    : "var(--green)",
                fontSize: 9,
                letterSpacing: 0.3,
              }}
            >
              {trade.redecisionAction === "CLOSE_FULL_NOW"
                ? "⚡ 50% REDECISION: CLOSE FULL RUNNER"
                : trade.redecisionAction === "REDUCE_TP"
                ? `🎯 50% REDECISION: TP REDUCED TO ${trade.redecisionNewRR || trade.targetRR}R`
                : trade.redecisionAction === "EXPAND_TP"
                ? `🚀 50% REDECISION: TP EXPANDED TO ${trade.redecisionNewRR || trade.targetRR}R`
                : `💎 50% REDECISION: CONVICTION HOLD (${trade.targetRR}R)`}
            </span>
            <span style={{ color: "var(--muted)", fontSize: 9 }}>
              Score: {trade.redecisionScore > 0 ? `+${trade.redecisionScore}` : trade.redecisionScore}/100
            </span>
          </div>
          {trade.redecisionReason && (
            <div style={{ color: "var(--fg)", fontSize: 9, lineHeight: 1.3, opacity: 0.85 }}>
              {trade.redecisionReason}
            </div>
          )}
          {trade.redecisionAction === "REDUCE_TP" && trade.redecisionOldTp && (
            <div style={{ display: "flex", justifyContent: "space-between", color: "var(--muted)", fontSize: 9 }}>
              <span>Old TP: {formatPrice(trade.redecisionOldTp)} ({trade.redecisionOldRR}R)</span>
              <span style={{ color: "var(--accent)", fontWeight: 700 }}>
                New TP: {formatPrice(trade.redecisionNewTp || trade.tpPrice)} ({trade.redecisionNewRR || trade.targetRR}R)
              </span>
            </div>
          )}
        </div>
      )}

      {/* 7. Broker Telemetry & Status */}
      <BrokerTelemetry trade={trade} />
    </article>
  );
}

// ============================================================================
// STANDALONE TRADEPROP CARD (Dynamic Structural Target Pipeline)
// ============================================================================
function StandalonePropTradeCard({
  trade,
  sibling,
  ticks,
  onCloseTrade,
  isClosing,
}) {
  const tel = tradeRiskTelemetry(trade, ticks);
  const dir =
    trade.dir ??
    (String(trade.direction || trade.dirLabel || "").toLowerCase() === "sell"
      ? -1
      : 1);
  const fill = tel.fill ?? trade.entryPrice;
  const mark = tel.mark;
  const target = trade.tpPrice;
  const targetDistance =
    typeof target === "number" && typeof fill === "number"
      ? Math.abs(target - fill)
      : null;
  const currentR = tel.priceR ?? 0;
  const targetRR = trade.targetRR ?? 2.0;

  // Current Progress %
  let currentProgress = 0;
  if (targetDistance > 0 && mark !== null && fill !== null) {
    currentProgress = Math.min(
      100,
      Math.max(0, ((dir * (mark - fill)) / targetDistance) * 100)
    );
  } else if (targetRR > 0 && tel.priceR !== null) {
    currentProgress = Math.min(100, Math.max(0, (tel.priceR / targetRR) * 100));
  }

  // Peak Excursion %
  const peakPrice = tel.peakPrice ?? trade.peakPrice;
  const peakR = tel.peakR ?? trade.peakR ?? currentR;
  let maxExcursion = currentProgress;
  if (
    targetDistance > 0 &&
    peakPrice !== null &&
    fill !== null &&
    Number.isFinite(peakPrice)
  ) {
    const pFromPrice = Math.min(
      100,
      Math.max(0, ((dir * (peakPrice - fill)) / targetDistance) * 100)
    );
    maxExcursion = Math.max(maxExcursion, pFromPrice);
  }
  if (targetRR > 0 && peakR !== null && Number.isFinite(peakR)) {
    const pFromR = Math.min(100, Math.max(0, (peakR / targetRR) * 100));
    maxExcursion = Math.max(maxExcursion, pFromR);
  }
  maxExcursion = Math.max(currentProgress, maxExcursion);

  const isPortfolio = isPortfolioTradeRecord(trade);
  const isPortfolioLadder = isPortfolio && Array.isArray(trade.targets) && trade.targets.length >= 2;
  const isPureBracket = Boolean(trade.pureBracket || trade.levelDetails?.pureBracket || trade.stagedLevel?.pureBracket);
  const tradeBeR = Number(trade.levelDetails?.beTriggerR ?? trade.stagedLevel?.beTriggerR ?? 0.70);
  const closeAtEet = Number(trade.levelDetails?.closeAtEetMinutes || 0);
  const eodLabel = closeAtEet > 0
    ? `Intraday ${String(Math.floor(closeAtEet / 60)).padStart(2, "0")}:${String(closeAtEet % 60).padStart(2, "0")} EET`
    : "Multi-Day Hold";
  const isTp1Hit = Boolean(trade.tp1Done || trade.halfTargetBooked || trade.isBreakeven || peakR >= 1.5);
  const isTp2Hit = Boolean(trade.tp2Done || peakR >= 2.5);
  const is1RReached = trade.isHalfRisk || trade.isBreakeven || peakR >= 1.0;
  const is1_5RReached = trade.isBreakeven || (trade.targetRR >= 3.0 ? peakR >= 2.0 : peakR >= 1.5);

  // Horizon tag
  const isSwing =
    isPortfolio && closeAtEet === 0 ||
    trade.scenario?.id === "swing" ||
    trade.scenario?.horizon === "1D-1H" ||
    trade.horizonCode === 1;
  const isDay =
    trade.scenario?.id === "day" ||
    trade.scenario?.horizon === "4H-15M" ||
    trade.horizonCode === 2;
  const horizonLabel = isPortfolio ? eodLabel : "4H-15M Day";

  return (
    <article
      style={{
        background: "rgba(168, 85, 247, 0.025)",
        border: "1px solid rgba(168, 85, 247, 0.35)",
        borderRadius: 12,
        padding: 16,
        display: "flex",
        flexDirection: "column",
        gap: 12,
        minWidth: 0,
        boxShadow: "0 4px 18px rgba(0, 0, 0, 0.2)",
      }}
    >
      {/* 1. Header: Symbol, Side, Prominent Strategy Badge, Tickets & Telemetry */}
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          borderBottom: "1px solid rgba(255, 255, 255, 0.06)",
          paddingBottom: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 17, fontWeight: 800, letterSpacing: "-0.01em" }}>
            {trade.symbol}
          </span>
          <SessionLedDot symbol={trade.symbol} size={7.5} />
          <span
            style={{
              padding: "2px 8px",
              borderRadius: 4,
              fontSize: 11,
              fontWeight: 800,
              background:
                dir === 1 ? "rgba(34, 197, 94, 0.2)" : "rgba(239, 68, 68, 0.2)",
              color: dir === 1 ? "var(--green)" : "var(--red)",
            }}
          >
            {trade.dirLabel || (dir === 1 ? "BUY" : "SELL")}
          </span>

          {/* Primary Strategy Identifier Badge */}
          <span
            style={{
              fontSize: 10,
              fontWeight: 800,
              padding: "2px 8px",
              borderRadius: 4,
              background: isPortfolio ? "rgba(56, 189, 248, 0.16)" : "rgba(168, 85, 247, 0.18)",
              color: isPortfolio ? "var(--accent)" : "var(--purple, #c084fc)",
              border: `1px solid ${isPortfolio ? "rgba(56, 189, 248, 0.45)" : "rgba(168, 85, 247, 0.45)"}`,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            <Shield size={11} />
            {isPortfolio
              ? `PORTFOLIO FLEET · 40/30/30 @ 1.5R / 2.5R / ${Number(targetRR || 4.0).toFixed(1)}R`
              : "TRADEPROP · PROP-FIRM SAFE (1.0R–3.0R)"}
          </span>

          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              padding: "2px 6px",
              borderRadius: 4,
              background: isSwing
                ? "rgba(168, 85, 247, 0.15)"
                : isDay
                ? "rgba(56, 189, 248, 0.15)"
                : "rgba(234, 179, 8, 0.15)",
              color: isSwing
                ? "var(--purple, #c084fc)"
                : isDay
                ? "var(--accent)"
                : "var(--orange)",
            }}
          >
            {horizonLabel}
          </span>
          <ModelBadge item={trade} size="sm" />
          <span
            style={{
              fontSize: 10,
              color: "var(--muted)",
              fontFamily: "monospace",
              background: "var(--panel-2)",
              padding: "1px 5px",
              borderRadius: 3,
              border: "1px solid var(--border)",
            }}
          >
            {trade.tf || "15M"}
          </span>
          <span
            style={{
              fontSize: 10,
              fontFamily: "monospace",
              color: "var(--muted)",
              background: "rgba(255, 255, 255, 0.05)",
              padding: "1px 6px",
              borderRadius: 3,
            }}
          >
            MT5 #{trade.ticket || trade.orderTicket || "--"} ·{" "}
            {finiteNumber(trade.remainingVolume) ?? trade.lotSize ?? trade.lot ?? "--"}L
          </span>

          {/* Sibling Link Notification (Independent reference, not combined) */}
          {sibling && (
            <span
              style={{
                fontSize: 9,
                fontWeight: 700,
                padding: "2px 6px",
                borderRadius: 4,
                background: "rgba(56, 189, 248, 0.12)",
                color: "var(--accent)",
                border: "1px solid rgba(56, 189, 248, 0.3)",
              }}
            >
              🔗 Sibling: TradeDefault #{sibling.ticket || sibling.orderTicket || "Open"}
            </span>
          )}
        </div>

        {/* Right side: Live Telemetry & Dedicated Close Button */}
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          {trade.status === "pending" ? (
            <div style={{ textAlign: "right" }}>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  padding: "3px 8px",
                  borderRadius: 4,
                  background: "rgba(245, 158, 11, 0.2)",
                  color: "#fbbf24",
                  border: "1px solid rgba(245, 158, 11, 0.4)",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                RESTING LIMIT
              </span>
              <div style={{ fontSize: 11, color: "var(--muted)", fontFamily: "monospace", marginTop: 2 }}>
                Target: 1:{targetRR.toFixed(2)}RR
              </div>
            </div>
          ) : (
            <div style={{ textAlign: "right", fontFamily: "monospace", fontWeight: 700 }}>
              <div
                style={{
                  fontSize: 15,
                  fontWeight: 800,
                  color: (tel.actualR ?? 0) >= 0 ? "var(--green)" : "var(--red)",
                }}
              >
                Actual R {formatAR(tel.actualR)}
                <span
                  style={{
                    fontSize: 11,
                    color: "var(--muted)",
                    fontWeight: 600,
                    marginLeft: 6,
                  }}
                >
                  ({formatIR(tel.idealR)})
                </span>
              </div>
              <div style={{ color: (tel.floatingUsd ?? 0) >= 0 ? "var(--green)" : "var(--red)", fontSize: 11 }}>
                {formatUsd(tel.totalUsd ?? tel.floatingUsd)}
              </div>
            </div>
          )}

          <button
            disabled={isClosing}
            onClick={() => onCloseTrade(trade._id)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "6px 12px",
              borderRadius: 6,
              background: trade.status === "pending" ? "rgba(245, 158, 11, 0.15)" : "rgba(239, 68, 68, 0.15)",
              border: trade.status === "pending" ? "1px solid rgba(245, 158, 11, 0.35)" : "1px solid rgba(239, 68, 68, 0.35)",
              color: trade.status === "pending" ? "#fbbf24" : "var(--red)",
              fontSize: 11,
              fontWeight: 700,
              cursor: isClosing ? "wait" : "pointer",
              opacity: isClosing ? 0.5 : 1,
            }}
            title={trade.status === "pending" ? "Cancel resting order on broker" : "Close this position on broker"}
          >
            <X size={13} />
            {isClosing ? (trade.status === "pending" ? "Cancelling..." : "Closing...") : (trade.status === "pending" ? "Cancel Order" : isPortfolio ? "Close Position" : "Close TradeProp")}
          </button>
        </div>
      </div>

      {/* 2. Strategy Logic Descriptor */}
      <div style={{ fontSize: 11, color: "var(--muted)", lineHeight: 1.4 }}>
        {isPortfolio ? (
          <>
            <strong>Portfolio Execution Model:</strong> 40% TP1 @ 1.5R (+SL to BE) · 30% TP2 @ 2.5R · 30% Runner @ {targetRR}R ({closeAtEet > 0 ? "22:45 EET Intraday Flatten" : "Multi-Day Hold"})
          </>
        ) : (
          <>
            <strong>Execution Model:</strong> 0.7R halves risk (SL to -0.5R) · 1.0R moves SL to Breakeven · Target {targetRR}R (1.0R–3.0R safe bracket full exit)
          </>
        )}
      </div>

      {/* 3. Landmark Callout */}
      {(trade.targetLandmark || trade.propTarget?.source || trade.targets?.[0]?.source) && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            fontSize: 10,
            color: "var(--purple, #c084fc)",
            background: "rgba(168, 85, 247, 0.08)",
            padding: "4px 8px",
            borderRadius: 4,
            border: "1px solid rgba(168, 85, 247, 0.2)",
          }}
        >
          <Target size={12} />
          <span>
            <strong>Landmark:</strong>{" "}
            {trade.targetLandmark || trade.propTarget?.source || trade.targets?.[0]?.source}
          </span>
        </div>
      )}

      {/* 4. Key Telemetry Grid */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 80px), 1fr))",
          gap: 6,
          background: "var(--panel-2)",
          padding: 8,
          borderRadius: 6,
        }}
      >
        <TelemetryValue label="Fill" value={formatPrice(fill)} />
        <TelemetryValue label="Mark" value={formatPrice(mark)} color="var(--accent)" />
        <TelemetryValue
          label={(() => {
            const slDist = calculateSlDistance(trade.filledPrice ?? trade.entryPrice, trade.confirmedSlPrice ?? trade.slPrice, trade.symbol);
            if (trade.isTrailing) return `SL (Trail${slDist?.short ? ` • ${slDist.short}` : ""})`;
            if (trade.isBreakeven) return "SL (BE: 0.0p)";
            if (trade.isHalfRisk || trade.slHalfMoved) return `SL (-0.5R${slDist?.short ? ` • ${slDist.short}` : ""})`;
            return slDist?.short ? `SL (${slDist.short})` : "SL";
          })()}
          value={formatPrice(trade.confirmedSlPrice ?? trade.slPrice)}
          color={
            trade.isTrailing || is1_5RReached || trade.isBreakeven
              ? "var(--green)"
              : is1RReached || trade.isHalfRisk
              ? "var(--orange)"
              : "var(--red)"
          }
        />
        <TelemetryValue
          label="Target TP"
          value={`${formatPrice(target)} (${targetRR}R)`}
          color="var(--green)"
        />
        <TelemetryValue
          label="Ideal R (IR)"
          value={formatR(tel.idealR)}
          color="var(--accent)"
        />
        <TelemetryValue
          label="Actual R (AR)"
          value={formatR(tel.actualR)}
          color={(tel.actualR ?? 0) >= 0 ? "var(--green)" : "var(--red)"}
        />
      </div>

      {/* 5. 3-Stage Milestone Stepper + Target Ladder */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr 1fr",
          gap: 6,
          background: "var(--panel-2)",
          padding: "6px 8px",
          borderRadius: 6,
          fontSize: 9,
          textAlign: "center",
        }}
      >
        <div
          style={{
            padding: "4px 2px",
            borderRadius: 4,
            background: (isPortfolioLadder ? isTp1Hit : isPortfolio ? isPureBracket : is1RReached) ? "rgba(34, 197, 94, 0.15)" : "rgba(255, 255, 255, 0.03)",
            color: (isPortfolioLadder ? isTp1Hit : isPortfolio ? isPureBracket : is1RReached) ? "var(--green)" : "var(--muted)",
            fontWeight: (isPortfolioLadder ? isTp1Hit : isPortfolio ? isPureBracket : is1RReached) ? 700 : 500,
            border: (isPortfolioLadder ? isTp1Hit : isPortfolio ? isPureBracket : is1RReached) ? "1px solid rgba(34, 197, 94, 0.3)" : "1px solid transparent",
          }}
        >
          {isPortfolioLadder
            ? (isTp1Hit ? "✓ TP1 40% @ 1.5R (+BE)" : "TP1 40% @ 1.5R (+BE)")
            : isPortfolio
            ? (isPureBracket ? "Pure 1:1 Bracket" : `M5 Prop Intraday`)
            : (is1RReached ? "✓ 1.0R (Risk -50%)" : "1.0R (Halve SL)")}
        </div>
        <div
          style={{
            padding: "4px 2px",
            borderRadius: 4,
            background: (isPortfolioLadder ? isTp2Hit : isPortfolio ? (trade.isBreakeven || (!isPureBracket && peakR >= tradeBeR)) : is1_5RReached) ? "rgba(34, 197, 94, 0.15)" : "rgba(255, 255, 255, 0.03)",
            color: (isPortfolioLadder ? isTp2Hit : isPortfolio ? (trade.isBreakeven || (!isPureBracket && peakR >= tradeBeR)) : is1_5RReached) ? "var(--green)" : "var(--muted)",
            fontWeight: (isPortfolioLadder ? isTp2Hit : isPortfolio ? (trade.isBreakeven || (!isPureBracket && peakR >= tradeBeR)) : is1_5RReached) ? 700 : 500,
            border: (isPortfolioLadder ? isTp2Hit : isPortfolio ? (trade.isBreakeven || (!isPureBracket && peakR >= tradeBeR)) : is1_5RReached) ? "1px solid rgba(34, 197, 94, 0.3)" : "1px solid transparent",
          }}
        >
          {isPortfolioLadder
            ? (isTp2Hit ? "✓ TP2 30% @ 2.5R" : "TP2 30% @ 2.5R")
            : isPortfolio
            ? (isPureBracket ? "No BE Trail" : (trade.isBreakeven ? `✓ BE @ ${tradeBeR.toFixed(2)}R` : `BE @ ${tradeBeR.toFixed(2)}R`))
            : (is1_5RReached ? "✓ Breakeven" : "SL to BE")}
        </div>
        <div
          style={{
            padding: "4px 2px",
            borderRadius: 4,
            background: currentProgress >= 100 ? "rgba(34, 197, 94, 0.2)" : "rgba(255, 255, 255, 0.03)",
            color: currentProgress >= 100 ? "var(--green)" : "var(--muted)",
            fontWeight: currentProgress >= 100 ? 700 : 500,
            border: currentProgress >= 100 ? "1px solid rgba(34, 197, 94, 0.4)" : "1px solid transparent",
          }}
        >
          {currentProgress >= 100 ? "✓ Full Target Hit" : isPortfolioLadder ? `Runner 30% @ ${targetRR}R` : isPortfolio ? `Full TP @ ${targetRR}R` : `${targetRR}R Safe TP`}
        </div>
      </div>

      {isPortfolio && Array.isArray(trade.targets) && trade.targets.length > 0 && (
        <div style={{ background: "var(--panel-2)", padding: "8px 10px", borderRadius: 6, border: "1px solid var(--border)" }}>
          <TargetLadder
            targets={trade.targets}
            legacyTarget={target}
            partialExits={trade.partialExits}
            tp1Done={isTp1Hit}
            tp2Done={isTp2Hit}
          />
        </div>
      )}

      {/* 6. Accessible Progress Bar to Runner TP */}
      <div>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: 10,
            color: "var(--muted)",
            marginBottom: 4,
          }}
        >
          <span>{isPortfolio ? `Distance to ${targetRR}R Runner` : "Distance to Safe TP"}</span>
          <span style={{ fontFamily: "monospace" }}>
            Live: {Math.round(currentProgress)}% · Peak: {Math.round(maxExcursion)}% (Current {formatR(currentR)})
          </span>
        </div>
        <div style={{ position: "relative" }}>
          <progress
            className="ts-progress"
            max={100}
            value={Math.min(100, Math.max(0, Math.round(currentProgress)))}
            aria-label={`${trade.symbol} progress to target`}
            style={{ "--progress-bar-fill": isPortfolio ? "var(--accent)" : "var(--purple, #c084fc)" }}
          />
        </div>
      </div>

      {/* 7. Spread Friction Telemetry */}
      {trade.coveredRR && (
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: 10,
            background: "var(--panel-2)",
            padding: "4px 8px",
            borderRadius: 4,
            fontFamily: "monospace",
          }}
        >
          <span style={{ color: "var(--muted)" }}>Friction Mitigation:</span>
          <span>
            <strong style={{ color: "var(--purple, #c084fc)" }}>{trade.coveredRR}R net</strong>
            <span style={{ color: "var(--muted)" }}>
              {" "}
              (nominal {trade.idleRR ?? trade.targetRR}R · drag -
              {trade.frictionDragR ?? "0.00"}R)
            </span>
          </span>
        </div>
      )}

      {/* 8. Broker Telemetry & Status */}
      <BrokerTelemetry trade={trade} />
    </article>
  );
}
