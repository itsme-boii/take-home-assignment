import { type DocumentType, EXPECTED_FIELDS } from "@document-review/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { isEvidenceUnchanged, segmentText } from "../src/index.js";
import { fixtureText } from "./fixtures.js";

let v1: string;
let v2: string;
let report: string;
beforeAll(async () => {
  [v1, v2, report] = await Promise.all([
    fixtureText("invoice-001.pdf"),
    fixtureText("invoice-001.v2.pdf"),
    fixtureText("market-report-excerpt-001.pdf"),
  ]);
});

type Pair = [value: string, evidence: string];

const unchanged = (
  field: string,
  before: Pair,
  after: Pair,
  texts = [v1, v2],
  documentType: DocumentType = "invoice",
) => {
  const definition = EXPECTED_FIELDS[documentType].find((entry) => entry.field === field);
  if (!definition) throw new Error(field);
  return isEvidenceUnchanged(
    definition.type,
    { value: before[0], evidenceQuote: before[1], parsedText: texts[0] as string },
    { value: after[0], evidenceQuote: after[1], parsedText: texts[1] as string },
  );
};

describe("the revised invoice", () => {
  it.each([
    ["invoice_number", "INV-2025-0847", "Invoice Number: INV-2025-0847"],
    ["issue_date", "2025-09-14", "Issue Date: 2025-09-14"],
    ["vendor_name", "MERIDIAN OFFICE SUPPLIES LLC", "MERIDIAN OFFICE SUPPLIES LLC"],
  ])("carries over %s", (field, value, evidence) => {
    expect(unchanged(field, [value, evidence], [value, evidence])).toBe(true);
  });

  it("flags the two changed fields", () => {
    expect(
      unchanged(
        "due_date",
        ["2025-10-14", "Due Date: 2025-10-14"],
        ["2025-11-13", "Due Date: 2025-11-13"],
      ),
    ).toBe(false);
    expect(
      unchanged(
        "total_amount",
        ["$5,230.29", "Total Due: $5,230.29"],
        ["$6,126.45", "Total Due: $6,126.45"],
      ),
    ).toBe(false);
  });

  it("tolerates a bare quote that the revision repeats elsewhere, in either direction", () => {
    const bare: Pair = ["2025-09-14", "2025-09-14"];
    const full: Pair = ["2025-09-14", "Issue Date: 2025-09-14"];
    expect(unchanged("issue_date", bare, bare)).toBe(true);
    expect(unchanged("issue_date", full, bare)).toBe(true);
    expect(unchanged("issue_date", bare, full)).toBe(true);
  });

  it("tolerates the model choosing a different span of the same line", () => {
    expect(
      unchanged(
        "invoice_number",
        ["INV-2025-0847", "Invoice Number: INV-2025-0847"],
        ["INV-2025-0847", "INV-2025-0847"],
      ),
    ).toBe(true);
  });
});

describe("context", () => {
  const rent: Pair = ["$100", "$100"];

  it("detects a surviving quote whose label changed", () => {
    const texts = ["Deposit: $100\nRent: $200", "Fee: $100\nRent: $200"];
    expect(unchanged("total_amount", rent, rent, texts)).toBe(false);
  });

  it("ignores text moving and re-wrapping", () => {
    const sentence =
      "Average asking rent for a one-bedroom unit reached $1,985 per month,\na year-over-year increase of 3.8%.";
    const moved = `A new opening paragraph.\n${sentence.replaceAll("\n", " ")}`;
    const pair: Pair = ["$1,985", "reached $1,985 per month"];
    expect(unchanged("total_amount", pair, pair, [sentence, moved])).toBe(true);
  });

  it.each([
    [
      "a change after a line that ends in a number",
      "$2,350",
      "The Tenant shall pay rent to the Landlord of $2,350\nUSD for each month of the term.",
      "The Tenant shall pay rent to the Landlord of $2,350\nUSD for each week of the term.",
    ],
    [
      "a change before an abbreviation",
      "$500",
      "The deposit is refundable up to approx. $500 in total.",
      "The deposit is forfeited beyond approx. $500 in total.",
    ],
    [
      "a change before an abbreviation that ends a line",
      "$500",
      "The deposit is refundable up to approx.\n$500 in total.",
      "The deposit is forfeited beyond approx.\n$500 in total.",
    ],
    ["a new label on the line above", "$100", "Security Deposit\n$100", "Late Fee\n$100"],
    ["a new label ending in a colon", "$100", "Security Deposit:\n$100", "Late Fee:\n$100"],
  ])("detects %s", (_name, value, before, after) => {
    const pair: Pair = [value, value];
    expect(unchanged("total_amount", pair, pair, [before, after])).toBe(false);
  });

  it("keeps table rows separate, so editing one row leaves the others alone", () => {
    const contents = segmentText(v1).map((segment) => segment.content);
    expect(contents).toContain("Standing desk, model SD-400 4 $589.00 $2,356.00");
  });

  it("flags both fields that share an edited sentence", () => {
    const edited = report.replace("3.8%", "4.1%");
    const pair: Pair = ["$1,985", "reached $1,985 per month"];
    expect(unchanged("average_rent_1br", pair, pair, [report, edited], "market_report")).toBe(
      false,
    );
  });

  it("never carries a gap", () => {
    const gap = { value: null, evidenceQuote: null, parsedText: v1 };
    expect(isEvidenceUnchanged("money", gap, gap)).toBe(false);
  });

  it("keeps header lines separate and joins wrapped sentences", () => {
    const contents = segmentText(v1).map((segment) => segment.content);
    expect(contents).toContain("MERIDIAN OFFICE SUPPLIES LLC");
    expect(contents).toContain("Total Due: $5,230.29");
    expect(contents).toContain(
      "A late fee of 1.5% per month applies to balances outstanding past the due date.",
    );
    expect(segmentText(report).map((segment) => segment.content)).toContain(
      "The overall vacancy rate declined to 4.2%, down from 4.9% in the prior quarter, driven by steady absorption of the two projects delivered in late 2024 and no new completions this quarter.",
    );
  });
});
