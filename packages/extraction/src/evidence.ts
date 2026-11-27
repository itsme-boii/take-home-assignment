export interface Span {
  start: number;
  end: number;
}

/**
 * Finds every occurrence of a quote. Runs of whitespace are interchangeable, because PDF line
 * wrapping is layout; every other character must match exactly, including case.
 */
export function findQuote(text: string, quote: string): Span[] {
  const tokens = quote.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const pattern = new RegExp(tokens.map(escapeRegExp).join("\\s+"), "g");
  return [...text.matchAll(pattern)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
