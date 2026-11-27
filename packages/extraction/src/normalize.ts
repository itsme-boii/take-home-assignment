import type { FieldType } from "@document-review/contracts";
import { collapseWhitespace } from "./text.js";

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const MONTH = `(?:${MONTHS.map((month) => `${month.slice(0, 3)}(?:${month.slice(3)})?`).join("|")})\\.?`;
const NUMBER = String.raw`-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;

/**
 * Reduces a value to a comparable form, so that formatting differences are not seen as changes.
 * Returns null when the text cannot be read as the field's type.
 */
export function normalizeValue(type: FieldType, raw: string): string | null {
  const text = collapseWhitespace(raw.normalize("NFKC"));
  if (type === "string") return normalizeString(text) || null;
  const found = findTyped(type, text);
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** Guards against a real quote paired with an invented value. */
export function isValueSupported(type: FieldType, value: string, evidence: string): boolean {
  const expected = normalizeValue(type, value);
  if (expected === null) return false;
  const text = collapseWhitespace(evidence.normalize("NFKC"));
  if (type === "string") {
    const escaped = expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(
      text.toLowerCase(),
    );
  }
  return findTyped(type, text).includes(expected);
}

function normalizeString(text: string): string {
  return text.toLowerCase().replace(/[.,;:]+$/, "");
}

function findTyped(type: Exclude<FieldType, "string">, text: string): string[] {
  if (type === "date") return findDates(text);
  if (type === "percent") {
    return matchNumbers(text, new RegExp(`(${NUMBER})\\s?(?:%|percent\\b)`, "gi"));
  }
  return matchNumbers(text, new RegExp(`(${NUMBER})`, "g"));
}

function matchNumbers(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) =>
    String(Number((match[1] ?? "").replaceAll(",", ""))),
  );
}

/** Accepts ISO and written-month dates only; numeric forms like 03/04/2025 are ambiguous. */
function findDates(text: string): string[] {
  const patterns: [RegExp, (parts: string[]) => [string, string, string]][] = [
    [/\b(\d{4})-(\d{2})-(\d{2})\b/g, ([y = "", m = "", d = ""]) => [y, m, d]],
    [
      new RegExp(`\\b(${MONTH})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "gi"),
      ([m = "", d = "", y = ""]) => [y, monthNumber(m), d],
    ],
    [
      new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH}),?\\s+(\\d{4})\\b`, "gi"),
      ([d = "", m = "", y = ""]) => [y, monthNumber(m), d],
    ],
  ];
  return patterns.flatMap(([pattern, order]) =>
    [...text.matchAll(pattern)].flatMap((match) => {
      const [year, month, day] = order(match.slice(1));
      const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
      const date = new Date(`${iso}T00:00:00Z`);
      return !Number.isNaN(date.valueOf()) && date.toISOString().startsWith(iso) ? [iso] : [];
    }),
  );
}

function monthNumber(name: string): string {
  const prefix = name.slice(0, 3).toLowerCase();
  return String(MONTHS.findIndex((month) => month.startsWith(prefix)) + 1);
}
