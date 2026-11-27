-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "lastVersionNumber" INTEGER NOT NULL DEFAULT 1;

-- Existing documents may already have later versions.
UPDATE "Document" SET "lastVersionNumber" = "latest"."number"
FROM (
  SELECT "documentId", MAX("versionNumber") AS "number" FROM "DocumentVersion" GROUP BY "documentId"
) AS "latest"
WHERE "Document"."id" = "latest"."documentId";
