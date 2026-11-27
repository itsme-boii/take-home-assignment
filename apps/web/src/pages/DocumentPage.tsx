import type {
  DocumentDetail,
  ExtractedValueView,
  VersionDetail,
  VersionSummary,
} from "@document-review/contracts";
import { useCallback, useRef, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router";
import { api } from "../api.js";
import { FileButton } from "../components/FileButton.js";
import { SourceText } from "../components/SourceText.js";
import { StatusBadge } from "../components/StatusBadge.js";
import { ValueCard } from "../components/ValueCard.js";
import { VersionState } from "../components/VersionState.js";
import { WithdrawConfirmation } from "../components/WithdrawConfirmation.js";
import { isInProgress, statusLabel, TYPE_LABELS } from "../format.js";
import { usePolling } from "../usePolling.js";

interface PageData {
  document: DocumentDetail;
  versions: VersionSummary[];
  shown: VersionDetail;
}

const isBusy = ({ document }: PageData) => isInProgress(document.currentVersion.status);

export function DocumentPage() {
  const { id = "" } = useParams();
  const [search, setSearch] = useSearchParams();
  const requested = Number(search.get("version")) || null;
  const arrivalNotice = (useLocation().state as { notice?: string } | null)?.notice;

  // Without an explicit choice, show what can be reviewed, which may be older than the upload.
  const load = useCallback(async (): Promise<PageData> => {
    const [document, versions] = await Promise.all([api.getDocument(id), api.listVersions(id)]);
    const number = requested ?? document.reviewableVersionNumber ?? document.currentVersion.number;
    return { document, versions, shown: await api.getVersion(id, number) };
  }, [id, requested]);

  const { data, error, refresh } = usePolling(load, isBusy);
  const [selectedId, setSelectedId] = useState<string>();
  const [message, setMessage] = useState<{ text: string; isError: boolean }>();
  const [busy, setBusy] = useState(false);
  // Holds the version being confirmed, so the prompt closes if another version becomes latest.
  const [confirmingWithdraw, setConfirmingWithdraw] = useState<number>();
  const valueList = useRef<HTMLElement>(null);

  if (!data) {
    return error ? <p className="notice error">{error}</p> : <p className="muted">Loading…</p>;
  }
  const { document, versions, shown } = data;
  const current = document.currentVersion;

  async function run(action: () => Promise<string | undefined>) {
    setBusy(true);
    setMessage(undefined);
    try {
      const text = await action();
      if (text) setMessage({ text, isError: false });
    } catch (cause) {
      setMessage({
        text: cause instanceof Error ? cause.message : "Something went wrong.",
        isError: true,
      });
    }
    await refresh();
    setBusy(false);
  }

  const uploadRevision = (file: File) =>
    run(async () => {
      const result = await api.uploadVersion(id, file);
      setSearch({});
      setSelectedId(undefined);
      const { number } = result.version;
      if (!result.duplicate) {
        const replaced = result.supersededVersions.join(", ");
        return `Version ${number} uploaded.${replaced ? ` It replaced version ${replaced}.` : ""}`;
      }
      return `You already uploaded this file. It is version ${number}. Nothing changed.`;
    });

  const retry = () =>
    run(async () => {
      await api.retry(id, current.number);
      return undefined;
    });

  // Withdrawing returns to the version before, so the first version in use cannot be withdrawn.
  const previousNumber = versions.filter((version) => !version.withdrawn)[1]?.number;

  const withdraw = () =>
    run(async () => {
      await api.withdraw(id, current.number);
      setConfirmingWithdraw(undefined);
      setSearch({});
      setSelectedId(undefined);
      return `Version ${current.number} withdrawn. Version ${previousNumber} is current again.`;
    });

  const values = shown.values ?? [];
  const pending = values.filter((value) => value.reviewState === "pending");
  const reviewed = values.filter((value) => value.reviewState !== "pending" && !value.carriedOver);
  const carried = values.filter((value) => value.carriedOver);
  // With nothing waiting, every row stays closed until the reviewer picks one.
  const selected =
    [...pending, ...reviewed, ...carried].find((value) => value.id === selectedId) ?? pending[0];
  const olderReviewable =
    document.reviewableVersionNumber !== null && document.reviewableVersionNumber !== shown.number
      ? document.reviewableVersionNumber
      : undefined;
  const showOlder =
    olderReviewable === undefined
      ? undefined
      : () => setSearch({ version: String(olderReviewable) });
  const allDone = shown.reviewable && values.length > 0 && pending.length === 0;
  // "All done" would mislead while a newer version is still being read or has failed.
  const isLatest = shown.number === current.number;

  const total = values.length;
  let headline = "";
  if (shown.withdrawn) {
    headline = "Withdrawn · read only";
  } else if (shown.values && !shown.reviewable) {
    headline = "Older version · read only";
  } else if (allDone) {
    headline = isLatest ? "All reviewed" : `Version ${shown.number} is fully reviewed`;
  } else if (shown.values) {
    headline = `${pending.length} of ${total} left to review`;
  }

  /** After a save, brings the next waiting value, listed first, back into view. */
  function showNextValue() {
    const list = valueList.current;
    if (!list) return;
    list.scrollTop = 0;
    // Where the page itself scrolls, as on a phone, the list may have moved above the screen.
    if (list.getBoundingClientRect().top < 0) list.scrollIntoView({ block: "start" });
  }

  const rows = (list: ExtractedValueView[]) => (
    <div className="panel rows">
      {list.map((value) => (
        <ValueCard
          key={value.id}
          value={value}
          reviewable={shown.reviewable}
          open={value.id === selected?.id}
          onSelect={() => setSelectedId(value.id)}
          onReviewed={async ({ saved, conflict }) => {
            setMessage(conflict ? { text: conflict, isError: true } : undefined);
            // Clearing the selection opens the next value that is waiting.
            if (saved) setSelectedId(undefined);
            await refresh();
            if (saved) requestAnimationFrame(showNextValue);
          }}
        />
      ))}
    </div>
  );

  return (
    <div className="review-screen">
      <div className="document-header">
        <div className="document-title">
          <h1>{document.title}</h1>
          <div className="meta">
            <span className="muted">{TYPE_LABELS[document.type]}</span>
            {/* With several versions, the version menu shows each one's number and status. */}
            {versions.length === 1 && (
              <>
                <span className="muted">Version {current.number}</span>
                <StatusBadge version={current} />
              </>
            )}
            {headline && (
              <span className={allDone ? "complete" : "headline"} role="status">
                {headline}
              </span>
            )}
            {total > 0 && shown.reviewable && (
              <span className="progress-bar" aria-hidden="true">
                <span style={{ width: `${((total - pending.length) / total) * 100}%` }} />
              </span>
            )}
          </div>
        </div>
        <div className="actions">
          {versions.length > 1 && (
            <select
              aria-label="Version"
              value={shown.number}
              onChange={(event) => {
                setSelectedId(undefined);
                setSearch({ version: event.target.value });
              }}
            >
              {versions.map((version) => (
                <option key={version.number} value={version.number}>
                  Version {version.number} · {statusLabel(version)}
                </option>
              ))}
            </select>
          )}
          <FileButton label="Upload new version" busy={busy} onFile={uploadRevision} />
          {/* Withdrawing is rare, so it sits behind a menu. */}
          {previousNumber !== undefined && (
            <details className="menu">
              <summary aria-label="More actions">⋯</summary>
              <button
                type="button"
                disabled={busy}
                onClick={(event) => {
                  event.currentTarget.closest("details")?.removeAttribute("open");
                  setConfirmingWithdraw(current.number);
                }}
              >
                Withdraw version {current.number}
              </button>
            </details>
          )}
        </div>
      </div>

      {confirmingWithdraw === current.number && previousNumber !== undefined && (
        <WithdrawConfirmation
          versionNumber={current.number}
          previousNumber={previousNumber}
          busy={busy}
          onConfirm={withdraw}
          onCancel={() => setConfirmingWithdraw(undefined)}
        />
      )}
      {arrivalNotice && <p className="notice">{arrivalNotice}</p>}
      {/* An "uploaded" note is out of date once that version has failed. */}
      {message && (message.isError || current.status !== "failed") && (
        <p className={`notice ${message.isError ? "error" : ""}`} role="status">
          {message.text}
        </p>
      )}
      {error && <p className="notice error">Could not refresh. {error}</p>}

      {/* The latest version is not the one on screen, so say what is happening to it. */}
      {shown.number !== current.number && current.status !== "extracted" && (
        <VersionState
          version={current}
          reviewableNumber={document.reviewableVersionNumber}
          busy={busy}
          onRetry={retry}
          onReviewOlder={undefined}
          compact
        />
      )}
      {shown.values ? (
        <div className="review-layout">
          <section ref={valueList} className="pane values" aria-label="Values">
            {pending.length > 0 && (
              <div className="group">
                <h2 className="attention">To review · {pending.length}</h2>
                {rows(pending)}
              </div>
            )}
            {reviewed.length > 0 && (
              <div className="group">
                <h2>Reviewed · {reviewed.length}</h2>
                {rows(reviewed)}
              </div>
            )}
            {carried.length > 0 && (
              <div className="group">
                <h2>
                  <span className="carried-text">Carried over · {carried.length}</span>
                  <span className="muted hint">Unchanged, so your review still counts</span>
                </h2>
                {rows(carried)}
              </div>
            )}
          </section>
          <SourceText
            versionNumber={shown.number}
            text={shown.parsedText}
            quote={selected?.evidenceQuote ?? null}
          />
        </div>
      ) : (
        <VersionState
          version={shown}
          reviewableNumber={document.reviewableVersionNumber}
          busy={busy}
          onRetry={retry}
          onReviewOlder={showOlder}
        />
      )}
    </div>
  );
}
