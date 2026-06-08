"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const BINANCE_FAPI = "https://fapi.binance.com";

const CFG = {
  maLen: 15,
  klineLimit: 120,
  topListN: 15,
  minStreakList: 5,
  minGrowPct: 1.5,
  maxDistanceToMaPct: 3.0,
  useCloseBreak: true,
  minBreakPctForBuy: 0,
  scanConcurrency: 3,
  requestDelayMs: 300,
  fundingThreshold: 0.5,
  fundingThresholdHour: 0.1,
  nearFundingMs: 3600 * 1000,
  resetAfterMs: 8 * 3600 * 1000,
  fundingTopK: 20,
};

const ALL_TFS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"];

function nowLocalStr() {
  try {
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date()) + " WIB";
  } catch {
    return new Date().toLocaleString();
  }
}

const INITIAL_UPDATE_TEXT = "-";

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
  return Number.isFinite(Number(x));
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

  if (streak < CFG.minStreakList) reasons.push(`Streak \`${streak}x\`, minimal \`${CFG.minStreakList}x\``);
  if (grow < CFG.minGrowPct) reasons.push(`Grow \`${fmtPct(grow)}\`, minimal \`+${CFG.minGrowPct.toFixed(2)}%\``);
  if (!isValidNumber(price) || !isValidNumber(ma) || Number(price) <= Number(ma)) reasons.push("Harga masih di bawah / sama dengan MA");
  if (CFG.minBreakPctForBuy > 0 && breakPct < CFG.minBreakPctForBuy) reasons.push(`Break% \`${fmtBreakPct(breakPct)}\`, minimal \`${CFG.minBreakPctForBuy.toFixed(1)}%\``);

  const breakOk = CFG.minBreakPctForBuy <= 0 || breakPct >= CFG.minBreakPctForBuy;

  if (streak >= CFG.minStreakList && grow >= CFG.minGrowPct && breakOk) {
    if (isValidNumber(price) && isValidNumber(ma) && Number(price) > Number(ma) && distance <= CFG.maxDistanceToMaPct) return ["BUY NOW", []];

    if (distance > CFG.maxDistanceToMaPct) {
      reasons.push(`Harga masih jauh dari MA \`${fmtPct(distance)}\`, maksimal \`+${CFG.maxDistanceToMaPct.toFixed(2)}%\``);
      return ["WAIT FOR BUY MA", reasons];
    }
  }

  if (CFG.minBreakPctForBuy > 0 && !breakOk) return ["WAIT BREAK%", reasons];
  return ["WAIT", reasons];
}

