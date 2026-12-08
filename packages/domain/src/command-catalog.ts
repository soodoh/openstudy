import type { SupportedPendingChange } from "./collection-sync";
import type { DomainCommand } from "./commands";

export type CommandType = DomainCommand["type"];
type PayloadOf<T extends CommandType> = Extract<DomainCommand, { type: T }>["payload"];
/** Command types a device can carry in a Pending Change. */
export type PendingCommandType = SupportedPendingChange["command"]["type"];

/**
 * - `online`: the Collection revision is checked only when the caller supplies a base revision.
 * - `offline-exact`: the device checkpoint (sync epoch and revision) must still be current.
 * - `offline-merge`: the handler merges against recorded history since the device checkpoint.
 */
export type CommandCheckpoint = "online" | "offline-exact" | "offline-merge";

/**
 * Who may author the command:
 * - `generic`: any authenticated client, through the generic Collection endpoint.
 * - `internal`: server code only, never the generic endpoint.
 * - `offline-only`: a device's offline ledger, through Pending Change upload.
 */
export type CommandTransport = "generic" | "internal" | "offline-only";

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

type Ingress =
  | { readonly checkpoint: "online"; readonly transport: "generic" | "internal" }
  | {
      readonly checkpoint: "offline-exact" | "offline-merge";
      readonly transport: "offline-only";
    };

type Replay<T extends CommandType> = T extends PendingCommandType
  ? { readonly replay: ReplayRequirement | ((payload: PayloadOf<T>) => ReplayRequirement) }
  : { readonly replay?: never };

export type CommandClassification<T extends CommandType = CommandType> = T extends CommandType
  ? Ingress & Replay<T>
  : never;

export type CommandCatalog = { readonly [T in CommandType]: CommandClassification<T> };

const online = { checkpoint: "online", transport: "generic" } as const;
const offlineMerge = { checkpoint: "offline-merge", transport: "offline-only" } as const;

/**
 * The one place each domain command is classified. Checkpoint enforcement, envelope validation,
 * generic endpoint access, reseed replay and the device-authored set all derive from it.
 */
export const COMMAND_CATALOG = {
  "collection.update_preferences": online,
  "deck_preset.create": online,
  "deck_preset.update": online,
  "deck_preset.delete": online,
  "deck_preset.reschedule_cards": online,
  "study_settings.offline_change": { ...offlineMerge, replay: "complete-history" },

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

  "filtered_deck.create": online,
  "filtered_deck.update": online,
  "filtered_deck.build": online,
  "filtered_deck.empty": online,
  "filtered_deck.delete": online,

  "note_type.create": online,
  "note_type.update": online,
  "note_type.delete": online,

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
    transport: "offline-only",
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
  "trash.purge_items": online,
  "trash.empty": online,

  "card.update_scheduling": online,
  "card.batch_update_scheduling": online,
  "card.set_due_date": online,
  "card.reset": online,
  "card.bulk_change_home_deck": online,
  "card.bulk_set_state": online,

  "attempt.create": online,
  "review.record": online,
  "review.undo": online,
  // The Instance verifies the Review or its inverse in the write transaction. A retained Review
  // ID prevents duplication if the rating receipt is missing.
  "review.offline_rate": { ...offlineMerge, replay: "checkpoint-not-ahead" },
  "review.offline_undo": { ...offlineMerge, replay: "checkpoint-not-ahead" },

  // Offline uploads carry this command too, without a base revision. A new Media Asset reads no
  // Collection state: its ID prevents a second copy, and the upload replays its own receipt
  // after a lost acknowledgement.
  "media_asset.create": { ...online, replay: "always" },
  "media_asset.delete": online,
} as const satisfies CommandCatalog;

/** Commands any authenticated client may submit through the generic Collection endpoint. */
export type GenericCommandType = {
  [T in CommandType]: (typeof COMMAND_CATALOG)[T]["transport"] extends "generic" ? T : never;
}[CommandType];

/** Untrusted input: returns undefined for anything that is not a known command type. */
export function classifyCommand(type: unknown): CommandClassification | undefined {
  if (typeof type !== "string" || !Object.hasOwn(COMMAND_CATALOG, type)) return undefined;
  return COMMAND_CATALOG[type as CommandType];
}

/** Envelope rule: an offline checkpoint needs the base revision the device saved against. */
export function requiresOfflineBaseRevision(type: unknown): boolean {
  return classifyCommand(type)?.transport === "offline-only";
}

/** Commands only a device's offline ledger authors. */
export function isDeviceAuthoredCommand(type: unknown): boolean {
  return classifyCommand(type)?.transport === "offline-only";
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
