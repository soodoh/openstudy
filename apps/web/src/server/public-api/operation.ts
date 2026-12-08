import type { ApiScope } from "@openstudy/domain";
import type { CollectionContext } from "../collection-context";
import type { InstanceConfig } from "../config";
import type { PublicApiOperationDoc } from "./openapi-types";

/** The acting PAT, verified for this request. */
export interface PublicApiPrincipal {
  readonly tokenId: string;
  readonly userId: string;
  readonly scopes: readonly ApiScope[];
}

export type PublicApiMethod = "GET" | "POST" | "PATCH" | "DELETE";

/**
 * What the pipeline hands an operation after authentication, scope checks, and Collection
 * resolution. It is the PAT User's `CollectionContext` (opened at the request time, so `now`
 * replaces `Date.now()` and tests can pin it), the same context the app's capabilities hand
 * the shared services; `principal.userId` is its `userId`.
 */
export interface PublicApiContext extends CollectionContext {
  readonly request: Request;
  /** Decoded `{name}` path parameters from the operation's path template. */
  readonly params: Readonly<Record<string, string>>;
  readonly principal: PublicApiPrincipal;
  readonly config: InstanceConfig;
  /**
   * Throws a `403` problem unless the PAT grants every scope. For operations whose
   * scopes depend on the request (e.g. cascades into Trash); static ones belong in
   * `requiredScopes`.
   */
  requireScopes(scopes: readonly ApiScope[]): void;
}

/** What an operation that skips authentication (`authentication: "none"`) receives. */
export interface PublicApiUnauthenticatedContext {
  readonly request: Request;
  readonly params: Readonly<Record<string, string>>;
  readonly now: number;
}

interface PublicApiOperationBase {
  readonly operationId: string;
  readonly method: PublicApiMethod;
  /** Path template relative to `/api/v1`, e.g. `/decks/{id}`. */
  readonly path: `/${string}`;
  /**
   * This operation's OpenAPI documentation, kept next to its handler. The served
   * document (`GET /api/v1/openapi.json`) is built from these, and the API tests check
   * every response they receive against it.
   */
  readonly openapi: PublicApiOperationDoc;
}

/** The default: a Bearer PAT is verified and `requiredScopes` checked before `handle`. */
export interface AuthenticatedPublicApiOperation extends PublicApiOperationBase {
  readonly authentication?: "personal_access_token";
  /** Checked before the handler runs (`403` when any is missing). */
  readonly requiredScopes: readonly ApiScope[];
  handle(context: PublicApiContext): Response | Promise<Response>;
}

/** Served without credentials, scopes, or a Collection (only `GET /openapi.json`). */
export interface UnauthenticatedPublicApiOperation extends PublicApiOperationBase {
  readonly authentication: "none";
  handle(context: PublicApiUnauthenticatedContext): Response | Promise<Response>;
}

/**
 * One documented `/api/v1` operation. Resource modules export arrays of these and
 * `operations.ts` registers them; the OpenAPI document and its contract test read the
 * same list. Handlers return a `Response` or throw `PublicApiProblem`.
 */
export type PublicApiOperation =
  | AuthenticatedPublicApiOperation
  | UnauthenticatedPublicApiOperation;
