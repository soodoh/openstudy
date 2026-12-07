import type { OpenStudyDatabase } from "@openstudy/db";
import { type ApiScope, missingApiScopes } from "@openstudy/domain";
import { resolveUserCollectionId } from "../collection-access";
import type { InstanceConfig } from "../config";
import { authenticatePublicApiRequest } from "./authenticate";
import { UPLOAD_MEDIA_ASSET_OPERATION_ID } from "./media-upload";
import { type PublicApiSchemaGroup, withOpenApiDocument } from "./openapi";
import type { PublicApiContext, PublicApiOperation } from "./operation";
import { PUBLIC_API_OPERATIONS, PUBLIC_API_SCHEMAS } from "./operations";
import {
  insufficientScopeProblem,
  internalErrorProblem,
  notFoundProblem,
  PublicApiProblem,
  problemResponse,
  unauthorizedProblem,
} from "./problem";
import { createPublicApiRateLimiter } from "./rate-limit";
import { createPublicApiRouter } from "./router";

export const PUBLIC_API_BASE_PATH = "/api/v1";

export interface CreatePublicApiOptions {
  readonly database: OpenStudyDatabase;
  readonly config: InstanceConfig;
  /**
   * Defaults to every registered operation; tests may substitute their own.
   * `GET /openapi.json` is always added and documents exactly these.
   */
  readonly operations?: readonly PublicApiOperation[];
  /** Defaults to every registered schema group. */
  readonly schemas?: readonly PublicApiSchemaGroup[];
  readonly now?: () => number;
  /** Receives unexpected failures. Never passed request headers or credentials. */
  readonly reportError?: (error: unknown) => void;
}

export interface PublicApi {
  handle(request: Request): Promise<Response>;
}

function requireScopes(granted: readonly ApiScope[], required: readonly ApiScope[]): void {
  const missing = missingApiScopes(granted, required);
  if (missing.length > 0) throw insufficientScopeProblem(missing);
}

/**
 * The `/api/v1` request pipeline: route match (`404`/`405`) → Bearer PAT authentication
 * (`401`) → per-User rate limit (`429`) → static scope check (`403`) → Collection
 * resolution → operation handler. The rate limiter lives for the life of this instance.
 * Problems thrown anywhere become RFC 9457 responses; anything else is a generic `500`.
 */
export function createPublicApi(options: CreatePublicApiOptions): PublicApi {
  const { operations } = withOpenApiDocument(
    options.operations ?? PUBLIC_API_OPERATIONS,
    options.schemas ?? PUBLIC_API_SCHEMAS,
  );
  const router = createPublicApiRouter(operations);
  const now = options.now ?? Date.now;
  const rateLimiter = createPublicApiRateLimiter({
    requestsPerMinute: options.config.limits.apiRateLimitPerMin,
    uploadsPerMinute: options.config.limits.apiUploadRateLimitPerMin,
  });
  const reportError =
    options.reportError ??
    ((error: unknown) => console.error("Public API request failed unexpectedly", error));

  async function dispatch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith(`${PUBLIC_API_BASE_PATH}/`)) throw notFoundProblem();
    const route = router.match(request.method, pathname.slice(PUBLIC_API_BASE_PATH.length));
    if (route.kind === "not_found") throw notFoundProblem();
    if (route.kind === "method_not_allowed") {
      throw new PublicApiProblem("method_not_allowed", {
        detail: `This resource supports ${route.allow.join(", ")}.`,
        headers: { allow: route.allow.join(", ") },
      });
    }

    const requestTime = now();
    if (route.operation.authentication === "none") {
      return await route.operation.handle({ request, params: route.params, now: requestTime });
    }
    const principal = authenticatePublicApiRequest(options.database, request, requestTime);
    // Keyed by the authenticated User, so a bad credential never spends anyone's budget.
    // Runs before the handler reads the body, so a throttled upload is not read.
    rateLimiter.consume(
      principal.userId,
      { upload: route.operation.operationId === UPLOAD_MEDIA_ASSET_OPERATION_ID },
      requestTime,
    );
    requireScopes(principal.scopes, route.operation.requiredScopes);

    const collection = resolveUserCollectionId(options.database, principal.userId);
    if (!collection.ok) throw unauthorizedProblem(true);

    const context: PublicApiContext = {
      request,
      params: route.params,
      principal,
      collectionId: collection.collectionId,
      database: options.database,
      config: options.config,
      now: requestTime,
      requireScopes: (scopes) => requireScopes(principal.scopes, scopes),
    };
    return await route.operation.handle(context);
  }

  return {
    async handle(request) {
      try {
        return await dispatch(request);
      } catch (error) {
        if (error instanceof PublicApiProblem) return problemResponse(error);
        reportError(error);
        return problemResponse(internalErrorProblem());
      }
    },
  };
}
