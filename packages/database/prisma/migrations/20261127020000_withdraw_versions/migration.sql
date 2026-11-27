-- Versions are withdrawn instead of deleted, so rows stay and MAX(versionNumber) never goes back.
-- AlterEnum
ALTER TYPE "FailureCode" ADD VALUE 'WITHDRAWN';

-- AlterTable
ALTER TABLE "Document" DROP COLUMN "lastVersionNumber";

-- AlterTable
ALTER TABLE "DocumentVersion" ADD COLUMN     "withdrawnAt" TIMESTAMP(3);
