# Database design

[← README](../README.md) · [System](system-design.md) · [User flows](user-flows.md) · [Reconciler](reconciler.md) · [Idempotency](idempotency.md)

## Summary

Postgres is the only system of record. Five tables model one chain:
**document → version → run → value → review**. The application never deletes rows: new versions add,
reviews append, and wrong uploads are marked withdrawn.

## What it does

- Keeps every version's file, text, values and reviews queryable.
- Records each extraction attempt with its prompt and raw response.
- Acts as the work ledger the worker and reconciler run from.
- Enforces uniqueness in the database, not only in application code.

## How it is built

```mermaid
erDiagram
    Document ||--o{ DocumentVersion : has
    DocumentVersion ||--o{ ExtractionRun : "attempted by"
    DocumentVersion ||--o{ ExtractedValue : has
    ExtractionRun ||--o{ ExtractedValue : produced
    ExtractedValue ||--o{ ValueReview : "reviewed by"
    ExtractedValue |o--o{ ExtractedValue : "previous value"
    ValueReview |o--o{ ValueReview : "carried from"
    Document {
        string id PK
        enum type
        string title
        string originalFileHash
    }
    DocumentVersion {
        string id PK
        int versionNumber
        bytes fileData
        string fileHash
        string parsedText
        enum status
        datetime withdrawnAt
    }
    ExtractionRun {
        string id PK
        int attemptNumber
        enum status
        string prompt
        string rawResponse
        string leaseToken
        datetime leaseUntil
        int claimCount
    }
    ExtractedValue {
        string id PK
        string fieldKey
        string value
        string evidenceQuote
        string gapReason
        enum change
    }
    ValueReview {
        string id PK
        int revision
        enum action
        string correctedValue
        string note
    }
```

The schema is in [`schema.prisma`](../packages/database/prisma/schema.prisma).

### Tables

| Table | One row is | Important columns |
|---|---|---|
| `Document` | A logical document | `type`; `originalFileHash` (SHA-256 of version 1) |
| `DocumentVersion` | One uploaded file | `fileData` (the PDF); `parsedText` (written once); `status`; `failureCode`, `failureMessage`; `withdrawnAt` |
| `ExtractionRun` | One attempt at a version | `status`; `model`, `prompt`, `rawResponse`; `leaseToken`, `leaseUntil`, `claimCount` |
| `ExtractedValue` | One field of one version | `value` and `evidenceQuote`, or `gapReason`; `change`; `previousValueId`; `position` |
| `ValueReview` | One decision | `revision`; `action`; `correctedValue`, `note`; `carriedFromReviewId` |

### How versions, values and reviews relate

- **Values belong to a version.** A new version gets new rows, so old results stay as they were.
- `previousValueId` links a value to the one it was compared with. Following these links finds the
  last reviewed value of a field. `change` is `UNCHANGED` also when a field is missing both times.
- **Reviews belong to a value** and are append-only. The highest `revision` wins.
- **Carry-over copies the latest review** to the new value and sets `carriedFromReviewId`. History
  is never moved or rewritten.
- **The extraction is never edited.** The API's `effectiveValue` is the latest correction if there
  is one, otherwise `value`.
- `pending` is the absence of a review. It is not stored.

### Constraints

| Constraint | Guarantees |
|---|---|
| `Document unique(type, originalFileHash)` | One document per PDF and type, even under concurrent uploads |
| `DocumentVersion unique(documentId, versionNumber)` | No duplicate version numbers |
| `ExtractionRun unique(versionId, attemptNumber)` | Ordered attempts |
| Partial unique index `ExtractionRun_one_active_per_version` | At most one `QUEUED` or `EXTRACTING` run per version |
| `ExtractedValue unique(versionId, fieldKey)` | **No duplicate values**, whatever the application does |
| `ValueReview unique(valueId, revision)` | Two reviews cannot take the same place in history |

`ExtractionRun` is also indexed on `(status, leaseUntil)` for the reconciler. The partial index is
written in SQL in the migration, since the Prisma schema does not declare it.

### States

`status` (`QUEUED`, `EXTRACTING`, `EXTRACTED`, `FAILED`) exists on versions and runs. A run is one
attempt; its version mirrors the outcome. `withdrawnAt` is separate from status.

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> EXTRACTING: claimed
    EXTRACTING --> EXTRACTED: results committed
    EXTRACTING --> FAILED: PDF or LLM error, or 3 lost claims
    EXTRACTING --> QUEUED: lease expired
    QUEUED --> FAILED: superseded or withdrawn
    EXTRACTING --> FAILED: superseded or withdrawn
    FAILED --> QUEUED: retry (version only, with a new run)
```

| `failureCode` | Cause |
|---|---|
| `PARSE_ERROR` | The PDF could not be read or has no text |
| `LLM_ERROR` | The LLM request failed or no key is set |
| `INVALID_RESPONSE` | The response had the wrong shape |
| `WORKER_LOST` | The run was claimed 3 times without finishing |
| `SUPERSEDED` | A newer version arrived first |
| `WITHDRAWN` | The version was withdrawn before finishing |

### Terms used by queries

| Term | Definition |
|---|---|
| **Current version** | Highest `versionNumber` with `withdrawnAt` null |
| **Review head** | Highest `EXTRACTED` version with `withdrawnAt` null. Only its values accept reviews |
| **Comparison base** | Highest such version *below* the one being committed |

### Concurrency

Every state change to an existing document starts with `SELECT … FOR UPDATE` on its `Document` row
(`packages/core/src/shared.ts` → `withDocumentLock`). Uploads, claims, result commits, failures,
reconciler changes, reviews, retries and withdrawals are therefore serialized per document, with one
lock order. Different documents do not block each other.

Two writes happen outside the lock: saving parsed text, and writes to a run guarded by its lease
token (prompt, raw response, lease renewal).

## Flow trace: what each operation writes

| Operation | Writes |
|---|---|
| Upload a new document | Insert document, version 1 and run in one nested create |
| Upload a revision | Fail unfinished runs and versions (`SUPERSEDED`); insert version and run |
| Claim | Run → `EXTRACTING` with token, lease and `claimCount + 1`; version → `EXTRACTING` |
| Extract | Version `parsedText`; run `prompt`, `model`, then `rawResponse` |
| Commit | Run and version → `EXTRACTED`; insert values; insert carried reviews |
| Fail | Run and version → `FAILED` with code and message |
| Retry | Insert a new run; version → `QUEUED`; old runs stay |
| Review | Insert one `ValueReview` |
| Withdraw | Set `withdrawnAt`; stop unfinished work. No rows removed |

The commit is a single transaction: all values, carried reviews and the status change appear
together or not at all.

### Reads

| Read | Source |
|---|---|
| List and progress | Values of each document's review head, with their latest review |
| Document detail | Current version; its values once extracted |
| Version history | Any version, withdrawn ones included |

Code: `packages/core/src/queries.ts` and `views.ts`. Version summaries never load `fileData` or
`parsedText`.

## Migrations

Applied by the `migrate` service with `prisma migrate deploy`. They are append-only.

| Migration | Change |
|---|---|
| `…123114_init` | Initial tables |
| `…000000_review_model` | Leases, reviews and constraints; removes the outbox table. Written for an empty database |
| `…010000_version_numbers` | Added a version counter used by an earlier delete feature |
| `…020000_withdraw_versions` | Adds `withdrawnAt` and `WITHDRAWN`; drops that counter |

## Limits

- PDFs, prompts and responses are stored in Postgres with no retention policy.
- Reviews carry no reviewer identity, because there is no authentication.
- Withdrawal is not a privacy delete.