function computeStreakAndMa(candles) {
  if (!Array.isArray(candles) || candles.length < CFG.maLen + 2) return null;

  const dfFin = candles.slice(0, -1);
  const lows = dfFin.map((c) => Number(c.low));
  const opens = dfFin.map((c) => Number(c.open));
  const closes = dfFin.map((c) => Number(c.close));
  const closeTimes = dfFin.map((c) => Number(c.closeTime || c.openTime || 0));

  const maSeries = smaSeries(closes, CFG.maLen);
  const maLast = Number(maSeries[maSeries.length - 1]);
  if (!Number.isFinite(maLast)) return null;

  let streak = 0;
  for (let i = dfFin.length - 1; i >= 0; i--) {
    if (Number.isFinite(lows[i]) && Number.isFinite(maSeries[i]) && lows[i] > maSeries[i]) streak += 1;
    else break;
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

  return { streak, ma: maLast, lastPrice, lastCt, grow: growPct, startOpen, distance: distancePct, breakPct };
}

function buildListMessage(tf, rows, prices, realtime, updatedAtText = nowLocalStr()) {
  const rt = realtime ? " | RT" : "";
  const breakFilterText = CFG.minBreakPctForBuy <= 0 ? "OFF" : `>= ${CFG.minBreakPctForBuy.toFixed(1)}%`;

  const header =
    `📌 *Top ${CFG.topListN} Streak ${tf}*\n` +
    `Filter: \`Streak ≥ ${CFG.minStreakList}x | Grow ≥ ${CFG.minGrowPct}%\`\n` +
    `Entry: \`Distance MA ≤ ${CFG.maxDistanceToMaPct}% | Break% Filter: ${breakFilterText}\`${rt}\n\n`;

  if (!rows.length) return header + "_Tidak ada yang memenuhi kriteria._\n\n" + `Last Update: \`${updatedAtText}\``;

  const lines = [
    "*Rank | Symbol | Streak | Price | Grow | DistMA | Break% | Status*",
    "────────────────────────────────────────────────────────────",
  ];

  for (let i = 0; i < rows.slice(0, CFG.topListN).length; i++) {
    const r = rows[i];
    const price = prices.get(r.symbol) ?? r.price;
    const liveGrow = calcGrow(price, r.startOpen);

    lines.push(
      `${String(i + 1).padStart(2, "0")}. \`${String(r.symbol).padEnd(12, " ")}\` | ${String(r.streak).padStart(2, " ")}x | ` +
      `\`${fmtPrice(price)}\` | \`${fmtPct(liveGrow)}\``
    );
  }

  return header + lines.join("\n") + "\n\n" + `Last Update: \`${updatedAtText}\``;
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

function cutSymbol(s, length = 14) {
  const str = String(s);
  return str.length <= length ? str : str.slice(0, length - 2) + "..";
}

function buildFundingText(rows, updatedAtText = nowLocalStr()) {
  const title = "📊 Binance Futures — USDT-M Funding Screener";
  const scope = "Scope: All USDT (TRADING)";
  const filt =
    `Rule : |fund|≥${CFG.fundingThreshold.toFixed(2)}% ` +
    `OR (CD<1h AND |fund|≥${CFG.fundingThresholdHour.toFixed(2)}%) • sort |fund| desc`;
  const legend = "Legend: 🟢 fund(−)=Long paid • 🔴 fund(+)=Short paid";
  const hdr = `${title}\n${scope}\n${filt}\n${legend}\n`;

  if (!rows.length) return hdr + "\nTidak ada data.\n\n" + `Updated at: ${updatedAtText}`;

  const LW = 14;
  const W_FUND = 7;
  const W_CHG = 7;
  const W_OFF = 7;
  const W_PRICE = 10;
  const rightHdr = `${"FUND".padStart(W_FUND)} ${"Δ1D".padStart(W_CHG)} ${"OFF_H".padStart(W_OFF)} ${"PRICE".padStart(W_PRICE)}`;
  const sepHdr = `${"-".repeat(LW)} ${"-".repeat(W_FUND)} ${"-".repeat(W_CHG)} ${"-".repeat(W_OFF)} ${"-".repeat(W_PRICE)}`;

  const lines = ["```", `${"SYMBOL".padEnd(LW)} ${rightHdr}`, sepHdr];

  for (const r of rows) {
    const sym = cutSymbol(r.symbol, LW);
    const fr = fmtPct(r.fr);
    const chg = fmtPct(r.chg);
    const offm = fmtPct(-Math.abs(Number(r.off || 0)));
    const price = fmtFundingPrice(r.price);
    const cd = fmtCd(r.next);
    const side = biasIcon(r.fr);
    const trend = r.trend || "SIDE";
    lines.push(`${sym.padEnd(LW)} ${fr.padStart(W_FUND)} ${chg.padStart(W_CHG)} ${offm.padStart(W_OFF)} ${price.padStart(W_PRICE)}`);
    lines.push(`${side} (${trend})`);
    lines.push(`${cd.padEnd(LW)}`);
    lines.push("");
  }

  if (lines[lines.length - 1] === "") lines.pop();
  lines.push("```");
  lines.push(`Updated at: ${updatedAtText}`);
  return hdr + "\n" + lines.join("\n");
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

function normalizeKline(k) {
  return {
    openTime: Number(k[0]),
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
    closeTime: Number(k[6]),
  };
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

async function fetchJson(path, params = {}) {
  const url = new URL(BINANCE_FAPI + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), { cache: "no-store" });
  const text = await res.text();
  if (!res.ok) throw new Error(`Binance HTTP ${res.status}: ${text.slice(0, 160)}`);
  return JSON.parse(text);
}

async function mapLimit(items, limit, mapper, onProgress) {
  const arr = Array.isArray(items) ? items : [];
  const out = new Array(arr.length);
  let idx = 0;
  async function worker() {
    while (idx < arr.length) {
      const current = idx++;
      const item = arr[current];
      try {
        out[current] = await mapper(item, current);
      } catch (err) {
        out[current] = { __error: true, item, error: String(err?.message || err) };
      } finally {
        onProgress?.(item, current + 1);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, arr.length || 1)) }, worker));
  return out;
}

function loadLocal(tf) {
  try {
    const raw = localStorage.getItem(`device_pinned_${tf}`);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveLocal(tf, state) {
  try {
    localStorage.setItem(`device_pinned_${tf}`, JSON.stringify({
      text: state.text,
      rows: state.rows,
      lastScanAt: state.lastScanAt,
      progress: state.progress,
    }));
  } catch {}
}

function initialTfState(tf) {
  return {
    tf,
    text: buildListMessage(tf, [], new Map(), false, INITIAL_UPDATE_TEXT),
    rows: [],
    rowsBase: [],
    lastScanAt: null,
    error: "",
    progress: {
      tf,
      status: "IDLE",
      scanned: 0,
      total: 0,
      current: "",
      startedAt: null,
      finishedAt: null,
    },
  };
}

export default function useDevicePinnedScanner(activeTf = "5m") {
  const [universe, setUniverse] = useState([]);
  const [tfs, setTfs] = useState(() => Object.fromEntries(ALL_TFS.map((tf) => [tf, initialTfState(tf)])));
  const [funding, setFunding] = useState({
    text: buildFundingText([], INITIAL_UPDATE_TEXT),
    rows: [],
    updatedAt: null,
    error: "",
    progress: { status: "IDLE", scanned: 0, total: 0, current: "" },
  });
  const [tickerStatus, setTickerStatus] = useState("CONNECTING");
  const [fundingStatus, setFundingStatus] = useState("CONNECTING");

  const tickerMapRef = useRef(new Map());
  const fundingMapRef = useRef(new Map());
  const scanningRef = useRef(false);
  const schedulerRef = useRef({});
  const activeTfRef = useRef(activeTf);

  useEffect(() => {
    activeTfRef.current = activeTf;
  }, [activeTf]);

  function applyLiveToTf(tf, stateOverride) {
    const tfState = stateOverride || tfs[tf] || initialTfState(tf);
    const rowsBase = tfState.rowsBase || [];
    const prices = new Map();
    const rows = [];

    for (const base of rowsBase) {
      const ticker = tickerMapRef.current.get(base.symbol);
      const fundingNow = fundingMapRef.current.get(base.symbol);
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
        funding: fundingNow ? fundingNow.funding : base.funding ?? null,
        countdown: fundingNow ? fmtCd(fundingNow.nextFundingTime) : base.countdown ?? "--:--:--",
        nextFundingTime: fundingNow ? fundingNow.nextFundingTime : base.nextFundingTime ?? null,
        live: Boolean(ticker || fundingNow),
      });
    }

    rows.sort((a, b) => (
      (Number(b.grow) - Number(a.grow)) ||
      (Number(b.breakPct) - Number(a.breakPct)) ||
      (Number(b.streak) - Number(a.streak)) ||
      (Number(b.price) - Number(a.price))
    ));

    const finalRows = rows.slice(0, CFG.topListN).map((r, i) => ({ rank: i + 1, ...roundRow(r) }));

    return {
      ...tfState,
      rows: finalRows,
      text: buildListMessage(tf, rows, prices, true),
    };
  }

  const refreshLive = useCallback(() => {
    setTfs((prev) => {
      const next = { ...prev };
      const tf = activeTfRef.current;
      next[tf] = applyLiveToTf(tf, prev[tf]);
      return next;
    });

    setFunding((prev) => {
      const rows = (prev.rows || []).map((r) => {
        const f = fundingMapRef.current.get(r.symbol);
        const t = tickerMapRef.current.get(r.symbol);
        return {
          ...r,
          fr: f ? f.funding : r.fr,
          price: t ? t.price : r.price,
          next: f ? f.nextFundingTime : r.next,
          countdown: f ? fmtCd(f.nextFundingTime) : r.countdown,
        };
      });
      return { ...prev, rows, text: buildFundingText(rows, nowLocalStr()) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let stopped = false;
    let priceWs;
    let fundingWs;

    function connectPrice() {
      setTickerStatus("CONNECTING");
      priceWs = new WebSocket("wss://fstream.binance.com/ws/!ticker@arr");

      priceWs.onopen = () => setTickerStatus("LIVE");
      priceWs.onmessage = (event) => {
        try {
          const arr = JSON.parse(event.data);
          if (!Array.isArray(arr)) return;
          for (const item of arr) {
            const symbol = item.s;
            if (!symbol || !symbol.endsWith("USDT") || symbol.includes("_")) continue;
            const price = Number(item.c);
            if (!Number.isFinite(price)) continue;
            tickerMapRef.current.set(symbol, {
              symbol,
              price,
              change24h: Number(item.P || 0),
              quoteVolume: Number(item.q || 0),
              high: Number(item.h || 0),
              low: Number(item.l || 0),
            });
          }
        } catch {}
      };
      priceWs.onerror = () => { try { priceWs.close(); } catch {} };
      priceWs.onclose = () => {
        if (!stopped) {
          setTickerStatus("RECONNECT");
          setTimeout(connectPrice, 2500);
        }
      };
    }

    function connectFunding() {
      setFundingStatus("CONNECTING");
      fundingWs = new WebSocket("wss://fstream.binance.com/ws/!markPrice@arr@1s");

      fundingWs.onopen = () => setFundingStatus("LIVE");
      fundingWs.onmessage = (event) => {
        try {
          const arr = JSON.parse(event.data);
          if (!Array.isArray(arr)) return;
          for (const item of arr) {
            const symbol = item.s;
            if (!symbol || !symbol.endsWith("USDT") || symbol.includes("_")) continue;
            fundingMapRef.current.set(symbol, {
              symbol,
              funding: Number(item.r || 0) * 100,
              markPrice: Number(item.p || 0),
              indexPrice: Number(item.i || 0),
              nextFundingTime: Number(item.T || 0),
            });
          }
        } catch {}
      };
      fundingWs.onerror = () => { try { fundingWs.close(); } catch {} };
      fundingWs.onclose = () => {
        if (!stopped) {
          setFundingStatus("RECONNECT");
          setTimeout(connectFunding, 2500);
        }
      };
    }

    connectPrice();
    connectFunding();

    const liveTimer = setInterval(refreshLive, 1000);

    return () => {
      stopped = true;
      clearInterval(liveTimer);
      try { priceWs?.close(); } catch {}
      try { fundingWs?.close(); } catch {}
    };
  }, [refreshLive]);

  async function loadUniverse() {
    const data = await fetchJson("/fapi/v1/exchangeInfo");
    const symbols = (data?.symbols || [])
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
    setUniverse(symbols);
    return symbols;
  }

  async function fetchKlines(symbol, tf, limit = CFG.klineLimit) {
    const raw = await fetchJson("/fapi/v1/klines", { symbol, interval: tf, limit });
    if (!Array.isArray(raw)) throw new Error(`Invalid klines ${symbol}`);
    return raw.map(normalizeKline);
  }

  const scanTf = useCallback(async (tf) => {
    if (scanningRef.current) return;
    scanningRef.current = true;

    const startedAt = new Date().toISOString();

    try {
      let symbols = universe;
      if (!symbols.length) symbols = await loadUniverse();

      setTfs((prev) => ({
        ...prev,
        [tf]: {
          ...(prev[tf] || initialTfState(tf)),
          error: "",
          progress: {
            tf,
            status: "SCANNING",
            scanned: 0,
            total: symbols.length,
            current: "",
            startedAt,
            finishedAt: null,
          },
        },
      }));

      let scanned = 0;
      let lastUi = 0;

      const results = await mapLimit(symbols, CFG.scanConcurrency, async (symbol) => {
        const candles = await fetchKlines(symbol, tf, CFG.klineLimit);
        const r = computeStreakAndMa(candles);
        await new Promise((resolve) => setTimeout(resolve, CFG.requestDelayMs));

        if (!r || !isValidNumber(r.ma) || !isValidNumber(r.lastPrice)) return null;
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
          status: decision,
          reasons,
        };
      }, CFG.scanConcurrency, (symbol) => {
        scanned += 1;
        const now = Date.now();
        if (now - lastUi > 350) {
          lastUi = now;
          setTfs((prev) => ({
            ...prev,
            [tf]: {
              ...(prev[tf] || initialTfState(tf)),
              progress: {
                ...(prev[tf]?.progress || {}),
                tf,
                status: "SCANNING",
                scanned,
                total: symbols.length,
                current: symbol,
                startedAt,
                finishedAt: null,
              },
            },
          }));
        }
      });

      const candidates = results
        .filter((r) => r && !r.__error)
        .sort((a, b) => (
          (Number(b.grow) - Number(a.grow)) ||
          (Number(b.breakPct) - Number(a.breakPct)) ||
          (Number(b.streak) - Number(a.streak)) ||
          (Number(b.price) - Number(a.price))
        ))
        .slice(0, CFG.topListN * 2)
        .map(roundRow);

      let newTfState = {
        tf,
        rowsBase: candidates,
        rows: [],
        text: "",
        lastScanAt: new Date().toISOString(),
        error: "",
        progress: {
          tf,
          status: "DONE",
          scanned: symbols.length,
          total: symbols.length,
          current: "",
          startedAt,
          finishedAt: new Date().toISOString(),
        },
      };

      newTfState = applyLiveToTf(tf, newTfState);
      saveLocal(tf, newTfState);

      setTfs((prev) => ({
        ...prev,
        [tf]: newTfState,
      }));
    } catch (err) {
      setTfs((prev) => ({
        ...prev,
        [tf]: {
          ...(prev[tf] || initialTfState(tf)),
          error: String(err?.message || err),
          progress: {
            ...(prev[tf]?.progress || {}),
            tf,
            status: "ERROR",
            current: "",
            finishedAt: new Date().toISOString(),
          },
        },
      }));
    } finally {
      scanningRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [universe]);

  async function updateFunding() {
    const startedAt = new Date().toISOString();

    try {
      setFunding((prev) => ({
        ...prev,
        progress: { status: "FETCHING", scanned: 0, total: 0, current: "", startedAt, finishedAt: null },
      }));

      let symbols = universe;
      if (!symbols.length) symbols = await loadUniverse();
      const symbolSet = new Set(symbols);

      const [prem, tick] = await Promise.all([
        fetchJson("/fapi/v1/premiumIndex"),
        fetchJson("/fapi/v1/ticker/24hr"),
      ]);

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
        }
      }

      rows.sort((a, b) => Math.abs(b.fr) - Math.abs(a.fr));
      const top = rows.slice(0, CFG.fundingTopK);

      let done = 0;
      const withTrend = await mapLimit(top, Math.min(CFG.scanConcurrency, 5), async (row) => {
        const candles = await fetchKlines(row.symbol, "5m", 50);
        row.trend = calcFundingTrend(candles);
        await new Promise((resolve) => setTimeout(resolve, CFG.requestDelayMs));
        return row;
      }, CFG.scanConcurrency, (symbol) => {
        done += 1;
        setFunding((prev) => ({
          ...prev,
          progress: { status: "TREND", scanned: done, total: top.length, current: symbol, startedAt, finishedAt: null },
        }));
      });

      const finalRows = withTrend
        .filter((r) => r && !r.__error)
        .sort((a, b) => {
          const priority = { UP: 2, SIDE: 1, DOWN: 0 };
          return (priority[b.trend] || 0) - (priority[a.trend] || 0) || Math.abs(b.fr) - Math.abs(a.fr);
        })
        .slice(0, CFG.fundingTopK)
        .map((r, i) => ({ rank: i + 1, ...r, countdown: fmtCd(r.next) }));

      setFunding({
        text: buildFundingText(finalRows, nowLocalStr()),
        rows: finalRows,
        updatedAt: new Date().toISOString(),
        error: "",
        progress: { status: "DONE", scanned: finalRows.length, total: finalRows.length, current: "", startedAt, finishedAt: new Date().toISOString() },
      });
    } catch (err) {
      setFunding((prev) => ({
        ...prev,
        text: buildFundingText(prev.rows || [], nowLocalStr()),
        error: String(err?.message || err),
        progress: { ...(prev.progress || {}), status: "ERROR", current: "", finishedAt: new Date().toISOString() },
      }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }

  useEffect(() => {
    const local = loadLocal(activeTf);
    if (local) {
      setTfs((prev) => ({
        ...prev,
        [activeTf]: {
          ...(prev[activeTf] || initialTfState(activeTf)),
          ...local,
          rowsBase: local.rowsBase || local.rows || [],
        },
      }));
    }

    if (!schedulerRef.current[activeTf]) {
      schedulerRef.current[activeTf] = { lastBucket: null };
    }

    scanTf(activeTf);

    const timer = setInterval(() => {
      const tfMs = tfToMs(activeTf);
      const bucket = Math.floor(Date.now() / tfMs);
      const s = schedulerRef.current[activeTf] || {};
      if (s.lastBucket === null) s.lastBucket = bucket;
      if (bucket !== s.lastBucket && (Date.now() % tfMs) > 2500) {
        s.lastBucket = bucket;
        schedulerRef.current[activeTf] = s;
        scanTf(activeTf);
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [activeTf, scanTf]);

  useEffect(() => {
    updateFunding();
    const timer = setInterval(updateFunding, 60_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    data: {
      ok: true,
      mode: "device-local-pinned-telegram",
      updatedAt: new Date().toISOString(),
      selectedTf: activeTf,
      tfs,
      funding,
      meta: {
        concept: "Setiap device/browser menjalankan scanner sendiri",
        scanTfs: ALL_TFS,
        universe: universe.length,
        tickerStatus,
        fundingStatus,
      },
    },
    tickerStatus,
    fundingStatus,
    rescan: () => scanTf(activeTf),
    updateFunding,
  };
}
