"use client";

import { useEffect, useState } from "react";

function countdown(nextMs, now = Date.now()) {
  const n = Number(nextMs);
  if (!Number.isFinite(n) || n <= 0) return "--:--:--";

  let delta = n - now;
  if (delta < 0) delta = 8 * 60 * 60 * 1000;

  const sec = Math.floor(delta / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;

  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function useFundingStream() {
  const [fundingMap, setFundingMap] = useState({});
  const [nowTick, setNowTick] = useState(Date.now());
  const [lastFundingUpdate, setLastFundingUpdate] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let stopped = false;
    let ws;

    function connect() {
      ws = new WebSocket("wss://fstream.binance.com/ws/!markPrice@arr@1s");

      ws.onmessage = (event) => {
        try {
          const arr = JSON.parse(event.data);
          if (!Array.isArray(arr)) return;

          setFundingMap((prev) => {
            const next = { ...prev };

            for (const item of arr) {
              const symbol = item.s;
              if (!symbol) continue;

              const funding = Number(item.r) * 100;
              const markPrice = Number(item.p);
              const indexPrice = Number(item.i);
              const nextFundingTime = Number(item.T);

              next[symbol] = {
                symbol,
                funding: Number.isFinite(funding) ? funding : next[symbol]?.funding ?? null,
                markPrice: Number.isFinite(markPrice) ? markPrice : next[symbol]?.markPrice ?? null,
                indexPrice: Number.isFinite(indexPrice) ? indexPrice : next[symbol]?.indexPrice ?? null,
                nextFundingTime: Number.isFinite(nextFundingTime) ? nextFundingTime : next[symbol]?.nextFundingTime ?? null,
              };
            }

            return next;
          });

          setLastFundingUpdate(Date.now());
        } catch {}
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {}
      };

      ws.onclose = () => {
        if (!stopped) {
          setTimeout(connect, 2500);
        }
      };
    }

    connect();

    return () => {
      stopped = true;
      try {
        ws?.close();
      } catch {}
    };
  }, []);

  const withCountdown = {};
  for (const [symbol, item] of Object.entries(fundingMap)) {
    withCountdown[symbol] = {
      ...item,
      countdown: countdown(item.nextFundingTime, nowTick),
    };
  }

  return {
    fundingMap: withCountdown,
    lastFundingUpdate,
  };
}
