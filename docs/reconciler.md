# Reconciler

[← README](../README.md) · [System](system-design.md) · [Database](database-design.md) · [User flows](user-flows.md) · [Idempotency](idempotency.md)

## Summary

A loop in the worker that rebuilds the work list from Postgres. It makes the queue disposable: any
`QUEUED` run gets a job again, and any abandoned run is requeued or visibly failed.

## What it does

| Problem | Why a queue alone is not enough | What the reconciler does |
|---|---|---|
| Enqueue failed after the upload committed | The job never existed | Adds it |
| Worker killed mid-extraction | The run still says `EXTRACTING` | Requeues it after the lease expires |
| Redis flushed | Every job is gone | Re-adds all queued runs; interrupted ones expire and requeue |
| A run keeps losing its worker | It could loop forever | Fails it after 3 claims (`worker_lost`) |

**Why not a transactional outbox:** an outbox guarantees that a committed event is published once.
After a Redis flush, an event already marked published still has no job. Reconciling from run state
is needed anyway, and covers both cases.

## How it is built

| Part | Location |
|---|---|
| Loop | `apps/worker/src/main.ts` → `reconcile` |
| State changes | `packages/core/src/pipeline.ts` → `recoverRuns` |
| Lease and claim | `pipeline.ts` → `claimRun`, `renewLease` |
| Queue | `packages/queue/src/index.ts` |

It runs at worker startup, then 5 s after each pass finishes, so passes in one process never
overlap. An error is logged and the next pass runs as usual.

### Leases

A claim gives the run a random `leaseToken` and a `leaseUntil` time. While working, the worker
renews the lease. Every later write by that worker requires the same token and status
`EXTRACTING`, so a worker that lost the run cannot write to it.

| Setting | Value | Purpose |
|---|---|---|
| `LEASE_MS` | 30 s | How long a silent worker keeps a run |
| Heartbeat | every 10 s (`LEASE_MS / 3`) | Keeps a live worker's lease valid |
| `RECONCILE_MS` | 5 s | Gap between passes |
| `MAX_CLAIMS` | 3 | Claims allowed before `worker_lost` |
| BullMQ `lockDuration`, `stalledInterval` | 15 s, 10 s | Release a dead worker's job id |

The BullMQ settings matter: a job's id is its run id, so a dead worker's job blocks re-adding that
id until BullMQ treats it as stalled. Keeping this shorter than the lease lets the lease set the
recovery time.

## Flow trace: one pass

```mermaid
flowchart TD
    S[Pass starts] --> E["Find EXTRACTING runs with an expired lease"]
    E -->|none| A
    E --> L["For each: lock document, check again"]
    L --> C{claimCount at least 3?}
    C -- Yes --> F["Run and version FAILED, worker_lost"]
    C -- No --> Q["Run and version QUEUED, lease cleared"]
    F --> N["After commit, publish the change to viewers"]
    Q --> N
    N --> A["Read every QUEUED run, oldest first"]
    A --> J["Enqueue each, with the run id as job id"]
    J --> W[Wait 5 s]
```

The second check under the lock matters: the run may have finished, been renewed, been superseded or
been withdrawn since it was listed. Re-adding a run that already has a job does nothing.

### Trace: worker killed during an LLM call

```mermaid
sequenceDiagram
    participant W1 as Worker (killed)
    participant P as Postgres
    participant W2 as Worker (restarted)
    participant R as Redis
    W1->>P: claim, token A
    Note over W1: process dies, heartbeat stops
    Note over P: lease expires
    W2->>P: pass finds expired lease, sets QUEUED
    W2->>R: enqueue runId
    R->>W2: deliver
    W2->>P: claim, token B
    W2->>P: reuse saved response if any, commit
```

## Verification

Run against the full Compose stack with a stand-in LLM that takes **20 s** to answer. Each
interruption happened mid-extraction. Times run from restoring the service to completion, including
the 20 s answer, measured on 27 November 2026, before live updates were added. These runs have not been repeated since.

| Interruption | Outcome | Time |
|---|---|---|
| `FLUSHALL`, then restart of the whole stack | Completed | 41 s |
| Restart of the whole stack | Completed | 41 s |
| Worker killed and started again | Completed | 51 s |
| Redis killed and started again | Completed | 20 s |
| Postgres killed and started again | Completed | 14 s |

No run stayed stuck, no value was duplicated, and an earlier review was kept. The script that ran
these is not part of the repository. Automated tests for the same rules are in
`packages/core/test/pipeline.test.ts` (“requeues an expired run…”, “finds queued work from Postgres
alone…”) and `withdrawal.test.ts` (“leaves nothing for recovery to requeue”).

## Operating notes and limits

- **Something must restart the worker.** Compose restarts crashed containers, but one stopped with
  `docker kill` stays down until `docker compose up -d`. Recovery runs inside the worker.
- **A stuck but running worker keeps its lease.** LLM calls have a 60 s timeout per attempt; PDF
  parsing has no timeout.
- **A crash between sending a request and saving the response** causes a second LLM call.
- **Lease times use the worker's clock,** which assumes workers' clocks agree.
- **Scale:** every pass re-adds all queued runs one at a time. With a large backlog, re-add only
  runs that have waited a while, in capped batches.
- **Observe** it in `docker compose logs worker`: each processed run logs `extracted`, `failed`,
  `skipped` or `discarded`, and failed passes are logged.
