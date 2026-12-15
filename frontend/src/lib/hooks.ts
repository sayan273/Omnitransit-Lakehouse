"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isOffline } from "./api";

export interface ApiState<T> {
  data: T | null;
  error: unknown;
  offline: boolean;
  loading: boolean;
  reload: () => void;
}

/** Fetch on mount (and when `deps` change); optionally poll every `intervalMs`. */
export function useApi<T>(fn: () => Promise<T>, deps: unknown[] = [], intervalMs?: number): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    const run = async (first: boolean) => {
      if (first) setLoading(true);
      try {
        const d = await fnRef.current();
        if (!alive) return;
        setData(d);
        setError(null);
      } catch (e) {
        if (!alive) return;
        setError(e);
      } finally {
        if (alive && first) setLoading(false);
      }
    };
    run(true);
    const t = intervalMs ? setInterval(() => run(false), intervalMs) : null;
    return () => {
      alive = false;
      if (t) clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick, intervalMs]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, offline: isOffline(error), loading, reload };
}
