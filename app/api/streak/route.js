import { getStreakRows, STREAK_DEFAULTS } from "@/lib/streak";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function parseMaxScan(value) {
  if (!value || String(value).toLowerCase() === "all") return "all";
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : "all";
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);

    const tf = searchParams.get("tf") || STREAK_DEFAULTS.tf;
    const topN = Number(searchParams.get("top") || STREAK_DEFAULTS.topN);
    const maxScanSymbols = parseMaxScan(searchParams.get("max") || process.env.MAX_SCAN_SYMBOLS || "all");

    const rows = await getStreakRows({
      tf,
      topN: Number.isFinite(topN) ? topN : STREAK_DEFAULTS.topN,
      maxScanSymbols,
    });

    return Response.json({
      ok: true,
      tf,
      count: rows.length,
      updatedAt: new Date().toISOString(),
      maxScanSymbols,
      rows,
    });
  } catch (err) {
    return Response.json(
      { ok: false, error: String(err?.message || err) },
      { status: 500 }
    );
  }
}
