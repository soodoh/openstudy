import {
  type DomainCommandErrorCode,
  type DomainCommandResult,
  OFFLINE_SYNC_USER_HEADER,
  type OrphanConfirmationImpact,
} from "@openstudy/domain";
import {
  type ActiveSessionInfo,
  type CollectionMutationResult,
  getGlobalInstanceRuntime,
  type InstanceRuntimeHandle,
  type SessionUserHandle,
} from "./runtime-registry";

export const API_JSON_NO_STORE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

export function jsonNoStore(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: API_JSON_NO_STORE_HEADERS,
  });
}

export function parseOptionalBaseRevision(value: unknown): number | null | undefined {
  if (typeof value === "number") {
    return value;
  }
  if (value === null) {
    return null;
  }
  return undefined;
}

export function parseStringArray(
  value: unknown,
  fieldName: string,
): string[] | Response | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return jsonNoStore({ error: `${fieldName} must be an array of strings.` }, 400);
  }
  return value;
}

export function mapCommandErrorToHttpStatus(code: DomainCommandErrorCode): number {
  switch (code) {
    case "INVALID_COMMAND":
      return 400;
    case "FORBIDDEN":
      return 403;
    case "COLLECTION_NOT_FOUND":
    case "ENTITY_NOT_FOUND":
      return 404;
    case "STALE_BASE_REVISION":
    case "OFFLINE_REVIEW_CONFLICT":
    case "OFFLINE_NOTE_CONFLICT":
    case "OFFLINE_SETTINGS_CONFLICT":
    case "OFFLINE_TRASH_CONFLICT":
    case "OFFLINE_DECK_CONFLICT":
    case "OFFLINE_DEPENDENCY_UNVERIFIED":
    case "IDEMPOTENCY_CONFLICT":
    case "ENTITY_ALREADY_EXISTS":
    case "ORPHAN_CONFIRMATION_REQUIRED":
      return 409;
    case "INVARIANT_VIOLATION":
      return 422;
  }
}

export function mapCommandFailure(
  cmdRes: Extract<DomainCommandResult, { ok: false }>,
): Extract<CollectionMutationResult<never>, { ok: false }> {
  return {
    ok: false,
    status: mapCommandErrorToHttpStatus(cmdRes.code),
    code: cmdRes.code,
    error: cmdRes.message,
    ...(cmdRes.currentRevision !== undefined ? { currentRevision: cmdRes.currentRevision } : {}),
    ...(cmdRes.impact !== undefined ? { impact: cmdRes.impact } : {}),
  };
}

export interface CommandErrorPayload {
  readonly code: DomainCommandErrorCode;
  readonly error?: string;
  readonly message?: string;
  readonly status?: number;
  readonly currentRevision?: number;
  readonly impact?: OrphanConfirmationImpact;
}

export function commandErrorResponse(failure: CommandErrorPayload): Response {
  const status = failure.status ?? mapCommandErrorToHttpStatus(failure.code);
  return jsonNoStore(
    {
      error: failure.error ?? failure.message ?? "Command failed.",
      code: failure.code,
      ...(failure.currentRevision !== undefined
        ? { currentRevision: failure.currentRevision }
        : {}),
      ...(failure.impact !== undefined ? { impact: failure.impact } : {}),
    },
    status,
  );
}

export type AuthenticatedApiGateResult =
  | ({
      readonly ok: true;
      readonly session: ActiveSessionInfo;
      /** Instance-wide methods only; User-scoped work goes through the bound handles. */
      readonly runtime: InstanceRuntimeHandle;
    } & SessionUserHandle)
  | { readonly ok: false; readonly response: Response };

/**
 * Admits a browser API request and binds `collection`, `account`, and `admin` to its session
 * User. Not ready answers 503 before the origin (403) or session (401) is checked: offline sync
 * keeps Pending Changes queued on 503, but not on 403.
 */
export async function requireAuthenticatedApiRequest(
  request: Request,
  options?: { readonly verifyOrigin?: boolean },
): Promise<AuthenticatedApiGateResult> {
  const runtime = getGlobalInstanceRuntime();
  const admission = await runtime.admit(request.headers, options);
  switch (admission.status) {
    case "not_ready":
      return { ok: false, response: jsonNoStore({ error: "Instance not ready" }, 503) };
    case "cross_origin":
      return { ok: false, response: jsonNoStore({ error: "Cross-origin request rejected." }, 403) };
    case "unauthenticated":
      return { ok: false, response: jsonNoStore({ error: "unauthorized" }, 401) };
    case "admitted": {
      const { session, collection, account, admin } = admission;
      return { ok: true, session, runtime, collection, account, admin };
    }
  }
}

export type AdminApiGateResult = AuthenticatedApiGateResult;

/**
 * `GET /api/session`: the signed-in User, or 401 when signed out. A not-ready Instance answers
 * 503 so offline devices treat it as unreachable rather than as a signed-out User.
 */
