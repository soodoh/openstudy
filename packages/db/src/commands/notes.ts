import { randomUUID } from "node:crypto";
import {
  listCardsSync,
  resolveCardTemplateName,
  sanitizeNoteFields,
} from "@openstudy/card-runtime";
import {
  type CreateCardInput,
  createInitialSchedulingState,
  type NoteFieldDefinition,
  type NoteType,
  normalizeSortField,
  normalizeTagList,
  type OrphanedCardImpactEntry,
  parseImageOcclusionPayload,
} from "@openstudy/domain";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getNoteTypeById } from "../collection-queries";
import { cards, decks, notes, noteTags } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  schedulingColumns,
  upsertCollectionTag,
} from "./shared";

function validateImageOcclusionNoteFields(
  noteType: NoteType,
  fields: Readonly<Record<string, string>>,
): void {
  for (const field of noteType.fields) {
    if (field.kind !== "image_occlusion") {
      continue;
    }
    const rawValue = fields[field.name] ?? "";
    if (!rawValue.trim()) {
      continue;
    }
    const check = parseImageOcclusionPayload(rawValue);
    if (!check.ok) {
      const firstIssue = check.issues[0];
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        `Invalid Image Occlusion payload in field "${field.name}": ${firstIssue ? `${firstIssue.path ? `${firstIssue.path}: ` : ""}${firstIssue.message}` : "malformed payload."}`,
      );
    }
  }
}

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

function loadActiveDeckSet(ctx: CommandExecutionContext): {
  readonly activeIds: Set<string>;
  readonly defaultDeckId: string | null;
} {
  const rows = ctx.connection.db
    .select({ id: decks.id, isDefault: decks.isDefault })
    .from(decks)
    .where(and(eq(decks.collectionId, ctx.collectionId), isNull(decks.trashedAt)))
    .all();
  const activeIds = new Set<string>();
  let defaultDeckId: string | null = null;
  for (const row of rows) {
    activeIds.add(row.id);
    if (row.isDefault) {
      defaultDeckId = row.id;
    }
  }
  if (!defaultDeckId && rows[0]) {
    defaultDeckId = rows[0].id;
  }
  return { activeIds, defaultDeckId };
}

function resolveFallbackActiveDeckId(
  preferredDeckId: string | undefined,
  siblingDeckIds: readonly string[],
  activeDeckIds: ReadonlySet<string>,
  defaultDeckId: string | null,
): string {
  if (preferredDeckId && activeDeckIds.has(preferredDeckId)) {
    return preferredDeckId;
  }
  for (const siblingDeckId of siblingDeckIds) {
    if (activeDeckIds.has(siblingDeckId)) {
      return siblingDeckId;
    }
  }
  if (defaultDeckId && activeDeckIds.has(defaultDeckId)) {
    return defaultDeckId;
  }
  throw new CommandExecutionError(
    "INVARIANT_VIOLATION",
    "No active Home Deck is available in this Collection.",
  );
}

export const noteCommandHandlers: CommandHandlerMap<
  "note.create" | "note.update" | "note.trash" | "note.restore"
