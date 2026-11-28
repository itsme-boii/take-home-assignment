import { createDatabase } from "@document-review/database";
import { createChangeSubscriber, createExtractionQueue } from "@document-review/queue";
import { buildApp } from "./app.js";
import { loadEnv } from "./config/env.js";

const env = loadEnv();
const db = createDatabase(env.DATABASE_URL);
const queue = createExtractionQueue(env.REDIS_URL);
const dev = env.DEV_DASHBOARD ? { queueCounts: queue.counts } : undefined;
const changes = createChangeSubscriber(env.REDIS_URL);
const app = buildApp({
  db,
  enqueue: queue.enqueue,
  logger: true,
  dev,
  publishChange: queue.publishChange,
  events: { listen: changes.listen, allowedOrigins: env.ALLOWED_ORIGINS },
});

app.addHook("onClose", async () => {
  changes.close();
  await queue.close();
  await db.$disconnect();
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.close().finally(() => process.exit(0));
  });
}

await app.listen({ port: env.PORT, host: "0.0.0.0" });
