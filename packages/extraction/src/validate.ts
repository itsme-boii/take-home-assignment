import type { FieldDefinition } from "@document-review/contracts";
import { findQuote } from "./evidence.js";
import type { LlmFields } from "./llm.js";
import { isValueSupported } from "./normalize.js";

export type ValidatedField =
  | { fieldKey: string; value: string; evidenceQuote: string; gapReason: null }
  | { fieldKey: string; value: null; evidenceQuote: null; gapReason: string };

/**
 * The hallucination defence: a value survives only if its quote occurs in this version's text and
 * supports it. The stored quote is the exact slice of that text, not the model's rendering.
 */
export function validateFields(
  definitions: readonly FieldDefinition[],
  fields: LlmFields,
  parsedText: string,
): ValidatedField[] {
  return definitions.map(({ field, type }) => {
    const gap = (gapReason: string): ValidatedField => ({
      fieldKey: field,
      value: null,
      evidenceQuote: null,
      gapReason,
    });
    const answer = fields[field];
    const value = answer?.value?.trim();
    const evidence = answer?.evidence?.trim();

    if (!value) return gap(answer?.reason?.trim() || "The model did not find this field.");
    if (!evidence) return gap(`The model returned "${value}" without any evidence.`);

    const [span] = findQuote(parsedText, evidence);
    if (!span) {
      return gap(`The model's evidence does not appear in the document: "${evidence}"`);
    }
    const evidenceQuote = parsedText.slice(span.start, span.end);
    if (!isValueSupported(type, value, evidenceQuote)) {
      return gap(`The quoted evidence does not support the value "${value}".`);
    }
    return { fieldKey: field, value, evidenceQuote, gapReason: null };
  });
}
