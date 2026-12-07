import { createHash, randomUUID } from "node:crypto";
import {
  type ApiIdempotencyReservation,
  abandonApiIdempotencyKey,
  canonicalStringify,
  claimApiIdempotencyKey,
  completeApiIdempotencyKey,
  type RecordedApiResponse,
  releaseApiIdempotencyKey,
} from "@openstudy/db";
import type { OpenApiParameter } from "./openapi-types";
import type { PublicApiContext } from "./operation";
import { PublicApiProblem, validationFailedProblem } from "./problem";

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
/** Set to `true` on a response that replays a recorded outcome. */
export const IDEMPOTENT_REPLAYED_HEADER = "Idempotent-Replayed";

const DEFAULT_LEASE_MS = 60_000;
const VALID_KEY = /^[\x21-\x7e]{1,255}$/;

/** Documents the optional `Idempotency-Key` request header on a create or upload. */
export const idempotencyKeyParameter: OpenApiParameter = {
  name: IDEMPOTENCY_KEY_HEADER,
  in: "header",
  required: false,
  description: [
    "Makes retries safe. Send a unique value (1–255 visible ASCII characters, such as a UUID) and send the same value when retrying the same request.",
    "",
    "- Keys are kept for 24 hours and are scoped to the personal access token and this operation; another token's identical key is unrelated.",
    "- A retry with the same key and the same request (the same JSON body, ignoring formatting and member order) replays the original response (same status, body, `Location`, and `ETag`) with `Idempotent-Replayed: true`, and creates nothing new. The replay is the original representation even if the resource has changed since.",
    "- The same key with a different request is `409 idempotency_key_reused`.",
    "- While a request with the key is still running, a concurrent request with the same key gets `409 idempotency_key_in_progress` and creates nothing; retry it later to receive the recorded outcome. At most one request per key ever creates a resource.",
    "- Authentication and scopes are checked before any replay: a revoked or expired token gets `401`, not the recorded response.",
    "- Only successful outcomes are recorded. A request that fails without changing anything (such as a `422`) does not use up its key.",
    "- After 24 hours the key is forgotten, and reusing it performs the request again.",
  ].join("\n"),
  schema: { type: "string", pattern: "^[\\x21-\\x7E]{1,255}$" },
  example: "4f7d1c2e-9a0b-4c3d-8e5f-6a7b8c9d0e1f",
};

export function idempotencyKeyReusedProblem(): PublicApiProblem {
  return new PublicApiProblem("idempotency_key_reused", {
    detail:
      "This Idempotency-Key was already used for a different request. Use a new key for a new request.",
  });
}

export function idempotencyKeyInProgressProblem(): PublicApiProblem {
  return new PublicApiProblem("idempotency_key_in_progress", {
    detail:
      "A request with this Idempotency-Key is still in progress. Retry the same request later.",
  });
}

export function invalidIdempotencyKeyProblem(): PublicApiProblem {
  return validationFailedProblem([
    {
      parameter: IDEMPOTENCY_KEY_HEADER,
      detail: "Idempotency-Key must be 1 to 255 visible ASCII characters.",
    },
  ]);
}

/** The problems a keyed operation can add, for its `documentProblems(...)`. */
export function idempotencyProblems(): PublicApiProblem[] {
  return [
    idempotencyKeyReusedProblem(),
    idempotencyKeyInProgressProblem(),
    invalidIdempotencyKeyProblem(),
  ];
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

export interface IdempotentRequest<Ids> {
  /** Scopes the key; use the operation's `operationId`. */
  readonly operation: string;
  /**
   * What makes two requests "the same": usually the parsed JSON body (hashed canonically),
   * or for uploads a digest of the file plus its fields.
   */
  readonly request: unknown;
  /** Fresh entity IDs for a new attempt. A retry after a crash reuses the stored ones. */
  readonly reserveIds: () => Ids;
  /** How long a running request holds the key before a retry may resume it. */
  readonly leaseMs?: number;
  /**
   * Whether a recorded success may still be replayed, e.g. that the created resource
   * still exists. When false, the retry runs as a new request with fresh IDs. Runs in
   * the claim's SQLite transaction, so it must be synchronous.
   */
  readonly isReplayCurrent?: (response: RecordedApiResponse) => boolean;
}

/**
 * Runs a create or upload under the request's optional `Idempotency-Key`. Call it from
 * the handler (after the pipeline has authenticated and checked scopes) once the request
 * is validated. `execute` must use the given `operationId` and IDs for its command so a
 * resumed retry replays through the command receipt instead of creating a duplicate, and
 * must throw `PublicApiProblem` only when nothing was written. Without the header,
 * `execute` runs once with fresh IDs.
 */
export async function withIdempotencyKey<Ids>(
  context: PublicApiContext,
  spec: IdempotentRequest<Ids>,
  execute: (reservation: ApiIdempotencyReservation<Ids>) => Response | Promise<Response>,
): Promise<Response> {
  const key = context.request.headers.get(IDEMPOTENCY_KEY_HEADER);
  if (key === null) return await execute({ operationId: randomUUID(), ids: spec.reserveIds() });
  if (!VALID_KEY.test(key)) throw invalidIdempotencyKeyProblem();

  const scope = {
    tokenId: context.principal.tokenId,
    operation: spec.operation,
    keyHash: sha256(key),
  };
  const claim = claimApiIdempotencyKey(context.database, {
    ...scope,
    requestHash: sha256(canonicalStringify(spec.request)),
    now: context.now,
    leaseMs: spec.leaseMs ?? DEFAULT_LEASE_MS,
    reserve: () => ({ operationId: randomUUID(), ids: spec.reserveIds() }),
    ...(spec.isReplayCurrent ? { isReplayCurrent: spec.isReplayCurrent } : {}),
  });
  if (claim.kind === "request_mismatch") throw idempotencyKeyReusedProblem();
  if (claim.kind === "in_progress") throw idempotencyKeyInProgressProblem();
  if (claim.kind === "replay") {
    const headers = new Headers(claim.response.headers);
    headers.set(IDEMPOTENT_REPLAYED_HEADER, "true");
    return new Response(claim.response.body, { status: claim.response.status, headers });
  }

  const settle = { ...scope, operationId: claim.operationId };
  let response: Response;
  let body: string;
  try {
    response = await execute({ operationId: claim.operationId, ids: claim.ids });
    body = await response.text();
  } catch (error) {
    if (error instanceof PublicApiProblem) abandonApiIdempotencyKey(context.database, settle);
    else releaseApiIdempotencyKey(context.database, settle);
    throw error;
  }
  if (response.ok) {
    completeApiIdempotencyKey(context.database, {
      ...settle,
      response: {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body,
      },
    });
  } else {
    abandonApiIdempotencyKey(context.database, settle);
  }
  return new Response(body, { status: response.status, headers: response.headers });
}
