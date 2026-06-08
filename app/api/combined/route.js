import { getStreakRows, STREAK_DEFAULTS } from "@/lib/streak";
import { enrichRowsWithFunding, getTopFunding } from "@/lib/funding";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const cache = globalThis.__COMBINED_API_CACHE__ || new Map();
globalThis.__COMBINED_API_CACHE__ = cache;

const COMBINED_CACHE_MS = Number(process.env.COMBINED_CACHE_MS || 300_000);

function parseMaxScan(value) {
  if (!value || String(value).toLowerCase() === "all") return "all";
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : "all";
}

function cachedResponse(key, stale = false) {
  const hit = cache.get(key);
  if (!hit) return null;

  return {
    ...hit.data,
    cache: true,
    stale,
    cacheAgeSec: Math.round((Date.now() - hit.at) / 1000),
  };
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);

  const tf = searchParams.get("tf") || STREAK_DEFAULTS.tf;
  const topN = Number(searchParams.get("top") || 40);
  const maxScanSymbols = parseMaxScan(searchParams.get("max") || process.env.MAX_SCAN_SYMBOLS || "all");

  const key = `${tf}:${topN}:${maxScanSymbols}`;
  const hit = cache.get(key);

  if (hit && Date.now() - hit.at < COMBINED_CACHE_MS) {
    return Response.json(cachedResponse(key, false));
  }

  try {
    const streakRows = await getStreakRows({
      tf,
      topN: Number.isFinite(topN) ? topN : 40,
      maxScanSymbols,
    });

    const rows = await enrichRowsWithFunding(streakRows);
    const topFunding = await getTopFunding({ topK: 20 });

    const data = {
      ok: true,
      tf,
      updatedAt: new Date().toISOString(),
      count: rows.length,
      rows,
      topFunding,
      meta: {
        columns: ["rank", "symbol", "streak", "price", "grow", "funding", "trend", "countdown"],
        refreshSec: 15,
        cacheMs: COMBINED_CACHE_MS,
        maxScanSymbols,
        note: "Revisi 3: scan semua USDT perpetual futures. Kalau Vercel timeout/418, gunakan env MAX_SCAN_SYMBOLS untuk sementara.",
      },
    };

    cache.set(key, { at: Date.now(), data });
    return Response.json({ ...data, cache: false, stale: false });
  } catch (err) {
    const stale = cachedResponse(key, true);
    if (stale) {
      return Response.json({
        ...stale,
        warning: `Binance error, pakai cache lama: ${String(err?.message || err)}`,
      });
    }

    return Response.json(
      {
        ok: false,
        error: String(err?.message || err),
        help: "Mode ini scan semua pair. Kalau Binance memberi 418/429 atau Vercel timeout, tunggu ban selesai lalu kurangi sementara via MAX_SCAN_SYMBOLS atau pakai backend VPS/cron-cache.",
      },
      { status: 500 }
    );
  }
}
