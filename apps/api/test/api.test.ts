import { readFileSync } from "node:fs";
import { createDatabase } from "@document-review/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { TEST_DATABASE_URL } from "./database-url.js";

const db = createDatabase(TEST_DATABASE_URL);
const enqueued: string[] = [];
const app = buildApp({
  db,
  enqueue: async (runId) => {
    enqueued.push(runId);
  },
});

beforeEach(async () => {
  enqueued.length = 0;
  await db.$executeRaw`TRUNCATE "ValueReview", "ExtractedValue", "ExtractionRun", "DocumentVersion", "Document" CASCADE`;
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

const invoice = readFileSync(
  new URL("../../../fixtures/documents/invoice-001.pdf", import.meta.url),
);

function upload(url: string, file: Buffer, fields: Record<string, string> = {}, server = app) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(file)], { type: "application/pdf" }), "bill.pdf");
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return server.inject({ method: "POST", url, payload: form });
}

describe("uploads", () => {
  it("answers 201 once, then 200 with the same document", async () => {
    const first = await upload("/documents", invoice, { type: "invoice" });
    const second = await upload("/documents", invoice, { type: "invoice" });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({
      title: "bill",
      duplicate: false,
      currentVersion: { number: 1, status: "queued" },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ id: first.json().id, duplicate: true });
    expect(enqueued).toHaveLength(1);
  });

  it("responds without waiting when Redis is unavailable", async () => {
    const offline = buildApp({ db, enqueue: () => new Promise<void>(() => {}) });
    const response = await upload("/documents", invoice, { type: "invoice" }, offline);
    expect(response.statusCode).toBe(201);
    await offline.close();
  });

  it.each([
    ["a file that is not a PDF", Buffer.from("hello"), { type: "invoice" }, 400, "NOT_A_PDF"],
    ["an unknown type", invoice, { type: "receipt" }, 400, "INVALID_REQUEST"],
    [
      "an oversized file",
      Buffer.alloc(11 * 1024 * 1024, "%PDF-"),
      { type: "invoice" },
      413,
      "FST_REQ_FILE_TOO_LARGE",
    ],
  ])("rejects %s", async (_name, file, fields, status, code) => {
    const response = await upload("/documents", file, fields);
    expect(response.statusCode).toBe(status);
    expect(response.json().error.code).toBe(code);
  });
});

describe("errors and reads", () => {
  it("returns 404 in the common error shape", async () => {
    for (const url of ["/documents/nope", "/documents/nope/progress"]) {
      const response = await app.inject({ url });
      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe("NOT_FOUND");
    }
    expect((await upload("/documents/nope/versions", invoice)).statusCode).toBe(404);
  });

  it("reports empty progress and null values before extraction", async () => {
    const { id } = (await upload("/documents", invoice, { type: "invoice" })).json();
    expect((await app.inject({ url: `/documents/${id}` })).json().values).toBeNull();
    expect((await app.inject({ url: `/documents/${id}/progress` })).json()).toMatchObject({
      versionNumber: null,
      total: 0,
    });
  });

  it("returns 200 for a retry while the run is active", async () => {
    const { id } = (await upload("/documents", invoice, { type: "invoice" })).json();
    const response = await app.inject({
      method: "POST",
      url: `/documents/${id}/versions/1/extract`,
    });
    expect(response.statusCode).toBe(200);
  });

  it("validates review bodies", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/values/x/review",
      payload: { action: "correct", expectedLatestReviewId: null },
    });
    expect(response.statusCode).toBe(400);
  });
});

describe("withdrawal and repeated uploads", () => {
  const revision = readFileSync(
    new URL("../../../fixtures/documents/invoice-001.v2.pdf", import.meta.url),
  );

  it("answers 200 for the current file again and 201 for an older one", async () => {
    const { id } = (await upload("/documents", invoice, { type: "invoice" })).json();
    await upload(`/documents/${id}/versions`, revision);
    enqueued.length = 0;

    const same = await upload(`/documents/${id}/versions`, revision);
    expect(same.statusCode).toBe(200);
    expect(same.json()).toMatchObject({ duplicate: true, version: { number: 2 } });
    expect(enqueued).toHaveLength(0);

    const older = await upload(`/documents/${id}/versions`, invoice);
    expect(older.statusCode).toBe(201);
    expect(older.json()).toMatchObject({ duplicate: false, version: { number: 3 } });
  });

  it("withdraws the current version with 200, again with 200, and refuses the rest", async () => {
    const { id } = (await upload("/documents", invoice, { type: "invoice" })).json();
    await upload(`/documents/${id}/versions`, revision);
    const withdraw = (number: number) =>
      app.inject({ method: "POST", url: `/documents/${id}/versions/${number}/withdraw` });

    expect((await withdraw(1)).json().error.code).toBe("NOT_LATEST_VERSION");
    const first = await withdraw(2);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ number: 2, withdrawn: true });
    expect((await withdraw(2)).statusCode).toBe(200);
    expect((await withdraw(1)).statusCode).toBe(409);
    expect((await withdraw(9)).statusCode).toBe(404);
    expect((await app.inject({ url: `/documents/${id}` })).json().currentVersion.number).toBe(1);
    const gone = await app.inject({ method: "DELETE", url: `/documents/${id}/versions/1` });
    expect(gone.statusCode).toBe(404);
  });
});

describe("developer dashboard", () => {
  it("does not exist unless switched on", async () => {
    await upload("/documents", invoice, { type: "invoice" });
    for (const url of ["/dev/overview", `/dev/runs/${enqueued[0]}`]) {
      expect((await app.inject({ url })).statusCode).toBe(404);
    }
    expect((await app.inject({ url: "/health" })).json().devDashboard).toBe(false);
  });

  it("serves stored data, read-only, when switched on", async () => {
    const dev = buildApp({ db, enqueue: async () => {}, dev: { queueCounts: async () => null } });
    await upload("/documents", invoice, { type: "invoice" }, dev);
    const overview = (await dev.inject({ url: "/dev/overview" })).json();
    expect(overview).toMatchObject({ queue: null, stored: { documents: 1, versions: 1 } });
    const run = await dev.inject({ url: `/dev/runs/${overview.runs[0].id}` });
    expect(run.json().steps).toHaveLength(10);
    expect((await dev.inject({ url: "/dev/runs/nope" })).statusCode).toBe(404);
    const write = await dev.inject({ method: "POST", url: "/dev/overview" });
    expect(write.statusCode).toBe(404);
    await dev.close();
  });
});

describe("announcing changes", () => {
  it("announces a new document once, and still saves when publishing fails", async () => {
    const announced: string[] = [];
    const server = buildApp({
      db,
      enqueue: async () => {},
      publishChange: async (documentId) => {
        announced.push(documentId);
        throw new Error("Redis is down");
      },
    });
    const first = await upload("/documents", invoice, { type: "invoice" }, server);
    await upload("/documents", invoice, { type: "invoice" }, server);
    expect(first.statusCode).toBe(201);
    expect(announced).toEqual([first.json().id]);
    await server.close();
  });
});
