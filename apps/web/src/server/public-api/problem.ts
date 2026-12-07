import type { ApiScope } from "@openstudy/domain";
import type { OpenApiSchema } from "./openapi-types";

export interface PublicApiProblemDefinition {
  readonly status: number;
  readonly title: string;
  /** Documents the code in OpenAPI: when it happens and what a client should do. */
  readonly description: string;
  /** Extension members this code always or sometimes adds, as JSON Schema. */
  readonly members?: {
    readonly properties: Readonly<Record<string, OpenApiSchema>>;
    readonly required: readonly string[];
  };
}

/**
 * Stable machine-readable problem codes for `/api/v1` (RFC 9457). Each code has one
 * HTTP status and title; clients branch on `code`, never on `title` or `detail`.
 * Endpoint tickets add their codes here; the OpenAPI document publishes one schema per
 * code (`<PascalCode>Problem`) from this table.
 */
export const PUBLIC_API_PROBLEMS = {
  unauthorized: {
    status: 401,
    title: "Unauthorized",
    description:
      "The Authorization: Bearer personal access token is missing, malformed, unknown, expired, or revoked, or its User is disabled. The body is identical in every case.",
  },
  insufficient_scope: {
    status: 403,
    title: "Insufficient scope",
    description:
      "The personal access token is valid but lacks a scope this request needs. Checked before the target is looked up, so it never reveals whether the target exists.",
    members: {
      properties: {
        requiredScopes: {
          type: "array",
          description: "The missing scopes.",
          items: { $ref: "#/components/schemas/ApiScope" },
          minItems: 1,
        },
      },
      required: ["requiredScopes"],
    },
  },
  not_found: {
    status: 404,
    title: "Not found",
    description:
      "No such route, or the target does not exist in the caller's Collection. A missing ID, an ID in another Collection, a trashed resource, and an ID that is not exposed (such as a Filtered Deck) share one identical body.",
  },
  method_not_allowed: {
    status: 405,
    title: "Method not allowed",
    description:
      "The path exists but does not support this method. The Allow header lists the supported methods.",
  },
  idempotency_key_reused: {
    status: 409,
    title: "Idempotency key reused",
    description:
      "This Idempotency-Key was already used by this personal access token for this operation with a different request within the last 24 hours. Nothing was changed. Use a new key for a different request.",
  },
  idempotency_key_in_progress: {
    status: 409,
    title: "Idempotency key in progress",
    description:
      "A request with this Idempotency-Key is still being processed. Nothing was changed by this request. Retry the same request later to receive its recorded outcome.",
  },
  confirmation_required: {
    status: 409,
    title: "Confirmation required",
    description:
      "This change would move the records in `impact` to Trash, so nothing was written. To confirm, repeat the same request with `If-Match` (the target's ETag, also given as `etag`) and `confirmationToken` in the `OpenStudy-Confirmation` header before `expiresAt`. The token works once, only for this personal access token, target, and change, and only while the target and `impact` are unchanged.",
    members: {
      properties: {
        impact: {
          type: "object",
          description:
            "The IDs of every record the confirmed change would move to Trash, by resource. Nothing outside these records is disclosed.",
          additionalProperties: false,
          required: ["decks", "notes", "cards"],
          properties: {
            decks: { type: "array", items: { type: "string" } },
            notes: { type: "array", items: { type: "string" } },
            cards: { type: "array", items: { type: "string" } },
          },
        },
        confirmationToken: {
          type: "string",
          description: "Send as the `OpenStudy-Confirmation` header to confirm. Opaque.",
        },
        expiresAt: {
          type: "string",
          format: "date-time",
          description: "The token is refused after this time.",
        },
        etag: {
          type: "string",
          description: "The target's current strong ETag; send it as `If-Match` to confirm.",
        },
      },
      required: ["impact", "confirmationToken", "expiresAt", "etag"],
    },
  },
  confirmation_invalid: {
    status: 409,
    title: "Confirmation invalid",
    description:
      "The `OpenStudy-Confirmation` token is malformed, expired, already used, issued to another personal access token, or issued for another target or change, or the target or its impact changed since the preview. Nothing was written. Repeat the request without the header for a fresh preview.",
  },
  orphan_confirmation_required: {
    status: 409,
    title: "Orphan confirmation required",
    description:
      "The Note edit would stop generating some of its Cards, which would move them to Trash as Orphaned Cards. Nothing was written. Change the edit so every existing Card is still generated.",
  },
  media_referenced: {
    status: 409,
    title: "Media Asset referenced",
    description:
      "The Media Asset is still referenced by a Note (active or in the Trash) or a Note Type, so it was not deleted. Nothing was changed. Remove every reference (and purge trashed Notes that use it) before deleting it. The problem never names the referencing records.",
  },
  default_deck_protected: {
    status: 409,
    title: "Default Deck protected",
    description:
      "The Deck is the Collection's Default Deck, or its subtree contains it, so it cannot be moved to Trash. Nothing was written. Move the Default Deck out of the subtree first, or trash a different Deck.",
  },
  precondition_failed: {
    status: 412,
    title: "Precondition failed",
    description:
      "If-Match does not name the resource's current strong ETag: it changed since you read it (or the tag is weak or malformed). Nothing was written. Read the resource again and retry with its new ETag.",
  },
  payload_too_large: {
    status: 413,
    title: "Payload too large",
    description:
      "The request body exceeds the Instance's limit: `OPENSTUDY_MAX_API_BODY_BYTES` (2 MiB by default) for JSON bodies, or `OPENSTUDY_API_MAX_UPLOAD_BYTES` (50 MiB by default) for a Media Asset upload. Nothing was written.",
  },
  validation_failed: {
    status: 422,
    title: "Validation failed",
    description:
      "A query parameter, header, or request body member is invalid. `errors` names each one; fix them and retry. Never discloses anything about other Collections.",
    members: {
      properties: {
        errors: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["detail"],
            properties: {
              detail: { type: "string", description: "What is wrong with this input." },
              parameter: {
                type: "string",
                description: "The query parameter or header name, when the input is one.",
              },
              pointer: {
                type: "string",
                description:
                  "An RFC 6901 JSON Pointer into the request body, when the input is a body member.",
              },
            },
          },
        },
      },
      required: ["errors"],
    },
  },
  precondition_required: {
    status: 428,
    title: "Precondition required",
    description:
      "This write must be conditional: send If-Match with the strong ETag from your latest read of the resource. `If-Match: *` is not accepted. Nothing was written.",
  },
  rate_limited: {
    status: 429,
    title: "Too many requests",
    description:
      "The User sent too many requests in the last minute, counted across all of the User's personal access tokens over a sliding window. Each Instance operator sets its own limits; by default an Instance allows 120 requests per minute (`OPENSTUDY_API_RATE_LIMIT_PER_MIN`), of which at most 10 may be Media Asset uploads (`OPENSTUDY_API_UPLOAD_RATE_LIMIT_PER_MIN`). These defaults are not a guarantee: do not rely on any particular limit. Nothing was done and the throttled request does not count. Wait the number of seconds in Retry-After, then retry.",
  },
  internal_error: {
    status: 500,
    title: "Internal error",
    description:
      "An unexpected failure. The body is generic and never includes database errors or credentials.",
  },
  service_unavailable: {
    status: 503,
    title: "Service unavailable",
    description: "The Instance is starting up or shutting down. Retry later.",
  },
} as const satisfies Record<string, PublicApiProblemDefinition>;

