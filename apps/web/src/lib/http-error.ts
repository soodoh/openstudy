/**
 * Extracts an HTTP status code from a TanStack Start server-fn RPC rejection
 * (which rejects with `{ status }` or `{ response: { status } }` when
 * `setResponseStatus(code >= 400)` is called during client-side navigation).
 */
export function getHttpErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") {
    return null;
  }
  const record = error as { status?: unknown; response?: { status?: unknown } };
  if (typeof record.status === "number") {
    return record.status;
  }
  if (typeof record.response?.status === "number") {
    return record.response.status;
  }
  return null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(
    message: string,
    options: { readonly status: number; readonly code?: string | null },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = options.status;
    this.code = options.code ?? null;
  }
}

export function isStaleRevisionResponse(
  response: Response,
  body: { readonly code?: string } | null,
): boolean {
  return response.status === 409 && body?.code === "STALE_BASE_REVISION";
}

export const STALE_COLLECTION_MESSAGE = "Your Collection changed elsewhere. Please try again.";

export function isStaleBaseRevisionError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.code === "STALE_BASE_REVISION";
}

export async function refreshOnStaleBaseRevision<T>(
  run: () => Promise<T>,
  refresh: () => Promise<unknown>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isStaleBaseRevisionError(error)) {
      await refresh().catch(() => null);
      throw new Error(STALE_COLLECTION_MESSAGE);
    }
    throw error;
  }
}
