import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";

const BINANCE_FAPI = "https://fapi.binance.com";

const CFG = {
  scanTfs: (process.env.SCAN_TFS || "1m,5m,15m,30m,1h,4h,1d")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean),
  defaultTf: process.env.DEFAULT_TF || "5m",
  maLen: Number(process.env.MA_LEN || 15),
  klineLimit: Number(process.env.KLINE_LIMIT || 120),
  topListN: Number(process.env.TOP_LIST_N || 15),
  minStreakList: Number(process.env.MIN_STREAK_LIST || 5),
  minGrowPct: Number(process.env.MIN_GROW_PCT || 1.5),
  maxDistanceToMaPct: Number(process.env.MAX_DISTANCE_TO_MA_PCT || 3.0),
  slBufferPct: Number(process.env.SL_BUFFER_PCT || 0.3),
  useCloseBreak: String(process.env.USE_CLOSE_BREAK || "true").toLowerCase() !== "false",
  minBreakPctForBuy: Number(process.env.MIN_BREAK_PCT_FOR_BUY || 0),
  scanConcurrency: Number(process.env.SCAN_CONCURRENCY || 8),
  realtimeWriteSec: Number(process.env.REALTIME_WRITE_SEC || 1),
  fullScanIntervalSec: Number(process.env.FULL_SCAN_INTERVAL_SEC || 600),
  retry429Sec: Number(process.env.RETRY_429_SEC || 45),

  fundingUpdateSec: Number(process.env.FUNDING_UPDATE_SEC || 60),
  fundingSummaryIntervalSec: Number(process.env.FUNDING_SUMMARY_INTERVAL_SEC || 10),
  fundingThreshold: Number(process.env.FUNDING_THRESHOLD || 0.5),
  fundingThresholdHour: Number(process.env.FUNDING_THRESHOLD_HOUR || 0.1),
  nearFundingMs: 3600 * 1000,
  resetAfterMs: 8 * 3600 * 1000,
  fundingTopK: Number(process.env.FUNDING_TOP_K || 20),

  outFile: process.env.OUT_FILE || path.join(process.cwd(), "public", "data", "pinned-message.json"),
};

const state = {
  universe: [],
  tfs: Object.fromEntries(CFG.scanTfs.map((tf) => [
    tf,
    {
      tf,
      rowsBase: [],
      rowsLive: [],
      text: "",
      lastScanAt: null,
      lastError: "",
      isScanning: false,
      queued: false,
      lastBucket: null,
      progress: {
        tf,
        status: "IDLE",
        scanned: 0,
        total: 0,
        current: "",
        startedAt: null,
        finishedAt: null,
      },
    },
  ])),
  tickerMap: new Map(),
  fundingMap: new Map(),
  funding: {
    rows: [],
    text: "⏳ Loading funding pinned message...",
    updatedAt: null,
    lastError: "",
    progress: {
      status: "IDLE",
      scanned: 0,
      total: 0,
      current: "",
      startedAt: null,
      finishedAt: null,
    },
  },
  scanQueue: [],
  scanQueueSet: new Set(),
  lastWriteAt: 0,
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowLocalStr() {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date()).replace(" ", " ") + " WIB";
}

function nowIso() {
  return new Date().toISOString();
}

function trimZeros(s) {
  return String(s).includes(".") ? String(s).replace(/0+$/, "").replace(/\.$/, "") : String(s);
}

function fmtPct(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return "nan%";
  return `${trimZeros((n >= 0 ? "+" : "") + n.toFixed(2))}%`;
}

function fmtBreakPct(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return "nan%";
  return `${n.toFixed(1)}%`;
}

function priceDecimalsByValue(x) {
  const n = Math.abs(Number(x));
  if (!Number.isFinite(n)) return 8;
  if (n >= 1000) return 2;
  if (n >= 100) return 3;
  if (n >= 10) return 4;
  if (n >= 1) return 5;
  if (n >= 0.1) return 6;
  if (n >= 0.01) return 7;
  return 8;
}

function fmtPrice(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return "nan";
  const d = priceDecimalsByValue(n);
  return n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}

