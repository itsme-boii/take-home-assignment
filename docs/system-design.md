# System design

[← README](../README.md) · [Database](database-design.md) · [User flows](user-flows.md) · [Reconciler](reconciler.md) · [Idempotency](idempotency.md)

## Summary

A PDF goes in, an LLM extracts a fixed set of fields, and a person checks each value against the
passage it came from. Revised files are re-extracted, and reviews whose evidence did not change are
carried over. **Postgres holds all state. Redis only wakes the worker.**

## What it does

- Accepts invoices, leases and market reports as PDFs, up to 10 MB.
- Extracts in the background, so uploads never wait for the LLM.
- Keeps a value only if its quote is in that version's text; otherwise it is a gap with a reason.
- Records approvals and corrections, keeps every version, and withdraws wrong uploads without
  deleting them.
- Recovers unfinished work after a crash, restart or Redis flush.

## How it is built

```mermaid
flowchart LR
    B[Browser] --> N["web (nginx + React)"]
    N -->|/api| A["api (Fastify)"]
    A -->|state| P[(Postgres)]
    A -.->|wake-up, not awaited| R[(Redis / BullMQ)]
    R --> W[worker]
    W <-->|state, leases| P
    W -->|re-adds queued runs| R
    W -->|prompt, strict JSON schema| L[Groq]
```

### Services (`docker compose up`)

| Service | Role | Starts after |
|---|---|---|
| `postgres` | System of record, with a persistent volume | |
| `redis` | Job queue, with no volume configured by this project | |
| `migrate` | One-shot: applies migrations, then seeds version 1 of each fixture | Postgres healthy |
| `api` | HTTP API, `/health` checks the database | Redis healthy, `migrate` done |
| `worker` | Job consumer and reconciler | Redis healthy, `migrate` done |
| `web` | Static UI; proxies `/api` to `api` | `api` healthy |

### Packages

| Package | Owns | Depends on |
|---|---|---|
| `apps/api` | Input validation, status codes, seed | `core`, `queue`, `database`, `contracts` |
| `apps/worker` | Job handling, reconciler loop | `core`, `queue`, `database`, `extraction` |
| `apps/web` | Review UI | `contracts` |
| `packages/core` | Every state change and read model | `database`, `extraction`, `contracts` |
| `packages/extraction` | PDF text, LLM adapter, evidence and carry-over rules | `contracts` |
| `packages/database` | Prisma schema, migrations, client | |
| `packages/queue` | BullMQ settings | |
| `packages/contracts` | API types, request schema, expected fields | |

Boundaries follow risk. State changes exist only in `core`, so no caller can skip locking.
`extraction` has no database access, so its rules are tested against the real fixtures alone.

### Technology

TypeScript, pnpm and Turborepo · Fastify · Prisma on Postgres 17 · BullMQ on Redis 7 · `unpdf` ·
Groq `openai/gpt-oss-120b` · React and Vite behind nginx · Vitest and Biome.

## Flow trace: one document, end to end

```mermaid
sequenceDiagram
    participant U as Reviewer
    participant A as API
    participant P as Postgres
    participant R as Redis
    participant W as Worker
    participant L as LLM
    U->>A: POST /documents (type, PDF)
    A->>P: document, version 1, run (QUEUED)
    A-->>R: enqueue runId
    A-->>U: 201, status queued
    R->>W: job
    W->>P: claim run (EXTRACTING, lease token)
    W->>W: parse PDF
    W->>P: save text, prompt, model
    W->>L: request
    L-->>W: raw JSON
    W->>P: save raw response
    W->>W: validate evidence
    W->>P: transaction: values, carried reviews, EXTRACTED
    U->>A: GET (polling)
    U->>A: POST /values/:id/review
    A->>P: lock document, append review
```

| Step | Code |
|---|---|
| Receive and check the file | `apps/api/src/upload.ts` → `readUpload` |
| Record the upload | `packages/core/src/uploads.ts` → `createDocument`, `uploadVersion` |
| Wake the worker | `apps/api/src/app.ts` → `schedule` |
| Process the run | `packages/core/src/pipeline.ts` → `processRun` |
| Parse the PDF | `packages/extraction/src/pdf.ts` → `parsePdf` |
| Call the LLM | `packages/extraction/src/groq.ts` → `createGroqClient` |
| Check evidence | `packages/extraction/src/validate.ts` → `validateFields` |
| Decide carry-over | `packages/extraction/src/carry-over.ts` → `isEvidenceUnchanged` |
| Review | `packages/core/src/review.ts` → `reviewValue` |
| Recover | `packages/core/src/pipeline.ts` → `recoverRuns` |

## Extraction rules

### Evidence validation

The parsed text is normalized once (Unicode NFKC, line endings), stored and never changed. A value
is kept only if both hold:

