import { type OpenStudyDatabase, rotateInstanceSyncHistory } from "@openstudy/db";
import { readInstanceAuthLock } from "./auth-lock";

interface ReconciliationUser {
  readonly id: string;
  readonly email: string;
  readonly role: string;
  readonly disabledAt: Date | null;
}

/** Restored access the operator must check against what was true just before the restore. */
export interface AccessReconciliation {
  readonly authMode: "local" | "oidc" | null;
  readonly oidcIssuer: string | null;
  readonly admins: readonly ReconciliationUser[];
  readonly disabledUsers: readonly ReconciliationUser[];
}

/** What one restore-prep run invalidated on the restored volume, and what is left to reconcile. */
export interface RestorePrepReport {
  readonly browserSessionsEnded: number;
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
export function prepareRestoredInstance(connection: OpenStudyDatabase): RestorePrepReport {
  return connection.sqlite.transaction(() => {
    rotateInstanceSyncHistory(connection);
    const browserSessionsEnded = connection.sqlite.run("DELETE FROM session").changes;
    if (setRestoreHold(connection, Date.now()) !== 1) {
      throw new Error("Instance metadata is not initialized; start the Instance once first.");
    }
    return { browserSessionsEnded, reconciliation: readAccessReconciliation(connection) };
  })();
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
    .query<{ id: string; email: string; role: string; disabled_at: number | null }, []>(
      "SELECT id, email, role, disabled_at FROM user ORDER BY created_at ASC, id ASC",
    )
    .all()
    .map(
      (row): ReconciliationUser => ({
        id: row.id,
        email: row.email,
        role: row.role,
        disabledAt: row.disabled_at === null ? null : new Date(row.disabled_at),
      }),
    );
  return {
    authMode: lock.authMode,
    oidcIssuer: lock.oidcIssuer,
    admins: users.filter((user) => user.role === "admin"),
    disabledUsers: users.filter((user) => user.disabledAt !== null),
  };
}

function formatReconciliation(reconciliation: AccessReconciliation): string[] {
  const { authMode, oidcIssuer, admins, disabledUsers } = reconciliation;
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
    "The Instance is now held out of traffic: startup and readiness fail until the hold is lifted.",
    "Reconcile access against the state just before the restore:",
    ...formatReconciliation(report.reconciliation),
    'Fix differences with list-users, promote-oidc-admin, recover-admin, and reset-local-password, then run "restore-prep --complete" to lift the hold.',
  ];
}
