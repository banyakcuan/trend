"use client";

import { useEffect, useMemo, useRef, useState } from "react";

const MAX_CANDLES = 160;
const CACHE_TTL_MS = 10 * 60 * 1000;
const REQUEST_DELAY_MS = Number(process.env.NEXT_PUBLIC_HISTORY_DELAY_MS || 900);
const HISTORY_LIMIT = Number(process.env.NEXT_PUBLIC_HISTORY_LIMIT || 120);
const SYMBOL_LIMIT = Number(process.env.NEXT_PUBLIC_HISTORY_SYMBOL_LIMIT || 9999);

function storageKey(tf) {
  return `fs_history_${tf}`;
}

function validSymbol(symbol) {
  return (
    typeof symbol === "string" &&
    symbol.endsWith("USDT") &&
    !symbol.includes("_")
  );
}

function normalizeCandle(c) {
  return {
    time: Math.floor(Number(c[0]) / 1000),
    open: Number(c[1]),
    high: Number(c[2]),
    low: Number(c[3]),
    close: Number(c[4]),
  };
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadCache(tf) {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(storageKey(tf));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed;
  } catch {
    return {};
  }
}

function saveCache(tf, cache) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(storageKey(tf), JSON.stringify(cache));
  } catch {}
}

export default function useBackgroundKlineHistory({ symbols, tf, enabled = true }) {
  const [historyMap, setHistoryMap] = useState({});
  const [progress, setProgress] = useState({ done: 0, total: 0, status: "IDLE" });
  const cacheRef = useRef({});
  const abortRef = useRef(false);
  const lastSaveRef = useRef(0);

  const queueSymbols = useMemo(() => {
    return (symbols || [])
      .filter(validSymbol)
      .slice(0, SYMBOL_LIMIT);
  }, [symbols]);

  useEffect(() => {
    cacheRef.current = loadCache(tf);
    const initial = {};

    for (const [symbol, entry] of Object.entries(cacheRef.current || {})) {
      if (entry?.candles?.length) {
        initial[symbol] = entry.candles;
      }
    }

    setHistoryMap(initial);
  }, [tf]);

  useEffect(() => {
    if (!enabled || !tf || !queueSymbols.length) return;

    abortRef.current = false;

    async function run() {
      setProgress({ done: 0, total: queueSymbols.length, status: "FETCHING_HISTORY" });

      let done = 0;

      for (const symbol of queueSymbols) {
        if (abortRef.current) break;

        const cached = cacheRef.current[symbol];
        const fresh = cached?.at && Date.now() - cached.at < CACHE_TTL_MS && cached?.candles?.length >= 20;

        if (fresh) {
          done += 1;
          setProgress({ done, total: queueSymbols.length, status: "CACHE" });
          continue;
        }

        try {
          const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${tf}&limit=${HISTORY_LIMIT}`;
          const res = await fetch(url, { cache: "no-store" });

          if (res.status === 418 || res.status === 429) {
            setProgress({ done, total: queueSymbols.length, status: `RATE_LIMIT_${res.status}` });
            await sleep(15000);
            continue;
          }

          if (!res.ok) {
            done += 1;
            setProgress({ done, total: queueSymbols.length, status: `HTTP_${res.status}` });
            await sleep(REQUEST_DELAY_MS);
            continue;
          }

          const raw = await res.json();
          if (Array.isArray(raw)) {
            const candles = normalizeCandles(raw.map(normalizeCandle));
            cacheRef.current[symbol] = {
              at: Date.now(),
              candles,
            };

            setHistoryMap((prev) => ({
              ...prev,
              [symbol]: candles,
            }));

            const now = Date.now();
            if (now - lastSaveRef.current > 3000) {
              saveCache(tf, cacheRef.current);
              lastSaveRef.current = now;
            }
          }
        } catch {
          // abaikan, lanjut symbol berikutnya
        }

        done += 1;
        setProgress({ done, total: queueSymbols.length, status: "FETCHING_HISTORY" });
        await sleep(REQUEST_DELAY_MS);
      }

      saveCache(tf, cacheRef.current);
      setProgress((p) => ({
        ...p,
        status: abortRef.current ? "STOPPED" : "DONE",
      }));
    }

    run();

    return () => {
      abortRef.current = true;
    };
  }, [enabled, tf, queueSymbols.join(",")]);

  return {
    historyMap,
    progress,
  };
}
