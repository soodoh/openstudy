import { listStandardCards, sanitizeNoteFields } from "@openstudy/card-runtime";
import {
  createInitialSchedulingState,
  type DomainCommand,
  type NoteFieldDefinition,
  normalizeSortField,
  normalizeTagList,
} from "@openstudy/domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getNoteTypeById } from "../collection-queries";
import { cards, decks, notes, noteTags } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  schedulingColumns,
  upsertCollectionTag,
} from "./shared";

export type NoteCommand = Extract<
  DomainCommand,
  { type: "note.create" | "note.update" | "note.trash" | "note.restore" }
>;

function resolveSortFieldNormalized(
  definitions: readonly NoteFieldDefinition[],
  fieldValues: Readonly<Record<string, string>>,
): string {
  const sortField =
    definitions.find((field) => field.isSortField) ??
    [...definitions].sort((a, b) => a.ordinal - b.ordinal)[0];
  if (!sortField) {
    return "";
  }
  const rawValue = fieldValues[sortField.name] ?? "";
  return normalizeSortField(rawValue);
}

function syncNoteTags(
  ctx: CommandExecutionContext,
  noteId: string,
  rawTags: readonly string[],
): void {
  const { connection, collectionId } = ctx;
  const normalized = normalizeTagList(rawTags);
  connection.db
    .delete(noteTags)
    .where(and(eq(noteTags.collectionId, collectionId), eq(noteTags.noteId, noteId)))
    .run();

  for (const tagName of normalized) {
    const tagId = upsertCollectionTag(ctx, tagName);
    connection.db
      .insert(noteTags)
      .values({ collectionId, noteId, tagId })
      .onConflictDoNothing()
      .run();
  }
}

function nextNewCardPosition(ctx: CommandExecutionContext): number {
  const { connection, collectionId } = ctx;
  const row = connection.db
    .select({ maxPos: sql<number | null>`max(${cards.newPosition})` })
    .from(cards)
    .where(eq(cards.collectionId, collectionId))
    .get();
  return (row?.maxPos ?? -1) + 1;
}

