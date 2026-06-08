import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";

const BINANCE_FAPI = "https://fapi.binance.com";

const CFG = {
  tf: process.env.TF || "5m",
  maLen: Number(process.env.MA_LEN || 15),
  klineLimit: Number(process.env.KLINE_LIMIT || 120),
  topN: Number(process.env.TOP_LIST_N || 40),
  minStreak: Number(process.env.MIN_STREAK_LIST || 5),
  minGrowPct: Number(process.env.MIN_GROW_PCT || 1.5),
  maxDistanceToMaPct: Number(process.env.MAX_DISTANCE_TO_MA_PCT || 3.0),
  useCloseBreak: String(process.env.USE_CLOSE_BREAK || "true").toLowerCase() !== "false",
  minBreakPctForBuy: Number(process.env.MIN_BREAK_PCT_FOR_BUY || 0),
  scanConcurrency: Number(process.env.SCAN_CONCURRENCY || 8),
  fullScanIntervalSec: Number(process.env.FULL_SCAN_INTERVAL_SEC || 300),
  realtimeWriteSec: Number(process.env.REALTIME_WRITE_SEC || 1),
  retry429Sec: Number(process.env.RETRY_429_SEC || 30),
  outFile: process.env.OUT_FILE || path.join(process.cwd(), "public", "data", "latest.json"),
};

const state = {
  universe: [],
  rowsBase: [],
  rowsLive: [],
  topFunding: [],
  tickerMap: new Map(),
  fundingMap: new Map(),
  lastScanAt: 0,
  lastWriteAt: 0,
  lastError: "",
  isScanning: false,
  scanProgress: {
    tf: CFG.tf,
    status: "IDLE",
    scanned: 0,
    total: 0,
    current: "",
    startedAt: null,
    finishedAt: null,
  },
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowIso() {
  return new Date().toISOString();
}

function tfToMs(tf) {
  const unit = tf.slice(-1);
  const val = Number(tf.slice(0, -1));
  const map = {
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };
  return val * (map[unit] || 300_000);
}

function isValidNumber(x) {
  const n = Number(x);
  return Number.isFinite(n);
}

function round(value, digits = 4) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const p = Math.pow(10, digits);
  return Math.round(n * p) / p;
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

function smaSeries(values, length) {
  const out = new Array(values.length).fill(null);
  let sum = 0;

  for (let i = 0; i < values.length; i++) {
    sum += Number(values[i]);

    if (i >= length) {
      sum -= Number(values[i - length]);
    }

    if (i >= length - 1) {
      out[i] = sum / length;
    }
  }

  return out;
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
      const curHigh = Number(recent[i].high);
      const curClose = Number(recent[i].close);
      const ok = CFG.useCloseBreak ? curClose > prevHigh : curHigh > prevHigh;
      if (ok) breaks += 1;
    }

    return (breaks / total) * 100;
  } catch {
    return 0;
  }
}

function computeTrend(candles) {
  if (!Array.isArray(candles) || candles.length < 30) return "SIDE";

  const last30 = candles.slice(-30);
  const ma30 = last30.reduce((a, c) => a + Number(c.close), 0) / 30;
  const last10 = candles.slice(-10);

  const touched = last10.some((c) => Number(c.low) <= ma30 && ma30 <= Number(c.high));
  if (touched) return "SIDE";

  if (last10.every((c) => Number(c.close) > ma30)) return "UP";
  if (last10.every((c) => Number(c.close) < ma30)) return "DOWN";
  return "SIDE";
}