export async function handleSessionApiRequest(request: Request): Promise<Response> {
  const runtime = getGlobalInstanceRuntime();
  if (!runtime.isAdmittingTraffic()) return jsonNoStore({ error: "Instance not ready" }, 503);
  const session = await runtime.getActiveSession(request.headers);
  const headers = new Headers(API_JSON_NO_STORE_HEADERS);
  const offlineGrantUpdate = runtime.getOfflineGrantCookieUpdate(request.headers);
  if (offlineGrantUpdate) headers.append("set-cookie", offlineGrantUpdate);
  return new Response(JSON.stringify(session ?? { error: "unauthorized" }), {
    status: session ? 200 : 401,
    headers,
  });
}

// Check the captured owner before either private sync POST reads its ledger payload.
export function verifyOfflineSyncUser(request: Request, activeUserId: string): Response | null {
  return request.headers.get(OFFLINE_SYNC_USER_HEADER) === activeUserId
    ? null
    : jsonNoStore({ error: "Offline sync does not match the active User." }, 412);
}

/** Reads a Media Asset upload body: multipart/form-data with a `file` field. */
export async function readMediaUploadForm(
  request: Request,
): Promise<
  | { readonly ok: true; readonly form: FormData; readonly file: File }
  | { readonly ok: false; readonly response: Response }
> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("multipart/form-data")) {
    return {
      ok: false,
      response: jsonNoStore(
        { error: "Media Asset uploads must use multipart/form-data with a file field." },
        415,
      ),
    };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return {
      ok: false,
      response: jsonNoStore({ error: "Invalid multipart/form-data upload payload." }, 400),
    };
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return {
      ok: false,
      response: jsonNoStore({ error: 'A "file" upload field is required.' }, 400),
    };
  }
  return { ok: true, form, file };
}

export async function requireAdminApiRequest(
  request: Request,
  options?: { readonly verifyOrigin?: boolean },
): Promise<AdminApiGateResult> {
  const gate = await requireAuthenticatedApiRequest(request, options);
  if (!gate.ok) {
    return gate;
  }
  if (gate.session.user.role !== "admin") {
    return { ok: false, response: jsonNoStore({ error: "forbidden" }, 403) };
  }
  return gate;
}

export async function handleCreateInvitationApiRequest(request: Request): Promise<Response> {
  const gate = await requireAdminApiRequest(request, { verifyOrigin: true });
  if (!gate.ok) {
    return gate.response;
  }

  let body: { email?: unknown; expiresInHours?: unknown };
  try {
    body = (await request.json()) as { email?: unknown; expiresInHours?: unknown };
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload." }, 400);
  }

  if (typeof body.email !== "string") {
    return jsonNoStore({ error: "email is required." }, 400);
  }

  const result = await gate.admin.createInvitation({
    email: body.email,
    expiresInHours: typeof body.expiresInHours === "number" ? body.expiresInHours : undefined,
  });

  if (!result.ok) {
    return jsonNoStore({ error: result.error }, result.status);
  }

  return jsonNoStore(
    {
      invitation: {
        id: result.id,
        email: result.email,
        token: result.token,
        invitePath: result.invitePath,
        inviteUrl: result.inviteUrl,
        expiresAt: result.expiresAt,
      },
    },
    201,
  );
}

/**
 * Gate for session-only routes (e.g. PAT management): a browser session is the
 * only accepted credential, so any `Authorization` header (a PAT Bearer) is refused.
 */
export async function requireBrowserSessionApiRequest(
  request: Request,
  options?: { readonly verifyOrigin?: boolean },
): Promise<AuthenticatedApiGateResult> {
  if (request.headers.has("authorization")) {
    return {
      ok: false,
      response: jsonNoStore(
        {
          error:
            "This endpoint requires a signed-in browser session; Bearer credentials are not accepted.",
        },
        401,
      ),
    };
  }
  return requireAuthenticatedApiRequest(request, options);
}

export async function handleListPersonalAccessTokensRequest(request: Request): Promise<Response> {
  const gate = await requireBrowserSessionApiRequest(request);
  if (!gate.ok) return gate.response;
  const result = gate.account.listPersonalAccessTokens();
  if (!result.ok) return jsonNoStore({ error: result.error }, result.status);
  return jsonNoStore({ tokens: result.tokens }, 200);
}

export async function handleCreatePersonalAccessTokenRequest(request: Request): Promise<Response> {
  const gate = await requireBrowserSessionApiRequest(request, { verifyOrigin: true });
  if (!gate.ok) return gate.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload." }, 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return jsonNoStore({ error: "Invalid JSON payload." }, 400);
  }
  const { label, scopes, expiresInDays } = body as Record<string, unknown>;
  const result = gate.account.createPersonalAccessToken({
    label,
    scopes,
    expiresInDays,
  });
  if (!result.ok) return jsonNoStore({ error: result.error }, result.status);
  return jsonNoStore({ token: result.token, secret: result.secret }, 201);
}

export async function handleRevokePersonalAccessTokenRequest(
  request: Request,
  tokenId: string,
): Promise<Response> {
  const gate = await requireBrowserSessionApiRequest(request, { verifyOrigin: true });
  if (!gate.ok) return gate.response;
  const result = gate.account.revokePersonalAccessToken(tokenId);
  if (!result.ok) return jsonNoStore({ error: result.error }, result.status);
  return jsonNoStore({ token: result.token }, 200);
}
