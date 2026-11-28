import type { ApiError } from "@document-review/contracts";
import { DomainError, type DomainErrorKind } from "@document-review/core";
import type { Database } from "@document-review/database";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyError } from "fastify";
import { ZodError } from "zod";
import { HttpError } from "./http-error.js";
import { type DevDashboard, devRoutes } from "./routes/dev.js";
import { documentRoutes } from "./routes/documents.js";
import { type EventOptions, eventRoutes } from "./routes/events.js";
import { valueRoutes } from "./routes/values.js";
import { MAX_FILE_BYTES } from "./upload.js";

export interface AppDependencies {
  db: Database;
  enqueue: (runId: string) => Promise<void>;
  logger?: boolean;
  /** Present only when the developer dashboard is switched on. */
  dev?: DevDashboard | undefined;
  /** Tells other viewers that a document changed. */
  publishChange?: (documentId: string) => Promise<void>;
  /** Present when changes are pushed to browsers. */
  events?: EventOptions | undefined;
}

const STATUS_BY_KIND: Record<DomainErrorKind, number> = {
  not_found: 404,
  conflict: 409,
  unprocessable: 422,
};

const body = (code: string, message: string): ApiError => ({ error: { code, message } });

export function buildApp({
  db,
  enqueue,
  logger = false,
  dev,
  publishChange,
  events,
}: AppDependencies) {
  const app = Fastify({ logger });

  // Responses never wait for Redis. If this fails, the worker's reconciler enqueues the run.
  const schedule = (runId: string | null) => {
    if (!runId) return;
    // Pino only serializes an error's message and stack under the key `err`.
    enqueue(runId).catch((err) => app.log.warn({ err, runId }, "Enqueue failed"));
  };

  // Like enqueue, never awaited: a save must not fail or wait because Redis is down.
  const announce = (documentId: string) => {
    publishChange?.(documentId).catch((err) => app.log.warn({ err, documentId }, "Publish failed"));
  };

  app.register(multipart, { limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 5 } });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof DomainError) {
      return reply.code(STATUS_BY_KIND[error.kind]).send(body(error.code, error.message));
    }
    if (error instanceof HttpError) {
      return reply.code(error.statusCode).send(body(error.code, error.message));
    }
    if (error instanceof ZodError) {
      const message = error.issues
        .map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`)
        .join("; ");
      return reply.code(400).send(body("INVALID_REQUEST", message));
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send(body(error.code ?? "BAD_REQUEST", error.message));
    }
    request.log.error(error);
    return reply.code(500).send(body("INTERNAL_ERROR", "Something went wrong."));
  });

  app.get("/health", async () => {
    await db.$queryRaw`SELECT 1`;
    return { status: "ok", devDashboard: Boolean(dev) };
  });
  app.register(documentRoutes, { db, schedule, announce });
  app.register(valueRoutes, { db, announce });
  if (events) app.register(eventRoutes, events);
  if (dev) app.register(devRoutes, { db, ...dev });

  return app;
}
