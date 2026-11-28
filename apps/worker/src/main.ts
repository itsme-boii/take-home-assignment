import { processRun, recoverRuns } from "@document-review/core";
import { createDatabase } from "@document-review/database";
import { createGroqClient } from "@document-review/extraction";
import { createExtractionQueue, createExtractionWorker } from "@document-review/queue";
import { loadEnv } from "./env.js";

const env = loadEnv();
const db = createDatabase(env.DATABASE_URL);
const queue = createExtractionQueue(env.REDIS_URL);
const llm = createGroqClient({
  apiKey: env.GROQ_API_KEY,
  model: env.GROQ_MODEL,
  baseURL: env.GROQ_BASE_URL,
});
const options = {
  leaseMs: env.LEASE_MS,
  maxClaims: env.MAX_CLAIMS,
  onChange: (documentId: string) => {
    queue
      .publishChange(documentId)
      .catch((error) =>
        console.error(`Could not publish a change to ${documentId}`, error.message),
      );
  },
};

const worker = createExtractionWorker(env.REDIS_URL, async (runId) => {
  const outcome = await processRun(db, llm, runId, options);
  console.log(`Run ${runId}: ${outcome}`);
});

let timer: NodeJS.Timeout;

/** Runs at startup and then repeatedly, never overlapping itself. */
async function reconcile() {
  try {
    for (const runId of await recoverRuns(db, options)) {
      await queue.enqueue(runId);
    }
  } catch (error) {
    console.error("Reconcile failed; it will run again.", error);
  }
  timer = setTimeout(reconcile, env.RECONCILE_MS);
}

await reconcile();
console.log(`Worker ready, using model ${env.GROQ_MODEL}.`);

// An in-flight run is not waited for: its lease expires and the reconciler picks it up.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    clearTimeout(timer);
    Promise.allSettled([worker.close(true), queue.close(), db.$disconnect()]).finally(() =>
      process.exit(0),
    );
  });
}
