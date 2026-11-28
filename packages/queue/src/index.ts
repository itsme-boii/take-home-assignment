import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";

const QUEUE_NAME = "extraction";
const COUNT_TIMEOUT_MS = 1000;
const CHANGES_CHANNEL = "document-changes";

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
    /** Tells every API process that a document changed. Call only after the change is committed. */
    async publishChange(documentId: string) {
      await connection.publish(CHANGES_CHANNEL, documentId);
    },
    /** For the developer dashboard. Null, rather than a long wait, while Redis is unreachable. */
    async counts() {
      const read = queue.getJobCounts("waiting", "active", "delayed").then(
        (counts) => ({
          waiting: counts.waiting ?? 0,
          active: counts.active ?? 0,
          delayed: counts.delayed ?? 0,
        }),
        () => null,
      );
      let timer: NodeJS.Timeout | undefined;
      const gaveUp = new Promise<null>((resolve) => {
        timer = setTimeout(resolve, COUNT_TIMEOUT_MS, null);
      });
      try {
        return await Promise.race([read, gaveUp]);
      } finally {
        clearTimeout(timer);
      }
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

/** `documentId` is null when changes may have been missed, so every listener should reload. */
export type ChangeListener = (documentId: string | null) => void;

/** One Redis connection per process, shared by every listener in it. */
export function createChangeSubscriber(redisUrl: string) {
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  connection.on("error", (error) => console.error("Redis:", error.message));
  const listeners = new Set<ChangeListener>();
  const notify = (documentId: string | null) => {
    for (const listener of listeners) listener(documentId);
  };
  connection.on("message", (_channel, documentId: string) => notify(documentId));
  // ioredis subscribes again after a reconnect, but Redis keeps nothing published meanwhile.
  let connected = false;
  connection.on("ready", () => {
    if (connected) notify(null);
    connected = true;
  });
  connection
    .subscribe(CHANGES_CHANNEL)
    .catch((error) => console.error("Subscribe failed:", error.message));

  return {
    /** Returns the function that stops listening. */
    listen(listener: ChangeListener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      listeners.clear();
      connection.disconnect();
    },
  };
}