export function applyNoteCommand(ctx: CommandExecutionContext, command: NoteCommand): string[] {
  const { connection, collectionId, now } = ctx;

  switch (command.type) {
    case "note.create": {
      const { id, noteTypeId, fields, tags: rawTags, cards: cardsInput } = command.payload;
      const existing = connection.db
        .select({ id: notes.id })
        .from(notes)
        .where(eq(notes.id, id))
        .get();
      if (existing) {
        throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Note "${id}" already exists.`);
      }
      const noteType = getNoteTypeById(connection, collectionId, noteTypeId);
      if (!noteType) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Note Type "${noteTypeId}" not found in Collection.`,
        );
      }

      const sanitizedFields = sanitizeNoteFields(noteType, fields);

      if (noteType.kind === "standard") {
        const expectedSpecs = listStandardCards(noteType, { fields: sanitizedFields });
        if (expectedSpecs.length === 0) {
          throw new CommandExecutionError(
            "INVARIANT_VIOLATION",
            "Cannot create a Note that generates zero Cards.",
          );
        }

        const expectedKeys = new Set(expectedSpecs.map((spec) => spec.generationKey));
        const providedKeys = new Set<string>();
        for (const cardInput of cardsInput) {
          if (!expectedKeys.has(cardInput.generationKey)) {
            throw new CommandExecutionError(
              "INVARIANT_VIOLATION",
              `Card generationKey "${cardInput.generationKey}" is not valid for Note Type "${noteType.name}" and the provided fields.`,
            );
          }
          if (providedKeys.has(cardInput.generationKey)) {
            throw new CommandExecutionError(
              "INVARIANT_VIOLATION",
              `Duplicate Card generationKey "${cardInput.generationKey}" in note.create.`,
            );
          }
          providedKeys.add(cardInput.generationKey);
        }

        if (providedKeys.size !== expectedKeys.size) {
          throw new CommandExecutionError(
            "INVARIANT_VIOLATION",
            `Supplied Cards (${providedKeys.size}) do not match the ${expectedKeys.size} active Card(s) generated for Note Type "${noteType.name}".`,
          );
        }
      }

      for (const cardInput of cardsInput) {
        const deck = connection.db
          .select({ id: decks.id, trashedAt: decks.trashedAt })
          .from(decks)
          .where(and(eq(decks.collectionId, collectionId), eq(decks.id, cardInput.deckId)))
          .get();
        if (!deck) {
          throw new CommandExecutionError(
            "ENTITY_NOT_FOUND",
            `Home Deck "${cardInput.deckId}" not found in Collection.`,
          );
        }
        if (deck.trashedAt !== null) {
          throw new CommandExecutionError(
            "INVARIANT_VIOLATION",
            `Cannot assign Card "${cardInput.id}" to trashed Deck "${cardInput.deckId}".`,
          );
        }
      }

      const sortFieldNormalized = resolveSortFieldNormalized(noteType.fields, sanitizedFields);
      connection.db
        .insert(notes)
        .values({
          id,
          collectionId,
          noteTypeId,
          fieldsJson: JSON.stringify(sanitizedFields),
          sortFieldNormalized,
          trashedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      syncNoteTags(ctx, id, rawTags);

      let nextPosition = nextNewCardPosition(ctx);
      const createdCardIds: string[] = [];
      for (const cardInput of cardsInput) {
        const scheduling = cardInput.scheduling ?? createInitialSchedulingState(nextPosition);
        if (!cardInput.scheduling) {
          nextPosition += 1;
        }
        connection.db
          .insert(cards)
          .values({
            id: cardInput.id,
            collectionId,
            noteId: id,
            generationKey: cardInput.generationKey,
            deckId: cardInput.deckId,
            ...schedulingColumns(scheduling),
            trashedAt: null,
            createdAt: now,
            updatedAt: now,
          })
          .run();
        createdCardIds.push(cardInput.id);
      }

      return [id, ...createdCardIds];
    }

    case "note.update": {
      const {
        id,
        fields,
        tags: rawTags,
        createCards,
        orphanCardIds,
        restoreCardIds,
      } = command.payload;

      const existing = connection.db
        .select({ id: notes.id, noteTypeId: notes.noteTypeId })
        .from(notes)
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
        .get();
      if (!existing) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Note "${id}" not found.`);
      }

      const updates: {
        fieldsJson?: string;
        sortFieldNormalized?: string;
        updatedAt: number;
      } = { updatedAt: now };

      if (fields !== undefined) {
        const noteType = getNoteTypeById(connection, collectionId, existing.noteTypeId);
        const sanitizedFields = noteType ? sanitizeNoteFields(noteType, fields) : fields;
        updates.fieldsJson = JSON.stringify(sanitizedFields);
        updates.sortFieldNormalized = resolveSortFieldNormalized(
          noteType?.fields ?? [],
          sanitizedFields,
        );
      }

      connection.db
        .update(notes)
        .set(updates)
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
        .run();

      if (rawTags !== undefined) {
        syncNoteTags(ctx, id, rawTags);
      }

      const touchedIds = [id];

      if (createCards && createCards.length > 0) {
        let nextPosition = nextNewCardPosition(ctx);
        for (const cardInput of createCards) {
          const deck = connection.db
            .select({ id: decks.id, trashedAt: decks.trashedAt })
            .from(decks)
            .where(and(eq(decks.collectionId, collectionId), eq(decks.id, cardInput.deckId)))
            .get();
          if (!deck || deck.trashedAt !== null) {
            throw new CommandExecutionError(
              "ENTITY_NOT_FOUND",
              `Active Home Deck "${cardInput.deckId}" not found in Collection.`,
            );
          }
          const scheduling = cardInput.scheduling ?? createInitialSchedulingState(nextPosition);
          if (!cardInput.scheduling) {
            nextPosition += 1;
          }
          connection.db
            .insert(cards)
            .values({
              id: cardInput.id,
              collectionId,
              noteId: id,
              generationKey: cardInput.generationKey,
              deckId: cardInput.deckId,
              ...schedulingColumns(scheduling),
              trashedAt: null,
              createdAt: now,
              updatedAt: now,
            })
            .run();
          touchedIds.push(cardInput.id);
        }
      }

      if (orphanCardIds && orphanCardIds.length > 0) {
        connection.db
          .update(cards)
          .set({ trashedAt: now, updatedAt: now })
          .where(
            and(
              eq(cards.collectionId, collectionId),
              eq(cards.noteId, id),
              inArray(cards.id, [...orphanCardIds]),
            ),
          )
          .run();
        touchedIds.push(...orphanCardIds);
      }

      if (restoreCardIds && restoreCardIds.length > 0) {
        connection.db
          .update(cards)
          .set({ trashedAt: null, updatedAt: now })
          .where(
            and(
              eq(cards.collectionId, collectionId),
              eq(cards.noteId, id),
              inArray(cards.id, [...restoreCardIds]),
            ),
          )
          .run();
        touchedIds.push(...restoreCardIds);
      }

      return touchedIds;
    }

    case "note.trash": {
      const { id } = command.payload;
      const target = connection.db
        .select({ id: notes.id })
        .from(notes)
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Note "${id}" not found.`);
      }
      connection.db
        .update(notes)
        .set({ trashedAt: now, updatedAt: now })
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
        .run();
      connection.db
        .update(cards)
        .set({ trashedAt: now, updatedAt: now })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.noteId, id)))
        .run();
      return [id];
    }

    case "note.restore": {
      const { id } = command.payload;
      const target = connection.db
        .select({ id: notes.id })
        .from(notes)
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Note "${id}" not found.`);
      }
      connection.db
        .update(notes)
        .set({ trashedAt: null, updatedAt: now })
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
        .run();
      connection.db
        .update(cards)
        .set({ trashedAt: null, updatedAt: now })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.noteId, id)))
        .run();
      return [id];
    }
  }
}
