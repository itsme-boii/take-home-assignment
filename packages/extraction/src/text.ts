/** Canonical form of parsed text. It is stored once, and all evidence is checked against it. */
export function canonicalizeText(text: string): string {
  return text
    .normalize("NFKC")
    .replaceAll("\u0000", "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
