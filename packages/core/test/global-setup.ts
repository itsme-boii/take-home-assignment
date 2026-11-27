import { execSync } from "node:child_process";
import { TEST_DATABASE_URL } from "./database-url.js";

export default function setup() {
  // The tests truncate every table, so they refuse to run against anything but a test database.
  if (!new URL(TEST_DATABASE_URL).pathname.endsWith("_test")) {
    throw new Error("TEST_DATABASE_URL must name a database ending in _test.");
  }
  execSync("pnpm exec prisma migrate deploy", {
    cwd: new URL("../../database", import.meta.url),
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "pipe",
  });
}
