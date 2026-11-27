import type {
  ExtractedValueView,
  ExtractionStatus,
  FailureCode,
  PreviousValue,
  Progress,
  Review,
  VersionSummary,
} from "@document-review/contracts";
import type { Prisma } from "@document-review/database";

const latestReview = { orderBy: { revision: "desc" }, take: 1 } as const;

export const historyInclude = {
  reviews: latestReview,
  version: { select: { versionNumber: true } },
} satisfies Prisma.ExtractedValueInclude;

export const valueInclude = {
  reviews: latestReview,
  previousValue: { include: historyInclude },
} satisfies Prisma.ExtractedValueInclude;

export type HistoryRow = Prisma.ExtractedValueGetPayload<{
  include: typeof historyInclude;
}>;

export type ValueRow = Prisma.ExtractedValueGetPayload<{
  include: typeof valueInclude;
}>;

/** Never selects fileData or parsedText, which are large and rarely needed. */
export const versionSelect = {
  id: true,
  versionNumber: true,
  status: true,
  failureCode: true,
  failureMessage: true,
  withdrawnAt: true,
  createdAt: true,
} satisfies Prisma.DocumentVersionSelect;

type VersionRow = Prisma.DocumentVersionGetPayload<{
  select: typeof versionSelect;
}>;

export function toVersionSummary(
  version: VersionRow,
  currentNumber: number | undefined,
): VersionSummary {
  return {
    number: version.versionNumber,
    status: version.status.toLowerCase() as ExtractionStatus,
    failure: version.failureCode
      ? {
          code: version.failureCode.toLowerCase() as FailureCode,
          message: version.failureMessage ?? "Extraction failed.",
        }
      : null,
    // A withdrawn version is never the current one, so it is never retryable.
    retryable: version.status === "FAILED" && version.versionNumber === currentNumber,
    withdrawn: version.withdrawnAt !== null,
    createdAt: version.createdAt.toISOString(),
  };
}

function toReview(row: ValueRow["reviews"][number] | undefined): Review | null {
  if (!row) return null;
  return {
    id: row.id,
    action: row.action === "APPROVED" ? "approved" : "corrected",
    correctedValue: row.correctedValue,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
}

function toPreviousValue(row: HistoryRow): PreviousValue {
  return {
    versionNumber: row.version.versionNumber,
    value: row.value,
    evidenceQuote: row.evidenceQuote,
    gapReason: row.gapReason,
    review: toReview(row.reviews[0]),
  };
}

export function toValueView(row: ValueRow, lastReviewed?: HistoryRow): ExtractedValueView {
  const review = toReview(row.reviews[0]);
  return {
    id: row.id,
    fieldKey: row.fieldKey,
    value: row.value,
    effectiveValue: review?.correctedValue ?? row.value,
    evidenceQuote: row.evidenceQuote,
    gapReason: row.gapReason,
    reviewState: review?.action ?? "pending",
    carriedOver: Boolean(row.reviews[0]?.carriedFromReviewId),
    change: row.change.toLowerCase() as ExtractedValueView["change"],
    review,
    previous: row.previousValue ? toPreviousValue(row.previousValue) : null,
    lastReviewed: lastReviewed ? toPreviousValue(lastReviewed) : null,
  };
}

export function toProgress(versionNumber: number | null, values: ExtractedValueView[]): Progress {
  const progress: Progress = {
    versionNumber,
    total: values.length,
    pending: 0,
    approved: 0,
    corrected: 0,
    carriedOver: 0,
    gaps: 0,
  };
  for (const value of values) {
    if (value.carriedOver) progress.carriedOver++;
    else progress[value.reviewState]++;
    if (value.value === null) progress.gaps++;
  }
  return progress;
}
