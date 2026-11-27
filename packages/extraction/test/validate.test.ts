import { EXPECTED_FIELDS, type FieldType } from "@document-review/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ExtractionError,
  findQuote,
  parsePdf,
  parseResponse,
  validateFields,
} from "../src/index.js";
import { fixtureJson, fixtureText } from "./fixtures.js";

let lease: string;
beforeAll(async () => {
  lease = await fixtureText("lease-excerpt-001.pdf");
});

const termMonths = [{ field: "term_months", type: "number" as const }];
const answer = (value: string | null, evidence: string | null, reason: string | null = null) => ({
  term_months: { value, evidence, reason },
});

describe("expected fields", () => {
  it("match the fixtures manifest", () => {
    expect(EXPECTED_FIELDS).toEqual(fixtureJson("expected-fields.json"));
  });
});

describe("validateFields", () => {
  it("accepts a quote that wraps across lines and stores the exact slice of the text", () => {
    const [result] = validateFields(
      termMonths,
      answer("24", "initial term of this Lease shall be twenty-four (24) months,"),
      lease,
    );
    expect(result?.value).toBe("24");
    expect(result?.evidenceQuote).toContain("(24)\nmonths,");
    expect(lease).toContain(result?.evidenceQuote);
  });

  it.each([
    ["an invented quote", "24", "The term is 24 months.", /does not appear/],
    ["a quote with different case", "24", "TWENTY-FOUR (24)", /does not appear/],
    ["a real quote that does not support the value", "36", "twenty-four (24)", /does not support/],
    ["a value without evidence", "24", null, /without any evidence/],
  ])("turns %s into a gap", (_name, value, evidence, reason) => {
    const [result] = validateFields(termMonths, answer(value, evidence), lease);
    expect(result).toMatchObject({ value: null, evidenceQuote: null });
    expect(result?.gapReason).toMatch(reason);
  });

  it("keeps the model's reason for a missing field and covers omitted fields", () => {
    const [explained] = validateFields(termMonths, answer(null, null, "Not stated."), lease);
    const [omitted] = validateFields(termMonths, {}, lease);
    expect(explained?.gapReason).toBe("Not stated.");
    expect(omitted?.gapReason).toBeTruthy();
  });
});

describe("quotes that cut through a word or an amount", () => {
  const check = (type: FieldType, value: string, evidence: string, text: string) =>
    validateFields([{ field: "f", type }], { f: { value, evidence, reason: null } }, text)[0];

  it.each([
    ["an amount cut short", "money", "$5", "Total Due: $5", "Total Due: $5,230.29"],
    ["a lost leading digit", "money", "5,230.29", "5,230.29", "Total Due: $15,230.29"],
    ["lost thousands", "money", "230.29", "230.29", "Total Due: $5,230.29"],
    ["a name cut short", "string", "Dan", "Tenant: Dan", "Tenant: Dana Okafor"],
    ["a number cut short", "number", "2", "term of 2", "term of 24 months"],
    ["a lost minus sign", "percent", "4%", "4%", "Growth: -4%"],
    ["a lost magnitude word", "money", "$1.2", "Sales: $1.2", "Sales: $1.2 billion"],
    ["a lost magnitude suffix", "money", "$1.2", "Sales: $1.2", "Sales: $1.2M"],
    ["a swapped magnitude", "money", "$1.2 million", "$1.2 billion", "Sales: $1.2 billion"],
  ] as const)("rejects %s", (_name, type, value, evidence, text) => {
    expect(check(type, value, evidence, text)).toMatchObject({ value: null });
  });

  it.each([
    ["a quote at a sentence end", "money", "$75", "charge of $75", "A late charge of $75."],
    [
      "a quote after a hyphen in an identifier",
      "string",
      "2025-0847",
      "2025-0847",
      "INV-2025-0847",
    ],
    ["a magnitude as written", "money", "$1.2 billion", "$1.2 billion", "Sales: $1.2 billion"],
    [
      "part of the quote",
      "money",
      "$2,350.00",
      "rent of $2,350.00,",
      "monthly rent of $2,350.00, due",
    ],
    ["a value that wraps", "date", "March 1, 2025", "on March 1,\n2025", "on March 1,\n2025"],
  ] as const)("accepts %s", (_name, type, value, evidence, text) => {
    expect(check(type, value, evidence, text)).toMatchObject({ value });
  });

  it("skips a partial occurrence in favour of a later whole one", () => {
    expect(findQuote("$5,230 then $5", "$5")).toEqual([{ start: 12, end: 14 }]);
  });
});

describe("values that are not written in their quote", () => {
  it.each([
    ["added words", "money", "$2,350 per week", "Rent is $2,350 per month."],
    ["another currency", "money", "€2,350", "Rent is $2,350."],
    ["an added minus sign", "money", "-$500", "Deposit: $500"],
    ["an added condition", "money", "$500 non-refundable", "Deposit: $500, refundable."],
    ["another unit", "number", "24 years", "The term is 24 months."],
    ["a reversed direction", "percent", "3.8% decrease", "a year-over-year increase of 3.8%."],
    ["a rewritten amount", "money", "1,200,000,000", "Sales: $1.2 billion"],
    ["a rewritten date", "date", "2025-03-01", "Start: March 1, 2025"],
    ["different capitals", "string", "Dana Okafor", "Tenant: DANA OKAFOR"],
  ] as const)("rejects %s", (_name, type, value, text) => {
    const [result] = validateFields(
      [{ field: "f", type }],
      { f: { value, evidence: text, reason: null } },
      text,
    );
    expect(result).toMatchObject({ value: null, evidenceQuote: null });
    expect(result?.gapReason).toMatch(/does not support/);
  });
});

describe("failures", () => {
  it("reports an unreadable PDF and a malformed response as extraction errors", async () => {
    await expect(parsePdf(new TextEncoder().encode("%PDF-nonsense"))).rejects.toThrow(
      ExtractionError,
    );
    expect(() => parseResponse("not json")).toThrow(ExtractionError);
  });
});
