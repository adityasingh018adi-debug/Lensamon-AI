"use client";
import { useCallback, useEffect, useState } from "react";
import { ApiError, api, errorMessage } from "./api";

/** Fetches a GET endpoint; `reload()` refetches. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      setData(await api<T>(path));
      setError(null); setStatus(null);
    } catch (e) {
      setError(errorMessage(e)); setStatus(e instanceof ApiError ? e.status : null);
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, status, loading, reload, setData };
}
