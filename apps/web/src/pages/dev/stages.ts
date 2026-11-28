import type {
  DevRunDetail,
  DevStepKey,
  DevStepState,
  QueueCounts,
} from "@document-review/contracts";
import { isStandIn } from "./labels.js";

export type StageKey = "upload" | "queue" | "worker" | "ai" | "check" | "save" | "review";

export interface Stage {
  key: StageKey;
  title: string;
  state: DevStepState;
  /** A few words from stored data. The explanation is left to whoever is presenting. */
  fact: string;
  badge: string | null;
}

/** The ten recorded steps, grouped into the seven things worth pointing at. */
const GROUPS: [StageKey, string, DevStepKey[]][] = [
  ["upload", "Upload", ["upload"]],
  ["queue", "Redis queue", ["queue"]],
  ["worker", "Worker", ["claim", "read"]],
  ["ai", "AI", ["prompt", "reply"]],
  ["check", "Proof check", ["check"]],
  ["save", "Save & compare", ["save", "compare"]],
  ["review", "Human review", ["review"]],
];

export function toStages(run: DevRunDetail, queue: QueueCounts | null): Stage[] {
  return GROUPS.map(([key, title, keys]) => {
    const states = run.steps.filter((step) => keys.includes(step.key)).map((step) => step.state);
    const state =
      (["failed", "stopped", "active"] as const).find((wanted) => states.includes(wanted)) ??
      (states.every((entry) => entry === "done") ? "done" : "waiting");
    const redisDown = key === "queue" && !queue;
    return {
      key,
      title,
      state: redisDown ? "failed" : state,
      fact: redisDown ? "Offline" : factFor(key, state, run),
      badge: badgeFor(key, run),
    };
  });
}

function badgeFor(key: StageKey, run: DevRunDetail) {
  if (key === "worker" && run.claimCount > 1) return `↻ Recovered ×${run.claimCount - 1}`;
  if (key === "ai" && isStandIn(run.model)) return "Fake AI";
  return null;
}

function factFor(key: StageKey, state: DevStepState, run: DevRunDetail): string {
  const { fields } = run;
  if (state === "failed") return "Failed";
  if (state === "stopped") return "Stopped";
  switch (key) {
    case "upload":
      return "PDF saved";
    case "queue":
      return run.status === "queued" ? "Job waiting" : "Job sent";
    case "worker":
      if (run.status === "queued") return run.claimCount > 0 ? "Interrupted" : "Waiting";
      if (run.leaseSecondsLeft !== null) return `Lease ${run.leaseSecondsLeft}s`;
      return "PDF read";
    case "ai":
      if (state === "waiting") return "—";
      return state === "active" ? "Thinking…" : "Answered";
    case "check": {
      if (state !== "done") return "—";
      const found = fields.filter((field) => field.value !== null).length;
      return `${found} ✓  ${fields.length - found} ✗`;
    }
    case "save": {
      if (state !== "done") return "—";
      if (fields.every((field) => field.comparedWithVersion === null)) return "First version";
      return `${fields.filter((field) => field.carriedOver).length} carried over`;
    }
    case "review":
      if (run.status !== "extracted") return "—";
      return `${fields.filter((field) => field.reviewState !== "pending").length} / ${fields.length}`;
  }
}
