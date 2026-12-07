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
  payload_too_large: {
    status: 413,
    title: "Payload too large",
    description: "The request body exceeds the Instance's configured limit. Nothing was changed.",
  },
  validation_failed: {
    status: 422,
    title: "Validation failed",
    description:
      "The request is well-formed HTTP but its content is invalid: a malformed or unknown field, an invalid value, or a reference (such as a parent Deck or Deck Preset) that does not resolve to a usable resource in the caller's Collection. A reference to a resource in another Collection is reported exactly like a missing one. Nothing was changed.",
    members: {
      properties: {
        errors: {
          type: "array",
          description:
            "One entry per invalid input. `pointer` is a JSON Pointer into the request body; `header` names an invalid request header.",
          minItems: 1,
          items: {
            type: "object",
            required: ["detail"],
            properties: {
              detail: { type: "string" },
              pointer: { type: "string" },
              header: { type: "string" },
            },
          },
        },
      },
      required: ["errors"],
    },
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
  /** JSON Pointer into the request body, e.g. `/parentDeckId` (`""` for the whole body). */
  readonly pointer?: string;
  /** The invalid request header, e.g. `Idempotency-Key`. */
  readonly header?: string;
}

/** A `422` listing each invalid input. Never name or describe a resource in another Collection. */
export function validationProblem(
  errors: readonly [PublicApiValidationError, ...PublicApiValidationError[]],
): PublicApiProblem {
  return new PublicApiProblem("validation_failed", {
    detail:
      errors.length === 1
        ? errors[0].detail
        : `The request has ${errors.length} invalid inputs; see errors.`,
    extensions: { errors },
  });
}
