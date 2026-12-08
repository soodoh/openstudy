import { COMMAND_CATALOG, type CommandCheckpoint, type CommandType } from "@openstudy/domain";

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
