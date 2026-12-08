import type { OpenStudyDatabase } from "@openstudy/db";
import type {
  AdminListUsersResult,
  AdminMutateUserResult,
  AdminUserSummary,
  RuntimeAuthMode,
  RuntimeUserRole,
} from "./runtime-registry";

interface AdminUserRow {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: string;
  readonly email_verified: number;
  readonly disabled_at: number | null;
  readonly created_at: number;
  readonly has_oidc: number;
}

function mapAdminUserRow(row: AdminUserRow, defaultAuthMode: RuntimeAuthMode): AdminUserSummary {
  const role: RuntimeUserRole = row.role === "admin" ? "admin" : "user";
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role,
    emailVerified: Boolean(row.email_verified),
    status: row.disabled_at === null ? "active" : "disabled",
    disabledAt: row.disabled_at === null ? null : new Date(row.disabled_at).toISOString(),
    identityProvider: row.has_oidc > 0 ? "oidc" : defaultAuthMode,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function isCallerActiveAdmin(connection: OpenStudyDatabase, adminUserId: string): boolean {
  const row = connection.sqlite
    .query<{ role: string; disabled_at: number | null }, [string]>(
      "SELECT role, disabled_at FROM user WHERE id = ? LIMIT 1",
    )
    .get(adminUserId);
  return row !== null && row.role === "admin" && row.disabled_at === null;
}

function isLastActiveAdmin(
  connection: OpenStudyDatabase,
  target: Pick<AdminUserRow, "role" | "disabled_at">,
): boolean {
  if (target.role !== "admin" || target.disabled_at !== null) {
    return false;
  }
  const row = connection.sqlite
    .query<{ count: number }, []>(
      "SELECT COUNT(*) AS count FROM user WHERE role = 'admin' AND disabled_at IS NULL",
    )
    .get();
  return (row?.count ?? 0) <= 1;
}

function readAdminUserRow(connection: OpenStudyDatabase, userId: string): AdminUserRow | null {
  return (
    connection.sqlite
      .query<AdminUserRow, [string]>(
        `SELECT u.id, u.name, u.email, u.role, u.email_verified, u.disabled_at, u.created_at,
                EXISTS(SELECT 1 FROM account a WHERE a.user_id = u.id AND a.provider_id = 'oidc') AS has_oidc
           FROM user u
          WHERE u.id = ?
          LIMIT 1`,
      )
      .get(userId) ?? null
  );
}

function runAdminUserMutation(
  connection: OpenStudyDatabase,
  adminUserId: string,
  targetUserId: string,
  authMode: RuntimeAuthMode,
  mutate: (target: AdminUserRow) => AdminUserRejection | null,
): AdminMutateUserResult {
  const trimmedTargetId = targetUserId.trim();
  if (!trimmedTargetId) {
    return { ok: false, status: 400, error: "Target User ID is required." };
  }

  const runTx = connection.sqlite.transaction((): AdminMutateUserResult => {
    if (!isCallerActiveAdmin(connection, adminUserId)) {
      return { ok: false, status: 403, error: "Instance Admin access required." };
    }

    const target = readAdminUserRow(connection, trimmedTargetId);
    if (!target) {
      return { ok: false, status: 404, error: "User not found." };
    }

    const rejection = mutate(target);
    if (rejection) {
      return rejection;
    }

    const updated = readAdminUserRow(connection, target.id);
    if (!updated) {
      return { ok: false, status: 404, error: "User not found." };
    }
    return { ok: true, user: mapAdminUserRow(updated, authMode) };
  });

  return runTx();
}

export function listInstanceUsers(
  connection: OpenStudyDatabase,
  adminUserId: string,
  authMode: RuntimeAuthMode,
): AdminListUsersResult {
  if (!isCallerActiveAdmin(connection, adminUserId)) {
    return { ok: false, status: 403, error: "Instance Admin access required." };
  }

  const rows = connection.sqlite
    .query<AdminUserRow, []>(
      `SELECT u.id, u.name, u.email, u.role, u.email_verified, u.disabled_at, u.created_at,
              EXISTS(SELECT 1 FROM account a WHERE a.user_id = u.id AND a.provider_id = 'oidc') AS has_oidc
         FROM user u
        ORDER BY u.created_at ASC, u.id ASC`,
    )
    .all();

  return {
    ok: true,
    users: rows.map((row) => mapAdminUserRow(row, authMode)),
  };
}

export function setInstanceUserRole(
  connection: OpenStudyDatabase,
  adminUserId: string,
  targetUserId: string,
  role: RuntimeUserRole,
  authMode: RuntimeAuthMode,
): AdminMutateUserResult {
  if (role !== "admin" && role !== "user") {
    return { ok: false, status: 400, error: 'Role must be "admin" or "user".' };
  }

  return runAdminUserMutation(connection, adminUserId, targetUserId, authMode, (target) =>
    applyUserRole(connection, target, role),
  );
}

type AdminUserRejection = { readonly ok: false; readonly status: number; readonly error: string };

/**
 * Changes a User's role inside the caller's transaction; the one path for the web UI and the
 * host-only admin CLI. Returns a rejection, or null once applied.
 */
function applyUserRole(
  connection: OpenStudyDatabase,
  target: Pick<AdminUserRow, "id" | "role" | "disabled_at">,
  role: RuntimeUserRole,
): AdminUserRejection | null {
  if (role === "user" && isLastActiveAdmin(connection, target)) {
    return {
      ok: false,
      status: 409,
      error: "Cannot demote the last active Instance Admin.",
    };
  }

  if (target.role !== role) {
    connection.sqlite
      .query("UPDATE user SET role = ?, updated_at = ? WHERE id = ?")
      .run(role, Date.now(), target.id);
  }
  return null;
}

export function setInstanceUserDisabled(
  connection: OpenStudyDatabase,
  adminUserId: string,
  targetUserId: string,
  disabled: boolean,
  authMode: RuntimeAuthMode,
): AdminMutateUserResult {
  return runAdminUserMutation(connection, adminUserId, targetUserId, authMode, (target) =>
    applyUserDisabled(connection, target, disabled),
  );
}

export type HostUserMutationResult =
  | {
      readonly ok: true;
      readonly user: { readonly id: string; readonly email: string; readonly role: string };
    }
  | { readonly ok: false; readonly error: string };

/**
 * Host-only admin CLI entry: applies a web UI User mutation by exact User ID with no Instance
 * Admin caller (so it works while a restore hold blocks the web UI). The result carries the
 * User's role from before the mutation.
 */
function runHostUserMutation(
  connection: OpenStudyDatabase,
  userId: string,
  apply: (target: AdminUserRow) => AdminUserRejection | null,
): HostUserMutationResult {
  return connection.sqlite.transaction((): HostUserMutationResult => {
    const target = readAdminUserRow(connection, userId);
    if (!target) return { ok: false, error: `No User found with exact ID "${userId}".` };
    const rejection = apply(target);
    if (rejection) return { ok: false, error: rejection.error };
    return { ok: true, user: { id: target.id, email: target.email, role: target.role } };
  })();
}

/** Host-only admin CLI: disables or re-enables a User through the web UI's path. */
export function setUserDisabledFromHost(
  connection: OpenStudyDatabase,
  userId: string,
  disabled: boolean,
): HostUserMutationResult {
  return runHostUserMutation(connection, userId, (target) =>
    applyUserDisabled(connection, target, disabled),
  );
}

/** Host-only admin CLI: changes a User's role through the web UI's path. */
export function setUserRoleFromHost(
  connection: OpenStudyDatabase,
  userId: string,
  role: RuntimeUserRole,
): HostUserMutationResult {
  return runHostUserMutation(connection, userId, (target) =>
    applyUserRole(connection, target, role),
  );
}

type UserDisabledTarget = Pick<AdminUserRow, "id" | "role" | "disabled_at">;

/**
 * Disables or re-enables a User inside the caller's transaction; the one path for the web UI and
 * the host-only admin CLI. Returns a rejection, or null once applied.
 */
function applyUserDisabled(
  connection: OpenStudyDatabase,
  target: UserDisabledTarget,
  disabled: boolean,
): AdminUserRejection | null {
  const now = Date.now();
  if (disabled) {
    if (isLastActiveAdmin(connection, target)) {
      return {
        ok: false,
        status: 409,
        error: "Cannot disable the last active Instance Admin.",
      };
    }

    // Disable the User and immediately revoke all active browser sessions while
    // retaining the User row, Collection, and identity binding (`account` rows).
    if (target.disabled_at === null) {
      connection.sqlite
        .query("UPDATE user SET disabled_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, target.id);
    }
    connection.sqlite.query("DELETE FROM session WHERE user_id = ?").run(target.id);
    // Revoke PATs permanently; re-enabling the User must not bring them back.
    connection.sqlite
      .query(
        "UPDATE personal_access_token SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
      )
      .run(now, target.id);
  } else if (target.disabled_at !== null) {
    // Re-enabling clears disabled_at without restoring revoked sessions or PATs.
    connection.sqlite
      .query("UPDATE user SET disabled_at = NULL, updated_at = ? WHERE id = ?")
      .run(now, target.id);
  }
  return null;
}
