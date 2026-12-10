import type { OfflineTrashChange } from "./collection-sync";
import type { DomainCommandErrorCode } from "./commands";
import { deckSubtreeIds } from "./hierarchy";
import type { Card, CardTrashReason, Deck, Note } from "./models";

/** One Trash or restore change. `trash_note` is planner-only: Note trash stays a V2 Note change. */
export type TrashChange = OfflineTrashChange | { readonly kind: "trash_note"; readonly id: string };

export type TrashDeckRow = Pick<Deck, "id" | "parentDeckId" | "trashedAt" | "isDefault">;
export type TrashNoteRow = Pick<Note, "id" | "trashedAt">;
export type TrashCardRow = Pick<Card, "id" | "noteId" | "deckId" | "trashedAt" | "trashReason">;

/**
 * Synchronous read port for the Trash planner. Lists come back in the adapter's order and the
 * planner keeps it: the SQLite adapter orders Notes and Cards by `(createdAt, id)`.
 */
export interface TrashRowSource {
  /** The Collection's whole Deck tree; the planner reads it at most once per plan. */
  decks(): Iterable<TrashDeckRow>;
  notes(ids: readonly string[]): Iterable<TrashNoteRow>;
  cards(ids: readonly string[]): Iterable<TrashCardRow>;
  cardsOfNotes(noteIds: readonly string[]): Iterable<TrashCardRow>;
  cardsInDecks(deckIds: readonly string[]): Iterable<TrashCardRow>;
}

export interface TrashFootprint {
  readonly deckIds: readonly string[];
  readonly noteIds: readonly string[];
  readonly cardIds: readonly string[];
}

export interface TrashDeckWrite {
  readonly id: string;
  readonly trashedAt: number | null;
  /** Present only when a restored Deck is re-rooted because its parent is gone or in Trash. */
  readonly parentDeckId?: null;
}

export interface TrashNoteWrite {
  readonly id: string;
  readonly trashedAt: number | null;
}

export interface TrashCardWrite {
  readonly id: string;
  readonly trashedAt: number | null;
  readonly trashReason: CardTrashReason | null;
  /** Present when a restore sets the Card's Home Deck. */
  readonly deckId?: string;
}

/** The rows one Trash change writes. Every written row gets `updatedAt = at`. */
export interface TrashPatch {
  readonly at: number;
  readonly decks: readonly TrashDeckWrite[];
  readonly notes: readonly TrashNoteWrite[];
  readonly cards: readonly TrashCardWrite[];
  /**
   * The rows written plus the rows read to decide them: the whole subtree for Deck changes,
   * and the old and new Home Deck and the Note of each written Card. Later local changes to
   * any of them depend on this change.
   */
  readonly footprint: TrashFootprint;
}

export type TrashRefusalReason =
  | "missing_target"
  | "default_deck"
  | "orphaned_card"
  | "home_deck_in_trash"
  | "target_deck_unavailable";

export interface TrashRefusal {
  readonly code: Extract<DomainCommandErrorCode, "ENTITY_NOT_FOUND" | "INVARIANT_VIOLATION">;
  readonly reason: TrashRefusalReason;
  readonly message: string;
}

export type TrashPlan =
  | { readonly ok: true; readonly patch: TrashPatch }
  | { readonly ok: false; readonly refusal: TrashRefusal };

/**
 * `missing`: the row is gone (purged). `orphan`: `restore_card` on an Orphaned Card.
 * `settled`: already in the requested state. `ready`: otherwise. Checked in that order.
 */
export type TrashTargetState = "missing" | "orphan" | "settled" | "ready";

const entityLabel = {
  trash_card: "Card",
  restore_card: "Card",
  trash_note: "Note",
  restore_note: "Note",
  trash_deck: "Deck",
  restore_deck: "Deck",
} as const satisfies Record<TrashChange["kind"], string>;

function refuse(
  code: TrashRefusal["code"],
  reason: TrashRefusalReason,
  message: string,
): TrashPlan {
  return { ok: false, refusal: { code, reason, message } };
}

function missing(change: TrashChange): TrashPlan {
  return refuse(
    "ENTITY_NOT_FOUND",
    "missing_target",
    `${entityLabel[change.kind]} "${change.id}" not found.`,
  );
}

