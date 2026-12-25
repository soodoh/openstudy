import {
  type Card,
  type CollectionSnapshot,
  canonicalizeTagKey,
  type Deck,
  getDeckAncestorIds,
  isSupportedPendingChange,
  type OfflineDeckChange,
  type OfflineNoteChange,
  type OfflineStudySettingsChange,
  type TrashFootprint,
} from "@openstudy/domain";
import {
  LEECH_TAG,
  type ScheduleContext,
  type ScheduleReviewResult,
  selectEligibleSiblingsToBury,
} from "@openstudy/scheduler";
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
  | { readonly kind: "stale"; readonly reason?: StaleReason }
  /** The User must resolve it first; `message` says how. */
  | { readonly kind: "invalid"; readonly message: string };

/**
 * Why a change is stale, when the User can act on it: a queued Pending Change this version cannot
 * read (saved by a newer version) blocks it, and Sync Hub can discard that change.
 */
export type StaleReason = "unsupported-pending-change";

/** A stale result, with the reason when the User can act on it. */
export interface StaleResult {
  readonly status: "stale";
  readonly reason?: StaleReason;
}

export type DependencyRead =
  | {
      readonly scope: DependencyScope;
      readonly whenBlocked: WhenBlocked;
      /** Whether the new change read what `entry` wrote. Pure; called once per in-scope entry. */
      reads(footprint: PendingFootprint, entry: OfflinePendingChange): boolean;
    }
  /** Exactly these ledger IDs, pending or verified (Review Undo's rating). Never blocks. */
  | { readonly named: readonly string[] };

declare const inferred: unique symbol;

/**
 * A new change's `requires`, as only `dependenciesFor` infers them: a planner cannot hand-build
 * the order a change uploads in. Compile-time only; it is saved as a plain array.
 */
export type InferredRequires = readonly string[] & { readonly [inferred]: true };

/** A change that read no earlier local change (a new Media Asset upload). */
export const NO_REQUIRES = Object.freeze([]) as unknown as InferredRequires;

export type Dependencies =
  | { readonly status: "ok"; readonly requires: InferredRequires }
  | StaleResult
  | { readonly status: "invalid"; readonly message: string };

const WAIT: WhenBlocked = { kind: "wait" };
const STALE: WhenBlocked = { kind: "stale" };
const STALE_UNSUPPORTED: WhenBlocked = { kind: "stale", reason: "unsupported-pending-change" };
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
      return outcome.reason ? { status: "stale", reason: outcome.reason } : { status: "stale" };
    case "invalid":
      return { status: "invalid", message: outcome.message };
    case "wait":
      break;
  }
  const requires = ledger.pending.flatMap(({ id }) => (policies.has(id) ? [id] : []));
  for (const id of named) if (!requires.includes(id)) requires.push(id);
  return { status: "ok", requires: requires as readonly string[] as InferredRequires };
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

/**
 * Automatic device time zone following reads all three Study Day Collection fields from the
 * local view to decide whether Automatic is enabled and whether the Study Day stays monotonic.
 */
export function automaticTimezoneReads(): DependencyRead[] {
  return [
    {
      scope: "projected",
      whenBlocked: WAIT,
      reads: (footprint) =>
        writesSettings(footprint, [
          "collection.timezone",
          "collection.timezoneAutomatic",
          "collection.dayRolloverHour",
        ]),
    },
  ];
}

export interface RatingReadInput {
  /** The ledger the rating is saved to. */
  readonly ledger: OfflineSyncLedger;
  /** The rated Card as the local view showed it. */
  readonly card: Card;
  /** Its Note's Cards in the local view, itself included. */
  readonly siblings: readonly Card[];
  /** The canonical rows, before any local change. */
  readonly canonical: Pick<CollectionSnapshot, "cards" | "notes">;
  /** The rating's local result. */
  readonly scheduled: ScheduleReviewResult;
  readonly context: ScheduleContext;
  /** The active Decks of the local view. */
  readonly decks: readonly Deck[];
  readonly targetDeckId: string;
}

function hasLeech(tags: readonly string[]): boolean {
  return tags.some((tag) => canonicalizeTagKey(tag) === LEECH_TAG);
}

/** Whether a Note has the leech Tag after `tags` were written to it. */
function leechAfter(tags: TagWrite, before: boolean): boolean {
  if ("set" in tags) return tags.set.includes(LEECH_TAG);
  return tags.add.includes(LEECH_TAG) || (before && !tags.remove.includes(LEECH_TAG));
}

/**
 * A rating reads local Card state and its coupled effects, not unrelated edits to its Note:
 * - any earlier local rating of this Card, an Undo of this Card or a Sibling, and a Trash change
 *   to the Note, the Card or a Sibling (it could only be studied because of it);
 * - in the local view: the changes that flipped the leech Tag when it triggers leech, a Note
 *   authoring change that created or moved this Card or one whose burial it decides, an earlier
 *   Sibling rating whose burial it reads, settings that shape its effective rules (Study Day
 *   settings, and the Decks from the Card's Home Deck and the studied Deck to their roots with
 *   their Deck Presets), and a Deck change that placed one of those Decks where it shows.
 * A read change that is not clean, or that the overlay skipped, makes it stale. So does a change
 * this version cannot read, which is never clean; its stale result says so (`StaleReason`), because
 * retrying cannot help until a newer version loads or the User discards it in Sync Hub.
 */
