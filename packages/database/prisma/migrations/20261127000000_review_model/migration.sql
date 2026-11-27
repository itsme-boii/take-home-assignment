-- CreateEnum
CREATE TYPE "FailureCode" AS ENUM ('PARSE_ERROR', 'LLM_ERROR', 'INVALID_RESPONSE', 'WORKER_LOST', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "ValueChange" AS ENUM ('NEW', 'CHANGED', 'UNCHANGED');

-- AlterEnum
BEGIN;
CREATE TYPE "ReviewAction_new" AS ENUM ('APPROVED', 'CORRECTED');
ALTER TABLE "ValueReview" ALTER COLUMN "action" TYPE "ReviewAction_new" USING ("action"::text::"ReviewAction_new");
ALTER TYPE "ReviewAction" RENAME TO "ReviewAction_old";
ALTER TYPE "ReviewAction_new" RENAME TO "ReviewAction";
DROP TYPE "public"."ReviewAction_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "ExtractedValue" DROP CONSTRAINT "ExtractedValue_carriedOverFromValueId_fkey";

-- DropForeignKey
ALTER TABLE "ValueReview" DROP CONSTRAINT "ValueReview_previousReviewId_fkey";

-- DropIndex
DROP INDEX "DocumentVersion_documentId_versionNumber_idx";

-- DropIndex
DROP INDEX "DocumentVersion_status_idx";

-- DropIndex
DROP INDEX "ExtractedValue_versionId_idx";

-- DropIndex
DROP INDEX "ExtractionRun_versionId_status_idx";

-- DropIndex
DROP INDEX "ValueReview_valueId_createdAt_idx";

-- AlterTable
ALTER TABLE "Document" DROP COLUMN "currentVersionNumber",
ADD COLUMN     "originalFileHash" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "DocumentVersion" DROP COLUMN "failedReason",
DROP COLUMN "fileKey",
ADD COLUMN     "failureCode" "FailureCode",
ADD COLUMN     "failureMessage" TEXT,
ADD COLUMN     "fileData" BYTEA NOT NULL,
ADD COLUMN     "fileHash" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "ExtractedValue" DROP COLUMN "carriedOverFromValueId",
DROP COLUMN "evidenceFingerprint",
ADD COLUMN     "change" "ValueChange" NOT NULL,
ADD COLUMN     "position" INTEGER NOT NULL,
ADD COLUMN     "previousValueId" TEXT,
ALTER COLUMN "value" SET DATA TYPE TEXT;

-- AlterTable
ALTER TABLE "ExtractionRun" ADD COLUMN     "claimCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "failureCode" "FailureCode",
ADD COLUMN     "leaseToken" TEXT,
ADD COLUMN     "model" TEXT;

-- AlterTable
ALTER TABLE "ValueReview" DROP COLUMN "previousReviewId",
DROP COLUMN "reviewerId",
ADD COLUMN     "carriedFromReviewId" TEXT,
ADD COLUMN     "revision" INTEGER NOT NULL,
ALTER COLUMN "correctedValue" SET DATA TYPE TEXT;

-- DropTable
DROP TABLE "OutboxEvent";

-- DropEnum
DROP TYPE "OutboxStatus";

-- CreateIndex
CREATE UNIQUE INDEX "Document_type_originalFileHash_key" ON "Document"("type", "originalFileHash");

-- CreateIndex
CREATE INDEX "ExtractionRun_status_leaseUntil_idx" ON "ExtractionRun"("status", "leaseUntil");

-- CreateIndex
CREATE UNIQUE INDEX "ValueReview_valueId_revision_key" ON "ValueReview"("valueId", "revision");

-- AddForeignKey
ALTER TABLE "ExtractedValue" ADD CONSTRAINT "ExtractedValue_previousValueId_fkey" FOREIGN KEY ("previousValueId") REFERENCES "ExtractedValue"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ValueReview" ADD CONSTRAINT "ValueReview_carriedFromReviewId_fkey" FOREIGN KEY ("carriedFromReviewId") REFERENCES "ValueReview"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- At most one queued or running extraction per version, whatever the application does.
CREATE UNIQUE INDEX "ExtractionRun_one_active_per_version" ON "ExtractionRun"("versionId") WHERE "status" IN ('QUEUED', 'EXTRACTING');
