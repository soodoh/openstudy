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
