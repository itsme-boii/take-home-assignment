import type { Span } from "./evidence.js";
import { collapseWhitespace } from "./text.js";

export interface Segment extends Span {
  content: string;
}

const LABEL_LINE = /^[A-Z][^.:]{0,40}:(\s|$)/;
const HEADING_LINE = /^[^a-z]+$/;
const SENTENCE_BREAK = /(?<=[.!?])\s+(?=[A-Z0-9"(“$])/g;
const MINIMUM_WRAPPED_LENGTH = 45;

/**
 * Splits text into the units that give evidence its meaning: a line for labels, headings and
 * table rows, and a sentence for wrapped prose.
 */
export function segmentText(text: string): Segment[] {
  const segments: Segment[] = [];
  const lines = text.split("\n");
  let offset = 0;
  let blockStart = 0;

  for (const [index, line] of lines.entries()) {
    const next = lines[index + 1];
    const lineEnd = offset + line.length;
    if (next === undefined || !continuesOnto(line, next)) {
      pushSentences(segments, text, blockStart, lineEnd);
      blockStart = lineEnd + 1;
    }
    offset = lineEnd + 1;
  }
  return segments;
}

/** Heuristic for a soft wrap. A wrong join only widens a context, which costs an extra review. */
function continuesOnto(line: string, next: string): boolean {
  if (!line.trim() || !next.trim()) return false;
  if (/[.!?:]$/.test(line) || LABEL_LINE.test(next)) return false;
  if (/^[a-z]/.test(next)) return true;
  return (
    line.length >= MINIMUM_WRAPPED_LENGTH &&
    /[A-Za-z,)’'"]$/.test(line) &&
    !LABEL_LINE.test(line) &&
    !HEADING_LINE.test(next)
  );
}

function pushSentences(segments: Segment[], text: string, start: number, end: number): void {
  const block = text.slice(start, end);
  let from = 0;
  const breaks = [...block.matchAll(SENTENCE_BREAK)];
  for (const match of [...breaks, undefined]) {
    const to = match?.index ?? block.length;
    const content = collapseWhitespace(block.slice(from, to));
    if (content) segments.push({ start: start + from, end: start + to, content });
    from = to + (match?.[0].length ?? 0);
  }
}
