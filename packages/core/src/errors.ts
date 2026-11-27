export type DomainErrorKind = "not_found" | "conflict" | "unprocessable";

export class DomainError extends Error {
  constructor(
    readonly kind: DomainErrorKind,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export const notFound = (what: string) =>
  new DomainError("not_found", "NOT_FOUND", `${what} not found.`);
