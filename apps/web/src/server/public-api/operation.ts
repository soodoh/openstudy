import type { OpenStudyDatabase } from "@openstudy/db";
import type { ApiScope } from "@openstudy/domain";
import type { InstanceConfig } from "../config";

/** The acting PAT, verified for this request. */
export interface PublicApiPrincipal {
  readonly tokenId: string;
  readonly userId: string;
  readonly scopes: readonly ApiScope[];
}

export type PublicApiMethod = "GET" | "POST" | "PATCH" | "DELETE";

/** What the pipeline hands an operation after authentication, scope checks, and Collection resolution. */
export interface PublicApiContext {
  readonly request: Request;
  /** Decoded `{name}` path parameters from the operation's path template. */
  readonly params: Readonly<Record<string, string>>;
  readonly principal: PublicApiPrincipal;
  readonly collectionId: string;
  readonly database: OpenStudyDatabase;
  readonly config: InstanceConfig;
  /** Request time (epoch ms); use it instead of `Date.now()` so tests can pin it. */
  readonly now: number;
  /**
   * Throws a `403` problem unless the PAT grants every scope. For operations whose
   * scopes depend on the request (e.g. cascades into Trash); static ones belong in
   * `requiredScopes`.
   */
  requireScopes(scopes: readonly ApiScope[]): void;
}

/**
 * One documented `/api/v1` operation. Resource modules export arrays of these and
 * `operations.ts` registers them; the OpenAPI document and its contract test read the
 * same list. Handlers return a `Response` or throw `PublicApiProblem`.
 */
export interface PublicApiOperation {
  readonly operationId: string;
  readonly method: PublicApiMethod;
  /** Path template relative to `/api/v1`, e.g. `/decks/{id}`. */
  readonly path: `/${string}`;
  /** Checked before the handler runs (`403` when any is missing). */
  readonly requiredScopes: readonly ApiScope[];
  handle(context: PublicApiContext): Response | Promise<Response>;
}
