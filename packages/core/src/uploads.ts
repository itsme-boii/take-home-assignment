import type { DocumentType } from "@document-review/contracts";
import { type Database, Prisma } from "@document-review/database";
import { DomainError, notFound } from "./errors.js";
import { ACTIVE_STATUSES, hashFile, stopExtraction, toDbType, withDocumentLock } from "./shared.js";

export interface NewDocument {
  id?: string;
  type: DocumentType;
  title: string;
  data: Uint8Array;
}

export interface CreatedDocument {
  documentId: string;
  /** The run to enqueue, or null when this upload created no work. */
  runId: string | null;
  duplicate: boolean;
}

/**
 * Idempotent on (type, file contents). The unique constraint decides the winner, so simultaneous
 * uploads of the same PDF cannot create two documents.
 */
export async function createDocument(db: Database, input: NewDocument): Promise<CreatedDocument> {
  const fileHash = hashFile(input.data);
  const type = toDbType(input.type);
  const key = { type_originalFileHash: { type, originalFileHash: fileHash } };
  const existing = await db.document.findUnique({
    where: key,
    select: { id: true },
  });
  if (existing) return { documentId: existing.id, runId: null, duplicate: true };

  try {
    const document = await db.document.create({
      data: {
        ...(input.id && { id: input.id }),
        type,
        title: input.title,
        originalFileHash: fileHash,
        versions: {
          create: {
            versionNumber: 1,
            fileData: new Uint8Array(input.data),
            fileHash,
            extractionRuns: { create: { attemptNumber: 1 } },
          },
        },
      },
      select: {
        id: true,
        versions: { select: { extractionRuns: { select: { id: true } } } },
      },
    });
    return {
      documentId: document.id,
      runId: document.versions[0]?.extractionRuns[0]?.id ?? null,
      duplicate: false,
    };
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
      throw error;
    }
    const winner = await db.document.findUnique({
      where: key,
      select: { id: true },
    });
    if (!winner) throw error;
    return { documentId: winner.id, runId: null, duplicate: true };
  }
}

/**
 * Uploading the current file again creates nothing. An older or withdrawn file is accepted as a new
 * version, so a change that was later reversed can be recorded.
 * A new version supersedes any unfinished older one. Versions therefore finish in order, and
 * carry-over always compares against the latest version that really was extracted.
 */
export async function uploadVersion(db: Database, documentId: string, data: Uint8Array) {
  const fileHash = hashFile(data);
  return withDocumentLock(db, documentId, async (tx) => {
    const current = await tx.documentVersion.findFirstOrThrow({
      where: { documentId, withdrawnAt: null },
      orderBy: { versionNumber: "desc" },
      select: { versionNumber: true, fileHash: true },
    });
    if (current.fileHash === fileHash) {
      return {
        versionNumber: current.versionNumber,
        runId: null,
        duplicate: true,
        supersededVersions: [] as number[],
      };
    }

    // Numbered after every version, withdrawn ones included, so a number is never reused.
    const newest = await tx.documentVersion.findFirstOrThrow({
      where: { documentId },
      orderBy: { versionNumber: "desc" },
      select: { versionNumber: true },
    });
    const unfinished = await tx.documentVersion.findMany({
      where: { documentId, status: { in: [...ACTIVE_STATUSES] } },
      select: { id: true, versionNumber: true },
      orderBy: { versionNumber: "asc" },
    });
    const versionNumber = newest.versionNumber + 1;
    if (unfinished.length > 0) {
      await stopExtraction(
        tx,
        unfinished.map((version) => version.id),
        "SUPERSEDED",
        `Superseded by version ${versionNumber} before extraction finished.`,
      );
    }

    const version = await tx.documentVersion.create({
      data: {
        documentId,
        versionNumber,
        fileData: new Uint8Array(data),
        fileHash,
        extractionRuns: { create: { attemptNumber: 1 } },
      },
      select: { extractionRuns: { select: { id: true } } },
    });
    await tx.document.update({
      where: { id: documentId },
      data: { updatedAt: new Date() },
    });
    return {
      versionNumber,
      runId: version.extractionRuns[0]?.id ?? null,
      duplicate: false,
      supersededVersions: unfinished.map((entry) => entry.versionNumber),
    };
  });
}

/** Safe to repeat: while a run is active it is returned instead of a second one being created. */
export async function retryExtraction(db: Database, documentId: string, versionNumber: number) {
  return withDocumentLock(db, documentId, async (tx) => {
    const version = await tx.documentVersion.findUnique({
      where: { documentId_versionNumber: { documentId, versionNumber } },
      select: {
        id: true,
        status: true,
        failureCode: true,
        withdrawnAt: true,
        extractionRuns: {
          orderBy: { attemptNumber: "desc" },
          take: 1,
          select: { id: true, attemptNumber: true },
        },
      },
    });
    if (!version) throw notFound("Version");
    const lastRun = version.extractionRuns[0];
    if (version.withdrawnAt) {
      throw new DomainError("conflict", "WITHDRAWN", "This version was withdrawn.");
    }

    if (version.status === "QUEUED" || version.status === "EXTRACTING") {
      return { runId: lastRun?.id ?? null, created: false };
    }
    if (version.status === "EXTRACTED") {
      throw new DomainError("conflict", "ALREADY_EXTRACTED", "This version is already extracted.");
    }
    const newer = await tx.documentVersion.count({
      where: {
        documentId,
        withdrawnAt: null,
        versionNumber: { gt: versionNumber },
      },
    });
    if (newer > 0) {
      throw new DomainError("conflict", "SUPERSEDED", "A newer version replaced this one.");
    }

    const run = await tx.extractionRun.create({
      data: {
        versionId: version.id,
        attemptNumber: (lastRun?.attemptNumber ?? 0) + 1,
      },
      select: { id: true },
    });
    await tx.documentVersion.update({
      where: { id: version.id },
      data: { status: "QUEUED", failureCode: null, failureMessage: null },
    });
    return { runId: run.id, created: true };
  });
}
