import { readFileSync } from "node:fs";
import type { DocumentType } from "@document-review/contracts";
import { createDatabase } from "@document-review/database";
import type { LlmClient } from "@document-review/extraction";
import { createDocument, processRun } from "../src/index.js";
import { TEST_DATABASE_URL } from "./database-url.js";

export const db = createDatabase(TEST_DATABASE_URL);
export const options = { leaseMs: 30_000, maxClaims: 3 };

export const reset = () =>
  db.$executeRaw`TRUNCATE "ValueReview", "ExtractedValue", "ExtractionRun", "DocumentVersion", "Document" CASCADE`;

export const pdf = (file: string) =>
  readFileSync(new URL(`../../../fixtures/documents/${file}`, import.meta.url));

type Answers = Record<string, [value: string, evidence: string]>;

export const invoiceAnswers = (dueDate: string, total: string): Answers => ({
  invoice_number: ["INV-2025-0847", "Invoice Number: INV-2025-0847"],
  issue_date: ["2025-09-14", "Issue Date: 2025-09-14"],
  due_date: [dueDate, `Due Date: ${dueDate}`],
  vendor_name: ["MERIDIAN OFFICE SUPPLIES LLC", "MERIDIAN OFFICE SUPPLIES LLC"],
  total_amount: [total, `Total Due: ${total}`],
});

export const V1 = invoiceAnswers("2025-10-14", "$5,230.29");
export const V2 = invoiceAnswers("2025-11-13", "$6,126.45");

export const respond = (answers: Answers) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(answers).map(([field, [value, evidence]]) => [
        field,
        { value, evidence, reason: null },
      ]),
    ),
  );

export function fakeLlm(complete: () => string | Promise<string>) {
  const client: LlmClient & { calls: number } = {
    model: "fake",
    calls: 0,
    async complete() {
      client.calls++;
      return complete();
    },
  };
  return client;
}

export const answering = (answers: Answers) => fakeLlm(() => respond(answers));

export async function createInvoice(file = "invoice-001.pdf", type: DocumentType = "invoice") {
  const created = await createDocument(db, { type, title: "Invoice", data: pdf(file) });
  return { ...created, runId: created.runId as string };
}

export async function extractedInvoice() {
  const created = await createInvoice();
  await processRun(db, answering(V1), created.runId, options);
  return created;
}

/** A promise the test resolves by hand, to hold the fake LLM mid-request. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export const expireLease = (runId: string) =>
  db.extractionRun.update({ where: { id: runId }, data: { leaseUntil: new Date(0) } });