function fmtFundingPrice(x) {
  const n = Number(x);
  if (!Number.isFinite(n) || n === 0) return "-";
  if (n >= 1000) return trimZeros(n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  if (n >= 1) return trimZeros(n.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 }));
  if (n >= 0.1) return trimZeros(n.toFixed(6));
  return trimZeros(n.toFixed(8));
}

function isValidNumber(x) {
  const n = Number(x);
  return Number.isFinite(n);
}

function tfToMs(tf) {
  const unit = tf.slice(-1).toLowerCase();
  const val = Number(tf.slice(0, -1));
  const mult = { m: 60_000, h: 3_600_000, d: 86_400_000 }[unit] || 300_000;
  return val * mult;
}

function calcGrow(price, startOpen) {
  const p = Number(price);
  const s = Number(startOpen);
  if (!Number.isFinite(p) || !Number.isFinite(s) || s <= 0) return 0;
  return ((p - s) / s) * 100;
}

function calcDistanceToMa(price, ma) {
  const p = Number(price);
  const m = Number(ma);
  if (!Number.isFinite(p) || !Number.isFinite(m) || m <= 0) return 999;
  return ((p - m) / m) * 100;
}

function calcSl(ma) {
  const m = Number(ma);
  if (!Number.isFinite(m) || m <= 0) return NaN;
  return m * (1 - CFG.slBufferPct / 100);
}

function smaSeries(values, len) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += Number(values[i]);
    if (i >= len) sum -= Number(values[i - len]);
    if (i >= len - 1) out[i] = sum / len;
  }
  return out;
}

function calcStreakBreakPct(candlesClosed, streak) {
  try {
    if (streak < 2 || candlesClosed.length < streak) return 0;
    const recent = candlesClosed.slice(-streak);
    const totalCompare = recent.length - 1;
    if (totalCompare <= 0) return 0;

    let breakCount = 0;

    for (let i = 1; i < recent.length; i++) {
      const prevHigh = Number(recent[i - 1].high);
      const curHigh = Number(recent[i].high);
      const curClose = Number(recent[i].close);
      const isBreak = CFG.useCloseBreak ? curClose > prevHigh : curHigh > prevHigh;
      if (isBreak) breakCount += 1;
    }

    return (breakCount / totalCompare) * 100;
  } catch {
    return 0;
  }
}

function decisionText(streak, grow, distance, price, ma, breakPct = 0) {
  const reasons = [];

  if (streak < CFG.minStreakList) {
    reasons.push(`Streak \`${streak}x\`, minimal \`${CFG.minStreakList}x\``);
  }

  if (grow < CFG.minGrowPct) {
    reasons.push(`Grow \`${fmtPct(grow)}\`, minimal \`+${CFG.minGrowPct.toFixed(2)}%\``);
  }

  if (!isValidNumber(price) || !isValidNumber(ma) || Number(price) <= Number(ma)) {
    reasons.push("Harga masih di bawah / sama dengan MA");
  }

  if (CFG.minBreakPctForBuy > 0 && breakPct < CFG.minBreakPctForBuy) {
    reasons.push(`Break% \`${fmtBreakPct(breakPct)}\`, minimal \`${CFG.minBreakPctForBuy.toFixed(1)}%\``);
  }

  const breakOk = CFG.minBreakPctForBuy <= 0 || breakPct >= CFG.minBreakPctForBuy;

  if (streak >= CFG.minStreakList && grow >= CFG.minGrowPct && breakOk) {
    if (isValidNumber(price) && isValidNumber(ma) && Number(price) > Number(ma) && distance <= CFG.maxDistanceToMaPct) {
      return ["BUY NOW", []];
    }

    if (distance > CFG.maxDistanceToMaPct) {
      reasons.push(`Harga masih jauh dari MA \`${fmtPct(distance)}\`, maksimal \`+${CFG.maxDistanceToMaPct.toFixed(2)}%\``);
      return ["WAIT FOR BUY MA", reasons];
    }
  }

  if (CFG.minBreakPctForBuy > 0 && !breakOk) {
    return ["WAIT BREAK%", reasons];
  }

  return ["WAIT", reasons];
}

