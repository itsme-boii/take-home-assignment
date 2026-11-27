import { EXPECTED_FIELDS } from "@document-review/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { ExtractionError, parsePdf, parseResponse, validateFields } from "../src/index.js";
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

describe("failures", () => {
  it("reports an unreadable PDF and a malformed response as extraction errors", async () => {
    await expect(parsePdf(new TextEncoder().encode("%PDF-nonsense"))).rejects.toThrow(
      ExtractionError,
    );
    expect(() => parseResponse("not json")).toThrow(ExtractionError);
  });
});
