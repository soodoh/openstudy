import type { SupportedPendingChange } from "./collection-sync";
import type { DomainCommand } from "./commands";

export type CommandType = DomainCommand["type"];
type PayloadOf<T extends CommandType> = Extract<DomainCommand, { type: T }>["payload"];
/** Command types a device can carry in a Pending Change. */
export type PendingCommandType = SupportedPendingChange["command"]["type"];

/**
 * - `online`: the Collection revision is checked only when the caller supplies a base revision.
 * - `offline-exact`: the device checkpoint (sync epoch and revision) must still be current.
 * - `offline-merge`: the handler merges the device's change with the Instance's current state. Some
 *   handlers read recorded history since the device checkpoint; others re-check saved values.
 */
export type CommandCheckpoint = "online" | "offline-exact" | "offline-merge";

/**
 * Whether a successful run records its changed rows for incremental replica pulls
 * (`recordReplicaChanges`):
 * - `tracked`: every successful run records them.
 * - `untracked`: no run records them, so replicas at an earlier checkpoint reseed.
 * - `partial`: only some runs record them; the entry says which.
 */
export type ReplicaTracking = "tracked" | "untracked" | "partial";

/** What a Pending Change of this command needs to be replayed after a reseed. */
export type ReplayRequirement =
  /** The checkpoint must name the current revision of the current history. */
  | "current-revision"
  /** The checkpoint must not be ahead; the handler re-checks saved values in its transaction. */
  | "checkpoint-not-ahead"
  /** Every change from the checkpoint to the current revision must be recorded. */
  | "complete-history"
  /** The command reads no Collection state. */
  | "always";

type Replay<T extends CommandType> = T extends PendingCommandType
  ? { readonly replay: ReplayRequirement | ((payload: PayloadOf<T>) => ReplayRequirement) }
  : { readonly replay?: never };

export type CommandClassification<T extends CommandType = CommandType> = T extends CommandType
  ? {
      readonly checkpoint: CommandCheckpoint;
      readonly replica: ReplicaTracking;
      /** Inserts Reviews, whose Study Day never changes: refused until a time zone is chosen. */
      readonly recordsReviews?: true;
    } & Replay<T>
  : never;

export type CommandCatalog = { readonly [T in CommandType]: CommandClassification<T> };

const online = { checkpoint: "online", replica: "tracked" } as const;
const onlineReviews = { ...online, recordsReviews: true } as const;
const onlineUntracked = { ...online, replica: "untracked" } as const;
const offlineMerge = { checkpoint: "offline-merge", replica: "tracked" } as const;

/**
 * The one place each domain command is classified. Checkpoint enforcement, envelope validation,
 * reseed replay and the device-authored set all derive from it.
 *
 * No ingress accepts a raw command except Pending Change upload, which accepts only a
 * `SupportedPendingChange`. Every other command, `review.record` included, runs only from server
 * code through a Collection context; an online rating is `review.rate`.
 *
 * The `untracked` and `partial` entries are deliberate. The `filtered_deck.*` commands, the
 * `note_type.*` commands, and the `trash.purge_items` and `trash.empty` runs that purge a Deck
 * change rows a replica pull can't carry, and extending the pull protocol isn't worth it for these
 * actions. Replicas at an earlier checkpoint reseed after them. Changing a `replica` value here is
 * a behaviour change, and the handler must change with it (`command-replica-tracking.test.ts`
 * checks both agree).
 */