> = {
  "note.create"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id, noteTypeId, fields, tags: rawTags, cards: cardsInput } = payload;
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
    validateImageOcclusionNoteFields(noteType, sanitizedFields);

    if (
      noteType.kind === "standard" ||
      noteType.kind === "cloze" ||
      noteType.kind === "image_occlusion"
    ) {
      const expectedSpecs = listCardsSync(noteType, { fields: sanitizedFields });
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
          trashReason: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      createdCardIds.push(cardInput.id);
    }

    return [id, ...createdCardIds];
  },

  "note.update"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id, fields, tags: rawTags, defaultDeckId, createCards, confirmOrphanCards } = payload;

    const existing = connection.db
      .select({
        id: notes.id,
        noteTypeId: notes.noteTypeId,
        trashedAt: notes.trashedAt,
      })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
      .get();
    if (!existing) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Note "${id}" not found.`);
    }

    const touchedIds = [id];
    const updates: {
      fieldsJson?: string;
      sortFieldNormalized?: string;
      updatedAt: number;
    } = { updatedAt: now };

    if (fields !== undefined) {
      const noteType = getNoteTypeById(connection, collectionId, existing.noteTypeId);
      const sanitizedFields = noteType ? sanitizeNoteFields(noteType, fields) : fields;
      if (noteType) {
        validateImageOcclusionNoteFields(noteType, sanitizedFields);
      }
      updates.fieldsJson = JSON.stringify(sanitizedFields);
      updates.sortFieldNormalized = resolveSortFieldNormalized(
        noteType?.fields ?? [],
        sanitizedFields,
      );

      // Command-seam CardRuntime.listCards() reconciliation (ADR-0005)
      if (
        noteType &&
        (noteType.kind === "standard" ||
          noteType.kind === "cloze" ||
          noteType.kind === "image_occlusion")
      ) {
        const expectedSpecs = listCardsSync(noteType, { fields: sanitizedFields });
        const expectedByKey = new Map(expectedSpecs.map((spec) => [spec.generationKey, spec]));

        const existingCards = connection.db
          .select({
            id: cards.id,
            generationKey: cards.generationKey,
            deckId: cards.deckId,
            trashedAt: cards.trashedAt,
            trashReason: cards.trashReason,
          })
          .from(cards)
          .where(and(eq(cards.collectionId, collectionId), eq(cards.noteId, id)))
          .all();

        const existingByKey = new Map(existingCards.map((card) => [card.generationKey, card]));

        // 1. Identify active Cards that would become Orphaned Cards
        const toOrphan = existingCards.filter(
          (card) => card.trashedAt === null && !expectedByKey.has(card.generationKey),
        );

        if (toOrphan.length > 0 && confirmOrphanCards !== true) {
          const affectedCards: OrphanedCardImpactEntry[] = toOrphan.map((card) => ({
            cardId: card.id,
            noteId: id,
            generationKey: card.generationKey,
            templateName: resolveCardTemplateName(noteType, card.generationKey),
            deckId: card.deckId,
          }));
          throw new CommandExecutionError(
            "ORPHAN_CONFIRMATION_REQUIRED",
            `Saving this Note will move ${toOrphan.length} Orphaned ${toOrphan.length === 1 ? "Card" : "Cards"} to Trash. Confirm to proceed.`,
            {
              kind: "orphan_cards_confirmation_required",
              affectedCards,
              affectedCount: affectedCards.length,
            },
          );
        }

        const { activeIds: activeDeckIds, defaultDeckId: collectionDefaultDeckId } =
          loadActiveDeckSet(ctx);

        if (defaultDeckId !== undefined && !activeDeckIds.has(defaultDeckId)) {
          throw new CommandExecutionError(
            "ENTITY_NOT_FOUND",
            `Active Home Deck "${defaultDeckId}" not found in Collection.`,
          );
        }

        const siblingDeckIds = existingCards
          .filter((card) => card.trashedAt === null)
          .map((card) => card.deckId);

        // Apply Note field updates first
        connection.db
          .update(notes)
          .set(updates)
          .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
          .run();

        // 2. Move confirmed Orphaned Cards to Trash with distinct trashReason = "orphan"
        if (toOrphan.length > 0) {
          const orphanIds = toOrphan.map((card) => card.id);
          connection.db
            .update(cards)
            .set({ trashedAt: now, trashReason: "orphan", updatedAt: now })
            .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, orphanIds)))
            .run();
          touchedIds.push(...orphanIds);
        }

        // 3. Seamlessly reactivate previously Orphaned Cards whose generationKey has returned
        //    (preserving FSRS Scheduling State completely intact; only when Note itself is active)
        if (existing.trashedAt === null) {
          const toReactivate = existingCards.filter(
            (card) =>
              card.trashedAt !== null &&
              card.trashReason === "orphan" &&
              expectedByKey.has(card.generationKey),
          );
          for (const card of toReactivate) {
            const nextDeckId = activeDeckIds.has(card.deckId)
              ? card.deckId
              : resolveFallbackActiveDeckId(
                  defaultDeckId,
                  siblingDeckIds,
                  activeDeckIds,
                  collectionDefaultDeckId,
                );
            connection.db
              .update(cards)
              .set({
                trashedAt: null,
                trashReason: null,
                deckId: nextDeckId,
                updatedAt: now,
              })
              .where(and(eq(cards.collectionId, collectionId), eq(cards.id, card.id)))
              .run();
            touchedIds.push(card.id);
          }

          // 4. Create newly generated Cards for generationKeys that have never existed on this Note
          const callerCreateByKey = new Map<string, CreateCardInput>();
          for (const item of createCards ?? []) {
            callerCreateByKey.set(item.generationKey, item);
          }

          const toCreateSpecs = expectedSpecs.filter(
            (spec) => !existingByKey.has(spec.generationKey),
          );

          if (toCreateSpecs.length > 0) {
            let nextPosition = nextNewCardPosition(ctx);
            for (const spec of toCreateSpecs) {
              const callerSpec = callerCreateByKey.get(spec.generationKey);
              let resolvedDeckId: string;
              if (callerSpec) {
                if (!activeDeckIds.has(callerSpec.deckId)) {
                  throw new CommandExecutionError(
                    "ENTITY_NOT_FOUND",
                    `Active Home Deck "${callerSpec.deckId}" not found in Collection.`,
                  );
                }
                resolvedDeckId = callerSpec.deckId;
              } else if (spec.deckOverrideId && activeDeckIds.has(spec.deckOverrideId)) {
                resolvedDeckId = spec.deckOverrideId;
              } else {
                resolvedDeckId = resolveFallbackActiveDeckId(
                  defaultDeckId,
                  siblingDeckIds,
                  activeDeckIds,
                  collectionDefaultDeckId,
                );
              }

              const newCardId = callerSpec?.id ?? randomUUID();
              const scheduling =
                callerSpec?.scheduling ?? createInitialSchedulingState(nextPosition);
              if (!callerSpec?.scheduling) {
                nextPosition += 1;
              }

              connection.db
                .insert(cards)
                .values({
                  id: newCardId,
                  collectionId,
                  noteId: id,
                  generationKey: spec.generationKey,
                  deckId: resolvedDeckId,
                  ...schedulingColumns(scheduling),
                  trashedAt: null,
                  trashReason: null,
                  createdAt: now,
                  updatedAt: now,
                })
                .run();
              touchedIds.push(newCardId);
            }
          }
        }
      } else {
        connection.db
          .update(notes)
          .set(updates)
          .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
          .run();
      }
    } else {
      connection.db
        .update(notes)
        .set(updates)
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
        .run();
    }

    if (rawTags !== undefined) {
      syncNoteTags(ctx, id, rawTags);
    }

    return touchedIds;
  },

  "note.trash"({ connection, collectionId, now }, payload) {
    const { id } = payload;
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

    // Only stamp currently active Cards with trashReason = "note"; preserve already-orphaned Cards
    connection.db
      .update(cards)
      .set({ trashedAt: now, trashReason: "note", updatedAt: now })
      .where(
        and(eq(cards.collectionId, collectionId), eq(cards.noteId, id), isNull(cards.trashedAt)),
      )
      .run();
    return [id];
  },

  "note.restore"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id, targetDeckId } = payload;
    const target = connection.db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Note "${id}" not found.`);
    }

    const { activeIds: activeDeckIds } = loadActiveDeckSet(ctx);
    if (targetDeckId !== undefined && !activeDeckIds.has(targetDeckId)) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        `Active target Home Deck "${targetDeckId}" not found in Collection.`,
      );
    }

    const noteCards = connection.db
      .select({
        id: cards.id,
        deckId: cards.deckId,
        trashedAt: cards.trashedAt,
        trashReason: cards.trashReason,
      })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), eq(cards.noteId, id)))
      .all();

    // Never resurrect Orphaned Cards on note.restore — they only reactivate when their trigger returns
    const restorableCards = noteCards.filter(
      (card) => card.trashedAt !== null && card.trashReason !== "orphan",
    );

    const cardsWithTrashedDeck = restorableCards.filter((card) => !activeDeckIds.has(card.deckId));
    if (cardsWithTrashedDeck.length > 0 && targetDeckId === undefined) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Original Home Deck is still in Trash. Provide an active targetDeckId or restore the Deck first.",
      );
    }

    connection.db
      .update(notes)
      .set({ trashedAt: null, updatedAt: now })
      .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
      .run();

    const restoredIds = [id];
    for (const card of restorableCards) {
      const nextDeckId = activeDeckIds.has(card.deckId) ? card.deckId : (targetDeckId as string);
      connection.db
        .update(cards)
        .set({ trashedAt: null, trashReason: null, deckId: nextDeckId, updatedAt: now })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, card.id)))
        .run();
      restoredIds.push(card.id);
    }

    return restoredIds;
  },
};