function targetDeckUnavailable(targetDeckId: string): TrashPlan {
  return refuse(
    "ENTITY_NOT_FOUND",
    "target_deck_unavailable",
    `Active target Home Deck "${targetDeckId}" not found in Collection.`,
  );
}

const HOME_DECK_IN_TRASH = refuse(
  "INVARIANT_VIOLATION",
  "home_deck_in_trash",
  "Original Home Deck is still in Trash. Provide an active targetDeckId or restore the Deck first.",
);

function first<T>(rows: Iterable<T>): T | undefined {
  for (const row of rows) return row;
  return undefined;
}

class PatchBuilder {
  private readonly deckWrites = new Map<string, TrashDeckWrite>();
  private readonly noteWrites = new Map<string, TrashNoteWrite>();
  private readonly cardWrites = new Map<string, TrashCardWrite>();
  private readonly deckIds = new Set<string>();
  private readonly noteIds = new Set<string>();
  private readonly cardIds = new Set<string>();

  constructor(readonly at: number) {}

  readDeck(id: string) {
    this.deckIds.add(id);
  }

  deck(write: TrashDeckWrite) {
    this.deckWrites.set(write.id, { ...this.deckWrites.get(write.id), ...write });
    this.deckIds.add(write.id);
  }

  note(write: TrashNoteWrite) {
    this.noteWrites.set(write.id, write);
    this.noteIds.add(write.id);
  }

  card(card: TrashCardRow, write: Omit<TrashCardWrite, "id">) {
    this.cardWrites.set(card.id, { id: card.id, ...write });
    this.cardIds.add(card.id);
    this.noteIds.add(card.noteId);
    this.deckIds.add(card.deckId);
    if (write.deckId !== undefined) this.deckIds.add(write.deckId);
  }

  build(): TrashPlan {
    return {
      ok: true,
      patch: {
        at: this.at,
        decks: [...this.deckWrites.values()],
        notes: [...this.noteWrites.values()],
        cards: [...this.cardWrites.values()],
        footprint: {
          deckIds: [...this.deckIds],
          noteIds: [...this.noteIds],
          cardIds: [...this.cardIds],
        },
      },
    };
  }
}

function deckMap(rows: TrashRowSource): ReadonlyMap<string, TrashDeckRow> {
  return new Map([...rows.decks()].map((deck) => [deck.id, deck]));
}

function isActive(decks: ReadonlyMap<string, TrashDeckRow>, id: string): boolean {
  return decks.get(id)?.trashedAt === null;
}

/**
 * A restored Card keeps its Home Deck while that Deck is active; otherwise it moves to
 * `targetDeckId`, which must be active. A given `targetDeckId` must be active even when unused.
 */
function restoredHomeDeck(
  decks: ReadonlyMap<string, TrashDeckRow>,
  card: TrashCardRow,
  targetDeckId: string | null,
): string | TrashPlan {
  if (!isActive(decks, card.deckId)) {
    if (!targetDeckId) return HOME_DECK_IN_TRASH;
    return isActive(decks, targetDeckId) ? targetDeckId : targetDeckUnavailable(targetDeckId);
  }
  if (targetDeckId !== null && !isActive(decks, targetDeckId)) {
    return targetDeckUnavailable(targetDeckId);
  }
  return card.deckId;
}

function planTrashCard(rows: TrashRowSource, change: TrashChange, now: number): TrashPlan {
  const card = first(rows.cards([change.id]));
  if (!card) return missing(change);
  const patch = new PatchBuilder(now);
  if (card.trashedAt === null) patch.card(card, { trashedAt: now, trashReason: "manual" });
  return patch.build();
}

function planRestoreCard(
  rows: TrashRowSource,
  change: Extract<TrashChange, { kind: "restore_card" }>,
  now: number,
): TrashPlan {
  const card = first(rows.cards([change.id]));
  if (!card) return missing(change);
  if (card.trashReason === "orphan") {
    return refuse(
      "INVARIANT_VIOLATION",
      "orphaned_card",
      "Orphaned Cards cannot be directly restored; edit the parent Note to restore the generating trigger.",
    );
  }
  const deckId = restoredHomeDeck(deckMap(rows), card, change.targetDeckId);
  if (typeof deckId !== "string") return deckId;
  const patch = new PatchBuilder(now);
  patch.card(card, { trashedAt: null, trashReason: null, deckId });
  const note = first(rows.notes([card.noteId]));
  if (note && note.trashedAt !== null) patch.note({ id: note.id, trashedAt: null });
  return patch.build();
}

