import type { DocumentType } from "@document-review/contracts";
import { z } from "zod";
import { ExtractionError } from "./errors.js";

const fieldAnswerSchema = z.object({
  value: z.string().nullable(),
  evidence: z.string().nullable(),
  reason: z.string().nullable(),
});
const responseSchema = z.record(z.string(), fieldAnswerSchema);
export type LlmFields = z.infer<typeof responseSchema>;

export interface ExtractionRequest {
  documentType: DocumentType;
  prompt: string;
}

export interface LlmClient {
  readonly model: string;
  /** Returns the raw response text, so it can be stored before anything interprets it. */
  complete(request: ExtractionRequest): Promise<string>;
}

export function parseResponse(raw: string): LlmFields {
  try {
    return responseSchema.parse(JSON.parse(raw));
  } catch (cause) {
    throw new ExtractionError(
      "INVALID_RESPONSE",
      "The model's response was not in the expected shape.",
      {
        cause,
      },
    );
  }
}