function decisionText({ streak, grow, distance, price, ma, breakPct }) {
  const reasons = [];

  if (streak < CFG.minStreak) {
    reasons.push(`Streak ${streak}x, minimal ${CFG.minStreak}x`);
  }

  if (grow < CFG.minGrowPct) {
    reasons.push(`Grow ${grow.toFixed(2)}%, minimal +${CFG.minGrowPct.toFixed(2)}%`);
  }

  if (!isValidNumber(price) || !isValidNumber(ma) || Number(price) <= Number(ma)) {
    reasons.push("Harga masih di bawah / sama dengan MA");
  }

  if (CFG.minBreakPctForBuy > 0 && breakPct < CFG.minBreakPctForBuy) {
    reasons.push(`Break% ${breakPct.toFixed(1)}%, minimal ${CFG.minBreakPctForBuy.toFixed(1)}%`);
  }

  const breakOk = CFG.minBreakPctForBuy <= 0 || breakPct >= CFG.minBreakPctForBuy;

  if (streak >= CFG.minStreak && grow >= CFG.minGrowPct && breakOk) {
    if (
      isValidNumber(price) &&
      isValidNumber(ma) &&
      Number(price) > Number(ma) &&
      distance <= CFG.maxDistanceToMaPct
    ) {
      return { status: "BUY NOW", reasons: [] };
    }

    if (distance > CFG.maxDistanceToMaPct) {
      reasons.push(`Harga masih jauh dari MA ${distance.toFixed(2)}%, maksimal +${CFG.maxDistanceToMaPct.toFixed(2)}%`);
      return { status: "WAIT FOR BUY MA", reasons };
    }
  }

  if (CFG.minBreakPctForBuy > 0 && !breakOk) {
    return { status: "WAIT BREAK%", reasons };
  }

  return { status: "WAIT", reasons };
}

function computeStreak(symbol, candles) {
  if (!Array.isArray(candles) || candles.length < CFG.maLen + 2) return null;

  // Sama seperti bot Telegram: candle terakhir dibuang karena biasanya masih berjalan.
  const closed = candles.slice(0, -1);

  const lows = closed.map((c) => Number(c.low));
  const opens = closed.map((c) => Number(c.open));
  const closes = closed.map((c) => Number(c.close));

  const ma = smaSeries(closes, CFG.maLen);
  const maLast = Number(ma[ma.length - 1]);

  if (!Number.isFinite(maLast)) return null;

  let streak = 0;
  for (let i = closed.length - 1; i >= 0; i--) {
    if (Number.isFinite(lows[i]) && Number.isFinite(ma[i]) && lows[i] > ma[i]) {
      streak += 1;
    } else {
      break;
    }
  }

  const lastClosedPrice = Number(closes[closes.length - 1]);
  const ticker = state.tickerMap.get(symbol);
  const livePrice = Number(ticker?.price);
  const price = Number.isFinite(livePrice) ? livePrice : lastClosedPrice;

  if (streak <= 0) return null;

  const startOpen = Number(opens[opens.length - streak]);
  const grow = calcGrow(price, startOpen);
  const distance = calcDistance(price, maLast);
  const breakPct = calcBreakPct(closed, streak);

  if (streak < CFG.minStreak || grow < CFG.minGrowPct) return null;

  const decision = decisionText({
    streak,
    grow,
    distance,
    price,
    ma: maLast,
    breakPct,
  });

  return {
    symbol,
    streak,
    price,
    grow,
    ma: maLast,
    distance,
    breakPct,
    startOpen,
    status: decision.status,
    reasons: decision.reasons,
    trend: computeTrend(closed),
    live: true,
  };
}

function applyLiveToRows() {
  const rows = state.rowsBase.map((row) => {
    const ticker = state.tickerMap.get(row.symbol);
    const funding = state.fundingMap.get(row.symbol);

    const price = Number.isFinite(Number(ticker?.price)) ? Number(ticker.price) : Number(row.price);
    const grow = calcGrow(price, row.startOpen);
    const distance = calcDistance(price, row.ma);
    const decision = decisionText({
      ...row,
      price,
      grow,
      distance,
      breakPct: row.breakPct,
    });

    return {
      ...row,
      price: round(price, 8),
      grow: round(grow, 4),
      distance: round(distance, 4),
      funding: funding ? round(funding.funding, 4) : row.funding ?? null,
      countdown: funding ? fmtCountdown(funding.nextFundingTime) : row.countdown ?? "--:--:--",
      nextFundingTime: funding ? funding.nextFundingTime : row.nextFundingTime ?? null,
      markPrice: funding ? funding.markPrice : null,
      status: decision.status,
      reasons: decision.reasons,
      live: Boolean(ticker || funding),
    };
  });

  rows.sort((a, b) => {
    return (
      (Number(b.grow) - Number(a.grow)) ||
      (Number(b.breakPct) - Number(a.breakPct)) ||
      (Number(b.streak) - Number(a.streak)) ||
      (Number(b.price) - Number(a.price))
    );
  });

  state.rowsLive = rows.slice(0, CFG.topN).map((r, i) => ({ rank: i + 1, ...r }));
}

