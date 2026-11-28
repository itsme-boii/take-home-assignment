import { type DevRun, STAND_IN_MARKER } from "@document-review/contracts";
import { TYPE_LABELS } from "../../format.js";

export const RUN_LABELS: Record<DevRun["status"], string> = {
  queued: "Waiting",
  extracting: "Reading",
  extracted: "Done",
  failed: "Failed",
};

export function runLabel({ status, failure }: Pick<DevRun, "status" | "failure">) {
  if (failure?.code === "superseded") return "Replaced";
  if (failure?.code === "withdrawn") return "Withdrawn";
  return RUN_LABELS[status];
}

/** Short enough to read at a glance. The full title is shown on hover. */
export const shortName = (run: DevRun) =>
  `${TYPE_LABELS[run.documentType]} v${run.versionNumber}${run.attemptNumber > 1 ? ` · try ${run.attemptNumber}` : ""}`;

export const isStandIn = (model: string | null) => Boolean(model?.includes(STAND_IN_MARKER));

export const clock = (date: Date | string) => new Date(date).toLocaleTimeString();
