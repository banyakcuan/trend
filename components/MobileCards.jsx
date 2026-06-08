"use client";

function formatPct(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "-";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(digits)}%`;
}

function clsPct(value, inverse = false) {
  const n = Number(value || 0);
  if (n > 0) return inverse ? "redText" : "greenText";
  if (n < 0) return inverse ? "greenText" : "redText";
  return "mutedText";
}

function trendClass(trend) {
  if (trend === "UP") return "trendUp";
  if (trend === "DOWN") return "trendDown";
  return "trendSide";
}

export default function MobileCards({ rows, selectedSymbol, onSelect }) {
  return (
    <div className="mobileRows">
      <div className="mobileListHeader">
        <span>Symbol</span>
        <span>Streak</span>
        <span>Grow</span>
        <span>Fund</span>
        <span>Trend</span>
      </div>

      {rows.map((row) => (
        <button
          key={row.symbol}
          className={`mobileCoinRow ${selectedSymbol === row.symbol ? "activeMobileRow" : ""}`}
          onClick={() => onSelect(row.symbol)}
        >
          <div className="mobileSymbol">
            <strong>{row.symbol}.P</strong>
            <small>#{row.rank} • {row.live ? "LIVE" : (row.countdown || "--:--:--")}</small>
          </div>

          <span>{row.streak}x</span>
          <span className={clsPct(row.grow)}>{formatPct(row.grow)}</span>
          <span className={clsPct(row.funding, true)}>
            {row.funding === null || row.funding === undefined ? "-" : formatPct(row.funding)}
          </span>
          <span className={`trendPill ${trendClass(row.trend)}`}>{row.trend || "SIDE"}</span>
        </button>
      ))}
    </div>
  );
}
