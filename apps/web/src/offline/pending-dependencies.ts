import {
  type CollectionSnapshot,
  canonicalizeTagKey,
  type OfflineDeckChange,
  type OfflineNoteChange,
  type OfflineStudySettingsChange,
  type TrashFootprint,
} from "@openstudy/domain";
import {
  type DeckWrite,
  type NoteWrite,
  type PendingFootprint,
  pendingFootprint,
  type TagWrite,
} from "./pending-kinds";
import { activeSubtree, settingsAccess, studySettingsDeckIds } from "./study-settings";
import {
  type OfflinePendingChange,
  type OfflineSyncLedger,
  projectableChanges,
} from "./sync-ledger";

// Which earlier local changes a new Pending Change read, so it uploads after them (ADR-0009).
// Each saved kind declares what it wrote (`PendingKind.footprint`); each planner declares what it
// read with the constructors below; `dependenciesFor` infers `requires` and decides whether a read
// change that is not clean makes the new one stale or invalid. The constructors are the whole
// "who read what" matrix, one reader at a time.

/** Which earlier entries a read can see. */
export type DependencyScope =
  /** Every queued entry, held ones included. */
  | "pending"
  /** Entries the local view shows (`projectableChanges(ledger)`). */
  | "projected"
  /** Entries the local view shows with every prerequisite clean (`projectableChanges(ledger, true)`). */
  | "clean";

/** What a change does when an entry it read is not clean (held, rejected, proposed, or behind one). */
export type WhenBlocked =
  /** Require it anyway: the new change waits for it. */
  | { readonly kind: "wait" }
  /** The local view no longer matches what the User chose. */
  | { readonly kind: "stale" }
  /** The User must resolve it first; `message` says how. */
  | { readonly kind: "invalid"; readonly message: string };

export type DependencyRead =
  | {
      readonly scope: DependencyScope;
      readonly whenBlocked: WhenBlocked;
      /** Whether the new change read what `entry` wrote. Pure; called once per in-scope entry. */
      reads(footprint: PendingFootprint, entry: OfflinePendingChange): boolean;
    }
  /** Exactly these ledger IDs, pending or verified (Review Undo's rating). Never blocks. */
  | { readonly named: readonly string[] };

export type Dependencies =
  | { readonly status: "ok"; readonly requires: readonly string[] }
  | { readonly status: "stale" }
  | { readonly status: "invalid"; readonly message: string };

const WAIT: WhenBlocked = { kind: "wait" };
const STALE: WhenBlocked = { kind: "stale" };
const strictness = { wait: 0, invalid: 1, stale: 2 } as const;

function stricter(a: WhenBlocked, b: WhenBlocked): WhenBlocked {
  return strictness[b.kind] > strictness[a.kind] ? b : a;
}

/** The ledger entries each scope sees, computed at most once. */
function scopes(ledger: OfflineSyncLedger) {
  let projected: readonly OfflinePendingChange[] | undefined;
  let clean: readonly OfflinePendingChange[] | undefined;
  const entries = (scope: DependencyScope): readonly OfflinePendingChange[] => {
    switch (scope) {
      case "pending":
        return ledger.pending;
      case "projected":
        projected ??= projectableChanges(ledger);
        return projected;
      case "clean":
        clean ??= projectableChanges(ledger, true);
        return clean;
      default: {
        const exhaustive: never = scope;
        return exhaustive;
      }
    }
  };
  return entries;
}

/** The entries one read sees in `ledger`, in ledger order (editor checkpoints). */
export function entriesRead(
  ledger: OfflineSyncLedger,
  read: DependencyRead,
): OfflinePendingChange[] {
  if ("named" in read) return ledger.pending.filter(({ id }) => read.named.includes(id));
  return scopes(ledger)(read.scope).filter((entry) => read.reads(pendingFootprint(entry), entry));
}

/**
 * The earlier entries a new change requires, given what it read. `requires` lists each ID once:
 * read entries in ledger order, then named IDs. A read entry is blocked when it is not clean or is
 * in `skipped` (the overlay could not show it); the strictest policy among blocked entries wins
 * (`stale` over `invalid` over `wait`). Pure and synchronous: planners call it in the transaction.
 */
