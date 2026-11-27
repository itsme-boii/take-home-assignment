import { ExtractionError } from "@document-review/extraction";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  getDocument,
  getVersion,
  processRun,
  recoverRuns,
  retryExtraction,
  uploadVersion,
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
  V1,
  V2,
} from "./helpers.js";

beforeEach(reset);
afterAll(() => db.$disconnect());

describe("duplicate processing", () => {
  it("lets only one of two simultaneous deliveries call the LLM", async () => {
    const { runId } = await createInvoice();
    const llm = answering(V1);
    const outcomes = await Promise.all([
      processRun(db, llm, runId, options),
      processRun(db, llm, runId, options),
    ]);
    expect(outcomes.sort()).toEqual(["extracted", "skipped"]);
    expect(llm.calls).toBe(1);
    expect(await db.extractedValue.count()).toBe(5);
  });

  it("skips a job redelivered after completion", async () => {
    const { runId } = await extractedInvoice();
    await expect(processRun(db, answering(V1), runId, options)).resolves.toBe("skipped");
    expect(await db.extractedValue.count()).toBe(5);
  });

  it("discards a stale worker's late result", async () => {
    const { runId } = await createInvoice();
    const started = deferred<void>();
    const release = deferred<string>();
    const slow = fakeLlm(() => {
      started.resolve();
      return release.promise;
    });
    const stale = processRun(db, slow, runId, options);
    await started.promise;

    await expireLease(runId);
    await expect(processRun(db, answering(V1), runId, options)).resolves.toBe("extracted");
    release.resolve(respond(V1));

    await expect(stale).resolves.toBe("discarded");
    expect(await db.extractedValue.count()).toBe(5);
  });

  it("reuses a saved response after a crash instead of calling the LLM again", async () => {
    const { runId } = await createInvoice();
    await db.extractionRun.update({
      where: { id: runId },
      data: { status: "EXTRACTING", leaseUntil: new Date(0), rawResponse: respond(V1) },
    });
    const llm = answering(V1);
    await expect(processRun(db, llm, runId, options)).resolves.toBe("extracted");
    expect(llm.calls).toBe(0);
  });
});

describe("failures and recovery", () => {
  it("makes an LLM error visible and retryable", async () => {
    const { documentId, runId } = await createInvoice();
    const broken = fakeLlm(() => {
      throw new ExtractionError("LLM_ERROR", "The provider is down.");
    });
    await expect(processRun(db, broken, runId, options)).resolves.toBe("failed");
    expect((await getDocument(db, documentId)).currentVersion).toMatchObject({
      status: "failed",
      retryable: true,
      failure: { code: "llm_error", message: "The provider is down." },
    });

    const retry = await retryExtraction(db, documentId, 1);
    await processRun(db, answering(V1), retry.runId as string, options);
    expect((await getDocument(db, documentId)).values).toHaveLength(5);
  });

  it("stores the prompt and raw response even when the response is invalid", async () => {
    const { runId } = await createInvoice();
    await processRun(
      db,
      fakeLlm(() => "nonsense"),
      runId,
      options,
    );
    expect(await db.extractionRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
      status: "FAILED",
      failureCode: "INVALID_RESPONSE",
      rawResponse: "nonsense",
      model: "fake",
    });
  });

  it("requeues an expired run, and fails it after too many claims", async () => {
    const { documentId, runId } = await createInvoice();
    const crash = fakeLlm(() => {
      throw new Error("simulated crash");
    });
    for (let claim = 1; claim <= options.maxClaims; claim++) {
      await expect(processRun(db, crash, runId, options)).rejects.toThrow("simulated crash");
      await expireLease(runId);
      const queued = await recoverRuns(db, options);
      expect(queued).toEqual(claim < options.maxClaims ? [runId] : []);
    }
    expect((await getDocument(db, documentId)).currentVersion).toMatchObject({
      status: "failed",
      retryable: true,
      failure: { code: "worker_lost" },
    });
  });

  it("finds queued work from Postgres alone, as needed after a Redis flush", async () => {
    const { runId } = await createInvoice();
    await expect(recoverRuns(db, options)).resolves.toEqual([runId]);
  });
});

describe("a new version arriving mid-extraction", () => {
  it("supersedes the unfinished version and ignores its late result", async () => {
    const { documentId } = await extractedInvoice();
    const second = await uploadVersion(db, documentId, pdf("invoice-001.v2.pdf"));
    const started = deferred<void>();
    const release = deferred<string>();
    const inFlight = processRun(
      db,
      fakeLlm(() => {
        started.resolve();
        return release.promise;
      }),
      second.runId as string,
      options,
    );
    await started.promise;

    const third = await uploadVersion(db, documentId, pdf("lease-excerpt-001.pdf"));
    release.resolve(respond(V2));

    expect(third.supersededVersions).toEqual([2]);
    await expect(inFlight).resolves.toBe("discarded");
    expect(await getVersion(db, documentId, 2)).toMatchObject({
      status: "failed",
      retryable: false,
      values: null,
      failure: { code: "superseded" },
    });
    await expect(retryExtraction(db, documentId, 2)).rejects.toMatchObject({ code: "SUPERSEDED" });
  });
});
