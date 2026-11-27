import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DOCUMENT_TYPES } from "@document-review/contracts";
import { createDocument } from "@document-review/core";
import { createDatabase } from "@document-review/database";
import { z } from "zod";
import { loadEnv } from "./config/env.js";

const manifestSchema = z.array(
  z.object({
    id: z.string(),
    type: z.enum(DOCUMENT_TYPES),
    title: z.string(),
    versions: z.array(z.object({ version: z.number(), file: z.string() })),
  }),
);

const env = loadEnv();
const db = createDatabase(env.DATABASE_URL);
const manifest = manifestSchema.parse(
  JSON.parse(await readFile(join(env.FIXTURES_DIR, "documents.json"), "utf8")),
);

// Seeds version 1 only and is safe to repeat. No job is enqueued: the worker finds the run.
for (const { id, type, title, versions } of manifest) {
  const first = versions.find((entry) => entry.version === 1);
  if (!first || (await db.document.findUnique({ where: { id }, select: { id: true } }))) continue;
  const data = await readFile(join(env.FIXTURES_DIR, first.file));
  const { duplicate } = await createDocument(db, { id, type, title, data });
  console.log(duplicate ? `Skipped ${id}: already uploaded.` : `Seeded ${id}.`);
}

await db.$disconnect();
