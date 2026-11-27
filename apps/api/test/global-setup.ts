import { execSync } from "node:child_process";
import { TEST_DATABASE_URL } from "./database-url.js";

export default function setup() {
  if (!new URL(TEST_DATABASE_URL).pathname.endsWith("_test")) {
    throw new Error("TEST_DATABASE_URL must name a database ending in _test.");
  }
  execSync("pnpm exec prisma migrate deploy", {
    cwd: new URL("../../../packages/database", import.meta.url),
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "pipe",
  });
}
