export const BINANCE_FAPI = "https://fapi.binance.com";

export const ENDPOINTS = {
  exchangeInfo: "/fapi/v1/exchangeInfo",
  klines: "/fapi/v1/klines",
  tickerPrice: "/fapi/v2/ticker/price",
  ticker24: "/fapi/v1/ticker/24hr",
  premiumIndex: "/fapi/v1/premiumIndex",
};

const memory = globalThis.__BINANCE_MEMORY__ || {
  exchangeInfo: { at: 0, data: null },
  ticker24: { at: 0, data: null },
  premiumIndex: { at: 0, data: null },
  klines: new Map(),
};
globalThis.__BINANCE_MEMORY__ = memory;

const TTL = {
  exchangeInfo: 30 * 60_000,
  ticker24: 60_000,
  premiumIndex: 60_000,
  klines: Number(process.env.KLINE_CACHE_MS || 300_000),
};

function isFresh(entry, ttl) {
  return entry && entry.data && Date.now() - entry.at < ttl;
}

export async function binanceGet(path, params = {}, timeoutMs = 20000) {
  const url = new URL(BINANCE_FAPI + path);

  Object.entries(params || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  });

  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 FuturesScreenerPro/3.0",
      },
      cache: "no-store",
      signal: controller.signal,
    });

    const text = await res.text();

    if (!res.ok) {
      const retryAfter = res.headers.get("Retry-After");
      const usedWeight = res.headers.get("X-MBX-USED-WEIGHT-1M");
      const err = new Error(`Binance HTTP ${res.status}: ${text.slice(0, 240)}`);
      err.status = res.status;
      err.retryAfter = retryAfter;
      err.usedWeight = usedWeight;
      throw err;
    }

    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Binance JSON parse error: ${text.slice(0, 240)}`);
    }
  } finally {
    clearTimeout(t);
  }
}

export async function fetchExchangeInfo() {
  if (isFresh(memory.exchangeInfo, TTL.exchangeInfo)) return memory.exchangeInfo.data;
  const data = await binanceGet(ENDPOINTS.exchangeInfo, {}, 20000);
  memory.exchangeInfo = { at: Date.now(), data };
  return data;
}

export async function fetchTicker24() {
  if (isFresh(memory.ticker24, TTL.ticker24)) return memory.ticker24.data;
  const data = await binanceGet(ENDPOINTS.ticker24, {}, 20000);
  const arr = Array.isArray(data) ? data : [];
  memory.ticker24 = { at: Date.now(), data: arr };
  return arr;
}

export async function fetchPremiumIndex() {
  if (isFresh(memory.premiumIndex, TTL.premiumIndex)) return memory.premiumIndex.data;
  const data = await binanceGet(ENDPOINTS.premiumIndex, {}, 20000);
  const arr = Array.isArray(data) ? data : [];
  memory.premiumIndex = { at: Date.now(), data: arr };
  return arr;
}

export async function fetchTickerPrices() {
  const data = await binanceGet(ENDPOINTS.tickerPrice, {}, 12000);
  return Array.isArray(data) ? data : [];
}

export async function fetchAllUsdtSymbols() {
  // Scan semua USDT perpetual futures. Ini sesuai request user.
  // Tetap pakai exchangeInfo agar pair spot-only tidak masuk.
  const data = await fetchExchangeInfo();

  if (!data || !Array.isArray(data.symbols)) return [];

  return data.symbols
    .filter((s) => {
      return (
        s &&
        s.contractType === "PERPETUAL" &&
        s.quoteAsset === "USDT" &&
        s.status === "TRADING" &&
        typeof s.symbol === "string" &&
        !s.symbol.includes("_")
      );
    })
    .map((s) => s.symbol)
    .sort();
}

export async function fetchTopUsdtSymbols(maxSymbols = "all") {
  const all = await fetchAllUsdtSymbols();

  if (maxSymbols === "all" || maxSymbols === Infinity || String(maxSymbols).toLowerCase() === "all") {
    return all;
  }

  const max = Number(maxSymbols);

  if (!Number.isFinite(max) || max <= 0 || max >= all.length) {
    return all;
  }

  // Kalau suatu saat mau dibatasi, urutkan berdasarkan volume.
  const ticker = await fetchTicker24();
  const volumeMap = new Map(ticker.map((t) => [t.symbol, Number(t.quoteVolume || 0)]));

  return [...all]
    .sort((a, b) => (volumeMap.get(b) || 0) - (volumeMap.get(a) || 0))
    .slice(0, max);
}

export async function fetchKlines(symbol, interval = "5m", limit = 120) {
  const key = `${symbol}:${interval}:${limit}`;
  const cached = memory.klines.get(key);
  if (isFresh(cached, TTL.klines)) return cached.data;

  const raw = await binanceGet(
    ENDPOINTS.klines,
    { symbol, interval, limit },
    20000
  );

  if (!Array.isArray(raw)) {
    throw new Error(`Invalid klines for ${symbol}`);
  }

  const rows = raw.map((k) => ({
    openTime: Number(k[0]),
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
    closeTime: Number(k[6]),
  }));

  memory.klines.set(key, { at: Date.now(), data: rows });
  return rows;
}

export async function mapLimit(items, limit, mapper) {
  const arr = Array.isArray(items) ? items : [];
  const out = new Array(arr.length);
  let idx = 0;

  async function worker() {
    while (idx < arr.length) {
      const current = idx++;
      try {
        out[current] = await mapper(arr[current], current);
      } catch (err) {
        out[current] = {
          __error: true,
          error: String(err?.message || err),
          status: err?.status,
          item: arr[current],
        };
      }
    }
  }

  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, arr.length || 1)) },
    worker
  );
  await Promise.all(workers);
  return out;
}
