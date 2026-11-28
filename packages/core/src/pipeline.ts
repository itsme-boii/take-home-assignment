import { randomUUID } from "node:crypto";
import { EXPECTED_FIELDS } from "@document-review/contracts";
import type { Database, FailureCode } from "@document-review/database";
import {
  buildPrompt,
  ExtractionError,
  isEvidenceUnchanged,
  type LlmClient,
  parsePdf,
  parseResponse,
  type ValidatedField,
  validateFields,
} from "@document-review/extraction";
import { toApiType, withDocumentLock } from "./shared.js";

export interface PipelineOptions {
  leaseMs: number;
  /** How many times a run may be claimed before repeated crashes turn into a visible failure. */
  maxClaims: number;
  /** Called after a change to a document's status or values is committed. */
  onChange?: (documentId: string) => void;
}

export type RunOutcome = "extracted" | "failed" | "skipped" | "discarded";

interface Claim {
  runId: string;
  token: string;
  documentId: string;
  versionId: string;
}

/**
 * Processes a run at most once to completion. Delivery may repeat: only the holder of the current
 * lease token can write results. Infrastructure errors are thrown on purpose, leaving the lease to
 * expire so the reconciler retries; only document and model errors mark the run as failed.
 */
export async function processRun(
  db: Database,
  llm: LlmClient,
  runId: string,
  options: PipelineOptions,
): Promise<RunOutcome> {
  const claim = await claimRun(db, runId, options);
  if (!claim) return "skipped";
  const changed = () => options.onChange?.(claim.documentId);
  changed();

  const heartbeat = setInterval(() => {
    renewLease(db, claim, options.leaseMs).catch((error) =>
      console.error(`Could not renew the lease for run ${claim.runId}`, error),
    );
  }, options.leaseMs / 3);

  try {
    const outcome = await extract(db, llm, claim);
    if (outcome === "extracted") changed();
    return outcome;
  } catch (error) {
    if (!(error instanceof ExtractionError)) throw error;
    if (!(await failRun(db, claim, error.code, error.message))) return "discarded";
    changed();
    return "failed";
  } finally {
    clearInterval(heartbeat);
  }
}

async function claimRun(
  db: Database,
  runId: string,
  { leaseMs, maxClaims }: PipelineOptions,
): Promise<Claim | null> {
  const run = await db.extractionRun.findUnique({
    where: { id: runId },
    select: { versionId: true, version: { select: { documentId: true } } },
  });
  if (!run) return null;
  const { versionId } = run;
  const { documentId } = run.version;

  return withDocumentLock(db, documentId, async (tx) => {
    const token = randomUUID();
    const now = new Date();
    const claimed = await tx.extractionRun.updateMany({
      where: {
        id: runId,
        claimCount: { lt: maxClaims },
        OR: [{ status: "QUEUED" }, { status: "EXTRACTING", leaseUntil: { lt: now } }],
      },
      data: {
        status: "EXTRACTING",
        leaseToken: token,
        leaseUntil: new Date(now.getTime() + leaseMs),
        claimCount: { increment: 1 },
        startedAt: now,
      },
    });
    if (claimed.count === 0) return null;
    await tx.documentVersion.update({
      where: { id: versionId },
      data: { status: "EXTRACTING" },
    });
    return { runId, token, documentId, versionId };
  });
}

const ownedBy = ({ runId, token }: Claim) =>
  ({ id: runId, leaseToken: token, status: "EXTRACTING" }) as const;

async function renewLease(db: Database, claim: Claim, leaseMs: number) {
  await db.extractionRun.updateMany({
    where: ownedBy(claim),
    data: { leaseUntil: new Date(Date.now() + leaseMs) },
  });
}

async function extract(db: Database, llm: LlmClient, claim: Claim): Promise<RunOutcome> {
  const run = await db.extractionRun.findUniqueOrThrow({
    where: { id: claim.runId },
    select: {
      rawResponse: true,
      version: {
        select: {
          fileData: true,
          parsedText: true,
          document: { select: { type: true } },
        },
      },
    },
  });
  const documentType = toApiType(run.version.document.type);

  let parsedText = run.version.parsedText;
  if (parsedText === null) {
    parsedText = await parsePdf(run.version.fileData);
    await db.documentVersion.update({
      where: { id: claim.versionId },
      data: { parsedText },
    });
  }

  // A response saved before a crash is reused, so resuming does not pay for a second LLM call.
  let rawResponse = run.rawResponse;
  if (rawResponse === null) {
    const prompt = buildPrompt(documentType, parsedText);
    const started = await db.extractionRun.updateMany({
      where: ownedBy(claim),
      data: { prompt, model: llm.model },
    });
    if (started.count === 0) return "discarded";
    rawResponse = await llm.complete({ documentType, prompt });
    const saved = await db.extractionRun.updateMany({
      where: ownedBy(claim),
      data: { rawResponse },
    });
    if (saved.count === 0) return "discarded";
  }

  const fields = validateFields(
    EXPECTED_FIELDS[documentType],
    parseResponse(rawResponse),
    parsedText,
  );
  return commitValues(db, claim, parsedText, fields);
}