function planRestoreNote(
  rows: TrashRowSource,
  change: Extract<TrashChange, { kind: "restore_note" }>,
  now: number,
): TrashPlan {
  const note = first(rows.notes([change.id]));
  if (!note) return missing(change);
  const decks = deckMap(rows);
  const { targetDeckId } = change;
  if (targetDeckId !== null && !isActive(decks, targetDeckId)) {
    return targetDeckUnavailable(targetDeckId);
  }
  // Orphaned Cards come back only when their generating trigger does.
  const restorable = [...rows.cardsOfNotes([note.id])].filter(
    (card) => card.trashedAt !== null && card.trashReason !== "orphan",
  );
  const patch = new PatchBuilder(now);
  patch.note({ id: note.id, trashedAt: null });
  for (const card of restorable) {
    const deckId = restoredHomeDeck(decks, card, targetDeckId);
    if (typeof deckId !== "string") return deckId;
    patch.card(card, { trashedAt: null, trashReason: null, deckId });
  }
  return patch.build();
}

function planTrashNote(rows: TrashRowSource, change: TrashChange, now: number): TrashPlan {
  const note = first(rows.notes([change.id]));
  if (!note) return missing(change);
  const patch = new PatchBuilder(now);
  // ADR-0005: a Note already in Trash keeps its own Trash time and retention window.
  if (note.trashedAt !== null) return patch.build();
  patch.note({ id: note.id, trashedAt: now });
  for (const card of rows.cardsOfNotes([note.id])) {
    if (card.trashedAt === null) patch.card(card, { trashedAt: now, trashReason: "note" });
  }
  return patch.build();
}

function planTrashDeck(rows: TrashRowSource, change: TrashChange, now: number): TrashPlan {
  const decks = deckMap(rows);
  const deck = decks.get(change.id);
  if (!deck) return missing(change);
  if (deck.isDefault) {
    return refuse(
      "INVARIANT_VIOLATION",
      "default_deck",
      "Cannot trash the Collection's Default Deck.",
    );
  }
  const subtree = deckSubtreeIds(decks.values(), deck.id);
  if (subtree.some((id) => decks.get(id)?.isDefault)) {
    return refuse(
      "INVARIANT_VIOLATION",
      "default_deck",
      "Cannot trash a Deck subtree containing the Default Deck.",
    );
  }
  const patch = new PatchBuilder(now);
  // ADR-0005: descendants already in Trash keep their own Trash time and retention window.
  for (const id of subtree) {
    if (isActive(decks, id)) patch.deck({ id, trashedAt: now });
    else patch.readDeck(id);
  }
  const inSubtree = new Set(subtree);
  const affectedNoteIds = new Set<string>();
  for (const card of rows.cardsInDecks(subtree)) {
    if (card.trashedAt !== null) continue;
    patch.card(card, { trashedAt: now, trashReason: "deck" });
    affectedNoteIds.add(card.noteId);
  }
  // ADR-0005: a Note stays active while a Sibling outside the subtree survives.
  const surviving = new Set<string>();
  for (const card of rows.cardsOfNotes([...affectedNoteIds])) {
    if (card.trashedAt === null && !inSubtree.has(card.deckId)) surviving.add(card.noteId);
  }
  for (const note of rows.notes([...affectedNoteIds])) {
    if (note.trashedAt === null && !surviving.has(note.id)) {
      patch.note({ id: note.id, trashedAt: now });
    }
  }
  return patch.build();
}

function planRestoreDeck(rows: TrashRowSource, change: TrashChange, now: number): TrashPlan {
  const decks = deckMap(rows);
  const deck = decks.get(change.id);
  if (!deck) return missing(change);
  const subtree = deckSubtreeIds(decks.values(), deck.id);
  const patch = new PatchBuilder(now);
  for (const id of subtree) patch.deck({ id, trashedAt: null });
  // A Deck whose parent is gone or still in Trash comes back at the root.
  if (deck.parentDeckId !== null && !isActive(decks, deck.parentDeckId)) {
    patch.deck({ id: deck.id, trashedAt: null, parentDeckId: null });
  }
  // ADR-0005: only Cards the Deck took with it; never Orphaned, manual, or Note Trash.
  const restored = [...rows.cardsInDecks(subtree)].filter(
    (card) => card.trashedAt !== null && card.trashReason === "deck",
  );
  for (const card of restored) patch.card(card, { trashedAt: null, trashReason: null });
  const noteIds = [...new Set(restored.map((card) => card.noteId))];
  for (const note of rows.notes(noteIds)) {
    if (note.trashedAt !== null) patch.note({ id: note.id, trashedAt: null });
  }
  return patch.build();
}

