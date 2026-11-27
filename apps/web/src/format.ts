import type { DocumentType, ExtractionStatus, VersionSummary } from "@document-review/contracts";

export const TYPE_LABELS: Record<DocumentType, string> = {
  invoice: "Invoice",
  lease: "Lease",
  market_report: "Market report",
};

const STATUS_LABELS: Record<ExtractionStatus, string> = {
  queued: "Waiting",
  extracting: "Reading",
  extracted: "Ready",
  failed: "Failed",
};

/** The plain word shown for each state. A superseded version was replaced, not broken. */
export function statusLabel(version: VersionSummary) {
  if (version.withdrawn) return "Withdrawn";
  return version.failure?.code === "superseded" ? "Replaced" : STATUS_LABELS[version.status];
}

export const humanize = (key: string) => {
  const words = key.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export const isInProgress = (status: ExtractionStatus) =>
  status === "queued" || status === "extracting";
