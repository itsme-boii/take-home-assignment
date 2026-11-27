import { getDocumentProxy } from "unpdf";
import { ExtractionError } from "./errors.js";
import { canonicalizeText } from "./text.js";

/** Extracts text one visual line at a time, which the carry-over context rules depend on. */
export async function parsePdf(data: Uint8Array): Promise<string> {
  let text: string;
  try {
    // pdf.js takes ownership of the buffer it is given, so it receives a copy.
    const pdf = await getDocumentProxy(new Uint8Array(data));
    const pages: string[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const content = await (await pdf.getPage(number)).getTextContent();
      pages.push(
        content.items
          .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
          .join(""),
      );
    }
    text = canonicalizeText(pages.join("\n\n"));
  } catch (cause) {
    throw new ExtractionError("PARSE_ERROR", "The file could not be read as a PDF.", { cause });
  }
  if (!text) {
    throw new ExtractionError(
      "PARSE_ERROR",
      "The PDF has no extractable text. Scanned documents are not supported.",
    );
  }
  return text;
}
