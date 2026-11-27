/** A database of its own, because Turbo runs this suite alongside core's. */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL?.replace(/_test$/, "_api_test") ??
  "postgresql://postgres:postgres@localhost:5435/document_review_api_test";