export function ratingReads({
  ledger,
  card,
  siblings,
  canonical,
  scheduled,
  context,
  decks,
  targetDeckId,
}: RatingReadInput): DependencyRead[] {
  const { noteId } = card;
  const siblingsById = new Map(siblings.map((sibling) => [sibling.id, sibling]));
  const studied = (cardId: string) => cardId === card.id || siblingsById.has(cardId);
  const onNote = (footprint: PendingFootprint) => noteWrites(footprint, noteId);

  const flipsLeech = new Set<string>();
  if (scheduled.leechTriggered) {
    let leech = hasLeech(canonical.notes.find(({ id }) => id === noteId)?.tags ?? []);
    for (const entry of projectableChanges(ledger)) {
      const next = onNote(pendingFootprint(entry)).reduce(
        (before, { tags }) => (tags ? leechAfter(tags, before) : before),
        leech,
      );
      if (next !== leech) flipsLeech.add(entry.id);
      leech = next;
    }
  }

  const buried = new Set(scheduled.buriedSiblingIds);
  const canonicalById = new Map(canonical.cards.map((row) => [row.id, row]));
  const eligible = (sibling: Card) =>
    selectEligibleSiblingsToBury({
      reviewedCardId: card.id,
      noteId,
      siblings: [sibling],
      preset: context.preset,
      currentStudyDay: scheduled.studyDay,
    }).length > 0;
  /** Whether Note authoring created or moved this Card, or a Card whose burial this rating decides. */
  const authored = ({ authoredCards }: PendingFootprint) =>
    Boolean(
      authoredCards &&
        (authoredCards.created.some((id) => id === card.id || buried.has(id)) ||
          authoredCards.transitioned.some((id) => {
            if (id === card.id) return true;
            const previous = canonicalById.get(id);
            return previous !== undefined && eligible(previous) !== buried.has(id);
          })),
    );
  /** Whether an earlier Sibling rating's burial is part of what this rating saw. */
  const readsBurial = ({ rating }: PendingFootprint) => {
    if (!rating || rating.local.noteId !== noteId) return false;
    const { local } = rating;
    if (
      local.buriedSiblingIds.includes(card.id) &&
      card.scheduling.buryKind === "sibling" &&
      card.scheduling.buriedUntilDay === local.buriedUntilDay
    )
      return true;
    const ratedSibling = siblingsById.get(rating.cardId);
    if (
      ratedSibling &&
      eligible({ ...ratedSibling, scheduling: local.stateBefore.scheduling }) !==
        buried.has(ratedSibling.id)
    )
      return true;
    return local.buriedSiblingIds.some((id) => {
      const sibling = siblingsById.get(id);
      return (
        sibling !== undefined &&
        sibling.scheduling.buriedUntilDay === local.buriedUntilDay &&
        sibling.scheduling.buryKind === "sibling" &&
        !buried.has(id) &&
        eligible({
          ...sibling,
          scheduling: { ...sibling.scheduling, buriedUntilDay: null, buryKind: null },
        })
      );
    });
  };

  const byId = new Map(decks.map((deck) => [deck.id, deck]));
  const chain = new Set(
    [card.deckId, targetDeckId].flatMap((id) => [id, ...getDeckAncestorIds(id, byId)]),
  );
  const ruleKeys = [
    "collection.timezone",
    "collection.dayRolloverHour",
    ...[...chain].map((id) => `deck:${id}`),
    ...[...chain].flatMap((id) => {
      const presetId = byId.get(id)?.presetId;
      return presetId ? [`preset:${presetId}`] : [];
    }),
  ];
  /** Only a placement the local view shows shaped the rating's rules. */
  const placesRuleDeck = ({ decks: written }: PendingFootprint) =>
    written.some(
      ({ deckId, effect, parentDeckId }) =>
        (effect === "created" || effect === "moved") &&
        chain.has(deckId) &&
        byId.get(deckId)?.parentDeckId === parentDeckId,
    );

  return [
    {
      // First, so its reason wins over another blocked read's.
      scope: "pending",
      whenBlocked: STALE_UNSUPPORTED,
      reads: (_footprint, { edit }) => !isSupportedPendingChange(edit),
    },
    {
      scope: "pending",
      whenBlocked: STALE,
      reads: (footprint) =>
        footprint.cards.some(
          ({ cardId, effect }) =>
            (effect === "scheduled" && cardId === card.id) ||
            (effect === "trash" && studied(cardId)),
        ) ||
        onNote(footprint).some(({ rows }) => rows) ||
        (onNote(footprint).some(({ reviewed }) => reviewed) &&
          footprint.cards.some(({ cardId, effect }) => effect === "undone" && studied(cardId))),
    },
    {
      scope: "projected",
      whenBlocked: STALE,
      reads: (footprint, { id, problem }) =>
        flipsLeech.has(id) ||
        (onNote(footprint).some((write) => write.authored) && authored(footprint)) ||
        readsBurial(footprint) ||
        // Rejected settings are not part of the local rules.
        (!problem && writesSettings(footprint, ruleKeys)) ||
        placesRuleDeck(footprint),
    },
  ];
}

/** A Note or Card placed in a Deck created or restored from Trash on this device waits for it. */
export function deckPlacementReads(deckIds: readonly string[]): DependencyRead[] {
  const placed = new Set(deckIds);
  return [
    {
      scope: "clean",
      whenBlocked: WAIT,
      reads: (footprint) =>
        footprint.decks.some(
          ({ deckId, effect }) =>
            placed.has(deckId) && (effect === "created" || effect === "restored"),
        ),
    },
  ];
}

/** A Note change that shows Media Assets waits for their queued uploads, held ones included. */
export function mediaAssetReads(assetIds: readonly string[]): DependencyRead[] {
  const assets = new Set(assetIds);
  return [
    {
      scope: "pending",
      whenBlocked: WAIT,
      reads: ({ mediaAssetId }) => mediaAssetId !== undefined && assets.has(mediaAssetId),
    },
  ];
}

/** Exactly these entries, pending or verified (Review Undo's rating). */
export function namedRead(ids: readonly string[]): DependencyRead {
  return { named: ids };
}
