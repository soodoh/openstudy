import { resolveCardTemplateName, stripHtmlToPlainText } from "@openstudy/card-runtime";
import {
  buildDeckTree,
  type CardTemplate,
  type CardTrashReason,
  type Deck,
  type DeckTreeNode,
  type NoteType,
  resolveDeckPath,
} from "@openstudy/domain";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import {
  mapCardTemplateRow,
  mapCollectionRow,
  mapDeckRow,
  mapNoteTypeRow,
  parseJsonSafe,
} from "./row-mappers";
import {
  cards,
  cardTemplates,
  collections,
  decks,
  notes,
  noteTags,
  noteTypes,
  tags,
} from "./schema";

const MS_PER_DAY = 86_400_000;

export interface ActiveDeckChoice {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly isDefault: boolean;
}

export interface TrashDeckItem {
  readonly kind: "deck";
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly parentDeckId: string | null;
  readonly parentIsTrashed: boolean;
  readonly containedCardCount: number;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export interface TrashNoteItem {
  readonly kind: "note";
  readonly id: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly previewText: string;
  readonly cardCount: number;
  readonly tags: readonly string[];
  readonly originalDeckIds: readonly string[];
  readonly needsTargetDeck: boolean;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export interface TrashCardItem {
  readonly kind: "card";
  readonly id: string;
  readonly noteId: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly generationKey: string;
  readonly notePreviewText: string;
  readonly deckId: string;
  readonly deckPath: string;
  readonly trashReason: Exclude<CardTrashReason, "orphan"> | null;
  readonly needsTargetDeck: boolean;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export interface TrashOrphanedCardItem {
  readonly kind: "orphaned_card";
  readonly id: string;
  readonly noteId: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly generationKey: string;
  readonly notePreviewText: string;
  readonly deckId: string;
  readonly deckPath: string;
  readonly noteIsTrashed: boolean;
  readonly reps: number;
  readonly lapses: number;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export type TrashItem = TrashDeckItem | TrashNoteItem | TrashCardItem | TrashOrphanedCardItem;

export interface TrashOverview {
  readonly collectionId: string;
  readonly revision: number;
  readonly retentionDays: number;
  readonly now: number;
  readonly activeDecks: readonly ActiveDeckChoice[];
  readonly items: readonly TrashItem[];
}

export interface GetCollectionTrashOptions {
  readonly now?: number;
}

function computePurgeCountdown(
  trashedAt: number,
  retentionDays: number,
  now: number,
): { readonly purgeAt: number; readonly daysUntilPurge: number } {
  const purgeAt = trashedAt + retentionDays * MS_PER_DAY;
  const daysUntilPurge = Math.max(0, Math.ceil((purgeAt - now) / MS_PER_DAY));
  return { purgeAt, daysUntilPurge };
}

function buildNotePreviewText(
  noteType: NoteType | undefined,
  fields: Readonly<Record<string, string>>,
): string {
  const sortField = noteType?.fields.find((f) => f.isSortField);
  const orderedFieldNames = noteType
    ? [...(sortField ? [sortField.name] : []), ...noteType.fields.map((f) => f.name)]
    : Object.keys(fields);

  for (const fieldName of orderedFieldNames) {
    const raw = fields[fieldName];
    if (!raw) continue;
    const plain = stripHtmlToPlainText(raw).replace(/\s+/g, " ").trim();
    if (plain.length > 0) {
      return plain.length > 140 ? `${plain.slice(0, 137)}...` : plain;
    }
  }
  return "(Empty Note)";
}

function flattenActiveDecks(nodes: readonly DeckTreeNode<Deck>[], out: ActiveDeckChoice[]): void {
  for (const node of nodes) {
    out.push({
      id: node.deck.id,
      name: node.deck.name,
      path: node.path,
      isDefault: node.deck.isDefault,
    });
    if (node.children.length > 0) {
      flattenActiveDecks(node.children, out);
    }
  }
}

export function getCollectionTrash(
  connection: OpenStudyDatabase,
  collectionId: string,
  options?: GetCollectionTrashOptions,
): TrashOverview | null {
  const colRow = connection.db
    .select()
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return null;
  }
  const collection = mapCollectionRow(colRow);
  const now = options?.now ?? Date.now();
  const retentionDays = collection.trashRetentionDays;

  // 1. Load all Decks (active + trashed) for path resolution & active Deck picker
  const deckRows = connection.db
    .select()
    .from(decks)
    .where(eq(decks.collectionId, collectionId))
    .all();

  const allDecks = deckRows.map(mapDeckRow);
  const decksById = new Map(allDecks.map((d) => [d.id, d]));
  const activeDeckIds = new Set(allDecks.filter((d) => d.trashedAt === null).map((d) => d.id));
  const activeDecks: ActiveDeckChoice[] = [];
  flattenActiveDecks(buildDeckTree(allDecks), activeDecks);

  // 2. Load Note Types + Card Templates for display labels & sort field previews
  const ntRows = connection.db
    .select()
    .from(noteTypes)
    .where(eq(noteTypes.collectionId, collectionId))
    .all();
  const tplRows = connection.db
    .select()
    .from(cardTemplates)
    .where(eq(cardTemplates.collectionId, collectionId))
    .orderBy(asc(cardTemplates.ordinal), asc(cardTemplates.name))
    .all();
  const templatesByNtId = new Map<string, CardTemplate[]>();
  for (const row of tplRows) {
    const mapped = mapCardTemplateRow(row);
    const list = templatesByNtId.get(row.noteTypeId);
    if (list) list.push(mapped);
    else templatesByNtId.set(row.noteTypeId, [mapped]);
  }
  const noteTypesById = new Map<string, NoteType>(
    ntRows.map((row) => [row.id, mapNoteTypeRow(row, templatesByNtId.get(row.id) ?? [])]),
  );

  // 3. Load all Notes (so we can render previews for standalone trashed/orphaned Cards too)
  const noteRows = connection.db
    .select()
    .from(notes)
    .where(eq(notes.collectionId, collectionId))
    .all();
  const notesById = new Map(
    noteRows.map((row) => [
      row.id,
      {
        ...row,
        fields: parseJsonSafe<Record<string, string>>(row.fieldsJson, {}),
      },
    ]),
  );

  // Load tags for trashed Notes
  const tagRows = connection.db
    .select({ noteId: noteTags.noteId, tagName: tags.name })
    .from(noteTags)
    .innerJoin(tags, eq(noteTags.tagId, tags.id))
    .where(eq(noteTags.collectionId, collectionId))
    .orderBy(asc(tags.nameNormalized))
    .all();
  const tagsByNoteId = new Map<string, string[]>();
  for (const row of tagRows) {
    const list = tagsByNoteId.get(row.noteId);
    if (list) list.push(row.tagName);
    else tagsByNoteId.set(row.noteId, [row.tagName]);
  }

  // 4. Load all trashed Cards
  const trashedCardRows = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), isNotNull(cards.trashedAt)))
    .all();

