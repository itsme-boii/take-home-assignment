import type { FieldType } from "@document-review/contracts";
import { findQuote } from "./evidence.js";
import { normalizeValue } from "./normalize.js";
import { type Segment, segmentText } from "./segments.js";

export interface EvidencedValue {
  value: string | null;
  evidenceQuote: string | null;
}

export interface Snapshot extends EvidencedValue {
  parsedText: string;
}

/**
 * Evidence is unchanged when the normalized values are equal and the surrounding line or sentence
 * survives. Position is ignored. A gap has no evidence, so it is never unchanged.
 */
export function isEvidenceUnchanged(type: FieldType, previous: Snapshot, next: Snapshot): boolean {
  if (!previous.value || !next.value || !previous.evidenceQuote || !next.evidenceQuote) {
    return false;
  }
  const before = normalizeValue(type, previous.value);
  if (before === null || before !== normalizeValue(type, next.value)) return false;

  const oldContexts = contextsOf(previous.parsedText, previous.evidenceQuote);
  const newContexts = contextsOf(next.parsedText, next.evidenceQuote);
  if (oldContexts.size === 0 || newContexts.size === 0) return false;

  // A quote with a single home must find that home on the other side. When both quotes repeat,
  // which occurrence was meant is unknown, so every context has to match.
  if (oldContexts.size === 1) return [...oldContexts].every((context) => newContexts.has(context));
  if (newContexts.size === 1) return [...newContexts].every((context) => oldContexts.has(context));
  return (
    oldContexts.size === newContexts.size &&
    [...oldContexts].every((context) => newContexts.has(context))
  );
}

/** The distinct contexts in which a quote occurs, with whitespace normalized. */
function contextsOf(text: string, quote: string): Set<string> {
  const segments = segmentText(text);
  return new Set(
    findQuote(text, quote).map((span) =>
      segments
        .filter((segment: Segment) => segment.start < span.end && segment.end > span.start)
        .map((segment) => segment.content)
        .join(" "),
    ),
  );
}
