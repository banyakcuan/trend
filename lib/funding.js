import { fetchPremiumIndex, fetchTicker24 } from "./binance";
import { fmtCountdown, round } from "./utils";

export const FUNDING_DEFAULTS = {
  fundingThreshold: 0.5,
  fundingThresholdHour: 0.1,
  nearFundingMs: 3600 * 1000,
  topK: 20,
};

export function fundingBias(funding) {
  const n = Number(funding);
  if (n > 0) return "SHORT_PAID";
  if (n < 0) return "LONG_PAID";
  return "NEUTRAL";
}

function trendFromRow(row) {
  const price = Number(row?.price);
  const ma = Number(row?.ma);
  if (Number.isFinite(price) && Number.isFinite(ma)) {
    if (price > ma && Number(row?.streak || 0) > 0) return "UP";
    if (price < ma) return "DOWN";
  }
  return "SIDE";
}

function trendFrom24h(change24h) {
  const n = Number(change24h || 0);
  if (n > 1) return "UP";
  if (n < -1) return "DOWN";
  return "SIDE";
}

export async function getFundingMap() {
  const [premium, ticker] = await Promise.all([fetchPremiumIndex(), fetchTicker24()]);

  const tmap = new Map();

  for (const t of ticker) {
    if (t && typeof t.symbol === "string") {
      tmap.set(t.symbol, t);
    }
  }

  const map = new Map();

  for (const p of premium) {
    const symbol = p?.symbol;

    if (!symbol || !symbol.endsWith("USDT") || !tmap.has(symbol)) {
      continue;
    }

    const t = tmap.get(symbol);

    const funding = Number(p.lastFundingRate || 0) * 100;
    const change24h = Number(t.priceChangePercent || 0);
    const high = Number(t.highPrice || 0);
    const price = Number(t.lastPrice || 0);
    const offHigh = high > 0 ? ((high - price) / high) * 100 : 0;
    const nextFundingTime = Number(p.nextFundingTime || 0);

    map.set(symbol, {
      symbol,
      funding,
      change24h,
      offHigh,
      price,
      nextFundingTime,
      countdown: fmtCountdown(nextFundingTime),
      bias: fundingBias(funding),
      trend: trendFrom24h(change24h),
    });
  }

  return map;
}

export async function enrichRowsWithFunding(rows = []) {
  const fundingMap = await getFundingMap();

  return rows.map((row) => {
    const f = fundingMap.get(row.symbol);

    return {
      ...row,
      funding: f ? round(f.funding, 4) : null,
      change24h: f ? round(f.change24h, 4) : null,
      offHigh: f ? round(f.offHigh, 4) : null,
      fundingPrice: f ? round(f.price, 8) : null,
      nextFundingTime: f ? f.nextFundingTime : null,
      countdown: f ? f.countdown : "--:--:--",
      bias: f ? f.bias : "NEUTRAL",
      // Hemat request: trend gabungan pakai MA15 dari hasil streak, bukan request klines 5m lagi.
      trend: trendFromRow(row),
    };
  });
}

export async function getTopFunding(options = {}) {
  const cfg = { ...FUNDING_DEFAULTS, ...options };
  const fundingMap = await getFundingMap();
  const now = Date.now();

  let rows = Array.from(fundingMap.values()).filter((r) => {
    const absFr = Math.abs(r.funding);
    const delta = r.nextFundingTime ? r.nextFundingTime - now : 0;

    if (absFr >= cfg.fundingThreshold) return true;
    if (delta > 0 && delta < cfg.nearFundingMs && absFr >= cfg.fundingThresholdHour) return true;
    return false;
  });

  const priority = { UP: 2, SIDE: 1, DOWN: 0 };

  rows = rows
    .map((r) => ({
      symbol: r.symbol,
      funding: round(r.funding, 4),
      change24h: round(r.change24h, 4),
      price: round(r.price, 8),
      nextFundingTime: r.nextFundingTime,
      countdown: r.countdown,
      bias: r.bias,
      trend: r.trend || trendFrom24h(r.change24h),
    }))
    .sort((a, b) => {
      return (
        priority[b.trend] - priority[a.trend] ||
        Math.abs(b.funding) - Math.abs(a.funding)
      );
    })
    .slice(0, cfg.topK);

  return rows.map((r, i) => ({ rank: i + 1, ...r }));
}