function computeStreakAndMa(candles) {
  if (!Array.isArray(candles) || candles.length < CFG.maLen + 2) {
    return null;
  }

  // 100% gaya botbuy.py: candle terakhir dibuang, karena biasanya masih berjalan.
  const dfFin = candles.slice(0, -1);

  const lows = dfFin.map((c) => Number(c.low));
  const opens = dfFin.map((c) => Number(c.open));
  const closes = dfFin.map((c) => Number(c.close));
  const closeTimes = dfFin.map((c) => Number(c.closeTime || c.openTime || 0));

  const maSeries = smaSeries(closes, CFG.maLen);
  const maLast = Number(maSeries[maSeries.length - 1]);

  if (!Number.isFinite(maLast)) {
    return null;
  }

  let streak = 0;
  for (let i = dfFin.length - 1; i >= 0; i--) {
    if (Number.isFinite(lows[i]) && Number.isFinite(maSeries[i]) && lows[i] > maSeries[i]) {
      streak += 1;
    } else {
      break;
    }
  }

  const lastPrice = Number(closes[closes.length - 1]);
  const lastCt = Number(closeTimes[closeTimes.length - 1]);

  let startOpen = NaN;
  let growPct = 0;
  if (streak > 0) {
    startOpen = Number(opens[opens.length - streak]);
    growPct = calcGrow(lastPrice, startOpen);
  }

  const distancePct = calcDistanceToMa(lastPrice, maLast);
  const breakPct = calcStreakBreakPct(dfFin, streak);

  return {
    streak,
    ma: maLast,
    lastPrice,
    lastCt,
    grow: growPct,
    startOpen,
    distance: distancePct,
    breakPct,
  };
}

function buildListMessage(tf, rows, prices, realtime) {
  const rt = realtime ? " | RT" : "";
  const breakFilterText = CFG.minBreakPctForBuy <= 0 ? "OFF" : `>= ${CFG.minBreakPctForBuy.toFixed(1)}%`;

  const header =
    `📌 *Top ${CFG.topListN} Streak ${tf}*\n` +
    `Filter: \`Streak ≥ ${CFG.minStreakList}x | Grow ≥ ${CFG.minGrowPct}%\`\n` +
    `Entry: \`Distance MA ≤ ${CFG.maxDistanceToMaPct}% | Break% Filter: ${breakFilterText}\`${rt}\n\n`;

  if (!rows.length) {
    return header + "_Tidak ada yang memenuhi kriteria._\n\n" + `Last Update: \`${nowLocalStr()}\``;
  }

  const lines = [
    "*Rank | Symbol | Streak | Price | Grow | DistMA | Break% | Status*",
    "────────────────────────────────────────────────────────────",
  ];

  for (let i = 0; i < rows.slice(0, CFG.topListN).length; i++) {
    const r = rows[i];
    const price = prices.get(r.symbol) ?? r.price;
    const liveGrow = calcGrow(price, r.startOpen);
    const liveDist = calcDistanceToMa(price, r.ma);
    const breakOk = CFG.minBreakPctForBuy <= 0 || r.breakPct >= CFG.minBreakPctForBuy;

    let status = "WAIT BUY MA";
    if (!breakOk) status = "WAIT BREAK%";
    else if (isValidNumber(price) && isValidNumber(r.ma) && liveDist <= CFG.maxDistanceToMaPct && price > r.ma) status = "BUY";

    lines.push(
      `${String(i + 1).padStart(2, "0")}. \`${String(r.symbol).padEnd(12, " ")}\` | ${String(r.streak).padStart(2, " ")}x | ` +
      `\`${fmtPrice(price)}\` | \`${fmtPct(liveGrow)}\``
    );
  }

  return header + lines.join("\n") + "\n\n" + `Last Update: \`${nowLocalStr()}\``;
}

function cutSymbol(s, length = 14) {
  const str = String(s);
  if (str.length <= length) return str;
  return str.slice(0, length - 2) + "..";
}

