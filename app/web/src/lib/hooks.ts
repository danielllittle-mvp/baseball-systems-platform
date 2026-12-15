import { useCallback, useEffect, useState } from 'react';
import { RELEASE_EVENT } from './api';

/** Increments whenever a newer GOLD release is seen, so data on screen is reloaded together. */
export function useReleaseVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener(RELEASE_EVENT, bump);
    return () => window.removeEventListener(RELEASE_EVENT, bump);
  }, []);
  return version;
}

export interface AsyncState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
}

export interface AsyncResult<T> extends AsyncState<T> {
  /** Load again, for example from a "Try again" button after an error. */
  reload: () => void;
}

/**
 * Run an async loader whenever deps change, and again when a newer GOLD release is seen, so a
 * page never shows data from two releases.  Cancels stale requests so results never arrive out of order.
 */
export function useAsync<T>(load: (signal: AbortSignal) => Promise<T>, deps: unknown[]): AsyncResult<T> {
  const release = useReleaseVersion();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<AsyncState<T>>({ data: undefined, error: undefined, loading: true });
  useEffect(() => {
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, error: undefined }));
    // A superseded request must never overwrite newer results, even if its response
    // had already arrived when it was cancelled (rapid typing in a search box).
    load(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setState({ data, error: undefined, loading: false });
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted && error.name !== 'AbortError') setState({ data: undefined, error, loading: false });
      });
    return () => controller.abort();
  }, [...deps, release, attempt]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, reload };
}

/** Debounce a fast-changing value (search boxes). */
export function useDebounced<T>(value: T, ms = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}
