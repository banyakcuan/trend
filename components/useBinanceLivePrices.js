"use client";

import { useEffect, useMemo, useRef, useState } from "react";

function uniqSymbols(symbols) {
  return Array.from(
    new Set(
      (symbols || [])
        .map((s) => String(s || "").replace(".P", "").replace("/", "").toUpperCase())
        .filter(Boolean)
    )
  );
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export default function useBinanceLivePrices(symbols) {
  const cleanSymbols = useMemo(() => uniqSymbols(symbols), [JSON.stringify(symbols || [])]);
  const [prices, setPrices] = useState({});
  const [lastUpdate, setLastUpdate] = useState(0);
  const socketsRef = useRef([]);

  useEffect(() => {
    let stopped = false;

    for (const ws of socketsRef.current) {
      try {
        ws.close();
      } catch {}
    }
    socketsRef.current = [];

    if (!cleanSymbols.length) return;

    const symbolChunks = chunk(cleanSymbols, 60);

    function openSocket(symbolList) {
      const streams = symbolList.map((s) => `${s.toLowerCase()}@ticker`).join("/");
      const ws = new WebSocket(`wss://fstream.binance.com/stream?streams=${streams}`);

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          const data = msg.data || msg;

          const symbol = data.s;
          const price = Number(data.c);

          if (!symbol || !Number.isFinite(price)) return;

          setPrices((prev) => {
            if (prev[symbol] === price) return prev;
            return { ...prev, [symbol]: price };
          });

          setLastUpdate(Date.now());
        } catch {}
      };

      ws.onclose = () => {
        if (!stopped) {
          setTimeout(() => {
            if (!stopped) {
              const newWs = openSocket(symbolList);
              socketsRef.current.push(newWs);
            }
          }, 2500);
        }
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {}
      };

      return ws;
    }

    socketsRef.current = symbolChunks.map(openSocket);

    return () => {
      stopped = true;
      for (const ws of socketsRef.current) {
        try {
          ws.close();
        } catch {}
      }
      socketsRef.current = [];
    };
  }, [cleanSymbols.join(",")]);

  return { prices, lastUpdate };
}
