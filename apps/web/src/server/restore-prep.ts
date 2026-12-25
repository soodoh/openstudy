import { type OpenStudyDatabase, rotateInstanceSyncHistory } from "@openstudy/db";
import { readInstanceAuthLock } from "./auth-lock";
import { EMAIL_VERIFICATION_IDENTIFIER_PREFIX } from "./email-verification";
import type { RuntimeAuthMode } from "./runtime-registry";

interface ReconciliationUser {
  readonly id: string;
  readonly email: string;
  readonly role: string;
  readonly disabledAt: Date | null;
  readonly passwordResetRequired: boolean;
}

/** Restored access the operator must check against what was true just before the restore. */
export interface AccessReconciliation {
  readonly authMode: RuntimeAuthMode | null;
  readonly oidcIssuer: string | null;
  readonly admins: readonly ReconciliationUser[];
  readonly disabledUsers: readonly ReconciliationUser[];
  /** Local Users whose sign-in is refused until their password is reset. */
  readonly passwordResetsRequired: readonly ReconciliationUser[];
}

export interface RestorePrepOptions {
  /**
   * Local mode only: Users whose restored password can't be trusted (it may have changed after the
   * backup), by exact User ID or every User with a local password. Their sign-in is refused until
   * the password is reset with the admin CLI or the reset email. Earlier flags stay set.
   */
  readonly requirePasswordReset?: readonly string[] | "all-local";
}

/** What one restore-prep run invalidated on the restored volume, and what is left to reconcile. */
export interface RestorePrepReport {
  readonly browserSessionsEnded: number;
  readonly personalAccessTokensRevoked: number;
  readonly invitationsRevoked: number;
  readonly passwordResetLinksInvalidated: number;
  readonly emailVerificationLinksInvalidated: number;
  readonly reconciliation: AccessReconciliation;
}

export class RestoreHoldError extends Error {
  constructor(since: Date) {
    super(
      `Instance is in a restore hold since ${since.toISOString()} (set by restore-prep) and admits no traffic. ` +
        'Reconcile Instance Admins, disabled Users, and sign-in with the host-only admin CLI, then run "restore-prep --complete" to lift the hold.',
    );
    this.name = "RestoreHoldError";
  }
}

/** When restore-prep put the Instance into a restore hold, or null when traffic may be admitted. */
export function readRestoreHold(connection: OpenStudyDatabase): Date | null {
  const row = connection.sqlite
    .query<{ restore_hold_since: number | null }, []>(
      "SELECT restore_hold_since FROM instance_metadata WHERE id = 1",
    )
    .get();
  return row?.restore_hold_since == null ? null : new Date(row.restore_hold_since);
}

/** Startup gate: a held Instance must not admit traffic until reconciliation completes. */
export function assertNoRestoreHold(connection: OpenStudyDatabase): void {
  const since = readRestoreHold(connection);
  if (since) throw new RestoreHoldError(since);
}

function setRestoreHold(connection: OpenStudyDatabase, since: number | null): number {
  return connection.sqlite
    .query("UPDATE instance_metadata SET restore_hold_since = ?, updated_at = ? WHERE id = 1")
    .run(since, Date.now()).changes;
}

/**
 * Cold-restore preparation (ADR-0012), run from the host on a restored volume before it serves
 * traffic. One transaction: either the restored sync history and credentials are all broken and
 * the Instance is held out of traffic, or nothing changes. Safe to run again; every run starts
 * another sync history.
 */
export function prepareRestoredInstance(
  connection: OpenStudyDatabase,
  options: RestorePrepOptions = {},
): RestorePrepReport {
  return connection.sqlite.transaction(() => {
    const now = Date.now();
    requirePasswordResets(connection, options.requirePasswordReset ?? [], now);
    rotateInstanceSyncHistory(connection);
    const browserSessionsEnded = connection.sqlite.run("DELETE FROM session").changes;
    // Revoked rather than deleted, so each owner's PAT list shows what restore took away.
    // Expiry is ignored (here and for invitations): the restore host's clock is not trusted to
    // keep an expired credential dead.
    const personalAccessTokensRevoked = connection.sqlite
      .query("UPDATE personal_access_token SET revoked_at = ? WHERE revoked_at IS NULL")
      .run(now).changes;
    const invitationsRevoked = connection.sqlite
      .query(
        "UPDATE invitation SET revoked_at = ? WHERE redeemed_at IS NULL AND revoked_at IS NULL",
      )
      .run(now).changes;
    // Better Auth keeps each reset link as a `reset-password:<token>` verification row.
    const passwordResetLinksInvalidated = connection.sqlite.run(
      "DELETE FROM verification WHERE identifier LIKE 'reset-password:%'",
    ).changes;
    // OpenStudy keeps each email-verification link as a `verify-email:<hash>` verification row.
    const emailVerificationLinksInvalidated = connection.sqlite
      .query("DELETE FROM verification WHERE identifier LIKE ?")
      .run(`${EMAIL_VERIFICATION_IDENTIFIER_PREFIX}%`).changes;
    if (setRestoreHold(connection, now) !== 1) {
      throw new Error("Instance metadata is not initialized; start the Instance once first.");
    }
    return {
      browserSessionsEnded,
      personalAccessTokensRevoked,
      invitationsRevoked,
      passwordResetLinksInvalidated,
      emailVerificationLinksInvalidated,
      reconciliation: readAccessReconciliation(connection),
    };
  })();
}

