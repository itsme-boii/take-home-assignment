import { useEffect } from "react";

/**
 * The stream may go straight to the API, because a hosting proxy can buffer or cut a long-lived
 * response. Without VITE_API_URL it goes through /api like every other request.
 */
const API_URL = import.meta.env.VITE_API_URL?.replace(/\/$/, "") || "/api";
/** Covers whatever the stream misses, such as Redis being down or a network that blocks it. */
const FALLBACK_MS = 30_000;

/** Reloads when the server says something changed. Omit `documentId` to hear about every document. */
export function useLiveUpdates(refresh: () => Promise<void>, documentId?: string) {
  useEffect(() => {
    let stopped = false;
    let running = false;
    let again = false;
    // One reload at a time, then one more if anything arrived during it. Overlapping reloads would
    // each discard the one before, so a busy document might never update.
    const reload = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      do {
        again = false;
        await refresh();
      } while (again && !stopped);
      running = false;
    };

    const query = documentId ? `?documentId=${encodeURIComponent(documentId)}` : "";
    const source = new EventSource(`${API_URL}/events${query}`);
    // Also runs after every reconnect, picking up whatever changed while disconnected.
    source.addEventListener("open", reload);
    source.addEventListener("changed", reload);
    const fallback = setInterval(() => {
      // The browser gives up for good after an error response, such as one sent during a deploy.
      if (document.visibilityState === "visible") reload();
    }, FALLBACK_MS);

    return () => {
      stopped = true;
      source.close();
      clearInterval(fallback);
    };
  }, [refresh, documentId]);
}
