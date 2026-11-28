import {
  DOCUMENT_TYPES,
  type UploadDocumentResponse,
  type UploadVersionResponse,
} from "@document-review/contracts";
import {
  createDocument,
  getDocument,
  getProgress,
  getVersion,
  listDocuments,
  listVersions,
  retryExtraction,
  uploadVersion,
  withdrawVersion,
} from "@document-review/core";
import type { Database } from "@document-review/database";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { readUpload } from "../upload.js";

const idParams = z.object({ id: z.string() });
const versionParams = idParams.extend({
  number: z.coerce.number().int().positive(),
});
const uploadFields = z.object({
  type: z.enum(DOCUMENT_TYPES),
  title: z.string().trim().max(200).optional(),
});

interface Options {
  db: Database;
  schedule: (runId: string | null) => void;
  announce: (documentId: string) => void;
}

export async function documentRoutes(app: FastifyInstance, { db, schedule, announce }: Options) {
  app.get("/documents", async () => listDocuments(db));

  app.post("/documents", async (request, reply) => {
    const { data, filename, fields } = await readUpload(request);
    const { type, title } = uploadFields.parse(fields);
    const created = await createDocument(db, {
      type,
      title: title || filename.replace(/\.pdf$/i, "").slice(0, 200) || "Untitled",
      data,
    });
    schedule(created.runId);
    if (!created.duplicate) announce(created.documentId);
    const { values: _, ...summary } = await getDocument(db, created.documentId);
    const response: UploadDocumentResponse = {
      ...summary,
      duplicate: created.duplicate,
    };
    return reply.code(created.duplicate ? 200 : 201).send(response);
  });

  app.get("/documents/:id", async (request) => getDocument(db, idParams.parse(request.params).id));

  app.get("/documents/:id/progress", async (request) =>
    getProgress(db, idParams.parse(request.params).id),
  );

  app.get("/documents/:id/versions", async (request) =>
    listVersions(db, idParams.parse(request.params).id),
  );

  app.post("/documents/:id/versions", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const { data } = await readUpload(request);
    const result = await uploadVersion(db, id, data);
    schedule(result.runId);
    if (!result.duplicate) announce(id);
    const versions = await listVersions(db, id);
    const response: UploadVersionResponse = {
      documentId: id,
      version: versions.find((v) => v.number === result.versionNumber) as (typeof versions)[number],
      duplicate: result.duplicate,
      supersededVersions: result.supersededVersions,
    };
    return reply.code(result.duplicate ? 200 : 201).send(response);
  });

  app.get("/documents/:id/versions/:number", async (request) => {
    const { id, number } = versionParams.parse(request.params);
    return getVersion(db, id, number);
  });

  app.post("/documents/:id/versions/:number/withdraw", async (request) => {
    const { id, number } = versionParams.parse(request.params);
    await withdrawVersion(db, id, number);
    announce(id);
    return getVersion(db, id, number);
  });

  app.post("/documents/:id/versions/:number/extract", async (request, reply) => {
    const { id, number } = versionParams.parse(request.params);
    const { runId, created } = await retryExtraction(db, id, number);
    schedule(runId);
    if (created) announce(id);
    return reply.code(created ? 202 : 200).send(await getVersion(db, id, number));
  });
}
