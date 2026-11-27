import { ExtractionError } from "@document-review/extraction";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  getDocument,
  getProgress,
  getVersion,
  listDocuments,
  listVersions,
  processRun,
  recoverRuns,
  retryExtraction,
  reviewValue,
  uploadVersion,
  withdrawVersion,
} from "../src/index.js";
import {
  answering,
  createInvoice,
  db,
  deferred,
  expireLease,
  extractedInvoice,
  fakeLlm,
  options,
  pdf,
  reset,
  respond,
  V2,
} from "./helpers.js";

beforeEach(reset);
afterAll(() => db.$disconnect());

const WRONG = "lease-excerpt-001.pdf";
const REVISION = "invoice-001.v2.pdf";

const valuesOf = async (documentId: string, number: number) =>
  (await getVersion(db, documentId, number)).values ?? [];

const approveAll = async (documentId: string, number: number) => {
  for (const value of await valuesOf(documentId, number)) {
    await reviewValue(db, value.id, { action: "approve", expectedLatestReviewId: null });
  }
};

const counts = async () => ({
  versions: await db.documentVersion.count(),
  runs: await db.extractionRun.count(),
  values: await db.extractedValue.count(),
  reviews: await db.valueReview.count(),
});

/** A reviewed invoice followed by a wrong file that was extracted as version 2. */
async function wrongSecondVersion() {
  const { documentId } = await extractedInvoice();
  await approveAll(documentId, 1);
  const wrong = await uploadVersion(db, documentId, pdf(WRONG));
  await processRun(db, answering({}), wrong.runId as string, options);
  return documentId;
}

/** Uploads a version and leaves its extraction paused inside the LLM call. */
async function startExtraction(documentId: string, file: string) {
  const { runId } = await uploadVersion(db, documentId, pdf(file));
  const response = deferred<void>();
  const called = deferred<void>();
  let reply = () => respond(V2);
  const llm = fakeLlm(async () => {
    called.resolve();
    await response.promise;
    return reply();
  });
  const outcome = processRun(db, llm, runId as string, options);
  await called.promise;
  return {
    runId: runId as string,
    outcome,
    succeed: () => response.resolve(),
    fail: () => {
      reply = () => {
        throw new ExtractionError("LLM_ERROR", "The request failed.");
      };
      response.resolve();
    },
  };
}

describe("withdrawing a wrong version", () => {
  it("deletes nothing and keeps the version and its reviews queryable", async () => {
    const documentId = await wrongSecondVersion();
    const gap = (await valuesOf(documentId, 2))[0];
    await reviewValue(db, gap?.id as string, {
      action: "correct",
      correctedValue: "typed on the wrong file",
      expectedLatestReviewId: null,
    });
    const before = await counts();

    await withdrawVersion(db, documentId, 2);

    expect(await counts()).toEqual(before);
    const withdrawn = await getVersion(db, documentId, 2);
    expect(withdrawn).toMatchObject({
      withdrawn: true,
      status: "extracted",
      reviewable: false,
      retryable: false,
    });
    expect(withdrawn.parsedText).toContain("Lease");
    expect(withdrawn.values?.[0]?.effectiveValue).toBe("typed on the wrong file");
  });

  it("makes the earlier version current and reviewable again, everywhere", async () => {
    const documentId = await wrongSecondVersion();
    expect((await getVersion(db, documentId, 1)).reviewable).toBe(false);

    await withdrawVersion(db, documentId, 2);

    expect(await getDocument(db, documentId)).toMatchObject({
      currentVersion: { number: 1, withdrawn: false },
      reviewableVersionNumber: 1,
    });
    expect((await getDocument(db, documentId)).values).toHaveLength(5);
    expect(await getProgress(db, documentId)).toMatchObject({ versionNumber: 1, approved: 5 });
    expect((await listDocuments(db))[0]).toMatchObject({
      currentVersion: { number: 1 },
      progress: { versionNumber: 1, approved: 5, pending: 0 },
    });
    expect((await getVersion(db, documentId, 1)).reviewable).toBe(true);
  });

  it("compares the next upload with the version before, so reviews carry over", async () => {
    const documentId = await wrongSecondVersion();
    await withdrawVersion(db, documentId, 2);

    const correct = await uploadVersion(db, documentId, pdf(REVISION));
    expect(correct.versionNumber).toBe(3);
    await processRun(db, answering(V2), correct.runId as string, options);

    const values = await valuesOf(documentId, 3);
    expect(values.filter((v) => v.carriedOver)).toHaveLength(3);
    expect(values.filter((v) => v.reviewState === "pending").map((v) => v.fieldKey)).toEqual([
      "due_date",
      "total_amount",
    ]);
    expect(values.every((v) => v.previous?.versionNumber === 1)).toBe(true);
  });

  it("refuses reviews and retries on the withdrawn version", async () => {
    const documentId = await wrongSecondVersion();
    const value = (await valuesOf(documentId, 2))[0];
    await withdrawVersion(db, documentId, 2);

    await expect(
      reviewValue(db, value?.id as string, {
        action: "correct",
        correctedValue: "x",
        expectedLatestReviewId: null,
      }),
    ).rejects.toMatchObject({ code: "VERSION_NOT_REVIEWABLE" });
    await expect(retryExtraction(db, documentId, 2)).rejects.toMatchObject({ code: "WITHDRAWN" });
  });

  it("accepts the withdrawn file again as a new version", async () => {
    const documentId = await wrongSecondVersion();
    await withdrawVersion(db, documentId, 2);
    await expect(uploadVersion(db, documentId, pdf(WRONG))).resolves.toMatchObject({
      versionNumber: 3,
      duplicate: false,
    });
  });
});

