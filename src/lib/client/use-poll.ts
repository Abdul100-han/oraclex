"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

type PollState<T> = { url: string | null; data: T | null; error: string | null };

async function fetchJson<T>(url: string): Promise<{ data: T | null; error: string | null; keep: boolean }> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    const body = (await res.json()) as T & { ok?: boolean; error?: string; detail?: string };
    if (!res.ok || body.ok === false) return { data: null, error: body.detail ?? body.error ?? `HTTP ${res.status}`, keep: res.status !== 404 };
    return { data: body, error: null, keep: false };
  } catch (e) {
    return { data: null, error: e instanceof Error ? e.message : String(e), keep: true };
  }
}

/**
 * Poll a JSON endpoint. Pauses while the tab is hidden (public devnet RPC is
 * rate-limited) and refreshes immediately when it becomes visible again.
 * On transient errors the last good data is kept and `error` is set.
 */
export function usePoll<T>(url: string | null, intervalMs = 15_000) {
  const [state, setState] = useState<PollState<T>>({ url: null, data: null, error: null });

  const apply = useCallback(
    (u: string, r: { data: T | null; error: string | null; keep: boolean }) =>
      setState((prev) => ({
        url: u,
        data: r.data ?? (r.keep && prev.url === u ? prev.data : null),
        error: r.error,
      })),
    [],
  );

  const refresh = useCallback(async () => {
    if (!url) return;
    apply(url, await fetchJson<T>(url));
  }, [url, apply]);

  useEffect(() => {
    if (!url) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const load = () => void fetchJson<T>(url).then((r) => apply(url, r));
    const start = () => {
      if (timer === null) timer = setInterval(load, intervalMs);
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVis = () => {
      if (document.visibilityState === "visible") {
        load();
        start();
      } else stop();
    };
    load();
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [url, intervalMs, apply]);

  const current = state.url === url;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    loading: url !== null && !current,
    refresh,
  };
}

// ── shared 1 Hz wall clock (null on the server / before hydration) ──
let nowSec = 0;
let clockTimer: ReturnType<typeof setInterval> | null = null;
const clockListeners = new Set<() => void>();

function subscribeClock(cb: () => void) {
  clockListeners.add(cb);
  if (clockTimer === null) {
    nowSec = Math.floor(Date.now() / 1000);
    clockTimer = setInterval(() => {
      nowSec = Math.floor(Date.now() / 1000);
      clockListeners.forEach((l) => l());
    }, 1000);
  }
  return () => {
    clockListeners.delete(cb);
    if (clockListeners.size === 0 && clockTimer !== null) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

/** Unix seconds, ticking every second; null during prerender/hydration. */
export function useNow(): number | null {
  return useSyncExternalStore(
    subscribeClock,
    () => nowSec || (nowSec = Math.floor(Date.now() / 1000)),
    () => null,
  );
}
