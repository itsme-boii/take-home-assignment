import type { ExtractedValueView, ReviewRequest } from "@document-review/contracts";
import type { Database } from "@document-review/database";
import { DomainError, notFound } from "./errors.js";
import { findReviewHead, withDocumentLock } from "./shared.js";
import { toValueView, valueInclude } from "./views.js";

/**
 * Corrections are annotations: the extraction is never edited, and reviews are append-only.
 * expectedLatestReviewId rejects double-clicks and edits made against a stale screen.
 */
export async function reviewValue(
  db: Database,
  valueId: string,
  request: ReviewRequest,
): Promise<ExtractedValueView> {
  const target = await db.extractedValue.findUnique({
    where: { id: valueId },
    select: { version: { select: { documentId: true } } },
  });
  if (!target) throw notFound("Value");
  const { documentId } = target.version;

  return withDocumentLock(db, documentId, async (tx) => {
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
    if ((latest?.id ?? null) !== request.expectedLatestReviewId) {
      throw new DomainError("conflict", "STALE_REVIEW", "This value was reviewed in the meantime.");
    }
    if (request.action === "approve" && value.value === null) {
      throw new DomainError(
        "unprocessable",
        "CANNOT_APPROVE_GAP",
        "A gap has no value to approve. Supply a correction instead.",
      );
    }

    await tx.valueReview.create({
      data: {
        valueId,
        revision: (latest?.revision ?? 0) + 1,
        ...(request.action === "approve"
          ? { action: "APPROVED" }
          : {
              action: "CORRECTED",
              correctedValue: request.correctedValue,
              note: request.note || null,
            }),
      },
    });
    return toValueView(
      await tx.extractedValue.findUniqueOrThrow({ where: { id: valueId }, include: valueInclude }),
    );
  });
}
