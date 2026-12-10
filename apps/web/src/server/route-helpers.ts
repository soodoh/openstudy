import {
  type DomainCommandErrorCode,
  type DomainCommandResult,
  OFFLINE_SYNC_USER_HEADER,
  type OrphanConfirmationImpact,
} from "@openstudy/domain";
import type { CollectionMutationResult } from "./runtime-registry";

/**
 * JSON responses and command-failure mapping shared by the app API (`app-api/`) and the services.
 * Gates, request parsing and whole-request handlers live in `app-api/`.
 */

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
    case "CARD_NOT_ELIGIBLE":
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

// Check the captured owner before either private sync POST reads its ledger payload.
export function verifyOfflineSyncUser(request: Request, activeUserId: string): Response | null {
  return request.headers.get(OFFLINE_SYNC_USER_HEADER) === activeUserId
    ? null
    : jsonNoStore({ error: "Offline sync does not match the active User." }, 412);
}
