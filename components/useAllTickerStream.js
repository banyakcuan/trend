"use client";

import { useEffect, useMemo, useState } from "react";

function validFuturesSymbol(symbol) {
  return (
    typeof symbol === "string" &&
    symbol.endsWith("USDT") &&
    !symbol.includes("_")
  );
}

export default function useAllTickerStream() {
  const [tickerMap, setTickerMap] = useState({});
  const [lastTickerUpdate, setLastTickerUpdate] = useState(0);
  const [status, setStatus] = useState("CONNECTING");

  useEffect(() => {
    let stopped = false;
    let ws;

    function connect() {
      setStatus("CONNECTING");

      // All market ticker USD-M futures. Tidak pakai REST sama sekali.
      ws = new WebSocket("wss://fstream.binance.com/ws/!ticker@arr");

      ws.onopen = () => setStatus("LIVE");

      ws.onmessage = (event) => {
        try {
          const arr = JSON.parse(event.data);
          if (!Array.isArray(arr)) return;

          setTickerMap((prev) => {
            const next = { ...prev };

            for (const item of arr) {
              const symbol = item.s;
              if (!validFuturesSymbol(symbol)) continue;

              const price = Number(item.c);
              const change24h = Number(item.P);
              const quoteVolume = Number(item.q);
              const high = Number(item.h);
              const low = Number(item.l);

              if (!Number.isFinite(price)) continue;

              next[symbol] = {
                symbol,
                price,
                change24h: Number.isFinite(change24h) ? change24h : 0,
                quoteVolume: Number.isFinite(quoteVolume) ? quoteVolume : 0,
                high: Number.isFinite(high) ? high : null,
                low: Number.isFinite(low) ? low : null,
              };
            }

            return next;
          });

          setLastTickerUpdate(Date.now());
          setStatus("LIVE");
        } catch {}
      };

      ws.onerror = () => {
        setStatus("ERROR");
        try {
          ws.close();
        } catch {}
      };

      ws.onclose = () => {
        if (!stopped) {
          setStatus("RECONNECT");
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

  const symbols = useMemo(() => {
    return Object.keys(tickerMap).sort((a, b) => {
      return (tickerMap[b]?.quoteVolume || 0) - (tickerMap[a]?.quoteVolume || 0);
    });
  }, [tickerMap]);

  return {
    tickerMap,
    symbols,
    lastTickerUpdate,
    status,
  };
}
