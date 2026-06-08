"use client";

import { useEffect, useMemo, useRef, useState } from "react";

const MA_LEN = 15;
const TOP_N = 40;
const MIN_STREAK = 5;
const MIN_GROW = 1.5;
const MAX_CANDLES = 180;
const WS_CHUNK_SIZE = 80;

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function validSymbol(symbol) {
  return (
    typeof symbol === "string" &&
    symbol.endsWith("USDT") &&
    !symbol.includes("_")
  );
}

function calcGrow(price, startOpen) {
  const p = Number(price);
  const s = Number(startOpen);
  if (!Number.isFinite(p) || !Number.isFinite(s) || s <= 0) return 0;
  return ((p - s) / s) * 100;
}

function calcDistance(price, ma) {
  const p = Number(price);
  const m = Number(ma);
  if (!Number.isFinite(p) || !Number.isFinite(m) || m <= 0) return 999;
  return ((p - m) / m) * 100;
}

function calcSma(closes, len = MA_LEN) {
  const out = new Array(closes.length).fill(null);
  let sum = 0;

  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    if (i >= len) sum -= closes[i - len];
    if (i >= len - 1) out[i] = sum / len;
  }

  return out;
}

function normalizeCandles(candles) {
  const map = new Map();

  for (const c of candles || []) {
    if (
      Number.isFinite(c.time) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close)
    ) {
      map.set(c.time, c);
    }
  }

  return Array.from(map.values()).sort((a, b) => a.time - b.time).slice(-MAX_CANDLES);
}

function calcBreakPct(candles, streak) {
  try {
    if (streak < 2 || candles.length < streak) return 0;

    const recent = candles.slice(candles.length - streak);
    const total = recent.length - 1;
    if (total <= 0) return 0;

    let breaks = 0;

    for (let i = 1; i < recent.length; i++) {
      const prevHigh = Number(recent[i - 1].high);
      const curClose = Number(recent[i].close);

      if (curClose > prevHigh) breaks += 1;
    }

    return (breaks / total) * 100;
  } catch {
    return 0;
  }
}

function computeTrend(closedCandles) {
  if (!Array.isArray(closedCandles) || closedCandles.length < 30) return "SIDE";

  const last30 = closedCandles.slice(-30);
  const ma30 = last30.reduce((a, c) => a + c.close, 0) / 30;
  const last10 = closedCandles.slice(-10);

  const touched = last10.some((c) => c.low <= ma30 && ma30 <= c.high);
  if (touched) return "SIDE";

  if (last10.every((c) => c.close > ma30)) return "UP";
  if (last10.every((c) => c.close < ma30)) return "DOWN";
  return "SIDE";
}

function computeRow(symbol, closedCandles, ticker, funding) {
  if (!Array.isArray(closedCandles) || closedCandles.length < MA_LEN + 2) return null;

  const closes = closedCandles.map((c) => Number(c.close));
  const lows = closedCandles.map((c) => Number(c.low));
  const opens = closedCandles.map((c) => Number(c.open));

  const ma = calcSma(closes, MA_LEN);
  const maLast = ma[ma.length - 1];

  if (!Number.isFinite(maLast)) return null;

  let streak = 0;

  for (let i = closedCandles.length - 1; i >= 0; i--) {
    if (Number.isFinite(lows[i]) && Number.isFinite(ma[i]) && lows[i] > ma[i]) {
      streak += 1;
    } else {
      break;
    }
  }

  if (streak <= 0) return null;

  const livePrice = Number(ticker?.price);
  const lastClosedPrice = Number(closes[closes.length - 1]);
  const price = Number.isFinite(livePrice) ? livePrice : lastClosedPrice;

  const startOpen = Number(opens[opens.length - streak]);
  const grow = calcGrow(price, startOpen);
  const distance = calcDistance(price, maLast);
  const breakPct = calcBreakPct(closedCandles, streak);

  if (streak < MIN_STREAK || grow < MIN_GROW) return null;

  let status = "WAIT";
  if (price > maLast && distance <= 3) status = "BUY NOW";
  else if (distance > 3) status = "WAIT FOR BUY MA";

  return {
    symbol,
    streak,
    price,
    grow,
    ma: maLast,
    distance,
    breakPct,
    startOpen,
    funding: funding?.funding ?? null,
    countdown: funding?.countdown ?? "--:--:--",
    nextFundingTime: funding?.nextFundingTime ?? null,
    trend: computeTrend(closedCandles),
    status,
    live: true,
  };
}

