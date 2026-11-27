import type {
  DocumentDetail,
  DocumentListItem,
  DocumentSummary,
  Progress,
  VersionDetail,
  VersionSummary,
} from "@document-review/contracts";
import type { Database } from "@document-review/database";
import { notFound } from "./errors.js";
import { findReviewHead, toApiType } from "./shared.js";
import { toProgress, toValueView, toVersionSummary, valueInclude, versionSelect } from "./views.js";

const documentSelect = {
  id: true,
  type: true,
  title: true,
  versions: { select: versionSelect, orderBy: { versionNumber: "desc" } },
} as const;

export async function listDocuments(db: Database): Promise<DocumentListItem[]> {
  const documents = await db.document.findMany({
    select: documentSelect,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
  });
  const heads = documents.map((document) => headOf(document.versions));
  const rows = await db.extractedValue.findMany({
    where: { versionId: { in: heads.flatMap((head) => (head ? [head.id] : [])) } },
    include: valueInclude,
  });

  return documents.map((document, index) => {
    const head = heads[index];
    const values = rows.filter((row) => row.versionId === head?.id).map(toValueView);
    return {
      ...toDocumentSummary(document, head?.versionNumber ?? null),
      progress: toProgress(head?.versionNumber ?? null, values),
    };
  });
}

export async function getDocument(db: Database, documentId: string): Promise<DocumentDetail> {
  const document = await findDocument(db, documentId);
  const head = headOf(document.versions);
  const current = currentOf(document.versions);
  return {
    ...toDocumentSummary(document, head?.versionNumber ?? null),
    values: current?.status === "EXTRACTED" ? await valuesOf(db, current.id) : null,
  };
}

export async function listVersions(db: Database, documentId: string): Promise<VersionSummary[]> {
  const { versions } = await findDocument(db, documentId);
  const current = currentOf(versions)?.versionNumber;
  return versions.map((version) => toVersionSummary(version, current));
}

export async function getVersion(
  db: Database,
  documentId: string,
  versionNumber: number,
): Promise<VersionDetail> {
  const { versions } = await findDocument(db, documentId);
  const version = versions.find((entry) => entry.versionNumber === versionNumber);
  if (!version) throw notFound("Version");
  const [head, { parsedText }] = await Promise.all([
    findReviewHead(db, documentId),
    db.documentVersion.findUniqueOrThrow({
      where: { id: version.id },
      select: { parsedText: true },
    }),
  ]);
  return {
    ...toVersionSummary(version, currentOf(versions)?.versionNumber),
    documentId,
    parsedText,
    reviewable: head?.id === version.id,
    values: version.status === "EXTRACTED" ? await valuesOf(db, version.id) : null,
  };
}

export async function getProgress(db: Database, documentId: string): Promise<Progress> {
  await findDocument(db, documentId);
  const head = await findReviewHead(db, documentId);
  return toProgress(head?.versionNumber ?? null, head ? await valuesOf(db, head.id) : []);
}

type Versions = Awaited<ReturnType<typeof findDocument>>["versions"];

/** The version in use: the newest that has not been withdrawn. Versions arrive newest first. */
const currentOf = (versions: Versions) => versions.find((version) => !version.withdrawnAt);

/** The newest version in use that has values. */
const headOf = (versions: Versions) =>
  versions.find((version) => version.status === "EXTRACTED" && !version.withdrawnAt);

async function findDocument(db: Database, id: string) {
  const document = await db.document.findUnique({ where: { id }, select: documentSelect });
  if (!document) throw notFound("Document");
  return document;
}

async function valuesOf(db: Database, versionId: string) {
  const rows = await db.extractedValue.findMany({
    where: { versionId },
    include: valueInclude,
    orderBy: { position: "asc" },
  });
  return rows.map(toValueView);
}

function toDocumentSummary(
  document: Awaited<ReturnType<typeof findDocument>>,
  reviewableVersionNumber: number | null,
): DocumentSummary {
  const current = currentOf(document.versions);
  if (!current) throw new Error(`Document ${document.id} has no versions.`);
  return {
    id: document.id,
    type: toApiType(document.type),
    title: document.title,
    currentVersion: toVersionSummary(current, current.versionNumber),
    reviewableVersionNumber,
  };
}
