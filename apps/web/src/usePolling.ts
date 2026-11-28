import { useCallback, useEffect, useRef, useState } from "react";

const INTERVAL_MS = 2000;

/**
 * Polls only while work is in progress, and refreshes when the tab regains focus. Extraction takes
 * seconds and changes rarely, so this avoids the reconnect handling that streaming would need.
 */
export function usePolling<T>(
  load: () => Promise<T>,
  isBusy: (data: T) => boolean,
  intervalMs = INTERVAL_MS,
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const latestRequest = useRef(0);
  // refresh always uses the newest loader, even when an older render's callback calls it.
  const loader = useRef(load);
  loader.current = load;

  const refresh = useCallback(async () => {
    const id = ++latestRequest.current;
    try {
      const result = await loader.current();
      if (id !== latestRequest.current) return;
      setData(result);
      setError(undefined);
    } catch (cause) {
      if (id !== latestRequest.current) return;
      setError(cause instanceof Error ? cause.message : "Could not load.");
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new loader must trigger a reload.
  useEffect(() => {
    setData(undefined);
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      latestRequest.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [load, refresh]);

  // A failed load keeps polling, so the page recovers by itself after an API restart.
  const polling = Boolean(error) || (data !== undefined && isBusy(data));
  // Each poll waits for the one before. A fixed interval would start a new request over a slow one,
  // and since only the newest response counts, a slow server would never update the page.
  useEffect(() => {
    if (!polling) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(async () => {
        await refresh();
        if (!stopped) schedule();
      }, intervalMs);
    };
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [polling, refresh, intervalMs]);

  /**
   * Changes the data locally, ahead of the server. Loads already in flight are discarded, because
   * they started before the change and would undo it when they land.
   */
  const mutate = useCallback((update: (current: T) => T) => {
    latestRequest.current++;
    setData((current) => (current === undefined ? current : update(current)));
  }, []);

  return { data, error, refresh, mutate };
}