1. **The quote occurs in that text.** Runs of whitespace are interchangeable, because PDF line
   wrapping is layout. Every other character, including case, must match. The stored quote is the
   exact slice of the parsed text.
2. **The quote supports the value.** Dates, money, numbers and percentages are compared by meaning;
   strings must appear as whole words, ignoring case. Ambiguous dates such as `03/04/2025` are
   rejected.

### Unchanged evidence

A value is unchanged when its normalized value is equal **and** its context survives. Context is the
line for labels, headings and table rows, or the sentence for wrapped prose. Position and
whitespace are ignored.

| Case | Result |
|---|---|
| Text reflowed or moved | Unchanged |
| `$100` moves from `Deposit:` to `Fee:` | Changed |
| Quote repeats, and one side has a single context | That context must exist on the other side |
| Quote repeats on both sides | All contexts must match |
| Either side is a gap | Never carried |

Sentence and line detection (`segments.ts`) are heuristics for simple one-column text.

## API

| Endpoint | Success | Errors |
|---|---|---|
| `POST /documents` (`type`, `file`, optional `title`) | `201`; `200` duplicate | `400`, `413` |
| `POST /documents/:id/versions` (`file`) | `201`; `200` if it is the current file | `400`, `404`, `413` |
| `GET /documents` | `200` list with status and progress | |
| `GET /documents/:id` | `200`; `values` is `null` until extracted | `404` |
| `GET /documents/:id/progress` | `200`, for the latest extracted version in use | `404` |
| `GET /documents/:id/versions` and `…/:n` | `200` history, or one version with text and values | `404` |
| `POST /documents/:id/versions/:n/extract` | `202` new run; `200` already active | `404`, `409` |
| `POST /documents/:id/versions/:n/withdraw` | `200`, also when repeated | `404`, `409` |
| `POST /values/:id/review` | `201` | `400`, `404`, `409`, `422` |

Review body: `{ action: "approve" | "correct", correctedValue?, note?, expectedLatestReviewId }`.

In progress counts, `pending`, `approved`, `corrected` and `carriedOver` do not overlap and add up
to `total`. `gaps` overlaps them.

Errors are `{ "error": { "code", "message" } }`.

| Status | Codes |
|---|---|
| `400` | `INVALID_REQUEST`, `FILE_REQUIRED`, `NOT_A_PDF` |
| `413` | `FST_REQ_FILE_TOO_LARGE` |
| `404` | `NOT_FOUND` |
| `409` | `STALE_REVIEW`, `VERSION_NOT_REVIEWABLE`, `ALREADY_EXTRACTED`, `SUPERSEDED`, `WITHDRAWN`, `NOT_LATEST_VERSION`, `NO_EARLIER_VERSION` |
| `422` | `CANNOT_APPROVE_GAP` |
| `500` | `INTERNAL_ERROR` (details are logged, not returned) |

## Failure behaviour

| Failure | Result |
|---|---|
| Unreadable or text-free PDF | Version `failed` (`parse_error`), retryable |
| LLM error after the SDK's retries, or no API key | `failed` (`llm_error`), retryable |
| Response in the wrong shape | `failed` (`invalid_response`); raw response kept |
| One unsupported value | That field is a gap; the version still succeeds |
| Worker dies | Run is requeued when its lease expires; after 3 claims, `failed` (`worker_lost`) |
| Redis down | Uploads still succeed; runs are enqueued when it returns |
| Redis flushed | The reconciler re-adds queued work from Postgres |
| Database error during extraction | Not recorded as a failure; the lease expires and the run is retried |

## Configuration

| Variable | Used by | Default |
|---|---|---|
| `GROQ_API_KEY` | worker | none; extraction fails visibly without it |
| `GROQ_MODEL` | worker | `openai/gpt-oss-120b` (must support strict JSON schema) |
| `GROQ_BASE_URL` | worker | Groq |
| `LEASE_MS`, `RECONCILE_MS`, `MAX_CLAIMS` | worker | `30000`, `5000`, `3` |
| `DATABASE_URL`, `REDIS_URL` | api, worker | set by Compose |
| `WEB_PORT`, `API_PORT`, `POSTGRES_PORT` | Compose | `8080`, `3000`, `5435` |

Compose passes only the `GROQ_*` and port variables from `.env`. To change the timing values under
Compose, add them to the `worker` service.

## Security and production readiness

| Area | Today |
|---|---|
| Exposure | Published ports bind to `127.0.0.1` |
| Input | Type allow-list, PDF signature check, 10 MB limit, schema validation |
| Untrusted document text | The prompt says to ignore instructions in it; evidence checks block unsupported values. A document could still steer the model to a wrong real passage, so human review is the final check |
| Secrets | API key read from the environment; never commit `.env` |
| **Not production ready** | No authentication, reviewer identity or rate limiting; default database credentials; the image keeps development dependencies |

See the README for [what comes next and the 10,000-document plan](../README.md#at-10000-documents).>