/**
 * The Instance's Trash and restore semantics (ADR-0005) for one change, as a row patch. Pure:
 * it reads through `rows` and writes nothing. A refusal carries the code and message the online
 * command fails with; nothing may be applied then.
 */
export function planTrashChange(rows: TrashRowSource, change: TrashChange, now: number): TrashPlan {
  switch (change.kind) {
    case "trash_card":
      return planTrashCard(rows, change, now);
    case "restore_card":
      return planRestoreCard(rows, change, now);
    case "trash_note":
      return planTrashNote(rows, change, now);
    case "restore_note":
      return planRestoreNote(rows, change, now);
    case "trash_deck":
      return planTrashDeck(rows, change, now);
    case "restore_deck":
      return planRestoreDeck(rows, change, now);
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/** Whether the change's target still exists and is not yet in the requested state. */
export function trashChangeTarget(rows: TrashRowSource, change: TrashChange): TrashTargetState {
  let target: { readonly trashedAt: number | null; readonly orphan: boolean } | undefined;
  switch (change.kind) {
    case "trash_card":
    case "restore_card": {
      const card = first(rows.cards([change.id]));
      target = card && { trashedAt: card.trashedAt, orphan: card.trashReason === "orphan" };
      break;
    }
    case "trash_note":
    case "restore_note": {
      const note = first(rows.notes([change.id]));
      target = note && { trashedAt: note.trashedAt, orphan: false };
      break;
    }
    case "trash_deck":
    case "restore_deck": {
      const deck = deckMap(rows).get(change.id);
      target = deck && { trashedAt: deck.trashedAt, orphan: false };
      break;
    }
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
  if (!target) return "missing";
  if (change.kind === "restore_card" && target.orphan) return "orphan";
  const trash = change.kind.startsWith("trash_");
  return (trash ? target.trashedAt !== null : target.trashedAt === null) ? "settled" : "ready";
}

/** In-memory adapter: the offline overlay's rows, and planner tests. */
export function trashRowsFromMaps(rows: {
  readonly decks: ReadonlyMap<string, TrashDeckRow>;
  readonly notes: ReadonlyMap<string, TrashNoteRow>;
  readonly cards: ReadonlyMap<string, TrashCardRow>;
}): TrashRowSource {
  const byId = <T>(map: ReadonlyMap<string, T>, ids: readonly string[]) =>
    ids.flatMap((id) => {
      const row = map.get(id);
      return row ? [row] : [];
    });
  const cardsWhere = (key: "noteId" | "deckId", ids: readonly string[]) => {
    const wanted = new Set(ids);
    return [...rows.cards.values()].filter((card) => wanted.has(card[key]));
  };
  return {
    decks: () => rows.decks.values(),
    notes: (ids) => byId(rows.notes, ids),
    cards: (ids) => byId(rows.cards, ids),
    cardsOfNotes: (noteIds) => cardsWhere("noteId", noteIds),
    cardsInDecks: (deckIds) => cardsWhere("deckId", deckIds),
  };
}

/** Applies a planned patch to in-memory rows; rows the patch names but `rows` lacks are skipped. */
export function applyTrashPatchToMaps(
  rows: {
    readonly decks: Map<string, Deck>;
    readonly notes: Map<string, Note>;
    readonly cards: Map<string, Card>;
  },
  patch: TrashPatch,
): void {
  const updatedAt = patch.at;
  for (const write of patch.decks) {
    const deck = rows.decks.get(write.id);
    if (deck) rows.decks.set(write.id, { ...deck, ...write, updatedAt });
  }
  for (const write of patch.notes) {
    const note = rows.notes.get(write.id);
    if (note) rows.notes.set(write.id, { ...note, ...write, updatedAt });
  }
  for (const write of patch.cards) {
    const card = rows.cards.get(write.id);
    if (card) rows.cards.set(write.id, { ...card, ...write, updatedAt });
  }
}
