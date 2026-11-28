# Document Review

Upload a PDF, extract values with an LLM, check each value against the passage it came from, and
re-extract revised versions without losing reviews whose evidence did not change.

## Documentation

| Document | Covers |
|---|---|
| [System design](docs/system-design.md) | Architecture, extraction rules, API, failures, configuration |
| [Database design](docs/database-design.md) | Tables, constraints, states, what each operation writes |
| [User flows](docs/user-flows.md) | Every flow, from screen to database |
| [Reconciler](docs/reconciler.md) | Leases and recovery from crashes and Redis flushes |
| [Idempotency](docs/idempotency.md) | Why repeats never duplicate documents or values |
| [Developer dashboard](docs/dev-dashboard.md) | See every extraction step, and demo recovery (add-on) |

## Run it

```sh
cp .env.example .env      # set GROQ_API_KEY (free key: https://console.groq.com/keys)
docker compose up
```

Open **http://localhost:8080**. This runs migrations, seeds version 1 of the three fixtures and
starts everything. Without a key, documents show **Failed**: add it, run
`docker compose up -d worker`, then press **Try again**.

**What to click first:** open the invoice and review each value. Then **Upload new version** →
`fixtures/documents/invoice-001.v2.pdf`: only due date and total need review again. The market
report shows a **Not found** value. **⋯ → Withdraw version** undoes a wrong later upload.

Uploading a seeded PDF again under the same type opens the existing document instead of creating a
new one. This is intended; see [Open decisions](#open-decisions).

**Review from the command line** with a value id from `GET /documents/:id`:

```sh
curl -X POST http://localhost:8080/api/values/VALUE_ID/review \
  -H 'Content-Type: application/json' -d '{"action":"approve"}'
```

To correct, send `{"action":"correct","correctedValue":"…","note":"…"}`. Add
`expectedLatestReviewId` to be refused if someone else reviewed first; the UI always does.

**Develop** (Node 22, pnpm): `pnpm install && pnpm build`, then `pnpm lint` and `pnpm typecheck`.
`pnpm test` runs every test and needs Postgres (`docker compose up -d postgres`); `pnpm test:unit`
runs only those that need nothing. Tests use a fake LLM, so they do not measure model quality. The
UI has no automated tests in this repo.

## Layout

| Path | Responsibility |
|---|---|
| `apps/api`, `apps/worker`, `apps/web` | HTTP API; job consumer and reconciler; React UI |
| `packages/core` | Every state change, so no caller can skip locking or idempotency |
| `packages/extraction` | PDF, LLM, evidence and carry-over rules; no database, so easy to test |
| `packages/database`, `queue`, `contracts` | Prisma; BullMQ settings; shared API types and fields |

## Schema

`Document → DocumentVersion → ExtractionRun → ExtractedValue → ValueReview`. Values belong to a
version, so history stays intact. Reviews are append-only; carry-over **copies** a review and links
its source. Runs are both the work ledger and the log of prompts and raw responses. Unique
constraints block duplicate documents and values. [Details](docs/database-design.md).

## Coordination

Postgres holds everything that must survive; Redis only carries a `runId` to wake the worker. The
API enqueues without waiting. A worker claims a run with a lease, and only the current lease holder
can write. The reconciler requeues expired runs (failing them after 3 claims) and re-adds every
queued one, which covers failed enqueues, dead workers and `FLUSHALL`. A crash before the LLM
response is saved costs a second call, but never duplicate values. [Details](docs/reconciler.md).

## Open decisions

| Decision | Choice and reason |
|---|---|
| New version during extraction | **Supersede.** Queueing pays to read replaced text; rejecting makes users wait. The old one gets no values |
| “Unchanged” | Same normalized value **and** same line or sentence; position and wrapping ignored. Values sharing a sentence are flagged together; doubtful line breaks are joined, since an extra review is cheaper than a stale approval. A gap has no evidence, so its correction is shown but not carried. [Known blind spots](docs/system-design.md#unchanged-evidence): changed headings and very short repeated quotes |
| “Verbatim” evidence | Exact characters, except whitespace runs, since PDF wrapping is layout. It may not cut through a word or amount. The stored quote is an exact slice of the text, and the value must be written in it, so rewritten values become gaps |
| Corrections | **Annotations** beside the untouched extraction, not replacements. What the model said stays visible next to what the reviewer decided, and carry-over compares extraction with extraction, so a correction never looks like a document change. The cost: readers must use `effectiveValue`, not `value` |
| Version text | Parsed once and stored, so version N is always checked against version N |
| Wrong upload | **Withdraw, never delete**, because history must remain. Not for a first version |
| Repeated upload | Same PDF bytes and type are one document, so double-clicks and client retries cannot create copies. `POST /documents` then returns the existing one with `200` and `duplicate: true`, even if it has newer versions. For versions only the current file is ignored, so reversals can be recorded |
| UI updates | **Server-sent events** through Redis pub/sub, so reviewers see each other’s changes. Events only say what changed; the browser reloads from Postgres. Polling while busy, on focus and every 30 s covers a broken stream. [Details](docs/system-design.md#live-updates) |
| LLM | Groq `openai/gpt-oss-120b`. A free key lets anyone run the app, and strict JSON schema output covers the structured-output need. The trade-off is free-tier rate limits, so one job runs at a time. The pipeline depends only on the `LlmClient` interface, so another provider needs an adapter and a change to the worker's setup |

## What was cut, and what is next

**Cut:** authentication, reviewer identity, rate limiting, deployment, OCR, tables and multi-column
layouts, “confirmed absent” for gaps, restoring a withdrawal, removing a wrong first upload, and
production hardening (HTTPS, backups, monitoring; the image still has development dependencies and
the database uses default credentials). Do not expose it publicly as it stands.

**Next:** (1) measure extraction and carry-over on real model output across many more documents; (2) retry rate-limit failures
automatically, since today the version fails once SDK retries run out; (3) authentication and upload
limits before any deployment; (4) UI tests; (5) better segmentation on more layouts.

## At 10,000 documents

- **List:** it loads every document, version and current value. Paginate, filter, and aggregate
  counts in SQL.
- **Live updates:** every list viewer reloads on every change. Paginate, send finer events and limit the reload rate.
- **Reconciler:** it re-adds every queued run every 5 s. Re-add only older ones, in capped batches.
- **Throughput:** add workers and concurrency behind a shared rate limiter on a paid LLM tier;
  leases already allow it, but should use database time.
- **Storage:** move PDFs to object storage and expire old prompts and responses.
- **Operations:** alert on queue age, failure rate and expired leases; size connection pools.
