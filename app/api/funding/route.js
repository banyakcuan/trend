import { getTopFunding } from "@/lib/funding";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const cache = globalThis.__FUNDING_API_CACHE__ || { at: 0, data: null };
globalThis.__FUNDING_API_CACHE__ = cache;
const CACHE_MS = Number(process.env.FUNDING_CACHE_MS || 60_000);

export async function GET() {
  if (cache.data && Date.now() - cache.at < CACHE_MS) {
    return Response.json({ ...cache.data, cache: true });
  }

  try {
    const rows = await getTopFunding();
    const data = {
      ok: true,
      updatedAt: new Date().toISOString(),
      count: rows.length,
      rows,
      meta: { cacheMs: CACHE_MS },
    };

    cache.at = Date.now();
    cache.data = data;
    return Response.json({ ...data, cache: false });
  } catch (err) {
    if (cache.data) {
      return Response.json({ ...cache.data, cache: true, stale: true, warning: String(err?.message || err) });
    }
    return Response.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
  }
}
