/**
 * The answers a not-ready Instance gives: starting, failed, closed, or held by restore-prep.
 * Dependency-free, so `runtime-registry.ts` (bundled into Nitro) and `runtime.ts` share them.
 * Every one is `503`, which offline sync treats as retryable
 * (docs/web-runtime/offline-pending-changes.md).
 */

/** A read the Instance cannot serve yet. */
export const NOT_READY_QUERY = {
  ok: false,
  status: 503,
  error: "Instance not ready",
} as const;

/** A write the Instance cannot apply yet. */
export const NOT_READY_MUTATION = {
  ...NOT_READY_QUERY,
  code: "INVARIANT_VIOLATION",
} as const;

/** A not-ready answer for handles that return a whole HTTP response. */
export function notReadyResponse(): Response {
  return new Response(JSON.stringify({ error: NOT_READY_QUERY.error }), {
    status: 503,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