  const cardCountByTrashedDeck = new Map<string, number>();
  const nonOrphanCardsByTrashedNote = new Map<string, typeof trashedCardRows>();

  for (const cardRow of trashedCardRows) {
    const deck = decksById.get(cardRow.deckId);
    if (deck && deck.trashedAt !== null) {
      cardCountByTrashedDeck.set(
        cardRow.deckId,
        (cardCountByTrashedDeck.get(cardRow.deckId) ?? 0) + 1,
      );
    }

    const parentNote = notesById.get(cardRow.noteId);
    if (parentNote && parentNote.trashedAt !== null && cardRow.trashReason !== "orphan") {
      const list = nonOrphanCardsByTrashedNote.get(cardRow.noteId);
      if (list) list.push(cardRow);
      else nonOrphanCardsByTrashedNote.set(cardRow.noteId, [cardRow]);
    }
  }

  const items: TrashItem[] = [];

  // Trashed Decks
  for (const deck of allDecks) {
    if (deck.trashedAt === null) continue;
    const parent = deck.parentDeckId ? decksById.get(deck.parentDeckId) : null;
    const { purgeAt, daysUntilPurge } = computePurgeCountdown(deck.trashedAt, retentionDays, now);
    items.push({
      kind: "deck",
      id: deck.id,
      name: deck.name,
      path: resolveDeckPath(deck.id, decksById),
      parentDeckId: deck.parentDeckId,
      parentIsTrashed: Boolean(parent && parent.trashedAt !== null),
      containedCardCount: cardCountByTrashedDeck.get(deck.id) ?? 0,
      trashedAt: deck.trashedAt,
      purgeAt,
      daysUntilPurge,
    });
  }

