import type { DevOverview, QueueCounts } from "@document-review/contracts";
import { getDevOverview, getDevRun } from "@document-review/core";
import type { Database } from "@document-review/database";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

const params = z.object({ id: z.string() });

export interface DevDashboard {
  queueCounts: () => Promise<QueueCounts | null>;
}

/** Read-only. These expose prompts and document text, so they are registered only on request. */
export async function devRoutes(
  app: FastifyInstance,
  { db, queueCounts }: { db: Database } & DevDashboard,
) {
  app.get("/dev/overview", async (): Promise<DevOverview> => {
    const [overview, queue] = await Promise.all([getDevOverview(db), queueCounts()]);
    return { ...overview, queue };
  });

  app.get("/dev/runs/:id", async (request) => getDevRun(db, params.parse(request.params).id));
}
