import type { VersionSummary } from "@document-review/contracts";
import { isInProgress } from "../format.js";

interface Props {
  version: VersionSummary;
  /** An older version that can still be reviewed while this one is unavailable. */
  reviewableNumber: number | null;
  busy: boolean;
  onRetry: () => void;
  onReviewOlder: (() => void) | undefined;
  /** A short strip, used when an older version's values share the screen. */
  compact?: boolean;
}

/** Explains a version that has no values yet: what happened, what is safe and what to do next. */
export function VersionState(props: Props) {
  const { version, reviewableNumber, busy, onRetry, onReviewOlder, compact } = props;
  const { number, failure } = version;
  const className = `panel state ${compact ? "compact" : ""}`;
  const older = onReviewOlder && (
    <button type="button" onClick={onReviewOlder}>
      Review version {reviewableNumber}
    </button>
  );

  if (version.withdrawn) {
    return (
      <section className={className} role="status">
        <h2>Version {number} was withdrawn</h2>
        <p>It is kept for history and was not fully read, so it has no values.</p>
        {older && <div className="actions">{older}</div>}
      </section>
    );
  }
  if (isInProgress(version.status)) {
    const waiting = version.status === "queued";
    return (
      <section className={className} role="status">
        <h2>
          Version {number} is {waiting ? "waiting to be read" : "being read"}
        </h2>
        <p>
          You can leave this page. It updates by itself.
          {reviewableNumber !== null && " Your earlier reviews are safe."}
        </p>
        {older && <div className="actions">{older}</div>}
      </section>
    );
  }
  if (!failure) return null;

  const replaced = failure.code === "superseded";
  return (
    <section className={`${className} failed`}>
      <h2>{replaced ? `Version ${number} was not read` : `We could not read version ${number}`}</h2>
      {!replaced && (
        <p>
          {reviewableNumber === null
            ? "Your file is safe."
            : "Your file and earlier reviews are safe."}
          {version.retryable && " Try again."}
        </p>
      )}
      <p className="muted">Details: {failure.message}</p>
      <div className="actions">
        {version.retryable && (
          <button type="button" className="primary" disabled={busy} onClick={onRetry}>
            Try again
          </button>
        )}
        {older}
      </div>
    </section>
  );
}