function fmtCd(nextMs) {
  const n = Number(nextMs);
  if (!n) return "--:--:--";
  let delta = n - Date.now();
  if (delta < 0) delta = CFG.resetAfterMs;
  const sec = Math.floor(delta / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function biasIcon(fr) {
  const n = Number(fr);
  if (n > 0) return "🔴 Short";
  if (n < 0) return "🟢 Long";
  return "⚪ Neutral";
}

function buildFundingText(rows) {
  const title = "📊 Binance Futures — USDT-M Funding Screener";
  const scope = "Scope: All USDT (TRADING)";
  const filt =
    `Rule : |fund|≥${CFG.fundingThreshold.toFixed(2)}% ` +
    `OR (CD<1h AND |fund|≥${CFG.fundingThresholdHour.toFixed(2)}%) • sort |fund| desc`;
  const legend = "Legend: 🟢 fund(−)=Long paid • 🔴 fund(+)=Short paid";
  const hdr = `${title}\n${scope}\n${filt}\n${legend}\n`;

  if (!rows.length) {
    return hdr + "\nTidak ada data.\n\n" + `Updated at: ${nowLocalStr()}`;
  }

  const LW = 14;
  const W_FUND = 7;
  const W_CHG = 7;
  const W_OFF = 7;
  const W_PRICE = 10;

  const rightHdr = `${"FUND".padStart(W_FUND)} ${"Δ1D".padStart(W_CHG)} ${"OFF_H".padStart(W_OFF)} ${"PRICE".padStart(W_PRICE)}`;
  const sepHdr = `${"-".repeat(LW)} ${"-".repeat(W_FUND)} ${"-".repeat(W_CHG)} ${"-".repeat(W_OFF)} ${"-".repeat(W_PRICE)}`;

  const lines = [
    "```",
    `${"SYMBOL".padEnd(LW)} ${rightHdr}`,
    sepHdr,
  ];

  for (const r of rows) {
    const sym = cutSymbol(r.symbol, LW);
    const fr = fmtPct(r.fr);
    const chg = fmtPct(r.chg);
    const offm = fmtPct(-Math.abs(Number(r.off || 0)));
    const price = fmtFundingPrice(r.price);
    const cd = fmtCd(r.next);
    const side = biasIcon(r.fr);
    const trend = r.trend || "SIDE";

    const line1 =
      `${sym.padEnd(LW)} ${fr.padStart(W_FUND)} ${chg.padStart(W_CHG)} ${offm.padStart(W_OFF)} ${price.padStart(W_PRICE)}`;
    const line2 = `${side} (${trend})`;
    const line3 = `${cd.padEnd(LW)}`;
    const line4 = "";

    lines.push(line1, line2, line3, line4);
  }

  if (lines[lines.length - 1] === "") lines.pop();
  lines.push("```");
  lines.push(`Updated at: ${nowLocalStr()}`);
  return hdr + "\n" + lines.join("\n");
}

function applyLiveToTf(tf) {
  const tfState = state.tfs[tf];
  if (!tfState) return;

  const prices = new Map();
  const rows = [];

  for (const base of tfState.rowsBase) {
    const ticker = state.tickerMap.get(base.symbol);
    const funding = state.fundingMap.get(base.symbol);
    const price = Number.isFinite(Number(ticker?.price)) ? Number(ticker.price) : Number(base.price);
    const grow = calcGrow(price, base.startOpen);
    const distance = calcDistanceToMa(price, base.ma);
    const [decision, reasons] = decisionText(base.streak, grow, distance, price, base.ma, base.breakPct);

    prices.set(base.symbol, price);

    rows.push({
      ...base,
      price,
      grow,
      distance,
      status: decision,
      reasons,
      funding: funding ? funding.funding : base.funding ?? null,
      countdown: funding ? fmtCd(funding.nextFundingTime) : base.countdown ?? "--:--:--",
      nextFundingTime: funding ? funding.nextFundingTime : base.nextFundingTime ?? null,
      live: Boolean(ticker || funding),
    });
  }

  rows.sort((a, b) => (
    (Number(b.grow) - Number(a.grow)) ||
    (Number(b.breakPct) - Number(a.breakPct)) ||
    (Number(b.streak) - Number(a.streak)) ||
    (Number(b.price) - Number(a.price))
  ));

  tfState.rowsLive = rows.slice(0, CFG.topListN).map((r, i) => ({
    rank: i + 1,
    ...roundRow(r),
  }));

  tfState.text = buildListMessage(tf, rows, prices, true);
}

function roundN(x, d = 4) {
  const n = Number(x);
  if (!Number.isFinite(n)) return null;
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

function roundRow(r) {
  return {
    ...r,
    price: roundN(r.price, 8),
    grow: roundN(r.grow, 4),
    ma: roundN(r.ma, 8),
    distance: roundN(r.distance, 4),
    breakPct: roundN(r.breakPct, 2),
    startOpen: roundN(r.startOpen, 8),
    funding: r.funding === null || r.funding === undefined ? null : roundN(r.funding, 4),
  };
}

async function binanceGet(pathname, params = {}, timeoutMs = 20000) {
  const url = new URL(BINANCE_FAPI + pathname);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }

  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      headers: {
        "accept": "application/json",
        "user-agent": "Mozilla/5.0 PinnedTelegramWorker/11.0",
      },
      signal: controller.signal,
    });

    const text = await res.text();

    if (!res.ok) {
      const err = new Error(`Binance HTTP ${res.status}: ${text.slice(0, 260)}`);
      err.status = res.status;
      err.retryAfter = res.headers.get("Retry-After");
      throw err;
    }

    return JSON.parse(text);
  } finally {
    clearTimeout(t);
  }
}

