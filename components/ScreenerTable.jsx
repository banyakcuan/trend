"use client";

function pctClass(value, inverse = false) {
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

function formatPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "-";
  if (n >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString(undefined, { maximumFractionDigits: 5 });
  return n.toLocaleString(undefined, { maximumFractionDigits: 8 });
}

function formatPct(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "-";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(digits)}%`;
}

export default function ScreenerTable({
  rows,
  selectedSymbol,
  onSelect,
  sortKey,
  sortDir,
  onSort,
}) {
  const headers = [
    ["rank", "Rank"],
    ["symbol", "Symbol"],
    ["streak", "Streak"],
    ["price", "Price"],
    ["grow", "Grow"],
    ["funding", "Funding"],
    ["trend", "Trend"],
    ["countdown", "CD"],
  ];

  return (
    <div className="tableWrap">
      <table className="screenerTable">
        <thead>
          <tr>
            {headers.map(([key, label]) => (
              <th key={key} onClick={() => onSort(key)}>
                <span>{label}</span>
                <span className="sortIcon">
                  {sortKey === key ? (sortDir === "asc" ? "▲" : "▼") : "↕"}
                </span>
              </th>
            ))}
          </tr>
        </thead>

        <tbody>
          {rows.map((row) => (
            <tr
              key={row.symbol}
              className={selectedSymbol === row.symbol ? "activeRow" : ""}
              onClick={() => onSelect(row.symbol)}
            >
              <td>{row.rank}</td>
              <td>
                <div className="symbolCell">
                  <span>{row.symbol}.P</span>
                  <small>{row.live ? "LIVE" : row.status}</small>
                </div>
              </td>
              <td>{row.streak}x</td>
              <td>{formatPrice(row.price)}</td>
              <td className={pctClass(row.grow)}>{formatPct(row.grow)}</td>
              <td className={pctClass(row.funding, true)}>
                {row.funding === null || row.funding === undefined ? "-" : formatPct(row.funding)}
              </td>
              <td>
                <span className={`trendPill ${trendClass(row.trend)}`}>{row.trend || "SIDE"}</span>
              </td>
              <td className="mutedText">{row.countdown || "--:--:--"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {!rows.length && (
        <div className="emptyState">
          Belum ada data. Jalankan worker scanner: <b>npm run scanner</b>
        </div>
      )}
    </div>
  );
}
