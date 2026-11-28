# Developer dashboard

[← README](../README.md) · [System](system-design.md) · [Reconciler](reconciler.md)

## Summary

An add-on beyond the assignment: a read-only page at `/dev` that shows how each PDF became reviewed
values. It is **off by default**.

## What it does

One screen, mostly pictures, made to be talked over.

| Part | Shows |
|---|---|
| Top bar | Recent uploads. The newest is followed until you pick one |
| Flow | Upload → Redis queue → Worker → AI → Proof check → Save & compare → Human review, each with a few words |
| Postgres bar | Under the flow: how many documents, versions, values and reviews are saved |
| Field chips | Each field as carried over ↷, reviewed ✓, needs review ! or not found ✕. No values |
| AI panels | The saved prompt and the raw reply |
| Live | A left-to-right timeline, such as App offline → App back → Picked up again → Done |

A stage is grey before it is reached, orange and moving while current, green when done and red if it
failed. **Recovered** and **Fake AI** badges appear on the stage concerned. The ten recorded steps
are grouped into the seven stages in `apps/web/src/pages/dev/stages.ts`. Values, quotes and reasons
are not repeated here: **Open in app** shows them.

## Run it

```sh
DEV_DASHBOARD=true docker compose up -d --build    # your normal app, with the dashboard
```

Then open http://localhost:8080/dev.

**Do not enable it on a public deployment.** It has no authentication and shows prompts, model
replies and document text.

## How it is built

| Part | Location |
|---|---|
| Step states and read models | `packages/core/src/inspect.ts` |
| Grouping steps into stages | `apps/web/src/pages/dev/stages.ts` |
| `GET /dev/overview`, `GET /dev/runs/:id` | `apps/api/src/routes/dev.ts`, registered only when enabled |
| Queue counts, `null` after 1 s without Redis | `packages/queue/src/index.ts` |
| Page | `apps/web/src/pages/dev/` |

No database changes were needed: steps are derived from existing rows. After each response, the
overview refreshes in 0.5 s and the selected run in 2 s.

## Flow trace

1. The page asks `GET /dev/overview`: counts come from Postgres, job counts from Redis.
2. For the selected run it asks `GET /dev/runs/:id`. The choice is kept in the URL (`?run=`).
3. The first step that has not happened is where the run is now, or where it failed.
4. The Live timeline compares each refresh with the one before.

## Demo

`scripts/demo/demo.sh` runs a **separate copy** with its own containers and database, using the
Groq key in `.env`. App: http://localhost:8090. Dashboard: http://localhost:8090/dev.

| Command | Effect |
|---|---|
| `start` | Build and start; keeps demo data |
| `fresh` | Delete the demo database only, then start |
| `slow` | Use a stand-in that waits 20 s and finds nothing |
| `real` | Use the real model again |
| `break` | `FLUSHALL`, then restart every service |
| `stop` | Stop the demo |

### Script

Before recording, run `scripts/demo/demo.sh fresh` and keep the dashboard open in its own tab.

| # | Do | Show |
|---|---|---|
| 1 | Open the invoice and approve or correct all five values | Each value sits beside its quote |
| 2 | Upload `fixtures/documents/invoice-001.v2.pdf` as a new version | Only due date and total need review |
| 3 | Look at the dashboard, which follows the newest upload | Green flow, 3 carried over, orange chips on due date and total, the AI panels |
| 4 | Pick **Market report v1** | Proof check shows 5 ✓ 1 ✗ and one red chip; **Open in app** shows the reason |
| 5 | `scripts/demo/demo.sh slow` | |
| 6 | Upload `fixtures/documents/invoice-001.pdf` as a new **lease** version | The AI stage pulses **Thinking…** with a Fake AI badge |
| 7 | `scripts/demo/demo.sh break` | **App offline** appears, then the flow returns |
| 8 | Wait, about 50 s | A **Recovered** badge, and the timeline ends in Done |
| 9 | Open the invoice, version 1 | The reviews are still there |
| 10 | `scripts/demo/demo.sh real` | |

Say that the stand-in shows **recovery, not extraction quality**. If you cut the wait from the
video, say so.

## Limits

- The overview refreshes about twice a second, because a restart can take only about a second.
- The database keeps no event history. The Live timeline covers only the time the page is open, and can
  miss changes that happen between refreshes. For example, a requeued run is usually claimed again
  before the next refresh.
- It fits one screen from 1366×768 up for the sample documents. Narrow screens stack and scroll.
- A run shows when it was last claimed, not every claim.
- Only the document prompt is stored per run. The system prompt is a constant in
  `packages/extraction/src/prompt.ts`.
- The page has no automated UI tests.
