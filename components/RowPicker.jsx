"use client";

function fmtPct(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return "-";
  return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function fmtPrice(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return "-";
  if (n >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString(undefined, { maximumFractionDigits: 5 });
  return n.toLocaleString(undefined, { maximumFractionDigits: 8 });
}

export default function RowPicker({ rows = [], selected, onSelect }) {
  if (!rows.length) return null;

  return (
    <div className="rowPicker">
      {rows.map((r) => (
        <button
          key={r.symbol}
          className={selected === r.symbol ? "rowPick activePick" : "rowPick"}
          onClick={() => onSelect(r.symbol)}
        >
          <span>{String(r.rank || "").padStart(2, "0")}. {r.symbol}.P</span>
          <strong>{fmtPrice(r.price)}</strong>
          <em>{fmtPct(r.grow)}</em>
        </button>
      ))}
    </div>
  );
}
