import type { DomainCommand } from "@openstudy/domain";
import type { CommandHandlerMap, CommandPayloadHandler } from "./shared";

type CommandType = DomainCommand["type"];
type CheckpointPolicy = "online" | "offline-exact" | "offline-merge";

type CheckpointRules = {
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
} satisfies Record<CheckpointPolicy, CheckpointRules>;

export type CommandRegistry<K extends CommandType = CommandType> = {
  readonly [T in K]: {
    readonly handle: CommandPayloadHandler<T>;
    readonly checkpoint: CheckpointRules;
  };
};

/** An aggregate must choose a uniform policy or explicitly classify every handler it registers. */
export function registerCommandHandlers<K extends CommandType>(
  handlers: CommandHandlerMap<K>,
  checkpoint: CheckpointPolicy | Readonly<Record<NoInfer<K>, CheckpointPolicy>>,
): CommandRegistry<K> {
  const registry = {} as { -readonly [T in K]: CommandRegistry<K>[T] };
  for (const type of Object.keys(handlers) as K[]) {
    const policy = typeof checkpoint === "string" ? checkpoint : checkpoint[type];
    registry[type] = { handle: handlers[type], checkpoint: checkpointRules[policy] };
  }
  return registry;
}
