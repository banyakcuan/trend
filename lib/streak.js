import { fetchTopUsdtSymbols, fetchKlines, mapLimit } from "./binance";
import { calcGrow, calcDistanceToMa, isValidNumber, round } from "./utils";

export const STREAK_DEFAULTS = {
  tf: "5m",
  maLen: 15,
  klineLimit: 120,
  topN: 30,
  minStreak: 5,
  minGrowPct: 1.5,
  maxDistanceToMaPct: 3.0,
  useCloseBreak: true,
  minBreakPctForBuy: 0.0,
  concurrency: Number(process.env.SCAN_CONCURRENCY || 2),
  maxScanSymbols: process.env.MAX_SCAN_SYMBOLS || "all",
};

function smaSeries(values, length) {
  const out = new Array(values.length).fill(null);
  let sum = 0;

  for (let i = 0; i < values.length; i++) {
    const v = Number(values[i]);
    sum += v;

    if (i >= length) {
      sum -= Number(values[i - length]);
    }

    if (i >= length - 1) {
      out[i] = sum / length;
    }
  }

  return out;
}

export function calcStreakBreakPct(klines, streak, useCloseBreak = true) {
  try {
    const dfFin = klines.slice(0, -1);

    if (streak < 2 || dfFin.length < streak) {
      return 0;
    }

    const recent = dfFin.slice(dfFin.length - streak);
    const totalCompare = recent.length - 1;

    if (totalCompare <= 0) {
      return 0;
    }

    let breakCount = 0;

    for (let i = 1; i < recent.length; i++) {
      const prevHigh = Number(recent[i - 1].high);
      const curHigh = Number(recent[i].high);
      const curClose = Number(recent[i].close);

      const isBreak = useCloseBreak ? curClose > prevHigh : curHigh > prevHigh;

      if (isBreak) {
        breakCount += 1;
      }
    }

    return (breakCount / totalCompare) * 100;
  } catch {
    return 0;
  }
}

export function decisionText({
  streak,
  grow,
  distance,
  price,
  ma,
  breakPct = 0,
  minStreak = STREAK_DEFAULTS.minStreak,
  minGrowPct = STREAK_DEFAULTS.minGrowPct,
  maxDistanceToMaPct = STREAK_DEFAULTS.maxDistanceToMaPct,
  minBreakPctForBuy = STREAK_DEFAULTS.minBreakPctForBuy,
}) {
  const reasons = [];

  if (streak < minStreak) {
    reasons.push(`Streak ${streak}x, minimal ${minStreak}x`);
  }

  if (grow < minGrowPct) {
    reasons.push(`Grow ${grow.toFixed(2)}%, minimal +${minGrowPct.toFixed(2)}%`);
  }

  if (!isValidNumber(price) || !isValidNumber(ma) || Number(price) <= Number(ma)) {
    reasons.push("Harga masih di bawah / sama dengan MA");
  }

  if (minBreakPctForBuy > 0 && breakPct < minBreakPctForBuy) {
    reasons.push(`Break% ${breakPct.toFixed(1)}%, minimal ${minBreakPctForBuy.toFixed(1)}%`);
  }

  const breakOk = minBreakPctForBuy <= 0 || breakPct >= minBreakPctForBuy;

  if (streak >= minStreak && grow >= minGrowPct && breakOk) {
    if (
      isValidNumber(price) &&
      isValidNumber(ma) &&
      Number(price) > Number(ma) &&
      distance <= maxDistanceToMaPct
    ) {
      return { status: "BUY NOW", reasons: [] };
    }

    if (distance > maxDistanceToMaPct) {
      reasons.push(`Harga masih jauh dari MA ${distance.toFixed(2)}%, maksimal +${maxDistanceToMaPct.toFixed(2)}%`);
      return { status: "WAIT FOR BUY MA", reasons };
    }
  }

  if (minBreakPctForBuy > 0 && !breakOk) {
    return { status: "WAIT BREAK%", reasons };
  }

  return { status: "WAIT", reasons };
}

