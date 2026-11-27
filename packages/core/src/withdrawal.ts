import type { Database } from "@document-review/database";
import { DomainError, notFound } from "./errors.js";
import { stopExtraction, withDocumentLock } from "./shared.js";

/**
 * Takes a wrong upload out of use without deleting anything. The version before it becomes current
 * again, with its reviews, and later uploads are compared with that one. Only the current version
 * can be withdrawn, because later versions were compared with, and may have copied reviews from,
 * earlier ones. Repeating the request changes nothing.
 */
export async function withdrawVersion(db: Database, documentId: string, versionNumber: number) {
  await withDocumentLock(db, documentId, async (tx) => {
    const target = await tx.documentVersion.findUnique({
      where: { documentId_versionNumber: { documentId, versionNumber } },
      select: { id: true, withdrawnAt: true },
    });
    if (!target) throw notFound("Version");
    if (target.withdrawnAt) return;

    const [current, previous] = await tx.documentVersion.findMany({
      where: { documentId, withdrawnAt: null },
      orderBy: { versionNumber: "desc" },
      take: 2,
      select: { id: true, failureCode: true },
    });
    if (current?.id !== target.id) {
      throw new DomainError(
        "conflict",
        "NOT_LATEST_VERSION",
        "Only the current version can be withdrawn. Withdraw the newer versions first.",
      );
    }
    if (!previous) {
      throw new DomainError(
        "conflict",
        "NO_EARLIER_VERSION",
        "There is no earlier version to return to, so this one cannot be withdrawn.",
      );
    }

    await stopExtraction(tx, [target.id], "WITHDRAWN", "Withdrawn before extraction finished.");
    await tx.documentVersion.update({
      where: { id: target.id },
      data: { withdrawnAt: new Date() },
    });
    if (previous.failureCode === "SUPERSEDED") {
      await tx.documentVersion.update({
        where: { id: previous.id },
        data: {
          failureMessage: "The version that replaced this one was withdrawn. Retry to extract it.",
        },
      });
    }
    await tx.document.update({ where: { id: documentId }, data: { updatedAt: new Date() } });
  });
}
