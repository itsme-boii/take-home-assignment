import type {
  DevField,
  DevOverview,
  DevRun,
  DevRunDetail,
  DevStep,
  DevStepKey,
  ExtractionStatus,
  FailureCode,
  ReviewState,
  ValueChange,
} from "@document-review/contracts";
import type { Database } from "@document-review/database";
import { notFound } from "./errors.js";
import { findReviewHead, toApiType } from "./shared.js";

/** Read models for the developer dashboard. Everything here comes from stored rows. */
const RECENT_RUNS = 50;

const runSelect = {
  id: true,
  attemptNumber: true,
  status: true,
  failureCode: true,
  errorMessage: true,
  claimCount: true,
  model: true,
  createdAt: true,
  completedAt: true,
  version: {
    select: {
      versionNumber: true,
      document: { select: { id: true, title: true, type: true } },
    },
  },
} as const;

export async function getDevOverview(db: Database): Promise<Omit<DevOverview, "queue">> {
  const [documents, versions, values, reviews, grouped, runs] = await Promise.all([
    db.document.count(),
    db.documentVersion.count(),
    db.extractedValue.count(),
    db.valueReview.count(),
    db.extractionRun.groupBy({ by: ["status"], _count: { _all: true } }),
    db.extractionRun.findMany({
      select: runSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: RECENT_RUNS,
    }),
  ]);
  const runCounts = { queued: 0, extracting: 0, extracted: 0, failed: 0 };
  for (const group of grouped) {
    runCounts[group.status.toLowerCase() as ExtractionStatus] = group._count._all;
  }
  return { stored: { documents, versions, values, reviews }, runCounts, runs: runs.map(toDevRun) };
}

export async function getDevRun(db: Database, runId: string): Promise<DevRunDetail> {
  const run = await db.extractionRun.findUnique({
    where: { id: runId },
    select: {
      ...runSelect,
      versionId: true,
      prompt: true,
      rawResponse: true,
      startedAt: true,
      leaseUntil: true,
      version: {
        select: {
          ...runSelect.version.select,
          fileHash: true,
          parsedText: true,
        },
      },
      values: {
        orderBy: { position: "asc" },
        include: {
          reviews: { orderBy: { revision: "desc" }, take: 1 },
          previousValue: { select: { version: { select: { versionNumber: true } } } },
        },
      },
    },
  });
  if (!run) throw notFound("Run");

  const [head, [file]] = await Promise.all([
    findReviewHead(db, run.version.document.id),
    db.$queryRaw<{ size: number }[]>`
      SELECT octet_length("fileData") AS size FROM "DocumentVersion" WHERE "id" = ${run.versionId}`,
  ]);
  const fields: DevField[] = run.values.map((value) => {
    const review = value.reviews[0];
    return {
      fieldKey: value.fieldKey,
      value: value.value,
      evidenceQuote: value.evidenceQuote,
      gapReason: value.gapReason,
      change: value.change.toLowerCase() as ValueChange,
      comparedWithVersion: value.previousValue?.version.versionNumber ?? null,
      reviewState: (review?.action.toLowerCase() ?? "pending") as ReviewState,
      carriedOver: Boolean(review?.carriedFromReviewId),
    };
  });
  const summary = toDevRun(run);
  const leaseLeft =
    run.status === "EXTRACTING" && run.leaseUntil
      ? Math.max(0, Math.ceil((run.leaseUntil.getTime() - Date.now()) / 1000))
      : null;

  return {
    ...summary,
    fileSizeBytes: file?.size ?? 0,
    fileHash: run.version.fileHash,
    parsedText: run.version.parsedText,
    prompt: run.prompt,
    rawResponse: run.rawResponse,
    startedAt: run.startedAt?.toISOString() ?? null,
    leaseSecondsLeft: leaseLeft,
    fields,
    steps: toSteps({
      status: summary.status,
      failureCode: summary.failure?.code ?? null,
      claimCount: run.claimCount,
      hasText: run.version.parsedText !== null,
      hasPrompt: run.prompt !== null,
      hasReply: run.rawResponse !== null,
      allReviewed: fields.every((field) => field.reviewState !== "pending"),
      reviewable: head?.id === run.versionId,
    }),
  };
}

interface StepFacts {
  status: ExtractionStatus;
  failureCode: FailureCode | null;
  claimCount: number;
  hasText: boolean;
  hasPrompt: boolean;
  hasReply: boolean;
  allReviewed: boolean;
  reviewable: boolean;
}

/**
 * The first step that has not happened is where the run is now, or where it failed. Later steps
 * wait, even if an earlier attempt already left their data behind.
 */
function toSteps(facts: StepFacts): DevStep[] {
  const extracted = facts.status === "extracted";
  const happened: [DevStepKey, boolean][] = [
    ["upload", true],
    ["queue", true],
    // A queued run with claims was interrupted, so it is waiting for a worker again.
    ["claim", facts.status !== "queued" && facts.claimCount > 0],
    ["read", facts.hasText],
    ["prompt", facts.hasPrompt],
    ["reply", facts.hasReply],
    ["check", extracted],
    ["save", extracted],
    ["compare", extracted],
    ["review", extracted && facts.allReviewed],
  ];
  const next = happened.findIndex(([, done]) => !done);

  return happened.map(([key], index) => {
    if (next === -1 || index < next) return { key, state: "done" };
    if (index > next) return { key, state: "waiting" };
    if (facts.failureCode === "superseded" || facts.failureCode === "withdrawn") {
      return { key, state: "stopped" };
    }
    if (facts.status === "failed") return { key, state: "failed" };
    if (key === "review" && !facts.reviewable) return { key, state: "stopped" };
    return { key, state: "active" };
  });
}

type RunRow = {
  id: string;
  attemptNumber: number;
  status: string;
  failureCode: string | null;
  errorMessage: string | null;
  claimCount: number;
  model: string | null;
  createdAt: Date;
  completedAt: Date | null;
  version: {
    versionNumber: number;
    document: { id: string; title: string; type: Parameters<typeof toApiType>[0] };
  };
};

function toDevRun(run: RunRow): DevRun {
  const { document } = run.version;
  return {
    id: run.id,
    documentId: document.id,
    documentTitle: document.title,
    documentType: toApiType(document.type),
    versionNumber: run.version.versionNumber,
    attemptNumber: run.attemptNumber,
    status: run.status.toLowerCase() as ExtractionStatus,
    failure: run.failureCode
      ? {
          code: run.failureCode.toLowerCase() as FailureCode,
          message: run.errorMessage ?? "",
        }
      : null,
    claimCount: run.claimCount,
    model: run.model,
    createdAt: run.createdAt.toISOString(),
    completedAt: run.completedAt?.toISOString() ?? null,
  };
}