/** Values, carried reviews and the status change commit together, or not at all. */
async function commitValues(
  db: Database,
  claim: Claim,
  parsedText: string,
  fields: ValidatedField[],
): Promise<RunOutcome> {
  return withDocumentLock(db, claim.documentId, async (tx) => {
    const finished = await tx.extractionRun.updateMany({
      where: ownedBy(claim),
      data: {
        status: "EXTRACTED",
        completedAt: new Date(),
        leaseToken: null,
        leaseUntil: null,
      },
    });
    if (finished.count === 0) return "discarded";

    const version = await tx.documentVersion.update({
      where: { id: claim.versionId },
      data: { status: "EXTRACTED", failureCode: null, failureMessage: null },
      select: { versionNumber: true, document: { select: { type: true } } },
    });
    // Read under the lock, so a review made while this version was extracting is carried too.
    const previous = await tx.documentVersion.findFirst({
      where: {
        documentId: claim.documentId,
        status: "EXTRACTED",
        withdrawnAt: null,
        versionNumber: { lt: version.versionNumber },
      },
      orderBy: { versionNumber: "desc" },
      select: {
        parsedText: true,
        values: {
          include: { reviews: { orderBy: { revision: "desc" }, take: 1 } },
        },
      },
    });
    const definitions = EXPECTED_FIELDS[toApiType(version.document.type)];

    for (const [position, field] of fields.entries()) {
      const before = previous?.values.find((value) => value.fieldKey === field.fieldKey);
      const definition = definitions.find((entry) => entry.field === field.fieldKey);
      const unchanged = Boolean(
        before &&
          definition &&
          previous?.parsedText &&
          isEvidenceUnchanged(
            definition.type,
            { ...before, parsedText: previous.parsedText },
            { ...field, parsedText },
          ),
      );
      const review = unchanged ? before?.reviews[0] : undefined;
      // Missing both times is not a change, but with no evidence to compare, no review is carried.
      const stillMissing = before?.value === null && field.value === null;
      await tx.extractedValue.create({
        data: {
          versionId: claim.versionId,
          extractionRunId: claim.runId,
          position,
          ...field,
          change: !before ? "NEW" : unchanged || stillMissing ? "UNCHANGED" : "CHANGED",
          previousValueId: before?.id ?? null,
          ...(review && {
            reviews: {
              create: {
                revision: 1,
                action: review.action,
                correctedValue: review.correctedValue,
                note: review.note,
                carriedFromReviewId: review.id,
              },
            },
          }),
        },
      });
    }
    return "extracted";
  });
}

async function failRun(
  db: Database,
  claim: Claim,
  failureCode: FailureCode,
  message: string,
): Promise<boolean> {
  return withDocumentLock(db, claim.documentId, async (tx) => {
    const failed = await tx.extractionRun.updateMany({
      where: ownedBy(claim),
      data: {
        status: "FAILED",
        failureCode,
        errorMessage: message,
        completedAt: new Date(),
        leaseToken: null,
        leaseUntil: null,
      },
    });
    if (failed.count === 0) return false;
    await tx.documentVersion.update({
      where: { id: claim.versionId },
      data: { status: "FAILED", failureCode, failureMessage: message },
    });
    return true;
  });
}

/**
 * Rebuilds the work list from Postgres. Runs whose lease expired are requeued or, after too many
 * claims, failed. The returned ids are every run that should have a job in Redis, which covers a
 * failed enqueue, a crashed worker and a flushed Redis alike.
 */
export async function recoverRuns(
  db: Database,
  { maxClaims, onChange }: PipelineOptions,
): Promise<string[]> {
  const expired = await db.extractionRun.findMany({
    where: { status: "EXTRACTING", leaseUntil: { lt: new Date() } },
    select: {
      id: true,
      versionId: true,
      version: { select: { documentId: true } },
    },
  });

  for (const run of expired) {
    await withDocumentLock(db, run.version.documentId, async (tx) => {
      const current = await tx.extractionRun.findFirst({
        where: {
          id: run.id,
          status: "EXTRACTING",
          leaseUntil: { lt: new Date() },
        },
        select: { claimCount: true },
      });
      if (!current) return;
      const exhausted = current.claimCount >= maxClaims;
      const message = `The worker stopped ${current.claimCount} times while extracting.`;
      await tx.extractionRun.update({
        where: { id: run.id },
        data: {
          status: exhausted ? "FAILED" : "QUEUED",
          leaseToken: null,
          leaseUntil: null,
          ...(exhausted && {
            failureCode: "WORKER_LOST",
            errorMessage: message,
            completedAt: new Date(),
          }),
        },
      });
      await tx.documentVersion.update({
        where: { id: run.versionId },
        data: exhausted
          ? {
              status: "FAILED",
              failureCode: "WORKER_LOST",
              failureMessage: message,
            }
          : { status: "QUEUED" },
      });
    });
    onChange?.(run.version.documentId);
  }

  const queued = await db.extractionRun.findMany({
    where: { status: "QUEUED" },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return queued.map((run) => run.id);
}