export default function useKlineScreener({ symbols, tf, tickerMap, fundingMap, historyMap }) {
  const candlesRef = useRef({});
  const formingRef = useRef({});
  const socketsRef = useRef([]);
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState("WAITING");
  const [closedCount, setClosedCount] = useState(0);
  const [lastKlineUpdate, setLastKlineUpdate] = useState(0);

  const usableSymbols = useMemo(() => {
    return (symbols || [])
      .filter(validSymbol)
      .slice(0, Number(process.env.NEXT_PUBLIC_WS_SYMBOL_LIMIT || 9999));
  }, [symbols]);

  function recomputeRows() {
    const list = [];

    for (const sym of usableSymbols) {
      const row = computeRow(sym, candlesRef.current[sym], tickerMap?.[sym], fundingMap?.[sym]);
      if (row) list.push(row);
    }

    list.sort((a, b) => {
      return (
        (b.grow - a.grow) ||
        (b.breakPct - a.breakPct) ||
        (b.streak - a.streak) ||
        (b.price - a.price)
      );
    });

    setRows(list.slice(0, TOP_N));
  }

  useEffect(() => {
    candlesRef.current = {};
    formingRef.current = {};
    setRows([]);
    setClosedCount(0);
  }, [tf]);

  // Merge REST history background into WebSocket candle memory.
  useEffect(() => {
    let changed = false;

    for (const [symbol, candles] of Object.entries(historyMap || {})) {
      if (!validSymbol(symbol) || !Array.isArray(candles) || !candles.length) continue;
      candlesRef.current[symbol] = normalizeCandles([
        ...(candlesRef.current[symbol] || []),
        ...candles,
      ]);
      changed = true;
    }

    if (changed) {
      setClosedCount(
        Object.values(candlesRef.current).reduce((a, c) => a + (Array.isArray(c) ? c.length : 0), 0)
      );
      recomputeRows();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyMap]);

  useEffect(() => {
    recomputeRows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickerMap, fundingMap, usableSymbols.join(",")]);

  useEffect(() => {
    for (const ws of socketsRef.current) {
      try {
        ws.close();
      } catch {}
    }

    socketsRef.current = [];

    if (!usableSymbols.length || !tf) {
      setStatus("WAITING_SYMBOLS");
      return;
    }

    let stopped = false;
    setStatus("CONNECTING");

    const symbolChunks = chunk(usableSymbols, WS_CHUNK_SIZE);

    function openSocket(list) {
      const streams = list.map((s) => `${s.toLowerCase()}@kline_${tf}`).join("/");
      const ws = new WebSocket(`wss://fstream.binance.com/stream?streams=${streams}`);

      ws.onopen = () => setStatus("LIVE");

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          const k = msg?.data?.k || msg?.k;
          if (!k) return;

          const symbol = k.s;
          if (!symbol) return;

          const candle = {
            time: Math.floor(Number(k.t) / 1000),
            open: Number(k.o),
            high: Number(k.h),
            low: Number(k.l),
            close: Number(k.c),
          };

          if (
            !Number.isFinite(candle.time) ||
            !Number.isFinite(candle.open) ||
            !Number.isFinite(candle.high) ||
            !Number.isFinite(candle.low) ||
            !Number.isFinite(candle.close)
          ) {
            return;
          }

          formingRef.current[symbol] = candle;

          // Logika screener tetap pakai candle closed saja.
          if (k.x) {
            const old = Array.isArray(candlesRef.current[symbol])
              ? candlesRef.current[symbol]
              : [];

            const last = old[old.length - 1];

            if (last && last.time === candle.time) {
              old[old.length - 1] = candle;
            } else {
              old.push(candle);
              if (old.length > MAX_CANDLES) old.shift();
            }

            candlesRef.current[symbol] = normalizeCandles(old);
            setClosedCount((v) => v + 1);
            recomputeRows();
          }

          setLastKlineUpdate(Date.now());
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
          }, 2500);
        }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usableSymbols.join(","), tf]);

  return {
    rows,
    status,
    closedCount,
    lastKlineUpdate,
    symbolCount: usableSymbols.length,
  };
}
