import type { ExtractedValueView, Review, ReviewRequest } from "@document-review/contracts";
import { type FormEvent, useState } from "react";
import { api, RequestError } from "../api.js";
import { humanize } from "../format.js";

interface Props {
  value: ExtractedValueView;
  reviewable: boolean;
  /** Only the open row shows its actions, so one value has attention at a time. */
  open: boolean;
  onSelect: () => void;
  /** Called after every attempt. `conflict` is set when someone else's review got there first. */
  onReviewed: (result: { saved: boolean; conflict?: string }) => Promise<void>;
}

interface Draft {
  value: string;
  note: string;
  /** Captured when editing starts, so a review made meanwhile is reported rather than overwritten. */
  basedOnReviewId: string | null;
}

const STATE_LABELS = { pending: "To review", approved: "Approved", corrected: "Corrected" };

export function ValueCard(props: Props) {
  const { value, reviewable, open, onSelect, onReviewed } = props;
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // A missing value has nothing to approve, so its input is offered straight away.
  const isOpenGap = value.value === null && value.reviewState === "pending";
  const emptyDraft = { value: "", note: "", basedOnReviewId: value.review?.id ?? null };

  async function submit(request: ReviewRequest) {
    setBusy(true);
    setError(undefined);
    let result: { saved: boolean; conflict?: string } = { saved: false };
    try {
      await api.review(value.id, request);
      setDraft(undefined);
      result = { saved: true };
    } catch (cause) {
      if (cause instanceof RequestError && cause.code === "STALE_REVIEW") {
        setDraft(undefined);
        // Reported by the page, because this card may move to another list on refresh.
        result.conflict = `${humanize(value.fieldKey)} changed while you were here. We did not save over it. Check the latest review, then try again if needed.`;
      } else {
        setError(cause instanceof Error ? cause.message : "Your review was not saved. Try again.");
      }
    }
    await onReviewed(result);
    setBusy(false);
  }

  function saveCorrection(event: FormEvent) {
    event.preventDefault();
    if (!draft?.value.trim()) {
      setError("Enter the correct value to save.");
      return;
    }
    submit({
      action: "correct",
      correctedValue: draft.value,
      ...(draft.note.trim() && { note: draft.note }),
      expectedLatestReviewId: draft.basedOnReviewId,
    });
  }

  const edit = (change: Partial<Draft>) => {
    setError(undefined);
    setDraft((current) => ({ ...(current ?? emptyDraft), ...change }));
  };

  const form = (
    <form onSubmit={saveCorrection} className="correct-form">
      <label>
        {isOpenGap ? "Add the value, if you know it" : "Correct value"}
        <input
          value={draft?.value ?? ""}
          onChange={(event) => edit({ value: event.target.value })}
        />
      </label>
      <label>
        {isOpenGap ? "Note, such as where you found it (optional)" : "Note (optional)"}
        <input value={draft?.note ?? ""} onChange={(event) => edit({ note: event.target.value })} />
      </label>
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          {isOpenGap ? "Save value" : "Save"}
        </button>
        {!isOpenGap && (
          <button type="button" onClick={() => setDraft(undefined)}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );

  return (
    <article className={`row ${open ? "open" : ""}`}>
      <Summary value={value} open={open} onSelect={onSelect} />

      {open && (
        <div className="row-details">
          {value.previous && value.change === "changed" && value.previous.evidenceQuote && (
            <p className="muted note">
              Version {value.previous.versionNumber} said{" "}
              <q className="old-quote">{value.previous.evidenceQuote}</q>
            </p>
          )}
          {value.review?.note && <p className="note">Note: {value.review.note}</p>}

          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}

          {reviewable &&
            (draft || isOpenGap ? (
              form
            ) : (
              <div className="actions">
                {value.value !== null && value.reviewState !== "approved" && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      submit({
                        action: "approve",
                        expectedLatestReviewId: value.review?.id ?? null,
                      })
                    }
                  >
                    {value.reviewState === "corrected" ? "Approve original" : "Approve"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => edit({ value: value.effectiveValue ?? "" })}
                >
                  Correct
                </button>
              </div>
            ))}
        </div>
      )}
    </article>
  );
}

/** What a reviewer needs without opening a row: the value, its evidence or gap, and what changed. */
function Summary({ value, open, onSelect }: Pick<Props, "value" | "open" | "onSelect">) {
  const { previous } = value;
  // Repeating an original that matches the correction would only add noise.
  const showOriginal = value.reviewState === "corrected" && value.effectiveValue !== value.value;
  return (
    <button type="button" className="summary" onClick={onSelect} aria-expanded={open}>
      <span className="summary-top">
        <span className="field-name">{humanize(value.fieldKey)}</span>
        <span className={`state-word ${value.reviewState}`}>{STATE_LABELS[value.reviewState]}</span>
      </span>
      <span className="value">{value.effectiveValue ?? "Not found"}</span>
      {value.change === "changed" && previous && (
        <span className="was">
          Changed. Version {previous.versionNumber} was {previous.value ?? "not found"} ·{" "}
          {describeReview(previous.review)}
        </span>
      )}
      {showOriginal && <span className="muted note">Original: {value.value ?? "Not found"}</span>}
      {value.value === null ? (
        <span className="reason">Reason: {value.gapReason}</span>
      ) : (
        <span className="quote">{value.evidenceQuote}</span>
      )}
    </button>
  );
}

function describeReview(review: Review | null): string {
  if (!review) return "not reviewed";
  if (review.action === "approved") return "approved";
  return `corrected to ${review.correctedValue}${review.note ? ` (note: ${review.note})` : ""}`;
}
