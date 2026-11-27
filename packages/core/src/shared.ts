import { createHash } from "node:crypto";
import type { DocumentType as ApiDocumentType } from "@document-review/contracts";
import type { Database, DocumentType, FailureCode, Transaction } from "@document-review/database";
import { notFound } from "./errors.js";

export const ACTIVE_STATUSES = ["QUEUED", "EXTRACTING"] as const;

/**
 * Every state change takes this row lock first. It serializes uploads, retries, reviews and result
 * commits for one document, and the single lock order rules out deadlocks between them.
 */
export async function withDocumentLock<T>(
  db: Database,
  documentId: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<unknown[]>`
        SELECT "id" FROM "Document" WHERE "id" = ${documentId} FOR UPDATE`;
      if (rows.length === 0) throw notFound("Document");
      return work(tx);
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
}

/**
 * Ends any unfinished extraction of these versions. Clearing the lease token means a worker that is
 * still busy can no longer write a result.
 */
export async function stopExtraction(
  tx: Transaction,
  versionIds: string[],
  failureCode: FailureCode,
  message: string,
) {
  await tx.extractionRun.updateMany({
    where: { versionId: { in: versionIds }, status: { in: [...ACTIVE_STATUSES] } },
    data: {
      status: "FAILED",
      failureCode,
      errorMessage: message,
      leaseToken: null,
      leaseUntil: null,
      completedAt: new Date(),
    },
  });
  await tx.documentVersion.updateMany({
    where: { id: { in: versionIds }, status: { in: [...ACTIVE_STATUSES] } },
    data: { status: "FAILED", failureCode, failureMessage: message },
  });
}

/**
 * The review head: the newest version with values that has not been withdrawn. Only its values
 * accept reviews.
 */
export async function findReviewHead(db: Database | Transaction, documentId: string) {
  return db.documentVersion.findFirst({
    where: { documentId, status: "EXTRACTED", withdrawnAt: null },
    orderBy: { versionNumber: "desc" },
    select: { id: true, versionNumber: true },
  });
}

export const hashFile = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

export const toDbType = (type: ApiDocumentType) => type.toUpperCase() as DocumentType;
export const toApiType = (type: DocumentType) => type.toLowerCase() as ApiDocumentType;