export function dependenciesFor(
  ledger: OfflineSyncLedger,
  reads: readonly DependencyRead[],
  { skipped }: { readonly skipped?: ReadonlySet<string> } = {},
): Dependencies {
  const inScope = scopes(ledger);
  const footprints = new Map<OfflinePendingChange, PendingFootprint>();
  const footprintOf = (entry: OfflinePendingChange) => {
    let footprint = footprints.get(entry);
    if (!footprint) {
      footprint = pendingFootprint(entry);
      footprints.set(entry, footprint);
    }
    return footprint;
  };
  const policies = new Map<string, WhenBlocked>();
  const named: string[] = [];
  for (const read of reads) {
    if ("named" in read) {
      named.push(...read.named);
      continue;
    }
    for (const entry of inScope(read.scope)) {
      if (!read.reads(footprintOf(entry), entry)) continue;
      const policy = policies.get(entry.id);
      policies.set(entry.id, policy ? stricter(policy, read.whenBlocked) : read.whenBlocked);
    }
  }
  let outcome = WAIT;
  if (policies.size) {
    const clean = new Set(inScope("clean").map(({ id }) => id));
    for (const [id, policy] of policies) {
      if (!clean.has(id) || skipped?.has(id)) outcome = stricter(outcome, policy);
    }
  }
  switch (outcome.kind) {
    case "stale":
      return { status: "stale" };
    case "invalid":
      return { status: "invalid", message: outcome.message };
    case "wait":
      break;
  }
  const requires = ledger.pending.flatMap(({ id }) => (policies.has(id) ? [id] : []));
  for (const id of named) if (!requires.includes(id)) requires.push(id);
  return { status: "ok", requires };
}

function tagKeys(tags: TagWrite | undefined): readonly string[] {
  if (!tags) return [];
  return "set" in tags ? tags.set : [...tags.add, ...tags.remove];
}

/** Writes to one Note. */
function noteWrites(footprint: PendingFootprint, noteId: string | undefined): NoteWrite[] {
  return noteId === undefined ? [] : footprint.notes.filter((write) => write.noteId === noteId);
}

