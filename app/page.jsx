"use client";

import { useMemo, useState } from "react";
import TradingViewChart from "@/components/TradingViewChart";
import PinnedMessageBox from "@/components/PinnedMessageBox";
import RowPicker from "@/components/RowPicker";
import useDevicePinnedScanner from "@/components/useDevicePinnedScanner";

const TF_BUTTONS = [
  { value: "1m", label: "M1" },
  { value: "5m", label: "M5" },
  { value: "15m", label: "M15" },
  { value: "30m", label: "M30" },
  { value: "1h", label: "H1" },
  { value: "4h", label: "H4" },
  { value: "1d", label: "D1" },
];

function fmtTime(iso) {
  if (!iso) return "-";
  try {
    return new Date(iso).toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "-";
  }
}

function fmtPrice(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return "-";
  return n.toLocaleString(undefined, { maximumFractionDigits: 8 });
}

export default function Home() {
  const [tf, setTf] = useState("5m");
  const [selectedSymbol, setSelectedSymbol] = useState("BTCUSDT");
  const { data, tickerStatus, fundingStatus, rescan, updateFunding } = useDevicePinnedScanner(tf);

  const availableTfs = data?.meta?.scanTfs || Object.keys(data?.tfs || {});
  const tfState = data?.tfs?.[tf] || {};
  const rows = tfState.rows || [];

  const selectedRow = rows.find((r) => r.symbol === selectedSymbol) || rows[0] || null;
  const selected = selectedRow?.symbol || selectedSymbol;
  const selectedPrice = selectedRow?.price;

  const progress = tfState.progress || {};
  const scanned = Number(progress.scanned || 0);
  const total = Number(progress.total || data?.meta?.universe || 0);
  const pct = total > 0 ? Math.min(100, Math.round((scanned / total) * 100)) : 0;

  const fundingProgress = data?.funding?.progress || {};

  const tfButtons = useMemo(() => {
    const set = new Set([...TF_BUTTONS.map((x) => x.value), ...availableTfs]);
    return TF_BUTTONS.filter((x) => set.has(x.value));
  }, [availableTfs]);

  return (
    <main className="appShell">
      <header className="mainHeader">
        <div>
          <div className="eyebrow">Device Mode • setiap browser scan sendiri</div>
          <h1>Pinned Futures Screener</h1>
        </div>

        <div className="headerStats">
          <div className="statBox">
            <span>Selected</span>
            <strong>{selected}.P</strong>
          </div>
          <div className="statBox">
            <span>Live Price</span>
            <strong className="greenText">{fmtPrice(selectedPrice)}</strong>
          </div>
          <div className="statBox">
            <span>WS</span>
            <strong>{tickerStatus}/{fundingStatus}</strong>
          </div>
          <div className="statBox">
            <span>TF Scanner</span>
            <strong>{tf.toUpperCase()}</strong>
          </div>
        </div>
      </header>

      <section className="toolbar">
        <div className="tfButtons">
          {tfButtons.map((item) => (
            <button
              key={item.value}
              className={tf === item.value ? "tfBtn activeTfBtn" : "tfBtn"}
              onClick={() => setTf(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <button className="actionBtn" onClick={rescan}>Rescan TF</button>
        <button className="actionBtn yellowAction" onClick={updateFunding}>Update Funding</button>
      </section>

      {(tfState?.error || data?.funding?.error) && (
        <div className="errorBox">
          {tfState.error || data.funding?.error}
        </div>
      )}

      <div className="deviceInfo">
        Ini mode Vercel-ready: scanner jalan di device/browser masing-masing. Tidak perlu VPS worker.
        Tab harus tetap terbuka agar scan dan WebSocket tetap jalan.
      </div>

      <section className="progressGrid">
        <div className="scanNotice">
          <div className="scanNoticeTop">
            <span>
              📌 Streak pinned <b>{tf.toUpperCase()}</b>:
              {" "}scan <b>{scanned}</b>/<b>{total}</b> coin ({pct}%)
              {progress.current ? <> • current <b>{progress.current}</b></> : null}
            </span>
            <span>
              Status <b>{progress.status || "-"}</b> • Last scan <b>{fmtTime(tfState.lastScanAt)}</b>
            </span>
          </div>
          <div className="progressTrack">
            <div className="progressBar" style={{ width: `${pct}%` }} />
          </div>
        </div>

        <div className="scanNotice fundingScan">
          <div className="scanNoticeTop">
            <span>
              📌 Funding pinned:
              {" "}scan trend <b>{fundingProgress.scanned || 0}</b>/<b>{fundingProgress.total || 0}</b>
              {fundingProgress.current ? <> • current <b>{fundingProgress.current}</b></> : null}
            </span>
            <span>
              Status <b>{fundingProgress.status || "-"}</b> • Update <b>{fmtTime(data?.funding?.updatedAt)}</b>
            </span>
          </div>
          <div className="progressTrack">
            <div
              className="progressBar yellowBar"
              style={{
                width: `${
                  fundingProgress.total
                    ? Math.min(100, Math.round(((fundingProgress.scanned || 0) / fundingProgress.total) * 100))
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      </section>

      <section className="dashboardGrid">
        <div className="leftPane">
          <PinnedMessageBox title={`Pinned Streak Message — ${tf.toUpperCase()}`} text={tfState.text} />

          <RowPicker rows={rows} selected={selected} onSelect={setSelectedSymbol} />

          <PinnedMessageBox title="Pinned Funding Message" text={data?.funding?.text} />
        </div>

        <div className="rightPane">
          <TradingViewChart symbol={selected} tf={tf} price={selectedPrice} />
        </div>
      </section>
    </main>
  );
}
