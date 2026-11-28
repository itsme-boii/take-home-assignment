import type { ExtractionStatus, Failure, ReviewState, ValueChange } from "./api.js";
import type { DocumentType } from "./fields.js";

/** Types for the developer dashboard, which is read-only and off unless DEV_DASHBOARD is true. */
export const STAND_IN_MARKER = "stand-in";

export type DevStepKey =
  | "upload"
  | "queue"
  | "claim"
  | "read"
  | "prompt"
  | "reply"
  | "check"
  | "save"
  | "compare"
  | "review";

/** "stopped" means the step will never run: the version was replaced, withdrawn or made read-only. */
export type DevStepState = "done" | "active" | "waiting" | "failed" | "stopped";

export interface DevStep {
  key: DevStepKey;
  state: DevStepState;
}

export interface DevRun {
  id: string;
  documentId: string;
  documentTitle: string;
  documentType: DocumentType;
  versionNumber: number;
  attemptNumber: number;
  status: ExtractionStatus;
  failure: Failure | null;
  claimCount: number;
  model: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface QueueCounts {
  waiting: number;
  active: number;
  delayed: number;
}

export interface DevOverview {
  stored: { documents: number; versions: number; values: number; reviews: number };
  runCounts: Record<ExtractionStatus, number>;
  /** Null when Redis cannot be reached. */
  queue: QueueCounts | null;
  runs: DevRun[];
}

export interface DevField {
  fieldKey: string;
  value: string | null;
  evidenceQuote: string | null;
  gapReason: string | null;
  change: ValueChange;
  comparedWithVersion: number | null;
  reviewState: ReviewState;
  carriedOver: boolean;
}

export interface DevRunDetail extends DevRun {
  fileSizeBytes: number;
  fileHash: string;
  parsedText: string | null;
  prompt: string | null;
  rawResponse: string | null;
  startedAt: string | null;
  /** Time before an unfinished run may be taken over. Null unless the run is extracting. */
  leaseSecondsLeft: number | null;
  fields: DevField[];
  steps: DevStep[];
}
