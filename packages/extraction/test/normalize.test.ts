import { describe, expect, it } from "vitest";
import { isValueSupported, normalizeValue } from "../src/index.js";

describe("normalizeValue", () => {
  it.each([
    ["money", "$2,350.00", "2350"],
    ["percent", "4.2 percent", "4.2"],
    ["money", "$1.2 billion", "1200000000"],
    ["money", "$1.2M", "1200000"],
    ["number", "twenty-four (24)", "24"],
    ["date", "March 1, 2025", "2025-03-01"],
    ["date", "1 Mar 2025", "2025-03-01"],
    ["date", "2025-03-01", "2025-03-01"],
    ["string", "  Dana   Okafor. ", "dana okafor"],
  ] as const)("reads %s %s", (type, raw, expected) => {
    expect(normalizeValue(type, raw)).toBe(expected);
  });

  it.each([
    ["date", "03/04/2025"],
    ["date", "February 30, 2025"],
    ["money", "$1 to $2"],
  ] as const)("rejects the ambiguous or invalid %s %s", (type, raw) => {
    expect(normalizeValue(type, raw)).toBeNull();
  });
});

describe("isValueSupported", () => {
  it("does not match part of a longer number or word", () => {
    expect(isValueSupported("money", "$5,230.29", "Total Due: $15,230.29")).toBe(false);
    expect(isValueSupported("string", "Dan", "Dana Okafor")).toBe(false);
  });
});
