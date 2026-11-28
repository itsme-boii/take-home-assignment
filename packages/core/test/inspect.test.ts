import { ExtractionError } from "@document-review/extraction";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  getDevOverview,
  getDevRun,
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
} from "./helpers.js";

beforeEach(reset);
afterAll(() => db.$disconnect());

/** "done done active waiting …", one word per step, in step order. */
const states = async (runId: string) =>
  (await getDevRun(db, runId)).steps.map((step) => step.state).join(" ");

const sequence = (done: number, next?: string) =>
  [
    ...Array<string>(done).fill("done"),
    ...(next ? [next, ...Array<string>(9 - done).fill("waiting")] : []),
  ].join(" ");

describe("dashboard steps", () => {
  it("shows a new run waiting for a worker", async () => {
    const { runId } = await createInvoice();
    expect(await states(runId)).toBe(sequence(2, "active"));
  });

  it("shows a run that is waiting for the model's reply", async () => {
    const { runId } = await createInvoice();
    const started = deferred<void>();
    const release = deferred<string>();
    const running = processRun(
      db,
      fakeLlm(() => {
        started.resolve();
        return release.promise;
      }),
      runId,
      options,
    );
    await started.promise;
    expect(await states(runId)).toBe(sequence(5, "active"));
    expect((await getDevRun(db, runId)).leaseSecondsLeft).toBeGreaterThan(0);
    release.resolve(respond(V1));
    await running;
  });

  it("sends an interrupted run back to the claim step, then shows it was claimed twice", async () => {
    const { runId } = await createInvoice();
    const crash = fakeLlm(() => {
      throw new Error("worker died");
    });
    await expect(processRun(db, crash, runId, options)).rejects.toThrow("worker died");
    await expireLease(runId);
    await recoverRuns(db, options);
    // The text and prompt from the first attempt exist, but the run is waiting again.
    expect(await states(runId)).toBe(sequence(2, "active"));

    await processRun(db, answering(V1), runId, options);
    expect(await getDevRun(db, runId)).toMatchObject({ claimCount: 2, status: "extracted" });
  });

  it("leaves only the human review open once extracted", async () => {
    const { runId } = await extractedInvoice();
    expect(await states(runId)).toBe(sequence(9, "active"));
    const run = await getDevRun(db, runId);
    expect(run.fields).toHaveLength(5);
    expect(run.prompt).toContain("total_amount");
    expect(run.rawResponse).toBe(respond(V1));
    expect(run.fileSizeBytes).toBe(pdf("invoice-001.pdf").length);
  });

  it.each([
    ["the model call", new ExtractionError("LLM_ERROR", "quota"), 5],
    ["an unusable reply", "not json", 6],
  ])("marks the step that failed on %s", async (_name, problem, done) => {
    const { runId } = await createInvoice();
    const llm = fakeLlm(() => {
      if (typeof problem === "string") return problem;
      throw problem;
    });
    await processRun(db, llm, runId, options);
    expect(await states(runId)).toBe(sequence(done, "failed"));
  });

  it("shows a replaced run as stopped, and a retry as a run of its own", async () => {
    const { documentId, runId } = await createInvoice();
    await uploadVersion(db, documentId, pdf("invoice-001.v2.pdf"));
    expect(await states(runId)).toBe(sequence(2, "stopped"));

    await reset();
    const failed = await createInvoice();
    await processRun(
      db,
      fakeLlm(() => "not json"),
      failed.runId,
      options,
    );
    await retryExtraction(db, failed.documentId, 1);
    const overview = await getDevOverview(db);
    expect(overview.runs.map((run) => run.attemptNumber)).toEqual([2, 1]);
    expect(overview.runCounts).toEqual({ queued: 1, extracting: 0, extracted: 0, failed: 1 });
  });
});
