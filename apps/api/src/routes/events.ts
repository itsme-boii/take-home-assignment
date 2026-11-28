import type { ChangeListener } from "@document-review/queue";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

const query = z.object({ documentId: z.string().optional() });
/** Frequent enough that proxies do not close a quiet connection as idle. */
const PING_MS = 25_000;

export interface EventOptions {
  /** Returns the function that stops listening. */
  listen: (listener: ChangeListener) => () => void;
  /** Origins allowed to read the stream from another host. */
  allowedOrigins?: string[] | undefined;
}

/**
 * Server-sent events saying that a document changed. They carry no data: the browser reloads through
 * the normal reads, so a lost or repeated event cannot leave it showing something wrong.
 */
export async function eventRoutes(app: FastifyInstance, options: EventOptions) {
  const open = new Set<() => void>();
  // The server waits for open requests before closing, and these would never finish by themselves.
  app.addHook("preClose", async () => {
    for (const end of open) end();
  });

  app.get("/events", async (request, reply) => {
    const { documentId } = query.parse(request.query);
    const { origin } = request.headers;
    const allowed = origin !== undefined && options.allowedOrigins?.includes(origin);

    reply.hijack();
    const stream = reply.raw;
    stream.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      // Otherwise the connection stays open after the stream ends, and shutdown waits on it.
      Connection: "close",
      // Stops nginx from holding events back until its buffer fills.
      "X-Accel-Buffering": "no",
      Vary: "Origin",
      ...(allowed && { "Access-Control-Allow-Origin": origin }),
    });
    stream.write("retry: 2000\n\n");

    const stop = options.listen((changed) => {
      if (documentId && changed && changed !== documentId) return;
      stream.write("event: changed\ndata: {}\n\n");
    });
    const ping = setInterval(() => stream.write(": ping\n\n"), PING_MS);
    const end = () => {
      if (!open.delete(end)) return;
      clearInterval(ping);
      stop();
      stream.end();
    };
    open.add(end);
    stream.on("close", end);
  });
}
