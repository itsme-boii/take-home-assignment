import { reviewRequestSchema } from "@document-review/contracts";
import { reviewValue } from "@document-review/core";
import type { Database } from "@document-review/database";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

const params = z.object({ id: z.string() });

interface Options {
  db: Database;
  announce: (documentId: string) => void;
}

export async function valueRoutes(app: FastifyInstance, { db, announce }: Options) {
  app.post("/values/:id/review", async (request, reply) => {
    const { id } = params.parse(request.params);
    const review = reviewRequestSchema.parse(request.body);
    const saved = await reviewValue(db, id, review, announce);
    return reply.code(201).send(saved);
  });
}
