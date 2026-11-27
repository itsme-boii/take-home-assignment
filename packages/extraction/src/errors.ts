export type ExtractionFailureCode = "PARSE_ERROR" | "LLM_ERROR" | "INVALID_RESPONSE";

/** A failure of the document or the model. It becomes a visible FAILED state, unlike infrastructure errors. */
export class ExtractionError extends Error {
  constructor(
    readonly code: ExtractionFailureCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ExtractionError";
  }
}
