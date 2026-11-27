import { z } from "zod";
import type { DocumentType } from "./fields.js";

export type ExtractionStatus = "queued" | "extracting" | "extracted" | "failed";
export type FailureCode =
  | "parse_error"
  | "llm_error"
  | "invalid_response"
  | "worker_lost"
  | "superseded"
  | "withdrawn";
export type ReviewState = "pending" | "approved" | "corrected";
export type ValueChange = "new" | "changed" | "unchanged";

/** The review the caller last saw, or null for none. Left out, the stale-screen check is skipped. */
const expectedLatestReviewId = z.string().nullable().optional();

export const reviewRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("approve"),
    expectedLatestReviewId,
  }),
  z.object({
    action: z.literal("correct"),
    correctedValue: z.string().trim().min(1).max(2000),
    note: z.string().trim().max(2000).optional(),
    expectedLatestReviewId,
  }),
]);
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

export interface Failure {
  code: FailureCode;
  message: string;
}

export interface VersionSummary {
  number: number;
  status: ExtractionStatus;
  failure: Failure | null;
  retryable: boolean;
  withdrawn: boolean;
  createdAt: string;
}

export interface Review {
  id: string;
  action: "approved" | "corrected";
  correctedValue: string | null;
  note: string | null;
  createdAt: string;
}

export interface PreviousValue {
  versionNumber: number;
  value: string | null;
  evidenceQuote: string | null;
  gapReason: string | null;
  review: Review | null;
}

export interface ExtractedValueView {
  id: string;
  fieldKey: string;
  value: string | null;
  effectiveValue: string | null;
  evidenceQuote: string | null;
  gapReason: string | null;
  reviewState: ReviewState;
  carriedOver: boolean;
  change: ValueChange;
  review: Review | null;
  previous: PreviousValue | null;
  lastReviewed: PreviousValue | null;
}

/** pending, approved, corrected and carriedOver are disjoint and add up to total; gaps overlaps them. */
export interface Progress {
  versionNumber: number | null;
  total: number;
  pending: number;
  approved: number;
  corrected: number;
  carriedOver: number;
  gaps: number;
}

export interface DocumentSummary {
  id: string;
  type: DocumentType;
  title: string;
  currentVersion: VersionSummary;
  reviewableVersionNumber: number | null;
}

export interface DocumentDetail extends DocumentSummary {
  values: ExtractedValueView[] | null;
}

export interface DocumentListItem extends DocumentSummary {
  progress: Progress;
}

export interface VersionDetail extends VersionSummary {
  documentId: string;
  parsedText: string | null;
  reviewable: boolean;
  values: ExtractedValueView[] | null;
}

export interface UploadDocumentResponse extends DocumentSummary {
  duplicate: boolean;
}

export interface UploadVersionResponse {
  documentId: string;
  version: VersionSummary;
  duplicate: boolean;
  supersededVersions: number[];
}

export interface ApiError {
  error: { code: string; message: string };
}
