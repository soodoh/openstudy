import type { OpenStudyDatabase } from "@openstudy/db";
import type { AuthConfig } from "./config";

export type InstanceAuthLockErrorCode =
  | "POPULATED_WITHOUT_AUTH_LOCK"
  | "AUTH_MODE_CHANGED"
  | "OIDC_ISSUER_CHANGED"
  | "OIDC_CLIENT_ID_CHANGED";

export class InstanceAuthLockError extends Error {
  readonly code: InstanceAuthLockErrorCode;

  constructor(code: InstanceAuthLockErrorCode, message: string) {
    super(message);
    this.name = "InstanceAuthLockError";
    this.code = code;
  }
}

interface StoredAuthLockRow {
  readonly auth_mode: string | null;
  readonly oidc_issuer: string | null;
  readonly oidc_client_id: string | null;
}

export function readInstanceAuthLock(connection: OpenStudyDatabase): {
  readonly authMode: "local" | "oidc" | null;
  readonly oidcIssuer: string | null;
  readonly oidcClientId: string | null;
  readonly userCount: number;
} {
  const meta = connection.sqlite
    .query<StoredAuthLockRow, []>(
      "SELECT auth_mode, oidc_issuer, oidc_client_id FROM instance_metadata WHERE id = 1",
    )
    .get();
  const countRow = connection.sqlite
    .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM user")
    .get();

  const authMode =
    meta?.auth_mode === "local" || meta?.auth_mode === "oidc" ? meta.auth_mode : null;

  return {
    authMode,
    oidcIssuer: meta?.oidc_issuer ?? null,
    oidcClientId: meta?.oidc_client_id ?? null,
    userCount: Number(countRow?.count ?? 0),
  };
}

export function stampInstanceAuthLock(connection: OpenStudyDatabase, auth: AuthConfig): void {
  const now = Date.now();
  connection.sqlite
    .query(
      "UPDATE instance_metadata SET auth_mode = ?, oidc_issuer = ?, oidc_client_id = ?, updated_at = ? WHERE id = 1",
    )
    .run(
      auth.mode,
      auth.mode === "oidc" ? auth.issuer : null,
      auth.mode === "oidc" ? auth.clientId : null,
      now,
    );
}

export function enforceAndRecordInstanceAuthLock(
  connection: OpenStudyDatabase,
  auth: AuthConfig,
): void {
  const current = readInstanceAuthLock(connection);

  if (current.userCount > 0) {
    if (current.authMode === null) {
      throw new InstanceAuthLockError(
        "POPULATED_WITHOUT_AUTH_LOCK",
        "Populated Instance is missing its persisted authentication mode lock in instance_metadata. Refusing to start.",
      );
    }

    if (current.authMode !== auth.mode) {
      throw new InstanceAuthLockError(
        "AUTH_MODE_CHANGED",
        `Populated Instance is locked to auth mode "${current.authMode}" and cannot start in "${auth.mode}" mode.`,
      );
    }

    if (auth.mode === "oidc") {
      if (current.oidcIssuer !== auth.issuer) {
        throw new InstanceAuthLockError(
          "OIDC_ISSUER_CHANGED",
          `Populated OIDC Instance is locked to issuer "${current.oidcIssuer}" and cannot switch to "${auth.issuer}".`,
        );
      }

      if (current.oidcClientId !== auth.clientId) {
        throw new InstanceAuthLockError(
          "OIDC_CLIENT_ID_CHANGED",
          `Populated OIDC Instance is locked to client ID "${current.oidcClientId}" and cannot switch to "${auth.clientId}".`,
        );
      }
    }

    return;
  }

  stampInstanceAuthLock(connection, auth);
}
