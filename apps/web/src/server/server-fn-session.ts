import { getRequestHeaders, setResponseStatus } from "@tanstack/react-start/server";
import {
  type Admission,
  type CollectionQueryResult,
  getGlobalInstanceRuntime,
} from "./runtime-registry";

/**
 * The one place a `*-fns.ts` loader turns a session into an HTTP status. It owns admission, the
 * answer for a request that is not admitted, and the status of a refused or missing result, so a
 * loader cannot forget to set the status (`tooling/config/src/workspace-boundaries.ts` checks
 * that every loader refusing a request goes through here; docs/web-runtime.md).
 *
 * A request that is not admitted (no session, not ready, wrong origin) answers
 * `{ status: "unauthenticated" }` with HTTP 200: routes redirect to sign-in from that body, and a
 * status >= 400 would make the client-side server-function call reject instead. A refused (403) or
 * missing (404) result sets that status, which routes narrow with `getHttpErrorStatus`.
 */

export type AdmittedSession = Extract<Admission, { readonly status: "admitted" }>;

export type Unauthenticated = { readonly status: "unauthenticated" };

const UNAUTHENTICATED: Unauthenticated = { status: "unauthenticated" };

/** Sets the HTTP status of a refusal and returns its body. */
export function refuse<TBody>(status: 403 | 404, body: TBody): TBody {
  setResponseStatus(status);
  return body;
}

async function admitRequest(): Promise<{
  readonly admission: AdmittedSession;
  readonly headers: Headers;
} | null> {
  const headers = getRequestHeaders();
  const admission = await getGlobalInstanceRuntime().admit(headers);
  return admission.status === "admitted" ? { admission, headers } : null;
}

/**
 * Admits the request's session and runs the loader with it, or answers unauthenticated without
 * running the loader.
 */
export async function withAdmittedSession<TResult>(
  run: (admission: AdmittedSession, headers: Headers) => TResult | Promise<TResult>,
): Promise<TResult | Unauthenticated> {
  const admitted = await admitRequest();
  return admitted ? run(admitted.admission, admitted.headers) : UNAUTHENTICATED;
}

/**
 * Admits the session and runs one Collection query. An ok result is projected with `ok`. `403`
 * (the User is no longer active) sets the 403 status and answers unauthenticated. `404` sets the
 * 404 status and answers `notFound(error)` when the loader declares one. Any other failure throws.
 */
export async function withSessionCollection<TData, TOk, TNotFound = never>(
  run: (
    admission: AdmittedSession,
    headers: Headers,
  ) => CollectionQueryResult<TData> | Promise<CollectionQueryResult<TData>>,
  ok: (data: TData) => TOk,
  options: { readonly notFound?: (error: string) => TNotFound } = {},
): Promise<TOk | TNotFound | Unauthenticated> {
  const admitted = await admitRequest();
  if (!admitted) return UNAUTHENTICATED;
  const result = await run(admitted.admission, admitted.headers);
  if (result.ok) return ok(result.data);
  if (result.status === 403) return refuse(403, UNAUTHENTICATED);
  if (result.status === 404 && options.notFound) return refuse(404, options.notFound(result.error));
  throw new Error(result.error);
}