async function fetchUniverse() {
  const data = await binanceGet("/fapi/v1/exchangeInfo", {}, 20000);
  const symbols = data?.symbols || [];

  return symbols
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

async function fetchFundingUniverse() {
  // Funding.py tidak membatasi contractType, tapi untuk web ini tetap USDT trading dari exchangeInfo.
  const data = await binanceGet("/fapi/v1/exchangeInfo", {}, 20000);
  const symbols = data?.symbols || [];
  return symbols
    .filter((s) => s && s.quoteAsset === "USDT" && s.status === "TRADING")
    .map((s) => s.symbol)
    .sort();
}

async function fetchKlines(symbol, tf, limit = CFG.klineLimit) {
  const raw = await binanceGet("/fapi/v1/klines", { symbol, interval: tf, limit }, 20000);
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

function enqueueScan(tf, reason = "") {
  if (!state.tfs[tf]) return;
  if (state.scanQueueSet.has(tf) || state.tfs[tf].isScanning) return;
  state.scanQueue.push(tf);
  state.scanQueueSet.add(tf);
  state.tfs[tf].queued = true;
  console.log(`📥 Queue scan ${tf}${reason ? " | " + reason : ""}`);
}

async function scanTf(tf) {
  const tfState = state.tfs[tf];
  if (!tfState || tfState.isScanning) return;

  tfState.isScanning = true;
  tfState.queued = false;

  const started = Date.now();
  console.log(`\n🔎 Scan mulai TF=${tf} | ${nowLocalStr()}`);

  try {
    if (!state.universe.length) {
      tfState.progress = {
        tf,
        status: "FETCH_UNIVERSE",
        scanned: 0,
        total: 0,
        current: "",
        startedAt: new Date(started).toISOString(),
        finishedAt: null,
      };
      writePinned();

      state.universe = await fetchUniverse();
      console.log(`✅ Universe ${state.universe.length} symbols`);
    }

    tfState.progress = {
      tf,
      status: "SCANNING",
      scanned: 0,
      total: state.universe.length,
      current: "",
      startedAt: new Date(started).toISOString(),
      finishedAt: null,
    };
    writePinned();

    let lastProgressWrite = 0;

    const results = await mapLimit(state.universe, CFG.scanConcurrency, async (symbol) => {
      tfState.progress.current = symbol;

      try {
        const candles = await fetchKlines(symbol, tf, CFG.klineLimit);
        const r = computeStreakAndMa(candles);

        if (!r || !isValidNumber(r.ma) || !isValidNumber(r.lastPrice)) return null;

        const breakOk = CFG.minBreakPctForBuy <= 0 || r.breakPct >= CFG.minBreakPctForBuy;
        const [decision, reasons] = decisionText(r.streak, r.grow, r.distance, r.lastPrice, r.ma, r.breakPct);

        if (r.streak < CFG.minStreakList || r.grow < CFG.minGrowPct) return null;

        return {
          symbol,
          streak: r.streak,
          price: r.lastPrice,
          grow: r.grow,
          startOpen: r.startOpen,
          ma: r.ma,
          distance: r.distance,
          breakPct: r.breakPct,
          sl: calcSl(r.ma),
          lastCloseTs: r.lastCt,
          status: decision,
          reasons,
          breakOk,
        };
      } finally {
        tfState.progress.scanned += 1;
        const now = Date.now();
        if (now - lastProgressWrite >= 1000) {
          lastProgressWrite = now;
          writePinned();
        }
      }
    });

    const candidates = results
      .filter((r) => r && !r.__error)
      .sort((a, b) => (
        (Number(b.grow) - Number(a.grow)) ||
        (Number(b.breakPct) - Number(a.breakPct)) ||
        (Number(b.streak) - Number(a.streak)) ||
        (Number(b.price) - Number(a.price))
      ));

    tfState.rowsBase = candidates.slice(0, CFG.topListN * 2).map(roundRow);
    tfState.lastScanAt = nowIso();
    tfState.lastError = "";
    tfState.progress = {
      ...tfState.progress,
      status: "DONE",
      scanned: state.universe.length,
      total: state.universe.length,
      current: "",
      finishedAt: nowIso(),
    };

    applyLiveToTf(tf);
    writePinned();

    const errors = results.filter((r) => r?.__error);
    if (errors.length) {
      console.log(`⚠️ ${tf} errors sample ${errors.length}: ${errors.slice(0, 4).map((e) => `${e.item}: ${e.error}`).join(" | ")}`);
    }

    console.log(`✅ Scan selesai TF=${tf} | rows=${tfState.rowsLive.length} | ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (err) {
    tfState.lastError = String(err?.message || err);
    tfState.progress = {
      ...tfState.progress,
      status: "ERROR",
      current: "",
      finishedAt: nowIso(),
    };

    console.log(`❌ Scan ${tf} error: ${tfState.lastError}`);

    if (err?.status === 418 || err?.status === 429) {
      const wait = Number(err.retryAfter || CFG.retry429Sec);
      console.log(`⏳ Rate limit ${err.status}, sleep ${wait}s`);
      await sleep(wait * 1000);
    }

    writePinned();
  } finally {
    tfState.isScanning = false;
  }
}

async function scanQueueLoop() {
  while (true) {
    const tf = state.scanQueue.shift();
    if (tf) {
      state.scanQueueSet.delete(tf);
      await scanTf(tf);
    } else {
      await sleep(500);
    }
  }
}

function schedulerLoop() {
  const buckets = new Map();

  for (const tf of CFG.scanTfs) {
    buckets.set(tf, Math.floor(Date.now() / tfToMs(tf)));
    enqueueScan(tf, "startup");
  }

  setInterval(() => {
    const now = Date.now();
    for (const tf of CFG.scanTfs) {
      const tfMs = tfToMs(tf);
      const bucket = Math.floor(now / tfMs);
      const last = buckets.get(tf);

      if (bucket !== last && (now % tfMs) > 2500) {
        buckets.set(tf, bucket);
        enqueueScan(tf, "candle close");
      }
    }
  }, 1000);

  setInterval(() => {
    for (const tf of CFG.scanTfs) enqueueScan(tf, "interval");
  }, CFG.fullScanIntervalSec * 1000);
}

async function updateFundingPinned() {
  const started = Date.now();
  const fundingState = state.funding;

  try {
    fundingState.progress = {
      status: "FETCHING",
      scanned: 0,
      total: 0,
      current: "",
      startedAt: nowIso(),
      finishedAt: null,
    };
    writePinned();

    const [prem, tick] = await Promise.all([
      binanceGet("/fapi/v1/premiumIndex", {}, 20000),
      binanceGet("/fapi/v1/ticker/24hr", {}, 20000),
    ]);

    const symbolSet = new Set(state.universe.length ? state.universe : await fetchUniverse());

    const tmap = new Map();
    if (Array.isArray(tick)) {
      for (const t of tick) {
        if (symbolSet.has(t.symbol)) tmap.set(t.symbol, t);
      }
    }

    const nowMs = Date.now();
    const rows = [];

    if (Array.isArray(prem)) {
      for (const p of prem) {
        const sym = p.symbol;
        const t = tmap.get(sym);
        if (!t) continue;

        try {
          const fr = Number(p.lastFundingRate || 0) * 100;
          const chg = Number(t.priceChangePercent || 0);
          const high = Number(t.highPrice || 0);
          const last = Number(t.lastPrice || 0);
          const off = high > 0 ? ((high - last) / high) * 100 : 0;
          const next = Number(p.nextFundingTime || 0);
          const absFr = Math.abs(fr);
          const deltaMs = next ? next - nowMs : 0;

          if (absFr >= CFG.fundingThreshold || (deltaMs > 0 && deltaMs < CFG.nearFundingMs && absFr >= CFG.fundingThresholdHour)) {
            rows.push({ symbol: sym, fr, chg, off, price: last, next });
          }
        } catch {}
      }
    }

    rows.sort((a, b) => Math.abs(b.fr) - Math.abs(a.fr));
    const top = rows.slice(0, CFG.fundingTopK);

    fundingState.progress.total = top.length;
    fundingState.progress.scanned = 0;

    const withTrend = await mapLimit(top, Math.min(CFG.scanConcurrency, 8), async (row) => {
      fundingState.progress.current = row.symbol;
      fundingState.progress.scanned += 1;

      try {
        const candles = await fetchKlines(row.symbol, "5m", 50);
        row.trend = calcFundingTrend(candles);
      } catch {
        row.trend = "SIDE";
      }

      return row;
    });

    const finalRows = withTrend
      .filter((r) => r && !r.__error)
      .sort((a, b) => {
        const priority = { UP: 2, SIDE: 1, DOWN: 0 };
        return (priority[b.trend] || 0) - (priority[a.trend] || 0) || Math.abs(b.fr) - Math.abs(a.fr);
      })
      .slice(0, CFG.fundingTopK);

    fundingState.rows = finalRows.map((r, i) => ({ rank: i + 1, ...r, countdown: fmtCd(r.next) }));
    fundingState.text = buildFundingText(finalRows);
    fundingState.updatedAt = nowIso();
    fundingState.lastError = "";
    fundingState.progress = {
      status: "DONE",
      scanned: finalRows.length,
      total: finalRows.length,
      current: "",
      startedAt: new Date(started).toISOString(),
      finishedAt: nowIso(),
    };

    writePinned();
    console.log(`✅ Funding pinned update | rows=${finalRows.length} | ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (err) {
    fundingState.lastError = String(err?.message || err);
    fundingState.progress = {
      ...fundingState.progress,
      status: "ERROR",
      current: "",
      finishedAt: nowIso(),
    };
    fundingState.text = buildFundingText(fundingState.rows || []);
    writePinned();
    console.log("❌ Funding update error:", fundingState.lastError);
  }
}

function calcFundingTrend(candles) {
  if (!Array.isArray(candles) || candles.length < 40) return "SIDE";

  const closes = candles.map((c) => Number(c.close));
  const highs = candles.map((c) => Number(c.high));
  const lows = candles.map((c) => Number(c.low));

  const last30 = closes.slice(-30);
  const ma30 = last30.reduce((a, b) => a + b, 0) / 30;

  const last10High = highs.slice(-10);
  const last10Low = lows.slice(-10);
  const last10Close = closes.slice(-10);

  const touched = last10Low.some((low, i) => low <= ma30 && ma30 <= last10High[i]);
  if (touched) return "SIDE";

  if (last10Close.every((c) => c > ma30)) return "UP";
  if (last10Close.every((c) => c < ma30)) return "DOWN";
  return "SIDE";
}

function fundingLoop() {
  updateFundingPinned();
  setInterval(updateFundingPinned, CFG.fundingUpdateSec * 1000);
}

function connectTickerWs() {
  let ws;
  let stopped = false;

  function open() {
    console.log("🔌 WS price !ticker@arr");
    ws = new WebSocket("wss://fstream.binance.com/ws/!ticker@arr");

    ws.on("open", () => console.log("✅ WS price live"));

    ws.on("message", (raw) => {
      try {
        const arr = JSON.parse(raw.toString());
        if (!Array.isArray(arr)) return;

        for (const item of arr) {
          const symbol = item.s;
          if (!symbol || !symbol.endsWith("USDT") || symbol.includes("_")) continue;

          const price = Number(item.c);
          if (!Number.isFinite(price)) continue;

          state.tickerMap.set(symbol, {
            symbol,
            price,
            change24h: Number(item.P || 0),
            quoteVolume: Number(item.q || 0),
          });
        }
      } catch {}
    });

    ws.on("error", () => {
      try { ws.close(); } catch {}
    });

    ws.on("close", () => {
      if (!stopped) {
        console.log("♻️ WS price reconnect");
        setTimeout(open, 2500);
      }
    });
  }

  open();
}

function connectFundingWs() {
  let ws;
  let stopped = false;

  function open() {
    console.log("🔌 WS funding !markPrice@arr@1s");
    ws = new WebSocket("wss://fstream.binance.com/ws/!markPrice@arr@1s");

    ws.on("open", () => console.log("✅ WS funding live"));

    ws.on("message", (raw) => {
      try {
        const arr = JSON.parse(raw.toString());
        if (!Array.isArray(arr)) return;

        for (const item of arr) {
          const symbol = item.s;
          if (!symbol || !symbol.endsWith("USDT") || symbol.includes("_")) continue;

          state.fundingMap.set(symbol, {
            symbol,
            funding: Number(item.r || 0) * 100,
            markPrice: Number(item.p || 0),
            indexPrice: Number(item.i || 0),
            nextFundingTime: Number(item.T || 0),
          });
        }
      } catch {}
    });

    ws.on("error", () => {
      try { ws.close(); } catch {}
    });

    ws.on("close", () => {
      if (!stopped) {
        console.log("♻️ WS funding reconnect");
        setTimeout(open, 2500);
      }
    });
  }

  open();
}

function writePinned() {
  for (const tf of CFG.scanTfs) {
    applyLiveToTf(tf);
  }

  const tfsPayload = {};
  for (const tf of CFG.scanTfs) {
    const tfState = state.tfs[tf];
    tfsPayload[tf] = {
      tf,
      text: tfState.text || buildListMessage(tf, [], new Map(), false),
      rows: tfState.rowsLive,
      lastScanAt: tfState.lastScanAt,
      error: tfState.lastError,
      progress: tfState.progress,
    };
  }

  const payload = {
    ok: true,
    mode: "pinned-telegram-message",
    updatedAt: nowIso(),
    selectedTf: CFG.defaultTf,
    tfs: tfsPayload,
    funding: {
      text: state.funding.text,
      rows: state.funding.rows,
      updatedAt: state.funding.updatedAt,
      error: state.funding.lastError,
      progress: state.funding.progress,
    },
    meta: {
      source: "worker/pinned-worker.mjs",
      concept: "Web screen = pinned Telegram message that is edited repeatedly",
      scanTfs: CFG.scanTfs,
      defaultTf: CFG.defaultTf,
      universe: state.universe.length,
      topListN: CFG.topListN,
      minStreakList: CFG.minStreakList,
      minGrowPct: CFG.minGrowPct,
      maxDistanceToMaPct: CFG.maxDistanceToMaPct,
      maLen: CFG.maLen,
      klineLimit: CFG.klineLimit,
      scanConcurrency: CFG.scanConcurrency,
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

function realtimeWriterLoop() {
  writePinned();
  setInterval(() => writePinned(), CFG.realtimeWriteSec * 1000);
}

async function main() {
  console.log("🚀 Pinned Telegram Message Worker started");
  console.log(CFG);

  connectTickerWs();
  connectFundingWs();

  // Initial loading text
  writePinned();

  scanQueueLoop();
  schedulerLoop();
  fundingLoop();
  realtimeWriterLoop();

  await new Promise(() => {});
}

process.on("SIGINT", () => {
  console.log("\nBye 👋");
  process.exit(0);
});

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
