import { resolveCardTemplateName, stripHtmlToPlainText } from "@openstudy/card-runtime";
import {
  buildDeckTree,
  type CardTrashReason,
  type CollectionSnapshot,
  type Deck,
  type DeckTreeNode,
  type NoteType,
  resolveDeckPath,
} from "@openstudy/domain";
import type { TrashManagerActiveDeckOption, TrashManagerItem } from "@openstudy/ui";

const MS_PER_DAY = 86_400_000;

export interface OfflineTrashView {
  readonly retentionDays: number;
  readonly activeDecks: readonly TrashManagerActiveDeckOption[];
  readonly items: readonly TrashManagerItem[];
}

function purgeCountdown(trashedAt: number, retentionDays: number, now: number) {
  const purgeAt = trashedAt + retentionDays * MS_PER_DAY;
  return { purgeAt, daysUntilPurge: Math.max(0, Math.ceil((purgeAt - now) / MS_PER_DAY)) };
}

function notePreviewText(
  noteType: NoteType | undefined,
  fields: Readonly<Record<string, string>>,
): string {
  const sortField = noteType?.fields.find((field) => field.isSortField);
  const names = noteType
    ? [...(sortField ? [sortField.name] : []), ...noteType.fields.map((field) => field.name)]
    : Object.keys(fields);
  for (const name of names) {
    const raw = fields[name];
    if (!raw) continue;
    const plain = stripHtmlToPlainText(raw).replace(/\s+/g, " ").trim();
    if (plain.length > 0) return plain.length > 140 ? `${plain.slice(0, 137)}...` : plain;
  }
  return "(Empty Note)";
}

function flattenActiveDecks(
  nodes: readonly DeckTreeNode<Deck>[],
  out: TrashManagerActiveDeckOption[],
): void {
  for (const { deck, path, children } of nodes) {
    out.push({ id: deck.id, name: deck.name, path, isDefault: deck.isDefault });
    flattenActiveDecks(children, out);
  }
}

/** The Instance's Trash listing (`getCollectionTrash`), built from the local Collection view. */
export function buildOfflineTrash(snapshot: CollectionSnapshot, now: number): OfflineTrashView {
  const retentionDays = snapshot.collection.trashRetentionDays;
  const decksById = new Map(snapshot.decks.map((deck) => [deck.id, deck]));
  const activeDeckIds = new Set(
    snapshot.decks.filter((deck) => deck.trashedAt === null).map((deck) => deck.id),
  );
  const activeDecks: TrashManagerActiveDeckOption[] = [];
  flattenActiveDecks(buildDeckTree(snapshot.decks), activeDecks);
  const noteTypes = new Map(snapshot.noteTypes.map((type) => [type.id, type]));
  const notesById = new Map(snapshot.notes.map((note) => [note.id, note]));
  const trashedCards = snapshot.cards.filter((card) => card.trashedAt !== null);
  const cardCountByTrashedDeck = new Map<string, number>();
  const restorableByTrashedNote = new Map<string, typeof trashedCards>();
  for (const card of trashedCards) {
    if (decksById.get(card.deckId)?.trashedAt != null) {
      cardCountByTrashedDeck.set(card.deckId, (cardCountByTrashedDeck.get(card.deckId) ?? 0) + 1);
    }
    const note = notesById.get(card.noteId);
    if (note && note.trashedAt !== null && card.trashReason !== "orphan") {
      restorableByTrashedNote.set(card.noteId, [
        ...(restorableByTrashedNote.get(card.noteId) ?? []),
        card,
      ]);
    }
  }

  const items: TrashManagerItem[] = [];
  for (const deck of snapshot.decks) {
    if (deck.trashedAt === null) continue;
    const parent = deck.parentDeckId ? decksById.get(deck.parentDeckId) : null;
    items.push({
      kind: "deck",
      id: deck.id,
      name: deck.name,
      path: resolveDeckPath(deck.id, decksById),
      parentDeckId: deck.parentDeckId,
      parentIsTrashed: Boolean(parent && parent.trashedAt !== null),
      containedCardCount: cardCountByTrashedDeck.get(deck.id) ?? 0,
      trashedAt: deck.trashedAt,
      ...purgeCountdown(deck.trashedAt, retentionDays, now),
    });
  }
  for (const note of snapshot.notes) {
    if (note.trashedAt === null) continue;
    const noteType = noteTypes.get(note.noteTypeId);
    const restorable = restorableByTrashedNote.get(note.id) ?? [];
    items.push({
      kind: "note",
      id: note.id,
      noteTypeId: note.noteTypeId,
      noteTypeName: noteType?.name ?? "Unknown Note Type",
      previewText: notePreviewText(noteType, note.fields),
      cardCount: restorable.length,
      tags: note.tags,
      originalDeckIds: [...new Set(restorable.map((card) => card.deckId))],
      needsTargetDeck: restorable.some((card) => !activeDeckIds.has(card.deckId)),
      trashedAt: note.trashedAt,
      ...purgeCountdown(note.trashedAt, retentionDays, now),
    });
  }
  for (const card of trashedCards) {
    const note = notesById.get(card.noteId);
    if (!note || card.trashedAt === null) continue;
    const noteType = noteTypes.get(note.noteTypeId);
    const shared = {
      id: card.id,
      noteId: card.noteId,
      noteTypeId: note.noteTypeId,
      noteTypeName: noteType?.name ?? "Unknown Note Type",
      templateName: noteType
        ? resolveCardTemplateName(noteType, card.generationKey)
        : card.generationKey,
      generationKey: card.generationKey,
      notePreviewText: notePreviewText(noteType, note.fields),
      deckId: card.deckId,
      deckPath: resolveDeckPath(card.deckId, decksById),
    };
    const countdown = purgeCountdown(card.trashedAt, retentionDays, now);
    if (card.trashReason === "orphan") {
      items.push({
        kind: "orphaned_card",
        ...shared,
        noteIsTrashed: note.trashedAt !== null,
        reps: card.scheduling.reps,
        lapses: card.scheduling.lapses,
        trashedAt: card.trashedAt,
        ...countdown,
      });
    } else if (note.trashedAt === null) {
      items.push({
        kind: "card",
        ...shared,
        trashReason: card.trashReason as Exclude<CardTrashReason, "orphan"> | null,
        needsTargetDeck: !activeDeckIds.has(card.deckId),
        trashedAt: card.trashedAt,
        ...countdown,
      });
    }
  }
  items.sort((a, b) => b.trashedAt - a.trashedAt || a.id.localeCompare(b.id));
  return { retentionDays, activeDecks, items };
}
