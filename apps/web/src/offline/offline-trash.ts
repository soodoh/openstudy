import {
  type Card,
  type Deck,
  type Note,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type OfflineTrashChange,
} from "@openstudy/domain";
import { studySettingsDeckIds } from "./study-settings";
import type { OfflinePendingChange } from "./sync-ledger";

/**
 * Rows an offline Trash change wrote on this device, plus the Notes and Home Decks of the Cards
 * it moved. Later local changes to any of them depend on it.
 */
export interface OfflineTrashImpact {
  readonly deckIds: readonly string[];
  readonly noteIds: readonly string[];
  readonly cardIds: readonly string[];
}

export interface OfflineTrashRows {
  readonly notes: Map<string, Note>;
  readonly cards: Map<string, Card>;
  readonly decks: Map<string, Deck>;
}

function isActiveDeck(rows: OfflineTrashRows, id: string | null): id is string {
  return id !== null && rows.decks.get(id)?.trashedAt === null;
}

function deckSubtreeIds(rows: OfflineTrashRows, rootId: string): string[] {
  const children = new Map<string, string[]>();
  for (const deck of rows.decks.values()) {
    if (!deck.parentDeckId) continue;
    children.set(deck.parentDeckId, [...(children.get(deck.parentDeckId) ?? []), deck.id]);
  }
  const ids: string[] = [];
  const queue = [rootId];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    ids.push(id);
    queue.push(...(children.get(id) ?? []));
  }
  return ids;
}

class Writer {
  readonly deckIds = new Set<string>();
  readonly noteIds = new Set<string>();
  readonly cardIds = new Set<string>();
  constructor(
    readonly rows: OfflineTrashRows,
    readonly now: number,
  ) {}
  deck(deck: Deck, changes: Partial<Deck>) {
    this.rows.decks.set(deck.id, { ...deck, ...changes, updatedAt: this.now });
    this.deckIds.add(deck.id);
  }
  note(note: Note, trashed: boolean) {
    this.rows.notes.set(note.id, {
      ...note,
      trashedAt: trashed ? this.now : null,
      updatedAt: this.now,
    });
    this.noteIds.add(note.id);
  }
  card(card: Card, changes: Pick<Card, "trashedAt" | "trashReason"> & Partial<Card>) {
    this.rows.cards.set(card.id, { ...card, ...changes, updatedAt: this.now });
    this.cardIds.add(card.id);
    this.noteIds.add(card.noteId);
    this.deckIds.add(card.deckId);
    if (changes.deckId) this.deckIds.add(changes.deckId);
  }
  reactivateNote(noteId: string) {
    const note = this.rows.notes.get(noteId);
    if (note && note.trashedAt !== null) this.note(note, false);
  }
  impact(): OfflineTrashImpact {
    return {
      deckIds: [...this.deckIds],
      noteIds: [...this.noteIds],
      cardIds: [...this.cardIds],
    };
  }
}

function restoreCard(write: Writer, card: Card, targetDeckId: string | null): boolean {
  const { rows } = write;
  const deckId = isActiveDeck(rows, card.deckId) ? card.deckId : targetDeckId;
  if (!isActiveDeck(rows, deckId) || (targetDeckId !== null && !isActiveDeck(rows, targetDeckId)))
    return false;
  write.card(card, { trashedAt: null, trashReason: null, deckId });
  return true;
}

/**
 * Mirrors the Instance's Trash commands on the local rows (ADR-0005), so the overlay shows the
 * same coupled Deck, Note, and Card states. Returns null when the change cannot apply, for
 * example because the target was permanently deleted; nothing is written then. A target already
 * in the requested state (a canonical pull can arrive before the receipt) is an empty impact.
 */
export function applyOfflineTrashChange(
  rows: OfflineTrashRows,
  change: OfflineTrashChange,
  now: number,
): OfflineTrashImpact | null {
  const staged: OfflineTrashRows = {
    notes: new Map(rows.notes),
    cards: new Map(rows.cards),
    decks: new Map(rows.decks),
  };
  const write = new Writer(staged, now);
  if (!stage(write, change)) return null;
  publish(rows.decks, staged.decks, write.deckIds);
  publish(rows.notes, staged.notes, write.noteIds);
  publish(rows.cards, staged.cards, write.cardIds);
  return write.impact();
}

function publish<T>(target: Map<string, T>, staged: Map<string, T>, ids: ReadonlySet<string>) {
  for (const id of ids) {
    const row = staged.get(id);
    if (row) target.set(id, row);
  }
}

