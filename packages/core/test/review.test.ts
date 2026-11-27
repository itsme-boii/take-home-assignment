import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  getDocument,
  getProgress,
  getVersion,
  listDocuments,
  processRun,
  reviewValue,
  uploadVersion,
} from "../src/index.js";
import { answering, db, extractedInvoice, options, pdf, reset, V1, V2 } from "./helpers.js";

beforeEach(reset);
afterAll(() => db.$disconnect());

async function fieldValue(documentId: string, fieldKey: string) {
  const { values } = await getDocument(db, documentId);
  const value = values?.find((entry) => entry.fieldKey === fieldKey);
  if (!value) throw new Error(`No ${fieldKey}`);
  return value;
}

const approve = (id: string, expectedLatestReviewId: string | null = null) =>
  reviewValue(db, id, { action: "approve", expectedLatestReviewId });

describe("reviewing", () => {
  it("keeps a correction beside the untouched extraction", async () => {
    const { documentId } = await extractedInvoice();
    const { id } = await fieldValue(documentId, "vendor_name");
    await expect(
      reviewValue(db, id, {
        action: "correct",
        correctedValue: "Meridian",
        note: "Short name",
        expectedLatestReviewId: null,
      }),
    ).resolves.toMatchObject({
      value: "MERIDIAN OFFICE SUPPLIES LLC",
      effectiveValue: "Meridian",
      reviewState: "corrected",
    });
  });

  it("records one review when approve is double-clicked", async () => {
    const { documentId } = await extractedInvoice();
    const { id } = await fieldValue(documentId, "due_date");
    const results = await Promise.allSettled([approve(id), approve(id)]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await db.valueReview.count()).toBe(1);
  });

  it("refuses to approve a gap", async () => {
    const { documentId, runId } = await extractedInvoice();
    await db.extractedValue.updateMany({
      where: { extractionRunId: runId, fieldKey: "due_date" },
      data: { value: null, evidenceQuote: null, gapReason: "Missing." },
    });
    const { id } = await fieldValue(documentId, "due_date");
    await expect(approve(id)).rejects.toMatchObject({ code: "CANNOT_APPROVE_GAP" });
  });
});

describe("carry-over", () => {
  it("leaves exactly the two changed fields to re-review on the revised invoice", async () => {
    const { documentId } = await extractedInvoice();
    for (const value of (await getDocument(db, documentId)).values ?? []) await approve(value.id);

    const second = await uploadVersion(db, documentId, pdf("invoice-001.v2.pdf"));
    await processRun(db, answering(V2), second.runId as string, options);

    const values = (await getDocument(db, documentId)).values ?? [];
    expect(values.filter((v) => v.reviewState === "pending").map((v) => v.fieldKey)).toEqual([
      "due_date",
      "total_amount",
    ]);
    expect(values.filter((v) => v.carriedOver)).toHaveLength(3);
    expect(await fieldValue(documentId, "total_amount")).toMatchObject({
      change: "changed",
      value: "$6,126.45",
      previous: { versionNumber: 1, value: "$5,230.29", review: { action: "approved" } },
    });
    await expect(getProgress(db, documentId)).resolves.toEqual({
      versionNumber: 2,
      total: 5,
      pending: 2,
      approved: 0,
      corrected: 0,
      carriedOver: 3,
      gaps: 0,
    });
    await expect(listDocuments(db)).resolves.toMatchObject([{ progress: { carriedOver: 3 } }]);

    const history = await getVersion(db, documentId, 1);
    expect(history.reviewable).toBe(false);
    expect(history.values?.every((v) => v.reviewState === "approved")).toBe(true);
    expect(history.parsedText).toContain("Due Date: 2025-10-14");
  });

  it("includes a correction made while the new version was waiting, then freezes the old one", async () => {
    const { documentId } = await extractedInvoice();
    const vendor = await fieldValue(documentId, "vendor_name");
    const second = await uploadVersion(db, documentId, pdf("invoice-001.v2.pdf"));
    await reviewValue(db, vendor.id, {
      action: "correct",
      correctedValue: "Meridian",
      expectedLatestReviewId: null,
    });
    await processRun(db, answering(V2), second.runId as string, options);

    expect(await fieldValue(documentId, "vendor_name")).toMatchObject({
      effectiveValue: "Meridian",
      reviewState: "corrected",
      carriedOver: true,
    });
    await expect(approve(vendor.id)).rejects.toMatchObject({ code: "VERSION_NOT_REVIEWABLE" });
  });

  it("leaves unreviewed unchanged values pending", async () => {
    const { documentId } = await extractedInvoice();
    const second = await uploadVersion(db, documentId, pdf("invoice-001.v2.pdf"));
    await processRun(db, answering(V2), second.runId as string, options);
    await expect(getProgress(db, documentId)).resolves.toMatchObject({
      pending: 5,
      carriedOver: 0,
    });
    expect(await fieldValue(documentId, "vendor_name")).toMatchObject({ change: "unchanged" });
  });

  it("turns hallucinated evidence into a visible gap", async () => {
    const { documentId } = await extractedInvoice();
    const second = await uploadVersion(db, documentId, pdf("invoice-001.v2.pdf"));
    // V1's due date and total do not occur in version 2's text.
    await processRun(db, answering(V1), second.runId as string, options);
    expect(await fieldValue(documentId, "due_date")).toMatchObject({
      value: null,
      evidenceQuote: null,
      change: "changed",
      gapReason: expect.stringMatching(/does not appear/),
    });
  });
});
