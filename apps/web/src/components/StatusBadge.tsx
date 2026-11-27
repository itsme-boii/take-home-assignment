import type { VersionSummary } from "@document-review/contracts";
import { statusLabel } from "../format.js";

export function StatusBadge({ version }: { version: VersionSummary }) {
  return <span className={`badge status-${version.status}`}>{statusLabel(version)}</span>;
}
