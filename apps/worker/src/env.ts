import { config } from "dotenv";
import { z } from "zod";

config({ path: new URL("../../../.env", import.meta.url), quiet: true });

/** Compose passes unset variables as empty strings. */
const optional = z
  .string()
  .optional()
  .transform((value) => value || undefined);
const milliseconds = z.coerce.number().int().positive();

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  GROQ_API_KEY: optional,
  GROQ_MODEL: optional.transform((value) => value ?? "openai/gpt-oss-120b"),
  GROQ_BASE_URL: optional,
  LEASE_MS: milliseconds.default(30_000),
  RECONCILE_MS: milliseconds.default(5_000),
  MAX_CLAIMS: z.coerce.number().int().positive().default(3),
});

export const loadEnv = () => envSchema.parse(process.env);
