import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDocument, retryExtraction, uploadVersion } from "../src/index.js";
import { createInvoice, db, extractedInvoice, pdf, reset } from "./helpers.js";

beforeEach(reset);
afterAll(() => db.$disconnect());

describe("idempotent uploads", () => {
  it("creates one document and one run from ten simultaneous uploads", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        createDocument(db, { type: "invoice", title: `${index}`, data: pdf("invoice-001.pdf") }),
      ),
    );
    expect(new Set(results.map((result) => result.documentId)).size).toBe(1);
    expect(results.filter((result) => !result.duplicate)).toHaveLength(1);
    expect(await db.document.count()).toBe(1);
    expect(await db.extractionRun.count()).toBe(1);
  });

  it("treats the same file under another type as a separate document", async () => {
    await createInvoice("invoice-001.pdf", "invoice");
    await createInvoice("invoice-001.pdf", "lease");
    expect(await db.document.count()).toBe(2);
  });

  it("creates one new version from simultaneous uploads of a revision", async () => {
    const { documentId } = await extractedInvoice();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => uploadVersion(db, documentId, pdf("invoice-001.v2.pdf"))),
    );
    expect(results.filter((result) => !result.duplicate)).toHaveLength(1);
    expect(await db.documentVersion.count()).toBe(2);
  });
});

describe("repeated version uploads", () => {
  it("ignores the current file, without interrupting its extraction", async () => {
    const { documentId } = await extractedInvoice();
    await uploadVersion(db, documentId, pdf("invoice-001.v2.pdf"));
    await expect(uploadVersion(db, documentId, pdf("invoice-001.v2.pdf"))).resolves.toEqual({
      versionNumber: 2,
      runId: null,
      duplicate: true,
      supersededVersions: [],
    });
    expect(await db.extractionRun.count({ where: { status: "QUEUED" } })).toBe(1);
  });

  it("accepts an older file as a new version, so a reversed change can be recorded", async () => {
    const { documentId } = await extractedInvoice();
    await uploadVersion(db, documentId, pdf("invoice-001.v2.pdf"));
    await expect(uploadVersion(db, documentId, pdf("invoice-001.pdf"))).resolves.toMatchObject({
      versionNumber: 3,
      duplicate: false,
    });
    expect(await db.documentVersion.count()).toBe(3);
  });
});

describe("retry", () => {
  it("returns the active run instead of creating another", async () => {
    const { documentId, runId } = await createInvoice();
    await expect(retryExtraction(db, documentId, 1)).resolves.toEqual({ runId, created: false });
  });

  it("creates exactly one new run for a failed version, however often it is clicked", async () => {
    const { documentId, runId } = await createInvoice();
    await db.extractionRun.update({ where: { id: runId }, data: { status: "FAILED" } });
    await db.documentVersion.updateMany({ data: { status: "FAILED", failureCode: "LLM_ERROR" } });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => retryExtraction(db, documentId, 1)),
    );
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(await db.extractionRun.count()).toBe(2);
  });

  it("is refused for an extracted version", async () => {
    const { documentId } = await extractedInvoice();
    await expect(retryExtraction(db, documentId, 1)).rejects.toMatchObject({
      code: "ALREADY_EXTRACTED",
    });
  });

  it("is enforced by the database even without the application's checks", async () => {
    await createInvoice();
    const { id } = await db.documentVersion.findFirstOrThrow();
    await expect(
      db.extractionRun.create({ data: { versionId: id, attemptNumber: 2 } }),
    ).rejects.toThrow();
  });
});
