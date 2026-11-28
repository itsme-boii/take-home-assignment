import {
  DOCUMENT_TYPES,
  type DocumentListItem,
  type DocumentType,
} from "@document-review/contracts";
import { type FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "../api.js";
import { StatusBadge } from "../components/StatusBadge.js";
import { isInProgress, plural, TYPE_LABELS } from "../format.js";
import { useLiveUpdates } from "../useLiveUpdates.js";
import { usePolling } from "../usePolling.js";

const anyInProgress = (documents: DocumentListItem[]) =>
  documents.some((document) => isInProgress(document.currentVersion.status));

/** Lower comes first: documents waiting on a person, then ones being read, then finished ones. */
function urgency({ currentVersion, progress }: DocumentListItem) {
  if (currentVersion.status === "failed" || progress.pending > 0) return 0;
  return isInProgress(currentVersion.status) ? 1 : 2;
}

export function DocumentList() {
  const { data, error, refresh } = usePolling(api.listDocuments, anyInProgress);
  useLiveUpdates(refresh);
  // The sort is stable, so the newest document stays first within each group.
  const documents = data && [...data].sort((a, b) => urgency(a) - urgency(b));

  return (
    <div className="home">
      <h1>Your documents</h1>
      <p className="lead">Check each value against the document, then approve or correct it.</p>
      <UploadForm />
      {error && <p className="notice error">{error}</p>}
      {!documents && !error && <p className="muted">Loading…</p>}
      {documents?.length === 0 && <p className="muted">No documents yet. Upload a PDF to start.</p>}
      {documents && documents.length > 0 && (
        <ul className="documents">
          {documents.map((document) => (
            <DocumentRow key={document.id} document={document} />
          ))}
        </ul>
      )}
    </div>
  );
}

function DocumentRow({ document }: { document: DocumentListItem }) {
  const { currentVersion: current, progress, reviewableVersionNumber: reviewable } = document;
  const needsReview = progress.pending > 0;
  return (
    <li>
      <Link
        to={`/documents/${document.id}`}
        className={`panel document-row ${needsReview ? "needs-review" : ""}`}
      >
        <span className="document-name">
          <strong>{document.title}</strong>
          <span className="muted">
            {TYPE_LABELS[document.type]} · Version {current.number}{" "}
            <StatusBadge version={current} />
          </span>
        </span>
        <span className="document-progress">
          {reviewable === null ? (
            <span className="muted">Nothing to review yet</span>
          ) : (
            <>
              <strong className={needsReview ? "attention" : "complete"}>
                {needsReview ? `${progress.pending} to review` : "All reviewed"}
              </strong>
              {reviewable !== current.number && <span>On version {reviewable}</span>}
              {progress.carriedOver > 0 && (
                <span className="carried-text">{progress.carriedOver} carried over</span>
              )}
              {progress.gaps > 0 && <span>{plural(progress.gaps, "value")} not found</span>}
            </>
          )}
        </span>
        <span className="document-action">{needsReview ? "Review" : "Open"}</span>
      </Link>
    </li>
  );
}

function UploadForm() {
  const navigate = useNavigate();
  const [type, setType] = useState<DocumentType>("invoice");
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!file) {
      setError("Choose a PDF file first.");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const created = await api.uploadDocument(type, file);
      navigate(`/documents/${created.id}`, {
        state: created.duplicate
          ? { notice: "You already uploaded this file. Here is the existing document." }
          : null,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The upload failed. Try again.");
      setBusy(false);
    }
  }

  return (
    <form className="panel upload" onSubmit={submit}>
      <label>
        Document type
        <select value={type} onChange={(event) => setType(event.target.value as DocumentType)}>
          {DOCUMENT_TYPES.map((option) => (
            <option key={option} value={option}>
              {TYPE_LABELS[option]}
            </option>
          ))}
        </select>
      </label>
      <label className="file-field">
        PDF file (up to 10 MB)
        <input
          type="file"
          accept="application/pdf"
          onChange={(event) => {
            setFile(event.target.files?.[0]);
            setError(undefined);
          }}
        />
      </label>
      <button type="submit" className="primary" disabled={busy}>
        {busy ? "Uploading…" : "Upload"}
      </button>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