export type PublicApiProblemCode = keyof typeof PUBLIC_API_PROBLEMS;

export const PROBLEM_CONTENT_TYPE = "application/problem+json";

/** Problem `type` URIs are stable identifiers; they are not fetched. */
export function problemTypeUri(code: PublicApiProblemCode): string {
  return `urn:openstudy:problem:${code}`;
}

export interface PublicApiProblemInit {
  readonly detail: string;
  /** Extra RFC 9457 members, e.g. `requiredScopes`. Never include credential material. */
  readonly extensions?: Readonly<Record<string, unknown>>;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Thrown by pipeline stages and operation handlers to end the request with a problem
 * response. Anything else that escapes a handler becomes a generic `500`.
 */
export class PublicApiProblem extends Error {
  readonly code: PublicApiProblemCode;
  readonly detail: string;
  readonly extensions: Readonly<Record<string, unknown>>;
  readonly headers: Readonly<Record<string, string>>;

  constructor(code: PublicApiProblemCode, init: PublicApiProblemInit) {
    super(`${code}: ${init.detail}`);
    this.name = "PublicApiProblem";
    this.code = code;
    this.detail = init.detail;
    this.extensions = init.extensions ?? {};
    this.headers = init.headers ?? {};
  }
}

/** The RFC 9457 body for a problem; also the OpenAPI example for it. */
export function problemBody(problem: PublicApiProblem): Record<string, unknown> {
  const { status, title } = PUBLIC_API_PROBLEMS[problem.code];
  return {
    ...problem.extensions,
    type: problemTypeUri(problem.code),
    title,
    status,
    detail: problem.detail,
    code: problem.code,
  };
}

export function problemResponse(problem: PublicApiProblem): Response {
  const headers = new Headers(problem.headers);
  headers.set("content-type", PROBLEM_CONTENT_TYPE);
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(problemBody(problem)), {
    status: PUBLIC_API_PROBLEMS[problem.code].status,
    headers,
  });
}

