# User flows

[← README](../README.md) · [System](system-design.md) · [Database](database-design.md) · [Reconciler](reconciler.md) · [Idempotency](idempotency.md)

## Summary

| # | Flow | Entry point |
|---|---|---|
| 1 | [See what needs attention](#1-see-what-needs-attention) | Home |
| 2 | [Upload a document](#2-upload-a-document) | Home → **Upload** |
| 3 | [Wait for reading](#3-wait-for-reading) | Document page |
| 4 | [Approve or correct](#4-approve-or-correct-a-value) | A value row |
| 5 | [Handle a missing value](#5-handle-a-missing-value) | A **Not found** row |
| 6 | [Upload a revision](#6-upload-a-revision) | **Upload new version** |
| 7 | [Upload while still reading](#7-upload-while-a-version-is-still-being-read) | **Upload new version** |
| 8 | [Recover from a failure](#8-recover-from-a-failure) | **Try again** |
| 9 | [Withdraw a wrong version](#9-withdraw-a-wrong-version) | **⋯** menu |
| 10 | [View history](#10-view-history) | **Version** menu |
| 11 | [Review together](#11-review-the-same-document-together) | Two people on one document |

UI code is in `apps/web/src`; state changes are in `packages/core/src`.

| API status | Shown as |
|---|---|
| `queued` | Waiting |
| `extracting` | Reading |
| `extracted` | Ready |
| `failed` | Failed, or **Replaced** if superseded |
| withdrawn flag | Withdrawn |

---

## 1. See what needs attention

**Summary:** the home page lists documents, those needing a person first.

**What it does:** each row shows type, current version, status, values to review, carried-over and
not-found counts. Order: failed or waiting for review, then being read, then done.

**How it is built:** `pages/DocumentList.tsx` sorts the result of `GET /documents`.

**Flow trace**

1. `GET /documents` → `listDocuments`.
2. Progress comes from each document's latest extracted version in use. If that is older than the
   current version, the row says which version it counts.
3. The list updates when any document changes (`useLiveUpdates.ts`). It also polls while something
   is waiting or reading, 2 s after the previous request finishes (`usePolling.ts`).

## 2. Upload a document

**Summary:** choose a type and a PDF; the document opens immediately.

**What it does:** creates the document and starts reading in the background. Uploading the same PDF
and type again opens the existing document with a notice.

**How it is built:** `createDocument`, made idempotent by a unique constraint.

**Flow trace**

```mermaid
sequenceDiagram
    participant U as User
    participant A as API
    participant P as Postgres
    participant R as Redis
    U->>A: POST /documents
    A->>A: check type, size, PDF signature
    A->>P: find by type and file hash
    alt already uploaded
        A-->>U: 200, duplicate true
    else new
        A->>P: create document, version 1, run
        A-->>R: enqueue (not awaited)
        A-->>U: 201, queued
    end
```

| Problem | The user sees |
|---|---|
| No file chosen | “Choose a PDF file first.” |
| Not a PDF, or over 10 MB | The API's message (`400` or `413`) |
| Server unreachable | “We could not reach the server…” |

## 3. Wait for reading

**Summary:** the user can leave; the page updates itself.

**What it does:** shows **Waiting** or **Being read**. If an older version has values, it stays
available for review.

**How it is built:** `components/VersionState.tsx`, `usePolling.ts` and `useLiveUpdates.ts`. Processing is described in
[system design](system-design.md#flow-trace-one-document-end-to-end).

**Flow trace**

1. The page loads `GET /documents/:id` and `/versions`, then the version to show: the one chosen,
   otherwise the reviewable one, otherwise the current one.
2. While the current version is busy it reloads 2 s after each response, and also on tab focus.
3. A failed load keeps polling, so the page recovers after an API restart.

The worker also announces each status change, so the page usually updates before the next poll.
Polling stays as a fallback; see [live updates](system-design.md#live-updates).

## 4. Approve or correct a value

**Summary:** check a value against its passage, then decide.

**What it does:** values are grouped **To review**, **Reviewed**, **Carried over**. Every row shows
its quote or gap reason. One row is open at a time, its passage highlighted. Saving opens the next
waiting value. A correction needs a value, takes an optional note, and keeps the original visible.

**How it is built:** `components/ValueCard.tsx`, `SourceText.tsx`; `core/src/review.ts` → `reviewValue`.
Reviews are append-only.

An approval shows as done on click and the next value opens. A correction waits for the server, so
a failed save keeps the typed text.

**Flow trace**

1. `POST /values/:id/review`; the UI includes `expectedLatestReviewId`.
2. Lock the document.
3. Check the value is on the review head, nobody reviewed it since the screen loaded, and a gap is
   not being approved.
4. Insert the review with the next `revision`; return the updated value.
5. After the commit, tell everyone viewing. If an approval was refused, the page puts the value back
   and says why.

| Problem | Result |
|---|---|
| Someone else reviewed first, or a double-click | `409 STALE_REVIEW`; nothing is overwritten and the user is told |
| A newer version was just extracted | `409 VERSION_NOT_REVIEWABLE` |
| Empty correction | The UI asks for a value |

After a correction, **Approve original** accepts the extracted value instead.

## 5. Handle a missing value

**Summary:** a value without supporting evidence is shown as **Not found**.

**What it does:** shows the reason and an input. The user may supply a value and a note, but cannot
approve a gap.

**How it is built:** `validateFields` stores `value = null` with `gapReason`.

**Flow trace**

1. The model returns no value, its quote is missing from the text, or the value is not written in the
   quote or is not of the field's type.
2. The field is stored as a gap.
3. **Save value** records a correction; the original stays **Not found**.

A gap has no evidence, so it is never carried over, even with a correction. If it is still missing
in the next version it is not marked changed, and the earlier correction is shown as the last review.

## 6. Upload a revision

**Summary:** only what changed comes back for review.

**What it does:** reviews on unchanged evidence are **carried over**. Changed values return to **To
review** with the previous value, quote and review. A value still waiting also shows the last one
that was reviewed, so an unreviewed version in between does not hide it.

**How it is built:** `uploadVersion`, then `commitValues` using `isEvidenceUnchanged`.

**Flow trace**

1. `POST /documents/:id/versions`.
2. If the file equals the **current** one: `200`, nothing changes. An older file is accepted.
3. A new version and run are created and processed.
4. In the commit transaction, each field is compared with the comparison base:

```mermaid
flowchart TD
    A[New value] --> B{Existed before?}
    B -- No --> N["new, to review"]
    B -- Yes --> C{Same value and same context?}
    C -- No --> D["changed: to review, previous shown"]
    C -- Yes --> E{Previously reviewed?}
    E -- Yes --> F["unchanged: review copied, carried over"]
    E -- No --> G["unchanged: still to review"]
```

On the sample invoice with all of version 1 reviewed, only **due date** and **total amount** need
review. Reviews made on version 1 while version 2 is being read are included. When version 2
succeeds, version 1 becomes read-only.

## 7. Upload while a version is still being read

**Summary:** the newer file wins (**supersede**).

**What it does:** the unfinished version shows **Replaced**. Its result is never saved.

**How it is built:** `uploadVersion` → `stopExtraction` clears the lease token.

**Flow trace**

1. Version 2 is being read; version 3 arrives.
2. Version 2 and its run become `FAILED` / `SUPERSEDED`.
3. If version 2's LLM response arrives later, its writes match no row and it is discarded.
4. Version 3 is compared with the last version that was extracted.

Version 2 cannot be retried while version 3 is in use. A request already sent may still use quota.

## 8. Recover from a failure

**Summary:** a failure is a visible state with a way forward.

**What it does:** shows what failed, what is safe, the reason, and **Try again**. An older extracted
version stays reviewable.

**How it is built:** `failRun` records it; `retryExtraction` creates a new run.

**Flow trace**

1. `POST /documents/:id/versions/:n/extract`.
2. If already waiting or reading: `200`, the same run.
3. If failed and current: new run, `202`, enqueue.
4. Extracted, withdrawn or replaced versions return `409`.

Crashes need no user action: see the [reconciler](reconciler.md).

## 9. Withdraw a wrong version

**Summary:** stop using a wrong upload without losing history.

**What it does:** the previous version becomes current with its reviews. The wrong version is marked
**Withdrawn** and stays readable. The next upload is compared with the version before it.

**How it is built:** `core/src/withdrawal.ts` → `withdrawVersion`, which sets `withdrawnAt`.

**Flow trace**

1. **⋯ → Withdraw version n**, then confirm.
2. `POST /documents/:id/versions/:n/withdraw`.
3. Lock the document. If already withdrawn, return `200`.
4. Require the current version, with an earlier one to return to.
5. Stop unfinished work and set `withdrawnAt`.
6. If the previous version had been replaced, it becomes retryable.

| Rule | Reason |
|---|---|
| Only the current version | Later versions may hold reviews copied from earlier ones |
| Not the first version in use | There is nothing to return to, so the menu is hidden |
| No restore | Upload the file again as a new version |
| Not a privacy delete | The file remains stored |

## 10. View history

**Summary:** every version remains readable.

**What it does:** the **Version** menu lists all versions with their status. Older and withdrawn
versions are read-only.

**How it is built:** `GET /documents/:id/versions` and `…/versions/:n`.

**Flow trace**

1. Choose a version; the URL gets `?version=n`.
2. The API returns that version's own text and values.
3. `reviewable` is true only for the review head, which decides whether actions appear.

## 11. Review the same document together

**Summary:** each person sees the others’ changes without reloading.

**What it does:** reviews, new and withdrawn versions, and extraction status appear on every open
copy of the document and on the list. Nothing typed is overwritten while the same version is shown.

**How it is built:** `routes/events.ts`, `useLiveUpdates.ts` and `pages/DocumentPage.tsx`. See
[live updates](system-design.md#live-updates).

**Flow trace: B is correcting a value that A approves**

```mermaid
sequenceDiagram
    participant A as Reviewer A
    participant S as Server
    participant B as Reviewer B
    B->>B: starts typing a correction
    A->>S: approve the same value
    S-->>B: event: changed
    B->>S: reload
    Note over B: card stays in place, shows Approved, draft kept
    B->>S: save correction, with the review B started from
    S-->>B: 409 STALE_REVIEW
    Note over B: nothing overwritten, B is told
```

| Situation | Result |
|---|---|
| Both approve at once | One review is saved; both screens show it |
| A approves a value B is only looking at | It moves to **Reviewed** on B's screen |
| A newer version becomes reviewable while B is typing | B's page switches to it and the draft is lost |
| The connection drops | The browser reconnects and reloads |

## Screen behaviour

On wide screens, values and document text scroll separately. Narrow or very short screens scroll as
one page.