function stage(write: Writer, change: OfflineTrashChange): boolean {
  const { rows } = write;
  switch (change.kind) {
    case "trash_card": {
      const card = rows.cards.get(change.id);
      if (!card) return false;
      if (card.trashedAt === null)
        write.card(card, { trashedAt: write.now, trashReason: "manual" });
      return true;
    }
    case "restore_card": {
      const card = rows.cards.get(change.id);
      if (!card || card.trashReason === "orphan") return false;
      if (card.trashedAt === null) return true;
      if (!restoreCard(write, card, change.targetDeckId)) return false;
      write.reactivateNote(card.noteId);
      return true;
    }
    case "restore_note": {
      const note = rows.notes.get(change.id);
      if (!note) return false;
      if (note.trashedAt === null) return true;
      if (change.targetDeckId !== null && !isActiveDeck(rows, change.targetDeckId)) return false;
      write.note(note, false);
      // Orphaned Cards come back only when their generating trigger does.
      for (const card of [...rows.cards.values()]) {
        if (card.noteId !== note.id || card.trashedAt === null || card.trashReason === "orphan")
          continue;
        if (!restoreCard(write, card, change.targetDeckId)) return false;
      }
      return true;
    }
    case "trash_deck": {
      const deck = rows.decks.get(change.id);
      if (!deck) return false;
      if (deck.trashedAt !== null) return true;
      const subtree = deckSubtreeIds(rows, deck.id);
      if (subtree.some((id) => rows.decks.get(id)?.isDefault)) return false;
      for (const id of subtree) {
        const row = rows.decks.get(id);
        if (row) write.deck(row, { trashedAt: write.now });
      }
      const inSubtree = new Set(subtree);
      const affectedNotes = new Set<string>();
      for (const card of [...rows.cards.values()]) {
        if (!inSubtree.has(card.deckId) || card.trashedAt !== null) continue;
        write.card(card, { trashedAt: write.now, trashReason: "deck" });
        affectedNotes.add(card.noteId);
      }
      // A Note stays active while a Sibling outside the subtree survives.
      for (const noteId of affectedNotes) {
        const note = rows.notes.get(noteId);
        const survives = [...rows.cards.values()].some(
          (card) => card.noteId === noteId && card.trashedAt === null,
        );
        if (note && note.trashedAt === null && !survives) write.note(note, true);
      }
      return true;
    }
    case "restore_deck": {
      const deck = rows.decks.get(change.id);
      if (!deck) return false;
      if (deck.trashedAt === null) return true;
      const subtree = deckSubtreeIds(rows, deck.id);
      for (const id of subtree) {
        const row = rows.decks.get(id);
        if (row) write.deck(row, { trashedAt: null });
      }
      const restored = rows.decks.get(deck.id) as Deck;
      if (restored.parentDeckId !== null && !isActiveDeck(rows, restored.parentDeckId)) {
        write.deck(restored, { parentDeckId: null });
      }
      const inSubtree = new Set(subtree);
      for (const card of [...rows.cards.values()]) {
        if (!inSubtree.has(card.deckId) || card.trashedAt === null || card.trashReason !== "deck")
          continue;
        write.card(card, { trashedAt: null, trashReason: null });
        write.reactivateNote(card.noteId);
      }
      return true;
    }
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

function intersects(left: readonly string[] | undefined, right: ReadonlySet<string>): boolean {
  return Boolean(left?.some((id) => right.has(id)));
}

/** A Trash change depends on every earlier local change to the rows it affects. */
export function trashChangeDependencies(
  pending: readonly OfflinePendingChange[],
  impact: OfflineTrashImpact,
): string[] {
  const decks = new Set(impact.deckIds);
  const notes = new Set(impact.noteIds);
  const cards = new Set(impact.cardIds);
  return pending
    .filter(({ edit, localRating, localUndo, localTrash }) => {
      switch (edit.version) {
        case OFFLINE_NOTE_EDIT_VERSION:
        case OFFLINE_NOTE_CHANGE_VERSION:
        case OFFLINE_NOTE_AUTHOR_VERSION:
          return notes.has(edit.command.payload.id);
        case OFFLINE_RATING_VERSION:
          return (
            cards.has(edit.command.payload.cardId) ||
            (localRating !== undefined && notes.has(localRating.noteId))
          );
        case OFFLINE_REVIEW_UNDO_VERSION:
          return localUndo !== undefined && notes.has(localUndo.noteId);
        case OFFLINE_TRASH_VERSION:
          return (
            intersects(localTrash?.deckIds, decks) ||
            intersects(localTrash?.noteIds, notes) ||
            intersects(localTrash?.cardIds, cards)
          );
        // A Deck this device created, renamed, or moved (or the parent it left or joined).
        case OFFLINE_DECK_CHANGE_VERSION: {
          const { id, change } = edit.command.payload;
          return (
            decks.has(id) ||
            (change.kind !== "rename" &&
              change.parentDeckId !== null &&
              decks.has(change.parentDeckId)) ||
            (change.kind === "move" && change.before !== null && decks.has(change.before))
          );
        }
        // Settings written to a Deck are a change the Instance checks before Trash.
        case OFFLINE_STUDY_SETTINGS_VERSION:
          return studySettingsDeckIds(edit.command.payload.change).some((id) => decks.has(id));
        case OFFLINE_MEDIA_UPLOAD_VERSION:
          // A new Media Asset changes no Deck, Note, or Card.
          return false;
        default: {
          const exhaustive: never = edit;
          return exhaustive;
        }
      }
    })
    .map(({ id }) => id);
}
