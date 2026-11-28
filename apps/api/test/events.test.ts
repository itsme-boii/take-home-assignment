import type { AddressInfo } from "node:net";
import type { Database } from "@document-review/database";
import { createChangeSubscriber, createExtractionQueue } from "@document-review/queue";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
const WEB = "https://web.example.com";

// Real Redis and a real port: inject() cannot read a response that never ends.
const publisher = createExtractionQueue(REDIS_URL);
const subscriber = createChangeSubscriber(REDIS_URL);
let listening = 0;
const app = buildApp({
  db: {} as Database,
  enqueue: async () => {},
  events: {
    allowedOrigins: [WEB],
    listen: (listener) => {
      listening++;
      const stop = subscriber.listen(listener);
      return () => {
        listening--;
        stop();
      };
    },
  },
});
let url: string;

beforeAll(async () => {
  await app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app.close();
  subscriber.close();
  await publisher.close();
});

async function open(path: string, origin = WEB) {
  const abort = new AbortController();
  const response = await fetch(url + path, { headers: { Origin: origin }, signal: abort.signal });
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const stream = { text: "", ended: false };
  const decoder = new TextDecoder();
  (async () => {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      stream.text += decoder.decode(chunk.value);
    }
    stream.ended = true;
  })().catch(() => {});
  return { response, stream, abort: () => abort.abort() };
}

const events = (text: string) => text.split("event: changed").length - 1;

describe("event stream", () => {
  it("tells only the viewers of the document that changed, and the list", async () => {
    const [one, other, all] = await Promise.all([
      open("/events?documentId=one"),
      open("/events?documentId=other"),
      open("/events"),
    ]);
    // Publishing is retried until both Redis connections are ready.
    await vi.waitFor(async () => {
      await publisher.publishChange("one");
      expect(events(one.stream.text)).toBeGreaterThan(0);
      expect(events(all.stream.text)).toBeGreaterThan(0);
    });
    expect(events(other.stream.text)).toBe(0);
    for (const viewer of [one, other, all]) viewer.abort();
    await vi.waitFor(() => expect(listening).toBe(0));
  });

  it("lets only an allowed origin read it from another host", async () => {
    const allowed = await open("/events");
    const stranger = await open("/events", "https://stranger.example.com");
    expect(allowed.response.headers.get("content-type")).toBe("text/event-stream");
    expect(allowed.response.headers.get("access-control-allow-origin")).toBe(WEB);
    expect(stranger.response.headers.get("access-control-allow-origin")).toBeNull();
    allowed.abort();
    stranger.abort();
    await vi.waitFor(() => expect(listening).toBe(0));
  });

  it("ends open streams so the server can shut down", async () => {
    const viewer = await open("/events");
    await app.close();
    await vi.waitFor(() => expect(viewer.stream.ended).toBe(true));
    expect(listening).toBe(0);
  });
});
