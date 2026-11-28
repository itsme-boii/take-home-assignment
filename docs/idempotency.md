# Idempotency and duplicate protection

[← README](../README.md) · [System](system-design.md) · [Database](database-design.md) · [User flows](user-flows.md) · [Reconciler](reconciler.md)

## Summary

Requests, jobs and recovery can all repeat. The guarantee is that **repetition never duplicates
documents or values**, enforced by database constraints as well as application checks. It does
**not** guarantee exactly one LLM call.

## What it does

| Repeated action | Outcome |
|---|---|
| Same PDF and type uploaded as a document | One document; later calls get `200`, `duplicate: true` |
| Current file uploaded again as a version | `200`, `duplicate: true`; no new run, nothing interrupted |
| **Older** file uploaded as a version | A **new** version, on purpose: a change can be reversed |
| Retry pressed repeatedly | One new run; while active it is returned with `200` |
| Same job delivered twice | One delivery processes it |
| Job delivered after completion | Skipped |
| Late result from a replaced worker | Discarded |
| Withdraw pressed repeatedly | `200`; `withdrawnAt` does not change |
| Same review sent twice | One review. With `expectedLatestReviewId` the second gets `409 STALE_REVIEW`; without it, the existing review is returned |
| Reconciler re-adds a run | Ignored while its job exists; otherwise the claim rules apply |
| Seed run again | Documents already present are skipped |
| Change notice repeated or lost | Nothing is written. A repeat causes another reload; a loss is covered by the 30 s reload and the reload on focus |

A client that sends `expectedLatestReviewId` and lost the first response sees a conflict and should
reload. One that leaves it out can safely send the same review again.

## How it is built

Layers, from cheapest to strongest. A later layer holds even if an earlier one fails.

| Layer | Mechanism | Code |
|---|---|---|
| Queue | BullMQ job id = run id; finished jobs are removed | `queue/src/index.ts` |
| Serialization | `SELECT … FOR UPDATE` on the document row | `core/src/shared.ts` → `withDocumentLock` |
| Claim | Conditional update: `QUEUED`, or an expired lease, and under 3 claims | `pipeline.ts` → `claimRun` |
| Fencing | Worker writes require the current lease token | `pipeline.ts` → `ownedBy` |
| Response reuse | A saved `rawResponse` is not requested again | `pipeline.ts` → `extract` |
| Atomic commit | Values, carried reviews and status in one transaction | `pipeline.ts` → `commitValues` |
| Optimistic check | `expectedLatestReviewId` | `core/src/review.ts` |
| Database | Unique constraints | [Database design](database-design.md#constraints) |

## Flow trace

### Two uploads of the same PDF at once

```mermaid
sequenceDiagram
    participant A as Request A
    participant B as Request B
    participant P as Postgres
    A->>P: find by type and hash: none
    B->>P: find by type and hash: none
    A->>P: create
    B->>P: create
    P-->>B: unique violation (P2002)
    B->>P: read the existing document
    Note over A: 201, enqueues the run
    Note over B: 200, duplicate, enqueues nothing
```

A version upload takes the document lock first, so concurrent requests run one at a time and the
later one sees the file is already current.

### Two deliveries of one job

```mermaid
sequenceDiagram
    participant W1 as Delivery 1
    participant W2 as Delivery 2
    participant P as Postgres
    W1->>P: claim
    P-->>W1: 1 row, token A
    W2->>P: claim
    P-->>W2: 0 rows
    Note over W2: skipped, no LLM call
    W1->>P: commit with token A
```

### A stale worker

1. Worker 1 stalls and its lease expires.
2. The run is claimed again with a new token.
3. Worker 1 wakes and writes with the old token: **0 rows**, so it reports `discarded`.

Superseding and withdrawing clear the token, which discards late results the same way.

### Crash points

| Worker dies | On recovery | Extra LLM call |
|---|---|---|
| Before the request | Runs normally | No |
| After sending, before saving the response | Requests again | **Yes** |
| After saving the response | Reuses it | No |
| During the commit | The transaction rolls back; the saved response is reused | No |
| After the commit | Run is finished; any redelivery is skipped | No |

## Verification

| Guarantee | Tests (`packages/core/test`, `apps/api/test`) |
|---|---|
| Concurrent document uploads | “creates one document and one run from ten simultaneous uploads” |
| Concurrent revision uploads | “creates one new version from simultaneous uploads of a revision” |
| HTTP duplicate response | “answers 201 once, then 200 with the same document” |
| Current versus older file | “ignores the current file…”, “accepts an older file as a new version…” |
| Double delivery | “lets only one of two simultaneous deliveries call the LLM” |
| Redelivery | “skips a job redelivered after completion” |
| Stale worker | “discards a stale worker's late result” |
| Response reuse | “reuses a saved response after a crash instead of calling the LLM again” |
| Retry | “creates exactly one new run for a failed version, however often it is clicked” |
| Database backstop | “is enforced by the database even without the application's checks” |
| Review double-click | “records one review when approve is double-clicked” |
| Withdraw repeats | “changes nothing when repeated, even at the same moment” |

Run them with `pnpm test:integration`.

## Limits

- No `Idempotency-Key` header. Upload safety comes from file contents.
- Matching is byte for byte: a re-saved PDF with the same visible text is a different file.
- One PDF and type cannot be made into two separate documents on purpose.
- Alternating two files as versions creates new versions and LLM calls. A public deployment needs
  authentication and rate limits.