function fmtCountdown(nextMs) {
  const n = Number(nextMs);
  if (!Number.isFinite(n) || n <= 0) return "--:--:--";

  let delta = n - Date.now();
  if (delta < 0) delta = 8 * 60 * 60 * 1000;

  const sec = Math.floor(delta / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;

  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

async function binanceGet(pathname, params = {}, timeoutMs = 20000) {
  const url = new URL(BINANCE_FAPI + pathname);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      headers: {
        accept: "application/json",
        "user-agent": "Mozilla/5.0 TelegramLikeScanner/9.0",
      },
      signal: controller.signal,
    });

    const text = await res.text();

    if (!res.ok) {
      const err = new Error(`Binance HTTP ${res.status}: ${text.slice(0, 220)}`);
      err.status = res.status;
      err.retryAfter = res.headers.get("Retry-After");
      throw err;
    }

    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchUniverse() {
  const data = await binanceGet("/fapi/v1/exchangeInfo", {}, 20000);

  return (data.symbols || [])
    .filter((s) => (
      s &&
      s.contractType === "PERPETUAL" &&
      s.quoteAsset === "USDT" &&
      s.status === "TRADING" &&
      typeof s.symbol === "string" &&
      !s.symbol.includes("_")
    ))
    .map((s) => s.symbol)
    .sort();
}

async function fetchKlines(symbol) {
  const raw = await binanceGet(
    "/fapi/v1/klines",
    { symbol, interval: CFG.tf, limit: CFG.klineLimit },
    20000
  );

  if (!Array.isArray(raw)) throw new Error(`Invalid klines ${symbol}`);

  return raw.map((k) => ({
    openTime: Number(k[0]),
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
    closeTime: Number(k[6]),
  }));
}

async function mapLimit(items, limit, mapper) {
  const arr = Array.isArray(items) ? items : [];
  const out = new Array(arr.length);
  let idx = 0;

  async function worker() {
    while (idx < arr.length) {
      const current = idx++;
      try {
        out[current] = await mapper(arr[current], current);
      } catch (err) {
        out[current] = { __error: true, item: arr[current], error: String(err?.message || err), status: err?.status };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, arr.length || 1)) }, worker));
  return out;
}