  // Trashed Notes
  for (const noteRow of notesById.values()) {
    if (noteRow.trashedAt === null) continue;
    const noteType = noteTypesById.get(noteRow.noteTypeId);
    const restorableCards = nonOrphanCardsByTrashedNote.get(noteRow.id) ?? [];
    const originalDeckIds = [...new Set(restorableCards.map((c) => c.deckId))];
    const needsTargetDeck = restorableCards.some((c) => !activeDeckIds.has(c.deckId));
    const { purgeAt, daysUntilPurge } = computePurgeCountdown(
      noteRow.trashedAt,
      retentionDays,
      now,
    );

    items.push({
      kind: "note",
      id: noteRow.id,
      noteTypeId: noteRow.noteTypeId,
      noteTypeName: noteType?.name ?? "Unknown Note Type",
      previewText: buildNotePreviewText(noteType, noteRow.fields),
      cardCount: restorableCards.length,
      tags: tagsByNoteId.get(noteRow.id) ?? [],
      originalDeckIds,
      needsTargetDeck,
      trashedAt: noteRow.trashedAt,
      purgeAt,
      daysUntilPurge,
    });
  }

  // Orphaned Cards (always listed under Orphaned Cards) & standalone trashed Cards (when parent Note stayed active)
  for (const cardRow of trashedCardRows) {
    if (cardRow.trashedAt === null) continue;
    const parentNote = notesById.get(cardRow.noteId);
    if (!parentNote) continue;
    const noteType = noteTypesById.get(parentNote.noteTypeId);
    const templateName = noteType
      ? resolveCardTemplateName(noteType, cardRow.generationKey)
      : cardRow.generationKey;
    const deckPath = resolveDeckPath(cardRow.deckId, decksById);
    const notePreviewText = buildNotePreviewText(noteType, parentNote.fields);
    const { purgeAt, daysUntilPurge } = computePurgeCountdown(
      cardRow.trashedAt,
      retentionDays,
      now,
    );

    if (cardRow.trashReason === "orphan") {
      items.push({
        kind: "orphaned_card",
        id: cardRow.id,
        noteId: cardRow.noteId,
        noteTypeId: parentNote.noteTypeId,
        noteTypeName: noteType?.name ?? "Unknown Note Type",
        templateName,
        generationKey: cardRow.generationKey,
        notePreviewText,
        deckId: cardRow.deckId,
        deckPath,
        noteIsTrashed: parentNote.trashedAt !== null,
        reps: cardRow.reps,
        lapses: cardRow.lapses,
        trashedAt: cardRow.trashedAt,
        purgeAt,
        daysUntilPurge,
      });
    } else if (parentNote.trashedAt === null) {
      // Standalone trashed Card whose parent Note remained active (e.g. sibling survived Deck delete or manual card trash)
      items.push({
        kind: "card",
        id: cardRow.id,
        noteId: cardRow.noteId,
        noteTypeId: parentNote.noteTypeId,
        noteTypeName: noteType?.name ?? "Unknown Note Type",
        templateName,
        generationKey: cardRow.generationKey,
        notePreviewText,
        deckId: cardRow.deckId,
        deckPath,
        trashReason: (cardRow.trashReason as Exclude<CardTrashReason, "orphan"> | null) ?? null,
        needsTargetDeck: !activeDeckIds.has(cardRow.deckId),
        trashedAt: cardRow.trashedAt,
        purgeAt,
        daysUntilPurge,
      });
    }
  }

  items.sort((a, b) => b.trashedAt - a.trashedAt || a.id.localeCompare(b.id));

  return {
    collectionId,
    revision: collection.revision,
    retentionDays,
    now,
    activeDecks,
    items,
  };
}
