import type { DevOverview, DevRun } from "@document-review/contracts";
import { useEffect, useRef, useState } from "react";
import { runLabel, shortName } from "./labels.js";

export interface Activity {
  id: number;
  at: Date;
  text: string;
  /** Which upload it was about, if any. */
  about: string | null;
  tone: "normal" | "good" | "warn";
}

type Event = Omit<Activity, "id" | "at">;
const LIMIT = 8;

function describeRun(run: DevRun, before: DevRun | undefined): Event | null {
  const about = shortName(run);
  if (!before) return { text: "New upload", about, tone: "normal" };
  if (before.status === "extracting" && run.status === "queued") {
    return { text: "Interrupted", about, tone: "warn" };
  }
  if (run.claimCount > before.claimCount && run.claimCount > 1) {
    return { text: "Picked up again", about, tone: "warn" };
  }
  if (before.status === run.status) return null;
  const tone = run.status === "extracted" ? "good" : run.status === "failed" ? "warn" : "normal";
  return { text: runLabel(run), about, tone };
}

/**
 * What this page saw change between two refreshes, oldest first. The database keeps no history of
 * interruptions, so quick changes can be missed and nothing from before the page opened is shown.
 */
export function useActivity(data: DevOverview | undefined, error: string | undefined) {
  const [activity, setActivity] = useState<Activity[]>([]);
  const previous = useRef<DevOverview>(undefined);
  const wasDown = useRef(false);
  const nextId = useRef(0);

  const add = useRef((events: Event[]) => {
    if (events.length === 0) return;
    const at = new Date();
    const entries = events.map((event) => ({ ...event, at, id: nextId.current++ }));
    setActivity((current) => [...current, ...entries].slice(-LIMIT));
  });

  useEffect(() => {
    if (!error || wasDown.current || !previous.current) return;
    wasDown.current = true;
    add.current([{ text: "App offline", about: null, tone: "warn" }]);
  }, [error]);

  useEffect(() => {
    if (!data) return;
    const before = previous.current;
    previous.current = data;
    if (!before) return;
    const events: Event[] = [];
    if (wasDown.current) events.push({ text: "App back", about: null, tone: "good" });
    wasDown.current = false;
    if (before.queue && !data.queue) {
      events.push({ text: "Redis offline", about: null, tone: "warn" });
    }
    if (!before.queue && data.queue) {
      events.push({ text: "Redis back", about: null, tone: "good" });
    }
    const known = new Map(before.runs.map((run) => [run.id, run]));
    // Runs arrive newest first; events are recorded in the order they were created.
    for (const run of [...data.runs].reverse()) {
      const event = describeRun(run, known.get(run.id));
      if (event) events.push(event);
    }
    add.current(events);
  }, [data]);

  return activity;
}
