import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";

const QUEUE_NAME = "extraction";

interface ExtractionJob {
  runId: string;
}

/** Jobs only wake the worker up. The run in Postgres is the record of what is owed. */
export function createExtractionQueue(redisUrl: string) {
  // Fail fast while Redis is down instead of buffering commands; the reconciler catches up.
  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  connection.on("error", (error) => console.error("Redis:", error.message));
  const queue = new Queue<ExtractionJob>(QUEUE_NAME, { connection });
  queue.on("error", (error) => console.error("Queue:", error.message));

  return {
    /**
     * The run id is the job id, so BullMQ ignores a second add while the job exists. Finished jobs
     * are removed so that an old id never blocks a later re-enqueue.
     */
    async enqueue(runId: string) {
      await queue.add(
        "extract",
        { runId },
        { jobId: runId, removeOnComplete: true, removeOnFail: true },
      );
    },
    async close() {
      await queue.close();
      connection.disconnect();
    },
  };
}

export type ExtractionQueue = ReturnType<typeof createExtractionQueue>;

export function createExtractionWorker(redisUrl: string, handle: (runId: string) => Promise<void>) {
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  connection.on("error", (error) => console.error("Redis:", error.message));
  // One job at a time keeps within the LLM provider's free-tier rate limits.
  const worker = new Worker<ExtractionJob>(QUEUE_NAME, (job) => handle(job.data.runId), {
    connection,
    concurrency: 1,
    // A dead worker's job blocks re-adding its id until it is seen as stalled. These keep that
    // shorter than the database lease, which then decides how fast recovery happens.
    lockDuration: 15_000,
    stalledInterval: 10_000,
  });
  worker.on("error", (error) => console.error("Worker:", error.message));
  worker.on("failed", (job, error) =>
    console.error(`Run ${job?.data.runId} was interrupted`, error),
  );
  return worker;
}