function requirePasswordResets(
  connection: OpenStudyDatabase,
  target: readonly string[] | "all-local",
  now: number,
): void {
  if (target !== "all-local" && target.length === 0) return;
  const { authMode } = readInstanceAuthLock(connection);
  if (authMode !== "local") {
    throw new Error(
      authMode === "oidc"
        ? "Required password resets are only for local sign-in; this Instance signs in with OIDC, where the IdP manages credentials."
        : "Required password resets are only for local sign-in; this Instance has not chosen a sign-in mode yet.",
    );
  }
  // COALESCE keeps the first flag time when a User is flagged again.
  const flag =
    "UPDATE user SET password_reset_required_at = COALESCE(password_reset_required_at, ?)";
  if (target === "all-local") {
    connection.sqlite
      .query(`${flag} WHERE id IN (SELECT user_id FROM account WHERE provider_id = 'credential')`)
      .run(now);
    return;
  }
  for (const rawId of target) {
    const userId = rawId.trim();
    if (connection.sqlite.query(`${flag} WHERE id = ?`).run(now, userId).changes !== 1) {
      throw new Error(`No User found with exact ID "${userId}".`);
    }
  }
}

/** A new password was set for the User, so restore-prep's required reset is done. */
export function clearRequiredPasswordReset(connection: OpenStudyDatabase, userId: string): void {
  connection.sqlite
    .query("UPDATE user SET password_reset_required_at = NULL WHERE id = ?")
    .run(userId);
}

/** Lifts the restore hold after the operator finished reconciliation; false if none was set. */
export function completeRestoredInstance(connection: OpenStudyDatabase): boolean {
  return connection.sqlite.transaction(() => {
    if (!readRestoreHold(connection)) return false;
    setRestoreHold(connection, null);
    return true;
  })();
}

function readAccessReconciliation(connection: OpenStudyDatabase): AccessReconciliation {
  const lock = readInstanceAuthLock(connection);
  const users = connection.sqlite
    .query<
      {
        id: string;
        email: string;
        role: string;
        disabled_at: number | null;
        password_reset_required_at: number | null;
      },
      []
    >(
      "SELECT id, email, role, disabled_at, password_reset_required_at FROM user ORDER BY created_at ASC, id ASC",
    )
    .all()
    .map(
      (row): ReconciliationUser => ({
        id: row.id,
        email: row.email,
        role: row.role,
        disabledAt: row.disabled_at === null ? null : new Date(row.disabled_at),
        passwordResetRequired: row.password_reset_required_at !== null,
      }),
    );
  return {
    authMode: lock.authMode,
    oidcIssuer: lock.oidcIssuer,
    admins: users.filter((user) => user.role === "admin"),
    disabledUsers: users.filter((user) => user.disabledAt !== null),
    passwordResetsRequired: users.filter((user) => user.passwordResetRequired),
  };
}

function formatReconciliation(reconciliation: AccessReconciliation): string[] {
  const { authMode, oidcIssuer, admins, disabledUsers, passwordResetsRequired } = reconciliation;
  const signInMode =
    authMode === "oidc" ? `oidc (issuer ${oidcIssuer})` : (authMode ?? "not yet chosen");
  return [
    `Sign-in mode: ${signInMode}`,
    `Instance Admins (${admins.length}):`,
    ...admins.map(
      (admin) =>
        `  user_id=${admin.id} email=${admin.email} status=${admin.disabledAt ? "disabled" : "active"}`,
    ),
    `Disabled Users (${disabledUsers.length}):`,
    ...disabledUsers.map(
      (user) =>
        `  user_id=${user.id} email=${user.email} role=${user.role} disabled_at=${user.disabledAt?.toISOString()}`,
    ),
    ...(authMode === "local"
      ? [
          `Required password resets (${passwordResetsRequired.length}):`,
          ...passwordResetsRequired.map((user) => `  user_id=${user.id} email=${user.email}`),
        ]
      : []),
    ...(authMode === "oidc"
      ? [
          "Check that your IdP still admits only the people who should reach this Instance; a restore cannot undo IdP-side changes.",
        ]
      : []),
  ];
}

export function formatRestorePrepReport(report: RestorePrepReport): string[] {
  return [
    "Restore prep complete.",
    "Started a new Instance sync history; returning offline replicas must reseed.",
    `Ended ${report.browserSessionsEnded} browser sessions; Users must sign in again.`,
    `Revoked ${report.personalAccessTokensRevoked} personal access tokens; Users must create replacement tokens.`,
    `Revoked ${report.invitationsRevoked} outstanding invitations; re-invite anyone who has not signed up.`,
    `Invalidated ${report.passwordResetLinksInvalidated} password-reset links.`,
    `Invalidated ${report.emailVerificationLinksInvalidated} email-verification links.`,
    "The Instance is now held out of traffic: startup and readiness fail until the hold is lifted.",
    "Reconcile access against the state just before the restore:",
    ...formatReconciliation(report.reconciliation),
    'Fix differences with list-users, promote-oidc-admin, recover-admin, demote-admin, disable-user, enable-user, and reset-local-password, then run "restore-prep --complete" to lift the hold.',
  ];
}
