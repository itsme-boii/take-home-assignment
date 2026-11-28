import type {
  ApiError,
  DevOverview,
  DevRunDetail,
  DocumentDetail,
  DocumentListItem,
  DocumentType,
  ExtractedValueView,
  ReviewRequest,
  UploadDocumentResponse,
  UploadVersionResponse,
  VersionDetail,
  VersionSummary,
} from "@document-review/contracts";

export class RequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init).catch(() => {
    throw new RequestError(
      "NETWORK_ERROR",
      "We could not reach the server. Check your connection and try again.",
    );
  });
  const payload = await response.json().catch(() => null);
  // A body cut off by a timeout or a restart reads as null, which is a failure too.
  if (!response.ok || payload === null) {
    const error = (payload as ApiError | null)?.error;
    throw new RequestError(
      error?.code ?? "REQUEST_FAILED",
      error?.message ?? `The request failed (${response.status}).`,
    );
  }
  return payload as T;
}

function form(fields: Record<string, string>, file: File): RequestInit {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.append(name, value);
  body.append("file", file);
  return { method: "POST", body };
}

const document = (id: string) => `/documents/${encodeURIComponent(id)}`;

/** While the app restarts, a request can hang instead of failing. The dashboard has to notice. */
const DEV_TIMEOUT_MS = 2500;
const devRequest = <T>(path: string) =>
  request<T>(path, { signal: AbortSignal.timeout(DEV_TIMEOUT_MS) });

export const api = {
  health: () => request<{ status: string; devDashboard: boolean }>("/health"),
  devOverview: () => devRequest<DevOverview>("/dev/overview"),
  devRun: (id: string) => devRequest<DevRunDetail>(`/dev/runs/${encodeURIComponent(id)}`),
  listDocuments: () => request<DocumentListItem[]>("/documents"),
  getDocument: (id: string) => request<DocumentDetail>(document(id)),
  listVersions: (id: string) => request<VersionSummary[]>(`${document(id)}/versions`),
  getVersion: (id: string, number: number) =>
    request<VersionDetail>(`${document(id)}/versions/${number}`),
  uploadDocument: (type: DocumentType, file: File) =>
    request<UploadDocumentResponse>("/documents", form({ type }, file)),
  uploadVersion: (id: string, file: File) =>
    request<UploadVersionResponse>(`${document(id)}/versions`, form({}, file)),
  withdraw: (id: string, number: number) =>
    request<VersionDetail>(`${document(id)}/versions/${number}/withdraw`, { method: "POST" }),
  retry: (id: string, number: number) =>
    request<VersionDetail>(`${document(id)}/versions/${number}/extract`, { method: "POST" }),
  review: (valueId: string, body: ReviewRequest) =>
    request<ExtractedValueView>(`/values/${encodeURIComponent(valueId)}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
};
