import type { FastifyRequest } from "fastify";
import { HttpError } from "./http-error.js";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface Upload {
  data: Buffer;
  filename: string;
  fields: Record<string, string>;
}

/** Reads every multipart part, so clients may send fields before or after the file. */
export async function readUpload(request: FastifyRequest): Promise<Upload> {
  if (!request.isMultipart()) {
    throw new HttpError(400, "INVALID_REQUEST", "Send the PDF as multipart/form-data.");
  }
  const fields: Record<string, string> = {};
  let file: { data: Buffer; filename: string } | undefined;
  for await (const part of request.parts()) {
    if (part.type === "file") {
      file = { data: await part.toBuffer(), filename: part.filename };
    } else {
      fields[part.fieldname] = String(part.value);
    }
  }
  if (!file) throw new HttpError(400, "FILE_REQUIRED", "A PDF file is required.");
  if (file.data.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new HttpError(400, "NOT_A_PDF", "The file is not a PDF.");
  }
  return { ...file, fields };
}
