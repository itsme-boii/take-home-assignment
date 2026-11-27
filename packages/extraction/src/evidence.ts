export interface Span {
  start: number;
  end: number;
}

const WORD_CHARACTER = /[\p{L}\p{N}]/u;
const DIGIT = /\d/;
const MAGNITUDE_AHEAD = /^\s*(?:thousand|million|billion|trillion)\b/i;

/**
 * Finds every occurrence of a quote. Runs of whitespace are interchangeable, because PDF line
 * wrapping is layout; every other character must match exactly, including case. An occurrence
 * that starts or ends inside a word or an amount does not count: "$5" is not in "$5,230".
 */
export function findQuote(text: string, quote: string): Span[] {
  const tokens = quote.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  // A lookahead lets matches overlap, so a rejected partial match cannot hide a later whole one.
  const pattern = new RegExp(`(?=(${tokens.map(escapeRegExp).join("\\s+")}))`, "g");
  return [...text.matchAll(pattern)]
    .map((match) => ({ start: match.index, end: match.index + (match[1] ?? "").length }))
    .filter(
      ({ start, end }) =>
        !splitsToken(text, start) && !splitsToken(text, end) && !dropsMagnitude(text, end),
    );
}

/** Whether cutting the text before `index` would break a word, a number or a sign off a number. */
function splitsToken(text: string, index: number): boolean {
  const [twoBack = "", before = "", after = "", ahead = ""] = [-2, -1, 0, 1].map(
    (offset) => text[index + offset] ?? "",
  );
  if (WORD_CHARACTER.test(before) && WORD_CHARACTER.test(after)) return true;
  if (DIGIT.test(before) && /[.,]/.test(after) && DIGIT.test(ahead)) return true;
  if (DIGIT.test(twoBack) && /[.,]/.test(before) && DIGIT.test(after)) return true;
  return /[-−]/.test(before) && /[\d$€£]/.test(after) && !WORD_CHARACTER.test(twoBack);
}

/** "$1.2" taken from "$1.2 billion" is a different amount. */
function dropsMagnitude(text: string, end: number): boolean {
  return DIGIT.test(text[end - 1] ?? "") && MAGNITUDE_AHEAD.test(text.slice(end));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
