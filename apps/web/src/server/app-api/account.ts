import { API_JSON_NO_STORE_HEADERS, jsonNoStore } from "../route-helpers";
import { customOp, reject } from "./operation";

/** A refused account or admin call's answer, or `success()` for an accepted one. */
export function accountAnswer<R extends { readonly ok: boolean }>(
  result: R,
  success: (result: Extract<R, { readonly ok: true }>) => Response,
): Response {
  if (result.ok) return success(result as Extract<R, { readonly ok: true }>);
  const refused = result as unknown as { readonly error: string; readonly status: number };
  return jsonNoStore({ error: refused.error }, refused.status);
}

/**
 * The browser session probe, invitation preview and redeem (Instance-wide, before any session),
 * and Personal Access Token management (a browser session only: a PAT cannot manage PATs, and
 * these routes are deliberately outside /api/v1).
 */
export const ACCOUNT_OPERATIONS = [
  // The signed-in User, or 401 when signed out. A not-ready Instance answers 503 so offline
  // devices treat it as unreachable rather than as a signed-out User.
  customOp({
    method: "GET",
    path: "/api/session",
    gate: "none",
    parse: ({ request }) => request.headers,
    async handle({ runtime }, requestHeaders) {
      if (!runtime.isAdmittingTraffic()) return jsonNoStore({ error: "Instance not ready" }, 503);
      const session = await runtime.getActiveSession(requestHeaders);
      const headers = new Headers(API_JSON_NO_STORE_HEADERS);
      const offlineGrantUpdate = runtime.getOfflineGrantCookieUpdate(requestHeaders);
      if (offlineGrantUpdate) headers.append("set-cookie", offlineGrantUpdate);
      return new Response(JSON.stringify(session ?? { error: "unauthorized" }), {
        status: session ? 200 : 401,
        headers,
      });
    },
  }),
  customOp({
    method: "GET",
    path: "/api/invitations/$token",
    gate: "none",
    parse: (request) => request.params.token as string,
    handle({ runtime }, token) {
      const preview = runtime.previewInvitation(token);
      if (preview.valid) return jsonNoStore(preview, 200);
      const notFound = preview.reason === "not_found" || preview.reason === "unsupported_mode";
      return jsonNoStore(preview, notFound ? 404 : 410);
    },
  }),
  customOp({
    method: "POST",
    path: "/api/invitations/$token",
    gate: "none",
    async parse(request) {
      const body = await request.json();
      if (typeof body.name !== "string" || typeof body.password !== "string") {
        reject(400, "name and password are required.");
      }
      return {
        token: request.params.token as string,
        name: body.name as string,
        password: body.password as string,
        timezone: typeof body.timezone === "string" ? body.timezone : undefined,
        timezoneAutomatic:
          typeof body.timezoneAutomatic === "boolean" ? body.timezoneAutomatic : undefined,
        headers: request.request.headers,
      };
    },
    handle: ({ runtime }, input) => runtime.redeemInvitation(input),
  }),
  customOp({
    method: "GET",
    path: "/api/personal-access-tokens",
    gate: "browser_session",
    parse: () => undefined,
    handle: (caller) =>
      accountAnswer(caller.account.listPersonalAccessTokens(), (result) =>
        jsonNoStore({ tokens: result.tokens }, 200),
      ),
  }),
  customOp({
    method: "POST",
    path: "/api/personal-access-tokens",
    gate: "browser_session",
    async parse(request) {
      const { label, scopes, expiresInDays } = await request.json({ object: true });
      return { label, scopes, expiresInDays };
    },
    handle: (caller, input) =>
      accountAnswer(caller.account.createPersonalAccessToken(input), (result) =>
        jsonNoStore({ token: result.token, secret: result.secret }, 201),
      ),
  }),
  customOp({
    method: "POST",
    path: "/api/personal-access-tokens/$tokenId/revoke",
    gate: "browser_session",
    parse: (request) => request.params.tokenId as string,
    handle: (caller, tokenId) =>
      accountAnswer(caller.account.revokePersonalAccessToken(tokenId), (result) =>
        jsonNoStore({ token: result.token }, 200),
      ),
  }),
  customOp({
    method: "POST",
    path: "/api/email-verification",
    gate: "browser_session",
    parse: () => undefined,
    async handle(caller) {
      const result = await caller.account.requestEmailVerification();
      if (result.ok) {
        return jsonNoStore({ sent: true, email: result.email, expiresAt: result.expiresAt }, 200);
      }
      const headers = new Headers(API_JSON_NO_STORE_HEADERS);
      if (result.retryAfterSeconds !== undefined) {
        headers.set("retry-after", String(result.retryAfterSeconds));
      }
      return new Response(JSON.stringify({ error: result.error }), {
        status: result.status,
        headers,
      });
    },
  }),
  customOp({
    method: "POST",
    path: "/api/email-verification/$token",
    gate: "none",
    parse: (request) => request.params.token as string,
    handle({ runtime }, token) {
      const result = runtime.verifyEmail(token);
      if (result.ok) return jsonNoStore({ verified: true }, 200);
      return jsonNoStore({ error: result.error, reason: result.reason }, result.status);
    },
  }),
] as const;