async function fullScan() {
  if (state.isScanning) return;
  state.isScanning = true;

  const started = Date.now();
  console.log(`\n🔎 Full scan mulai | TF=${CFG.tf} | ${new Date().toLocaleString()}`);

  try {
    if (!state.universe.length) {
      state.scanProgress = {
        tf: CFG.tf,
        status: "FETCH_UNIVERSE",
        scanned: 0,
        total: 0,
        current: "",
        startedAt: new Date(started).toISOString(),
        finishedAt: null,
      };
      writeLatest(false);

      state.universe = await fetchUniverse();
      console.log(`✅ Universe ${state.universe.length} symbols`);
    }

    state.scanProgress = {
      tf: CFG.tf,
      status: "SCANNING",
      scanned: 0,
      total: state.universe.length,
      current: "",
      startedAt: new Date(started).toISOString(),
      finishedAt: null,
    };
    writeLatest(false);

    let lastProgressWrite = 0;

    const results = await mapLimit(state.universe, CFG.scanConcurrency, async (symbol) => {
      state.scanProgress.current = symbol;

      try {
        const candles = await fetchKlines(symbol);
        return computeStreak(symbol, candles);
      } finally {
        state.scanProgress.scanned += 1;

        const now = Date.now();
        if (now - lastProgressWrite >= 1000) {
          lastProgressWrite = now;
          writeLatest(false);
        }
      }
    });

    const ok = results.filter((r) => r && !r.__error);

    ok.sort((a, b) => {
      return (
        (Number(b.grow) - Number(a.grow)) ||
        (Number(b.breakPct) - Number(a.breakPct)) ||
        (Number(b.streak) - Number(a.streak)) ||
        (Number(b.price) - Number(a.price))
      );
    });

    state.rowsBase = ok.slice(0, CFG.topN * 2).map((r) => ({
      ...r,
      price: round(r.price, 8),
      grow: round(r.grow, 4),
      ma: round(r.ma, 8),
      distance: round(r.distance, 4),
      breakPct: round(r.breakPct, 2),
      startOpen: round(r.startOpen, 8),
      funding: null,
      countdown: "--:--:--",
    }));

    state.lastScanAt = Date.now();
    state.lastError = "";
    state.scanProgress = {
      ...state.scanProgress,
      status: "DONE",
      scanned: state.universe.length,
      total: state.universe.length,
      current: "",
      finishedAt: new Date().toISOString(),
    };

    applyLiveToRows();
    writeLatest(true);

    const errors = results.filter((r) => r?.__error);
    if (errors.length) {
      console.log(`⚠️ Errors sample ${errors.length}:`, errors.slice(0, 5).map((e) => `${e.item}: ${e.error}`).join(" | "));
    }

    console.log(`✅ Full scan selesai | rows=${state.rowsLive.length} | ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (err) {
    state.lastError = String(err?.message || err);
    state.scanProgress = {
      ...state.scanProgress,
      status: "ERROR",
      current: "",
      finishedAt: new Date().toISOString(),
    };

    console.log(`❌ Full scan error: ${state.lastError}`);

    if (err?.status === 418 || err?.status === 429) {
      const wait = Number(err.retryAfter || CFG.retry429Sec);
      console.log(`⏳ Kena rate limit ${err.status}, tunggu ${wait}s`);
      await sleep(wait * 1000);
    }

    writeLatest(false);
  } finally {
    state.isScanning = false;
  }
}

function writeLatest(scanJustUpdated = false) {
  applyLiveToRows();

  const topFunding = Array.from(state.fundingMap.values())
    .filter((r) => r.symbol?.endsWith("USDT") && !r.symbol.includes("_"))
    .sort((a, b) => Math.abs(Number(b.funding || 0)) - Math.abs(Number(a.funding || 0)))
    .slice(0, 20)
    .map((r, i) => ({
      rank: i + 1,
      symbol: r.symbol,
      funding: round(r.funding, 4),
      markPrice: round(r.markPrice, 8),
      indexPrice: round(r.indexPrice, 8),
      nextFundingTime: r.nextFundingTime,
      countdown: fmtCountdown(r.nextFundingTime),
    }));

  state.topFunding = topFunding;

  const payload = {
    ok: true,
    mode: "telegram-like-worker",
    tf: CFG.tf,
    updatedAt: nowIso(),
    lastScanAt: state.lastScanAt ? new Date(state.lastScanAt).toISOString() : null,
    scanJustUpdated,
    error: state.lastError || "",
    rows: state.rowsLive,
    topFunding,
    scanProgress: state.scanProgress,
    meta: {
      source: "worker/scanner.mjs",
      logic: "same as Telegram bot: REST history full scan + WebSocket live price/funding",
      universe: state.universe.length,
      topN: CFG.topN,
      minStreak: CFG.minStreak,
      minGrowPct: CFG.minGrowPct,
      maLen: CFG.maLen,
      klineLimit: CFG.klineLimit,
      scanConcurrency: CFG.scanConcurrency,
      fullScanIntervalSec: CFG.fullScanIntervalSec,
      realtimeWriteSec: CFG.realtimeWriteSec,
    },
  };

  const dir = path.dirname(CFG.outFile);
  fs.mkdirSync(dir, { recursive: true });

  const tmp = CFG.outFile + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
  fs.renameSync(tmp, CFG.outFile);

  state.lastWriteAt = Date.now();
}

function connectTickerWs() {
  let ws;
  let stopped = false;

  function open() {
    console.log("🔌 Connect ticker WS !ticker@arr");
    ws = new WebSocket("wss://fstream.binance.com/ws/!ticker@arr");

    ws.on("open", () => console.log("✅ ticker WS live"));

    ws.on("message", (raw) => {
      try {
        const arr = JSON.parse(raw.toString());
        if (!Array.isArray(arr)) return;

        for (const item of arr) {
          const symbol = item.s;
          if (!symbol || !symbol.endsWith("USDT") || symbol.includes("_")) continue;

          const price = Number(item.c);
          const change24h = Number(item.P);
          const quoteVolume = Number(item.q);

          if (!Number.isFinite(price)) continue;

          state.tickerMap.set(symbol, {
            symbol,
            price,
            change24h: Number.isFinite(change24h) ? change24h : 0,
            quoteVolume: Number.isFinite(quoteVolume) ? quoteVolume : 0,
          });
        }
      } catch {}
    });

    ws.on("error", () => {
      try { ws.close(); } catch {}
    });

    ws.on("close", () => {
      if (!stopped) {
        console.log("♻️ ticker WS reconnect...");
        setTimeout(open, 2500);
      }
    });
  }

  open();
  return () => {
    stopped = true;
    try { ws.close(); } catch {}
  };
}

function connectFundingWs() {
  let ws;
  let stopped = false;

  function open() {
    console.log("🔌 Connect funding WS !markPrice@arr@1s");
    ws = new WebSocket("wss://fstream.binance.com/ws/!markPrice@arr@1s");

    ws.on("open", () => console.log("✅ funding WS live"));

    ws.on("message", (raw) => {
      try {
        const arr = JSON.parse(raw.toString());
        if (!Array.isArray(arr)) return;

        for (const item of arr) {
          const symbol = item.s;
          if (!symbol || !symbol.endsWith("USDT") || symbol.includes("_")) continue;

          const funding = Number(item.r) * 100;
          const markPrice = Number(item.p);
          const indexPrice = Number(item.i);
          const nextFundingTime = Number(item.T);

          state.fundingMap.set(symbol, {
            symbol,
            funding: Number.isFinite(funding) ? funding : 0,
            markPrice: Number.isFinite(markPrice) ? markPrice : null,
            indexPrice: Number.isFinite(indexPrice) ? indexPrice : null,
            nextFundingTime: Number.isFinite(nextFundingTime) ? nextFundingTime : null,
          });
        }
      } catch {}
    });

    ws.on("error", () => {
      try { ws.close(); } catch {}
    });

    ws.on("close", () => {
      if (!stopped) {
        console.log("♻️ funding WS reconnect...");
        setTimeout(open, 2500);
      }
    });
  }

  open();
  return () => {
    stopped = true;
    try { ws.close(); } catch {}
  };
}

async function main() {
  console.log("🚀 Telegram-like scanner started");
  console.log(CFG);

  connectTickerWs();
  connectFundingWs();

  // tulis placeholder supaya UI tidak error
  writeLatest(false);

  await fullScan();

  setInterval(() => {
    writeLatest(false);
  }, CFG.realtimeWriteSec * 1000);

  setInterval(() => {
    fullScan();
  }, CFG.fullScanIntervalSec * 1000);

  // scan tepat setelah candle baru close, mirip bot Telegram
  const tfMs = tfToMs(CFG.tf);
  let lastBucket = Math.floor(Date.now() / tfMs);

  setInterval(() => {
    const now = Date.now();
    const bucket = Math.floor(now / tfMs);
    if (bucket !== lastBucket && now % tfMs > 2000) {
      lastBucket = bucket;
      fullScan();
    }
  }, 1000);
}

process.on("SIGINT", () => {
  console.log("\nBye 👋");
  process.exit(0);
});

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
