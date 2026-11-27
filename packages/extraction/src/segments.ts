import type { Span } from "./evidence.js";
import { collapseWhitespace } from "./text.js";

export interface Segment extends Span {
  content: string;
}

const LABEL_LINE = /^[A-Z][^.:]{0,40}:(\s|$)/;
const HEADING_LINE = /^[^a-z]+$/;
/** A period after one of these, or after a single capital, rarely ends a sentence. */
const ABBREVIATION = String.raw`\b(?:[Aa]pprox|[Nn]o|[Ii]nc|[Ll]td|[Cc]o|[Cc]orp|[Ss]te|[Ss]t|[Aa]ve|[Bb]lvd|[Mm]r|[Mm]rs|[Mm]s|[Dd]r|[Vv]s|[Ee]tc|[Ee]st|[Mm]in|[Mm]ax|e\.g|i\.e|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec|[A-Z])\.`;
const ABBREVIATION_END = new RegExp(`${ABBREVIATION}$`);
/** A digit or currency sign does not open a sentence here: it more likely continues one. */
const SENTENCE_BREAK = new RegExp(`(?<=[.!?])(?<!${ABBREVIATION})\\s+(?=[A-Z"(“])`, "g");
/** A line holding only an amount, number or date. Its label is on the line above. */
const BARE_VALUE =
  /^(?:(?:[A-Z]{3}\s?)?[($€£¥+-]*\s?\d[\d,./-]*\s?(?:%|[A-Z]{3})?\)?|[A-Z][a-z]+\.? \d{1,2}, \d{4})[.,;]?$/;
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

/**
 * Heuristic for a soft wrap. The two mistakes are not equal: a wrong join only widens a context,
 * which costs an extra review, while a wrong split can hide a change. Doubtful cases are joined.
 */
function continuesOnto(line: string, next: string): boolean {
  if (!line.trim() || !next.trim()) return false;
  if (BARE_VALUE.test(next.trim()) && !/[.!?]$/.test(line)) return true;
  if (LABEL_LINE.test(next)) return false;
  if (ABBREVIATION_END.test(line)) return true;
  if (/[.!?:]$/.test(line)) return false;
  if (/^[a-z]/.test(next)) return true;
  // Neighbouring lines that both end in a number are table rows, not wrapped prose.
  const endsInNumber = /[\d%]$/.test(line) && !/[\d%]$/.test(next);
  return (
    line.length >= MINIMUM_WRAPPED_LENGTH &&
    (endsInNumber || /[A-Za-z,)’'"]$/.test(line)) &&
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