export const COMMAND_CATALOG = {
  "collection.update_preferences": online,
  "deck_preset.create": online,
  "deck_preset.update": online,
  "deck_preset.delete": online,
  "deck_preset.reschedule_cards": onlineReviews,
  // The Instance checks the saved settings values in the write transaction.
  "study_settings.offline_change": { ...offlineMerge, replay: "checkpoint-not-ahead" },

  "deck.create": online,
  "deck.rename": online,
  "deck.move": online,
  "deck.update": online,
  "deck.apply_preset_to_subdecks": online,
  "deck.unbury": online,
  "deck.trash": online,
  "deck.restore": online,
  // The Instance checks the saved Deck values in the write transaction.
  "deck.offline_change": { ...offlineMerge, replay: "checkpoint-not-ahead" },

  "filtered_deck.create": onlineUntracked,
  "filtered_deck.update": onlineUntracked,
  "filtered_deck.build": onlineUntracked,
  "filtered_deck.empty": onlineUntracked,
  "filtered_deck.delete": onlineUntracked,

  "note_type.create": onlineUntracked,
  "note_type.update": onlineUntracked,
  "note_type.delete": onlineUntracked,

  "note.create": online,
  "note.update": online,
  "note.trash": online,
  "note.restore": online,
  "note.bulk_update_tags": online,
  "note.bulk_trash": online,
  "note.bulk_change_note_type": online,
  "note.bulk_find_replace": online,
  "note.edit_field": {
    checkpoint: "offline-exact",
    replica: "tracked",
    replay: "current-revision",
  },
  "note.offline_author": { ...offlineMerge, replay: "complete-history" },
  // A conflict resolution was decided against the current values, so it needs the same revision.
  "note.offline_change": {
    ...offlineMerge,
    replay: (payload) => (payload.resolution ? "current-revision" : "complete-history"),
  },

  "card.trash": online,
  "card.restore": online,
  "trash.offline_change": { ...offlineMerge, replay: "complete-history" },
  // Records only when no Deck is purged: a Deck purge also changes Note Type templates, which a
  // replica pull cannot represent.
  "trash.purge_items": { ...online, replica: "partial" },
  "trash.empty": { ...online, replica: "partial" },

  // The bulk variants record every run. The row cap applies when history is read, so a large run
  // reseeds the replicas behind it without the handler checking it. Set Due Date and Reset also
  // insert manual Reviews, which a pull recomputes from the Instance.
  "card.update_scheduling": online,
  "card.batch_update_scheduling": online,
  "card.set_due_date": onlineReviews,
  "card.reset": onlineReviews,
  "card.bulk_change_home_deck": online,
  "card.bulk_set_state": online,
  // The study screen's Bury, Suspend and their Undo: the handler picks the Cards and plans their
  // Scheduling State in the transaction, and records the Cards it changed.
  "card.bury": online,
  "card.suspend": online,
  "card.unbury": online,
  "card.unsuspend": online,

  "attempt.create": online,
  "review.record": onlineReviews,
  "review.rate": onlineReviews,
  "review.undo": online,
  // The Instance verifies the Review or its inverse in the write transaction. A retained Review
  // ID prevents duplication if the rating receipt is missing.
  "review.offline_rate": {
    ...offlineMerge,
    recordsReviews: true,
    replay: "checkpoint-not-ahead",
  },
  "review.offline_undo": { ...offlineMerge, replay: "checkpoint-not-ahead" },

  // Offline uploads carry this command too; online uploads send it without a base revision. A
  // new Media Asset reads no Collection state: its ID prevents a second copy, and the upload
  // replays its own receipt after a lost acknowledgement.
  "media_asset.create": { ...online, replay: "always" },
  "media_asset.delete": online,
} as const satisfies CommandCatalog;

/** Commands with the `online` checkpoint: server code runs them through a Collection context. */
export type OnlineCommandType = {
  [T in CommandType]: (typeof COMMAND_CATALOG)[T]["checkpoint"] extends "online" ? T : never;
}[CommandType];

function hasOfflineCheckpoint(type: unknown): boolean {
  const checkpoint = classifyCommand(type)?.checkpoint;
  return checkpoint === "offline-exact" || checkpoint === "offline-merge";
}

/** Untrusted input: returns undefined for anything that is not a known command type. */
export function classifyCommand(type: unknown): CommandClassification | undefined {
  if (typeof type !== "string" || !Object.hasOwn(COMMAND_CATALOG, type)) return undefined;
  return COMMAND_CATALOG[type as CommandType];
}

/** Envelope rule: an offline checkpoint needs the base revision the device saved against. */
export function requiresOfflineBaseRevision(type: unknown): boolean {
  return hasOfflineCheckpoint(type);
}

/**
 * Commands only a device's offline ledger authors. A verified dependency of one of these may
 * account for an offline change's base; any other receipt after the checkpoint is concurrent.
 */
export function isDeviceAuthoredCommand(type: unknown): boolean {
  return hasOfflineCheckpoint(type);
}

/** What a validated Pending Change's command needs to be replayed after a reseed. */
export function replayRequirement(command: SupportedPendingChange["command"]): ReplayRequirement {
  const { replay } = COMMAND_CATALOG[command.type] as {
    readonly replay:
      | ReplayRequirement
      | ((payload: SupportedPendingChange["command"]["payload"]) => ReplayRequirement);
  };
  return typeof replay === "function" ? replay(command.payload) : replay;
}
