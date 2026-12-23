import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../api/client';

/** Loads data when `deps` change, cancels stale requests, and exposes `reload` for after a change. */
export function useLoad<T>(loader: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    loader(controller.signal)
      .then(setData)
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof ApiError ? err.message : 'Cannot reach the server');
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data, error, reload };
}

export function errorText(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Cannot reach the server';
}
