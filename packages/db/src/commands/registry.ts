import { COMMAND_CATALOG, type CommandCheckpoint, type CommandType } from "@openstudy/domain";
import type { ReplicaChanges } from "../replica-history";

export type CheckpointRules = {
  readonly requireOfflineEpoch: boolean;
  readonly hashBaseRevision: boolean;
  readonly rejectStaleBaseRevision: boolean;
};

const checkpointRules = {
  online: { requireOfflineEpoch: false, hashBaseRevision: false, rejectStaleBaseRevision: true },
  "offline-exact": {
    requireOfflineEpoch: true,
    hashBaseRevision: true,
    rejectStaleBaseRevision: true,
  },
  "offline-merge": {
    requireOfflineEpoch: true,
    hashBaseRevision: true,
    rejectStaleBaseRevision: false,
  },
} as const satisfies Record<CommandCheckpoint, CheckpointRules>;

/** The checkpoint rules the command catalog assigns to a command type. */
export function checkpointRulesFor(type: CommandType): CheckpointRules {
  return checkpointRules[COMMAND_CATALOG[type].checkpoint];
}

/** Whether the command catalog declares that this command inserts Reviews. */
export function recordsReviews(type: CommandType): boolean {
  const entry = COMMAND_CATALOG[type];
  return "recordsReviews" in entry && entry.recordsReviews === true;
}

/**
 * The `recordReplicaChanges` a handler receives. A command the catalog declares `untracked`
 * must never record: replicas reseed after it, and a recorded delta would mean the catalog no
 * longer describes the handler. That is a programming error, so it throws a plain `Error`.
 */
export function replicaRecorderFor(
  type: CommandType,
  record: (changes: ReplicaChanges) => void,
): (changes: ReplicaChanges) => void {
  if (COMMAND_CATALOG[type].replica !== "untracked") return record;
  return () => {
    throw new Error(
      `Command "${type}" recorded replica changes but COMMAND_CATALOG declares it untracked.`,
    );
  };
}
