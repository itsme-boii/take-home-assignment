import type { ExtractedValueView, ReviewRequest } from "@document-review/contracts";
import type { Database } from "@document-review/database";
import { DomainError, notFound } from "./errors.js";
import { findReviewHead, withDocumentLock } from "./shared.js";
import { toValueView, valueInclude } from "./views.js";

/**
 * Corrections are annotations: the extraction is never edited, and reviews are append-only.
 * expectedLatestReviewId rejects double-clicks and edits made against a stale screen. A caller
 * that leaves it out gets no such check, but repeating the latest review still adds nothing.
 */
export async function reviewValue(
  db: Database,
  valueId: string,
  request: ReviewRequest,
  /** Called once the review is committed. */
  onSaved?: (documentId: string) => void,
): Promise<ExtractedValueView> {
  const target = await db.extractedValue.findUnique({
    where: { id: valueId },
    select: { version: { select: { documentId: true } } },
  });
  if (!target) throw notFound("Value");
  const { documentId } = target.version;

  const saved = await withDocumentLock(db, documentId, async (tx) => {
    const value = await tx.extractedValue.findUnique({
      where: { id: valueId },
      include: { reviews: { orderBy: { revision: "desc" }, take: 1 } },
    });
    if (!value) throw notFound("Value");
    const head = await findReviewHead(tx, documentId);
    if (head?.id !== value.versionId) {
      throw new DomainError(
        "conflict",
        "VERSION_NOT_REVIEWABLE",
        "This version is read-only. Only the latest version in use accepts reviews.",
      );
    }
    const latest = value.reviews[0];
    const expected = request.expectedLatestReviewId;
    if (expected !== undefined && (latest?.id ?? null) !== expected) {
      throw new DomainError("conflict", "STALE_REVIEW", "This value was reviewed in the meantime.");
    }
    if (request.action === "approve" && value.value === null) {
      throw new DomainError(
        "unprocessable",
        "CANNOT_APPROVE_GAP",
        "A gap has no value to approve. Supply a correction instead.",
      );
    }

    const review =
      request.action === "approve"
        ? { action: "APPROVED" as const, correctedValue: null, note: null }
        : {
            action: "CORRECTED" as const,
            correctedValue: request.correctedValue,
            note: request.note || null,
          };
    const repeated =
      expected === undefined &&
      latest?.action === review.action &&
      latest.correctedValue === review.correctedValue &&
      latest.note === review.note;
    if (!repeated) {
      await tx.valueReview.create({
        data: { valueId, revision: (latest?.revision ?? 0) + 1, ...review },
      });
    }
    return toValueView(
      await tx.extractedValue.findUniqueOrThrow({ where: { id: valueId }, include: valueInclude }),
    );
  });
  onSaved?.(documentId);
  return saved;
}
