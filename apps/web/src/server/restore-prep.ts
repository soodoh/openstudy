import { type OpenStudyDatabase, rotateInstanceSyncHistory } from "@openstudy/db";

/** What one restore-prep run invalidated on the restored volume. */
export interface RestorePrepReport {
  readonly browserSessionsEnded: number;
}

/**
 * Cold-restore preparation (ADR-0012), run from the host on a restored volume before it serves
 * traffic. One transaction: either the restored sync history and credentials are all broken, or
 * nothing changes. Safe to run again; every run starts another sync history.
 */
export function prepareRestoredInstance(connection: OpenStudyDatabase): RestorePrepReport {
  return connection.sqlite.transaction(() => {
    rotateInstanceSyncHistory(connection);
    const browserSessionsEnded = connection.sqlite.run("DELETE FROM session").changes;
    return { browserSessionsEnded };
  })();
}

export function formatRestorePrepReport(report: RestorePrepReport): string[] {
  return [
    "Restore prep complete.",
    "Started a new Instance sync history; returning offline replicas must reseed.",
    `Ended ${report.browserSessionsEnded} browser sessions; Users must sign in again.`,
  ];
}