export function computeStreakAndMa(klines, options = {}) {
  const cfg = { ...STREAK_DEFAULTS, ...options };

  if (!Array.isArray(klines) || klines.length < cfg.maLen + 2) {
    return null;
  }

  // 100% mengikuti bot Python: candle terakhir dibuang karena biasanya masih berjalan.
  const dfFin = klines.slice(0, -1);

  const lows = dfFin.map((k) => Number(k.low));
  const opens = dfFin.map((k) => Number(k.open));
  const closes = dfFin.map((k) => Number(k.close));
  const closeTimes = dfFin.map((k) => Number(k.closeTime));

  const ma = smaSeries(closes, cfg.maLen);
  const maLast = Number(ma[ma.length - 1]);

  if (!Number.isFinite(maLast)) {
    return null;
  }

  let streak = 0;

  for (let i = dfFin.length - 1; i >= 0; i--) {
    const low = lows[i];
    const maValue = ma[i];

    if (Number.isFinite(low) && Number.isFinite(maValue) && low > maValue) {
      streak += 1;
    } else {
      break;
    }
  }

  const lastPrice = Number(closes[closes.length - 1]);
  const lastCloseTime = Number(closeTimes[closeTimes.length - 1]);

  let startOpen = null;
  let growPct = 0;

  if (streak > 0) {
    startOpen = Number(opens[opens.length - streak]);
    growPct = calcGrow(lastPrice, startOpen);
  }

  const distancePct = calcDistanceToMa(lastPrice, maLast);
  const breakPct = calcStreakBreakPct(klines, streak, cfg.useCloseBreak);

  const decision = decisionText({
    streak,
    grow: growPct,
    distance: distancePct,
    price: lastPrice,
    ma: maLast,
    breakPct,
    minStreak: cfg.minStreak,
    minGrowPct: cfg.minGrowPct,
    maxDistanceToMaPct: cfg.maxDistanceToMaPct,
    minBreakPctForBuy: cfg.minBreakPctForBuy,
  });

  return {
    streak,
    ma: maLast,
    price: lastPrice,
    closeTime: lastCloseTime,
    grow: growPct,
    startOpen,
    distance: distancePct,
    breakPct,
    status: decision.status,
    reasons: decision.reasons,
  };
}

export async function getStreakRows(options = {}) {
  const cfg = { ...STREAK_DEFAULTS, ...options };

  const universe = await fetchTopUsdtSymbols(cfg.maxScanSymbols);

  const results = await mapLimit(universe, cfg.concurrency, async (symbol) => {
    const klines = await fetchKlines(symbol, cfg.tf, cfg.klineLimit);
    const computed = computeStreakAndMa(klines, cfg);

    if (!computed) return null;

    return {
      symbol,
      ...computed,
    };
  });

  const okRows = results.filter((r) => {
    return (
      r &&
      !r.__error &&
      r.streak >= cfg.minStreak &&
      r.grow >= cfg.minGrowPct &&
      isValidNumber(r.ma) &&
      isValidNumber(r.price)
    );
  });

  // 100% mengikuti bot: grow terbesar, Break% terbesar, streak terbesar, price terbesar.
  okRows.sort((a, b) => {
    return (
      (b.grow - a.grow) ||
      (b.breakPct - a.breakPct) ||
      (b.streak - a.streak) ||
      (b.price - a.price)
    );
  });

  const shown = okRows.slice(0, cfg.topN);

  return shown.map((r, idx) => ({
    rank: idx + 1,
    symbol: r.symbol,
    streak: r.streak,
    price: round(r.price, 8),
    grow: round(r.grow, 4),
    ma: round(r.ma, 8),
    distance: round(r.distance, 4),
    breakPct: round(r.breakPct, 2),
    startOpen: round(r.startOpen, 8),
    status: r.status,
    reasons: r.reasons,
    closeTime: r.closeTime,
  }));
}