describe("withdrawal rules", () => {
  it("allows only the current version", async () => {
    const { documentId } = await extractedInvoice();
    await uploadVersion(db, documentId, pdf(REVISION));
    await uploadVersion(db, documentId, pdf(WRONG));
    await expect(withdrawVersion(db, documentId, 2)).rejects.toMatchObject({
      code: "NOT_LATEST_VERSION",
    });
  });

  it("refuses the first version, also once later ones are withdrawn", async () => {
    const { documentId } = await extractedInvoice();
    await expect(withdrawVersion(db, documentId, 1)).rejects.toMatchObject({
      code: "NO_EARLIER_VERSION",
    });
    await uploadVersion(db, documentId, pdf(REVISION));
    await withdrawVersion(db, documentId, 2);
    await expect(withdrawVersion(db, documentId, 1)).rejects.toMatchObject({
      code: "NO_EARLIER_VERSION",
    });
  });

  it("changes nothing when repeated, even at the same moment", async () => {
    const documentId = await wrongSecondVersion();
    await Promise.all(Array.from({ length: 5 }, () => withdrawVersion(db, documentId, 2)));
    const { withdrawnAt } = await db.documentVersion.findFirstOrThrow({
      where: { versionNumber: 2 },
    });
    await withdrawVersion(db, documentId, 2);

    expect(
      (await db.documentVersion.findFirstOrThrow({ where: { versionNumber: 2 } })).withdrawnAt,
    ).toEqual(withdrawnAt);
    expect((await listVersions(db, documentId)).map((v) => v.withdrawn)).toEqual([true, false]);
  });

  it("makes a version it had superseded current and retryable", async () => {
    const { documentId } = await extractedInvoice();
    await uploadVersion(db, documentId, pdf(REVISION));
    await uploadVersion(db, documentId, pdf(WRONG));

    await withdrawVersion(db, documentId, 3);

    expect((await getDocument(db, documentId)).currentVersion).toMatchObject({
      number: 2,
      retryable: true,
      failure: { code: "superseded", message: expect.stringContaining("was withdrawn") },
    });
    const retried = await retryExtraction(db, documentId, 2);
    await expect(processRun(db, answering(V2), retried.runId as string, options)).resolves.toBe(
      "extracted",
    );
  });
});

describe("withdrawing while a worker is busy", () => {
  it.each([
    ["a result", "succeed"],
    ["a failure", "fail"],
  ] as const)("discards %s that arrives afterwards", async (_name, finish) => {
    const { documentId } = await extractedInvoice();
    const work = await startExtraction(documentId, REVISION);

    await withdrawVersion(db, documentId, 2);
    work[finish]();

    await expect(work.outcome).resolves.toBe("discarded");
    expect(await db.extractedValue.count()).toBe(5);
    expect(await getVersion(db, documentId, 2)).toMatchObject({
      status: "failed",
      withdrawn: true,
      failure: { code: "withdrawn" },
    });
  });

  it("leaves nothing for recovery to requeue", async () => {
    const { documentId } = await extractedInvoice();
    const work = await startExtraction(documentId, REVISION);
    await expireLease(work.runId);

    await withdrawVersion(db, documentId, 2);
    work.succeed();

    await expect(work.outcome).resolves.toBe("discarded");
    await expect(recoverRuns(db, options)).resolves.toEqual([]);
    await expect(processRun(db, answering(V2), work.runId, options)).resolves.toBe("skipped");
  });

  it("cannot leave a first upload without a version, even before it is read", async () => {
    const { documentId } = await createInvoice();
    await expect(withdrawVersion(db, documentId, 1)).rejects.toMatchObject({
      code: "NO_EARLIER_VERSION",
    });
  });
});
