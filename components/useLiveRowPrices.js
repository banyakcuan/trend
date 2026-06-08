"use client";

import { useEffect, useMemo, useRef, useState } from "react";

function cleanSymbol(symbol) {
  return String(symbol || "")
    .replace(".P", "")
    .replace("/", "")
    .replace("BINANCE:", "")
    .toUpperCase();
}

function uniqSymbols(symbols) {
  return Array.from(new Set((symbols || []).map(cleanSymbol).filter(Boolean)));
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export default function useLiveRowPrices(symbols) {
  const cleanSymbols = useMemo(() => uniqSymbols(symbols), [JSON.stringify(symbols || [])]);
  const [prices, setPrices] = useState({});
  const [status, setStatus] = useState("WAITING");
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

    if (!cleanSymbols.length) {
      setStatus("WAITING");
      return;
    }

    setStatus("CONNECTING");

    function openSocket(list) {
      const streams = list.map((s) => `${s.toLowerCase()}@ticker`).join("/");
      const ws = new WebSocket(`wss://fstream.binance.com/stream?streams=${streams}`);

      ws.onopen = () => setStatus("LIVE");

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
          setTimeout(() => {
            if (!stopped) {
              const next = openSocket(list);
              socketsRef.current.push(next);
            }
          }, 2000);
        }
      };

      return ws;
    }

    socketsRef.current = chunk(cleanSymbols, 80).map(openSocket);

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

  return {
    prices,
    status,
    lastUpdate,
  };
}