/** Whether a Note change read what `write` wrote: the same field or Tags, or anything for Trash. */
function noteChangeReadsWrite(write: NoteWrite, change: OfflineNoteChange): boolean {
  // Authoring and Trash changes replace the whole Note this change was checked against.
  if (write.authored || write.rows) return true;
  switch (change.kind) {
    case "field":
      return Boolean(write.fields?.includes(change.fieldName));
    case "tags": {
      const keys = new Set([...change.add, ...change.remove].map(canonicalizeTagKey));
      return tagKeys(write.tags).some((key) => keys.has(key));
    }
    // Moving the Note to Trash reads its content, but not a rating that left its Tags alone.
    case "trash":
      return Boolean(write.fields || write.tags || write.trashed);
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/** A V2 Note field, Tag, or move-to-Trash change waits for the local results it was checked against. */
export function noteChangeReads(noteId: string, change: OfflineNoteChange): DependencyRead[] {
  return [
    {
      scope: "projected",
      whenBlocked: WAIT,
      reads: (footprint) =>
        noteWrites(footprint, noteId).some((write) => noteChangeReadsWrite(write, change)),
    },
  ];
}

const resolveNoteFirst: WhenBlocked = {
  kind: "invalid",
  message: "Resolve the earlier conflict for this Note in Sync Hub before saving this edit.",
};

/**
 * What the Note Editor shows of an existing Note: its fields, Tags (editing only; changing the
 * Note Type keeps them) and Cards. Saving over a local change that is not clean is refused.
 */
export function noteEditorRead(
  noteId: string | undefined,
  mode: "convert" | "edit",
  scope: DependencyScope = "projected",
): DependencyRead {
  return {
    scope,
    whenBlocked: resolveNoteFirst,
    reads: (footprint) =>
      noteWrites(footprint, noteId).some(
        (write) =>
          write.authored ||
          write.rows ||
          write.fields ||
          write.trashed ||
          (mode === "edit" && write.tags),
      ),
  };
}

/**
 * A Trash change reads every earlier local change to the rows it affects (`impact`): its Decks,
 * Notes and Cards. Undo restores a Card's scheduling, which Trash does not read.
 */
export function trashReads({ deckIds, noteIds, cardIds }: TrashFootprint): DependencyRead[] {
  const decks = new Set(deckIds);
  const notes = new Set(noteIds);
  const cards = new Set(cardIds);
  return [
    {
      scope: "projected",
      whenBlocked: STALE,
      reads: (footprint) =>
        footprint.notes.some(({ noteId }) => notes.has(noteId)) ||
        footprint.cards.some(({ cardId, effect }) => effect !== "undone" && cards.has(cardId)) ||
        footprint.decks.some(({ deckId }) => decks.has(deckId)),
    },
  ];
}

/** Whether two study settings keys overlap: the same key, or one inside the other. */
export function settingsKeysOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

/** Whether an earlier change wrote any of `keys`. */
function writesSettings(footprint: PendingFootprint, keys: readonly string[]): boolean {
  return footprint.settings.writes.some((key) =>
    keys.some((read) => settingsKeysOverlap(key, read)),
  );
}

/** A Trash change's effect on a Deck, of any kind. */
const TRASH_EFFECTS: ReadonlySet<DeckWrite["effect"]> = new Set([
  "trashed",
  "restored",
  "cards-moved",
]);

const DECK_CHANGE_EFFECT = {
  create: "created",
  rename: "renamed",
  move: "moved",
} as const satisfies Record<OfflineDeckChange["kind"], DeckWrite["effect"]>;

/**
 * A Deck create, rename or move reads only clean local results: its Deck and new parent as a
 * local Trash change or creation left them, its Deck's own earlier change of the same kind, and,
 * for a new Deck, the Deck Preset it inherits.
 */
export function deckReads(id: string, change: OfflineDeckChange): DependencyRead[] {
  const parentDeckId = change.kind === "rename" ? null : change.parentDeckId;
  const presetKeys =
    change.kind === "create"
      ? [
          `preset:${change.presetId}#`,
          ...(change.parentDeckId === null ? [] : [`deck:${change.parentDeckId}.presetId`]),
        ]
      : [];
  return [
    {
      scope: "clean",
      whenBlocked: WAIT,
      reads: (footprint) =>
        footprint.decks.some(
          ({ deckId, effect }) =>
            ((deckId === id || deckId === parentDeckId) &&
              (TRASH_EFFECTS.has(effect) || effect === "created")) ||
            (deckId === id && effect === DECK_CHANGE_EFFECT[change.kind]),
        ) || writesSettings(footprint, presetKeys),
    },
  ];
}

/**
 * A study settings change reads the local results its displayed base came from: earlier settings
 * that wrote what it reads or writes, Deck hierarchy and Trash changes in the subtree it applies
 * a Deck Preset to (the subtree as this device shows it, including Decks it moved to Trash), and
 * the creation, Trash or restore of a Deck it writes. A Deck Preset delete also waits for work
 * that still uses the Deck Preset, held work included, because the Instance may apply it later.
 */
export function studySettingsReads(
  change: OfflineStudySettingsChange,
  local: Pick<CollectionSnapshot, "decks">,
): DependencyRead[] {
  const { reads, writes } = settingsAccess(change);
  const touched = [...reads, ...writes];
  const subtree = new Set(
    change.kind === "deck_preset_apply_to_subdecks"
      ? activeSubtree(
          local.decks.map((deck) => ({ ...deck, trashedAt: null })),
          change.deckId,
        )
      : [],
  );
  const named = new Set(studySettingsDeckIds(change));
  const base: DependencyRead = {
    scope: "projected",
    whenBlocked: WAIT,
    reads: (footprint) =>
      footprint.decks.some(
        ({ deckId, effect }) =>
          (subtree.has(deckId) && effect !== "settings") ||
          (named.has(deckId) &&
            (effect === "trashed" || effect === "restored" || effect === "created")),
      ) || writesSettings(footprint, touched),
  };
  if (change.kind !== "deck_preset_delete") return [base];
  const preset = `preset:${change.presetId}#`;
  return [
    base,
    {
      scope: "pending",
      whenBlocked: WAIT,
      reads: (footprint) =>
        footprint.settings.reads.some((key) => settingsKeysOverlap(key, preset)),
    },
  ];
}
