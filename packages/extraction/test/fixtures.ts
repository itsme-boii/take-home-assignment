import { readFileSync } from "node:fs";
import { parsePdf } from "../src/index.js";

const root = new URL("../../../fixtures/", import.meta.url);

export const fixtureJson = (name: string) => JSON.parse(readFileSync(new URL(name, root), "utf8"));

export const fixtureText = (file: string) =>
  parsePdf(readFileSync(new URL(`documents/${file}`, root)));