/** The generic `500` for any failure that is not a `PublicApiProblem`. */
export function internalErrorProblem(): PublicApiProblem {
  return new PublicApiProblem("internal_error", {
    detail: "The request could not be completed. Try again later.",
  });
}

/** Answers `/api/v1` before bootstrap finishes or after shutdown. */
export function publicApiNotReadyResponse(): Response {
  return problemResponse(
    new PublicApiProblem("service_unavailable", { detail: "The Instance is not ready." }),
  );
}

const BEARER_CHALLENGE = 'Bearer realm="openstudy"';

/**
 * One body for every credential failure (missing, malformed, unknown, expired, revoked,
 * or a disabled User) so responses reveal nothing about which check failed.
 */
export function unauthorizedProblem(credentialsPresented: boolean): PublicApiProblem {
  return new PublicApiProblem("unauthorized", {
    detail: "A valid personal access token is required as an Authorization: Bearer credential.",
    headers: {
      "www-authenticate": credentialsPresented
        ? `${BEARER_CHALLENGE}, error="invalid_token"`
        : BEARER_CHALLENGE,
    },
  });
}

export function insufficientScopeProblem(missing: readonly ApiScope[]): PublicApiProblem {
  return new PublicApiProblem("insufficient_scope", {
    detail: `This personal access token lacks the required scope: ${missing.join(", ")}.`,
    extensions: { requiredScopes: missing },
    headers: {
      "www-authenticate": `${BEARER_CHALLENGE}, error="insufficient_scope", scope="${missing.join(" ")}"`,
    },
  });
}

/**
 * The single `404` for a missing ID, an ID in another Collection, a trashed resource,
 * and anything else not exposed (e.g. a Filtered Deck ID). Never vary it by cause.
 */
export function notFoundProblem(): PublicApiProblem {
  return new PublicApiProblem("not_found", {
    detail: "The requested resource does not exist in this Collection.",
  });
}

/** One invalid input in a `validation_failed` problem. */
export interface PublicApiValidationError {
  readonly detail: string;
  /** A query parameter or header name. */
  readonly parameter?: string;
  /** An RFC 6901 JSON Pointer into the request body. */
  readonly pointer?: string;
}

/** The `422` for invalid query parameters, headers, or body members. */
export function validationFailedProblem(
  errors: readonly PublicApiValidationError[],
): PublicApiProblem {
  return new PublicApiProblem("validation_failed", {
    detail: "The request has invalid input; see errors.",
    extensions: { errors },
  });
}

/** The `429` for a User over the public API rate limit or its Media Asset upload sublimit. */
export function rateLimitedProblem(retryAfterSeconds: number, upload: boolean): PublicApiProblem {
  const what = upload ? "Media Asset uploads" : "requests";
  return new PublicApiProblem("rate_limited", {
    detail: `Too many ${what} for this User in the last minute. Retry after ${retryAfterSeconds} seconds.`,
    headers: { "retry-after": String(retryAfterSeconds) },
  });
}
