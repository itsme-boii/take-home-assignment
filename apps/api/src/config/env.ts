import { config } from "dotenv";
import { z } from "zod";

config({ path: new URL("../../../../.env", import.meta.url), quiet: true });

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  DEV_DASHBOARD: z
    .string()
    .optional()
    .transform((value) => value === "true"),
  /** Comma-separated web origins that may open the event stream from another host. */
  ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((origin) => origin.trim().replace(/\/$/, ""))
        .filter(Boolean),
    ),
  FIXTURES_DIR: z.string().default(new URL("../../../../fixtures", import.meta.url).pathname),
});

export const loadEnv = () => envSchema.parse(process.env);
