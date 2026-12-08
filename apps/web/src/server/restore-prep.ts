import { type OpenStudyDatabase, rotateInstanceSyncHistory } from "@openstudy/db";

/** What one restore-prep run invalidated on the restored volume. */
export interface RestorePrepReport {
  readonly browserSessionsEnded: number;
  readonly personalAccessTokensRevoked: number;
  readonly invitationsRevoked: number;
  readonly passwordResetLinksInvalidated: number;
}

/**
 * Cold-restore preparation (ADR-0012), run from the host on a restored volume before it serves
 * traffic. One transaction: either the restored sync history and credentials are all broken, or
 * nothing changes. Safe to run again; every run starts another sync history.
 */
export function prepareRestoredInstance(connection: OpenStudyDatabase): RestorePrepReport {
  return connection.sqlite.transaction(() => {
    const now = Date.now();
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
    return {
      browserSessionsEnded,
      personalAccessTokensRevoked,
      invitationsRevoked,
      passwordResetLinksInvalidated,
    };
  })();
}

export function formatRestorePrepReport(report: RestorePrepReport): string[] {
  return [
    "Restore prep complete.",
    "Started a new Instance sync history; returning offline replicas must reseed.",
    `Ended ${report.browserSessionsEnded} browser sessions; Users must sign in again.`,
    `Revoked ${report.personalAccessTokensRevoked} personal access tokens; Users must create replacement tokens.`,
    `Revoked ${report.invitationsRevoked} outstanding invitations; re-invite anyone who has not signed up.`,
    `Invalidated ${report.passwordResetLinksInvalidated} password-reset links.`,
  ];
}
