"use client";

import { useEffect, useState } from "react";

export default function usePinnedMessage(refreshMs = 1000) {
  const [data, setData] = useState({
    ok: false,
    tfs: {},
    funding: { text: "", rows: [] },
    meta: {},
  });
  const [error, setError] = useState("");
  const [lastFetch, setLastFetch] = useState(0);

  async function load() {
    try {
      const res = await fetch(`/data/pinned-message.json?t=${Date.now()}`, {
        cache: "no-store",
      });

      if (!res.ok) throw new Error(`pinned-message.json HTTP ${res.status}`);

      const json = await res.json();
      setData(json);
      setError("");
      setLastFetch(Date.now());
    } catch (err) {
      setError(String(err?.message || err));
    }
  }

  useEffect(() => {
    load();
    const timer = setInterval(load, refreshMs);
    return () => clearInterval(timer);
  }, [refreshMs]);

  return { data, error, lastFetch, reload: load };
}
