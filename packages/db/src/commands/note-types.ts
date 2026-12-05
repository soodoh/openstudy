import { randomUUID } from "node:crypto";
import {
  listCardsSync,
  resolveCardTemplateName,
  sanitizeNoteFields,
} from "@openstudy/card-runtime";
import {
  type CardTemplateInput,
  createInitialSchedulingState,
  type NoteFieldDefinition,
  type NoteType,
  normalizeSortField,
  type OrphanedCardImpactEntry,
} from "@openstudy/domain";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getNoteTypeById } from "../collection-queries";
import { parseJsonSafe } from "../row-mappers";
import { cards, cardTemplates, collections, decks, notes, noteTypes } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  schedulingColumns,
} from "./shared";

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
  siblingDeckIds: readonly string[],
  activeDeckIds: ReadonlySet<string>,
  defaultDeckId: string | null,
): string {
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

function migrateNoteFieldsForUpdatedSchema(
  previousFields: readonly NoteFieldDefinition[],
  updatedNoteType: NoteType,
  rawFields: Readonly<Record<string, string>>,
): Record<string, string> {
  const previousNameById = new Map<string, string>();
  for (const field of previousFields) {
    previousNameById.set(field.id, field.name);
  }

  const remapped: Record<string, string> = {};
  for (const nextField of updatedNoteType.fields) {
    const prevName = previousNameById.get(nextField.id);
    if (prevName !== undefined && Object.hasOwn(rawFields, prevName)) {
      remapped[nextField.name] = rawFields[prevName] ?? "";
    } else if (Object.hasOwn(rawFields, nextField.name)) {
      remapped[nextField.name] = rawFields[nextField.name] ?? "";
    }
  }

  return sanitizeNoteFields(updatedNoteType, remapped);
}

function assertTemplateDeckOverridesExist(
  ctx: CommandExecutionContext,
  templatesInput: readonly CardTemplateInput[],
  previouslyAllowedDeckOverrideIds?: ReadonlySet<string>,
): void {
  const { connection, collectionId } = ctx;
  for (const tpl of templatesInput) {
    if (tpl.deckOverrideId !== null) {
      const overrideDeck = connection.db
        .select({ id: decks.id, trashedAt: decks.trashedAt })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, tpl.deckOverrideId)))
        .get();
      if (!overrideDeck) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Deck override "${tpl.deckOverrideId}" not found in Collection.`,
        );
      }
      if (
        overrideDeck.trashedAt !== null &&
        !previouslyAllowedDeckOverrideIds?.has(tpl.deckOverrideId)
      ) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Cannot assign trashed Deck "${tpl.deckOverrideId}" as a Card Template Home Deck override.`,
        );
      }
    }
  }
}

function insertCardTemplates(
  ctx: CommandExecutionContext,
  noteTypeId: string,
  templatesInput: readonly CardTemplateInput[],
): void {
  const { connection, collectionId, now } = ctx;
  for (const tpl of templatesInput) {
    connection.db
      .insert(cardTemplates)
      .values({
        id: tpl.id,
        collectionId,
        noteTypeId,
        name: tpl.name.trim(),
        ordinal: tpl.ordinal,
        frontTemplate: tpl.frontTemplate,
        backTemplate: tpl.backTemplate,
        deckOverrideId: tpl.deckOverrideId,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
}

export const noteTypeCommandHandlers: CommandHandlerMap<
  "note_type.create" | "note_type.update" | "note_type.delete"
> = {
  "note_type.create"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id, name, kind, builtInKind, css, fields, cardTemplates: templatesInput } = payload;
    const existing = connection.db
      .select({ id: noteTypes.id })
      .from(noteTypes)
      .where(eq(noteTypes.id, id))
      .get();
    if (existing) {
      throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Note Type "${id}" already exists.`);
    }

    assertTemplateDeckOverridesExist(ctx, templatesInput);

    connection.db
      .insert(noteTypes)
      .values({
        id,
        collectionId,
        name: name.trim(),
        kind,
        builtInKind: builtInKind ?? null,
        css,
        fieldsJson: JSON.stringify(fields),
        createdAt: now,
        updatedAt: now,
      })
      .run();

    insertCardTemplates(ctx, id, templatesInput);

    return [id];
  },

  "note_type.update"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id, name, css, fields, cardTemplates: templatesInput, confirmOrphanCards } = payload;

    const previousNoteType = getNoteTypeById(connection, collectionId, id);
    if (!previousNoteType) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Note Type "${id}" not found.`);
    }

    if (templatesInput !== undefined) {
      const previousOverrideIds = new Set(
        previousNoteType.cardTemplates
          .map((tpl) => tpl.deckOverrideId)
          .filter((deckId): deckId is string => deckId !== null),
      );
      assertTemplateDeckOverridesExist(ctx, templatesInput, previousOverrideIds);
    }

    const normalizedFields: readonly NoteFieldDefinition[] | undefined = fields
      ? fields.map((field) => ({
          ...field,
          name: field.name.trim(),
        }))
      : undefined;

    const updatedNoteType: NoteType = {
      ...previousNoteType,
      name: name !== undefined ? name.trim() : previousNoteType.name,
      css: css !== undefined ? css : previousNoteType.css,
      fields: normalizedFields ?? previousNoteType.fields,
      cardTemplates:
        templatesInput !== undefined
          ? templatesInput.map((tpl) => ({
              id: tpl.id,
              noteTypeId: id,
              name: tpl.name.trim(),
              ordinal: tpl.ordinal,
              frontTemplate: tpl.frontTemplate,
              backTemplate: tpl.backTemplate,
              deckOverrideId: tpl.deckOverrideId,
            }))
          : previousNoteType.cardTemplates,
      updatedAt: now,
    };

    const fieldsChanged = normalizedFields !== undefined;
    const templatesChanged = templatesInput !== undefined;

    // Fast path: only name or CSS changed (no field schema or Card Template changes)
    if (!fieldsChanged && !templatesChanged) {
      const updates: { name?: string; css?: string; updatedAt: number } = { updatedAt: now };
      if (name !== undefined) updates.name = updatedNoteType.name;
      if (css !== undefined) updates.css = updatedNoteType.css;

      connection.db
        .update(noteTypes)
        .set(updates)
        .where(and(eq(noteTypes.collectionId, collectionId), eq(noteTypes.id, id)))
        .run();

      return [id];
    }

    // Reconcile existing Notes & Cards of this Note Type before writing any changes (ADR-0005)
    const noteRows = connection.db
      .select({
        id: notes.id,
        fieldsJson: notes.fieldsJson,
        sortFieldNormalized: notes.sortFieldNormalized,
        trashedAt: notes.trashedAt,
      })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), eq(notes.noteTypeId, id)))
      .all();

    const noteIds = noteRows.map((row) => row.id);
    const allCardRows =
      noteIds.length > 0
        ? connection.db
            .select({
              id: cards.id,
              noteId: cards.noteId,
              generationKey: cards.generationKey,
              deckId: cards.deckId,
              trashedAt: cards.trashedAt,
              trashReason: cards.trashReason,
            })
            .from(cards)
            .where(and(eq(cards.collectionId, collectionId), inArray(cards.noteId, noteIds)))
            .all()
        : [];

    const cardsByNoteId = new Map<string, typeof allCardRows>();
    for (const cardRow of allCardRows) {
      const list = cardsByNoteId.get(cardRow.noteId);
      if (list) {
        list.push(cardRow);
      } else {
        cardsByNoteId.set(cardRow.noteId, [cardRow]);
      }
    }

    const canReconcileCards =
      updatedNoteType.kind === "standard" ||
      updatedNoteType.kind === "cloze" ||
      updatedNoteType.kind === "image_occlusion";

    const noteFieldUpdates: Array<{
      readonly noteId: string;
      readonly fieldsJson: string;
      readonly sortFieldNormalized: string;
    }> = [];
    const toOrphan: Array<{
      readonly cardId: string;
      readonly noteId: string;
      readonly generationKey: string;
      readonly deckId: string;
    }> = [];
    const toReactivate: Array<{
      readonly cardId: string;
      readonly deckId: string;
      readonly deckOverrideId: string | null;
      readonly siblingDeckIds: readonly string[];
    }> = [];
    const toCreate: Array<{
      readonly noteId: string;
      readonly generationKey: string;
      readonly deckOverrideId: string | null;
      readonly siblingDeckIds: readonly string[];
    }> = [];

    for (const noteRow of noteRows) {
      const rawFields = parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {});
      const effectiveFields = fieldsChanged
        ? migrateNoteFieldsForUpdatedSchema(previousNoteType.fields, updatedNoteType, rawFields)
        : rawFields;

      if (fieldsChanged) {
        const nextFieldsJson = JSON.stringify(effectiveFields);
        const nextSortField = resolveSortFieldNormalized(updatedNoteType.fields, effectiveFields);
        if (
          nextFieldsJson !== noteRow.fieldsJson ||
          nextSortField !== noteRow.sortFieldNormalized
        ) {
          noteFieldUpdates.push({
            noteId: noteRow.id,
            fieldsJson: nextFieldsJson,
            sortFieldNormalized: nextSortField,
          });
        }
      }

      // Only reconcile Cards on active Notes (trashed Notes keep their trashed Cards intact)
      if (!canReconcileCards || noteRow.trashedAt !== null) {
        continue;
      }

      const expectedSpecs = listCardsSync(updatedNoteType, { fields: effectiveFields });
      const expectedByKey = new Map(expectedSpecs.map((spec) => [spec.generationKey, spec]));
      const existingCards = cardsByNoteId.get(noteRow.id) ?? [];
      const existingByKey = new Map(existingCards.map((card) => [card.generationKey, card]));

      const siblingDeckIds = [
        ...existingCards.filter((card) => card.trashedAt === null).map((card) => card.deckId),
        ...existingCards.filter((card) => card.trashedAt !== null).map((card) => card.deckId),
      ];

      // 1. Active Cards no longer generated -> Orphaned Cards
      for (const card of existingCards) {
        if (card.trashedAt === null && !expectedByKey.has(card.generationKey)) {
          toOrphan.push({
            cardId: card.id,
            noteId: noteRow.id,
            generationKey: card.generationKey,
            deckId: card.deckId,
          });
        }
      }

      // 2. Previously Orphaned Cards whose generationKey returns -> Reactivate w/ Scheduling State intact
      for (const card of existingCards) {
        if (
          card.trashedAt !== null &&
          card.trashReason === "orphan" &&
          expectedByKey.has(card.generationKey)
        ) {
          const spec = expectedByKey.get(card.generationKey);
          toReactivate.push({
            cardId: card.id,
            deckId: card.deckId,
            deckOverrideId: spec?.deckOverrideId ?? null,
            siblingDeckIds,
          });
        }
      }

      // 3. Newly generating templates/ordinals never created for this Note -> Generate New Cards
      for (const spec of expectedSpecs) {
        if (!existingByKey.has(spec.generationKey)) {
          toCreate.push({
            noteId: noteRow.id,
            generationKey: spec.generationKey,
            deckOverrideId: spec.deckOverrideId,
            siblingDeckIds,
          });
        }
      }
    }

    // ADR-0005 confirmation gate BEFORE mutating any rows
    if (toOrphan.length > 0 && confirmOrphanCards !== true) {
      const affectedCards: OrphanedCardImpactEntry[] = toOrphan.map((entry) => ({
        cardId: entry.cardId,
        noteId: entry.noteId,
        generationKey: entry.generationKey,
        templateName: resolveCardTemplateName(previousNoteType, entry.generationKey),
        deckId: entry.deckId,
      }));
      throw new CommandExecutionError(
        "ORPHAN_CONFIRMATION_REQUIRED",
        `Saving this Note Type will move ${toOrphan.length} Orphaned ${toOrphan.length === 1 ? "Card" : "Cards"} to Trash. Confirm to proceed.`,
        {
          kind: "orphan_cards_confirmation_required",
          affectedCards,
          affectedCount: affectedCards.length,
        },
      );
    }

    const needsActiveDecks = toReactivate.length > 0 || toCreate.length > 0;
    const { activeIds: activeDeckIds, defaultDeckId: collectionDefaultDeckId } = needsActiveDecks
      ? loadActiveDeckSet(ctx)
      : { activeIds: new Set<string>(), defaultDeckId: null };

    // Apply Note Type & Card Template updates
    const ntUpdates: { name?: string; css?: string; fieldsJson?: string; updatedAt: number } = {
      updatedAt: now,
    };
    if (name !== undefined) ntUpdates.name = updatedNoteType.name;
    if (css !== undefined) ntUpdates.css = updatedNoteType.css;
    if (fieldsChanged) ntUpdates.fieldsJson = JSON.stringify(updatedNoteType.fields);

    connection.db
      .update(noteTypes)
      .set(ntUpdates)
      .where(and(eq(noteTypes.collectionId, collectionId), eq(noteTypes.id, id)))
      .run();

    if (templatesInput !== undefined) {
      connection.db
        .delete(cardTemplates)
        .where(and(eq(cardTemplates.collectionId, collectionId), eq(cardTemplates.noteTypeId, id)))
        .run();
      insertCardTemplates(ctx, id, templatesInput);
    }

    const touchedIds = [id];

    // Apply Note field key migrations & sort field recomputations
    for (const update of noteFieldUpdates) {
      connection.db
        .update(notes)
        .set({
          fieldsJson: update.fieldsJson,
          sortFieldNormalized: update.sortFieldNormalized,
          updatedAt: now,
        })
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, update.noteId)))
        .run();
    }

    // Move confirmed Orphaned Cards to Trash with trashReason = "orphan"
    if (toOrphan.length > 0) {
      const orphanIds = toOrphan.map((entry) => entry.cardId);
      connection.db
        .update(cards)
        .set({ trashedAt: now, trashReason: "orphan", updatedAt: now })
        .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, orphanIds)))
        .run();
      touchedIds.push(...orphanIds);
    }

    // Reactivate matching trashed Orphaned Cards with FSRS Scheduling State intact
    for (const entry of toReactivate) {
      const nextDeckId = activeDeckIds.has(entry.deckId)
        ? entry.deckId
        : entry.deckOverrideId && activeDeckIds.has(entry.deckOverrideId)
          ? entry.deckOverrideId
          : resolveFallbackActiveDeckId(
              entry.siblingDeckIds,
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
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, entry.cardId)))
        .run();
      touchedIds.push(entry.cardId);
    }

    // Generate New Cards for newly generating templates/ordinals
    if (toCreate.length > 0) {
      let nextPosition = nextNewCardPosition(ctx);
      for (const entry of toCreate) {
        const resolvedDeckId =
          entry.deckOverrideId && activeDeckIds.has(entry.deckOverrideId)
            ? entry.deckOverrideId
            : resolveFallbackActiveDeckId(
                entry.siblingDeckIds,
                activeDeckIds,
                collectionDefaultDeckId,
              );
        const newCardId = randomUUID();
        const scheduling = createInitialSchedulingState(nextPosition);
        nextPosition += 1;

        connection.db
          .insert(cards)
          .values({
            id: newCardId,
            collectionId,
            noteId: entry.noteId,
            generationKey: entry.generationKey,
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

    return touchedIds;
  },

  "note_type.delete"({ connection, collectionId, now }, payload) {
    const { id } = payload;
    const target = connection.db
      .select({ id: noteTypes.id, builtInKind: noteTypes.builtInKind })
      .from(noteTypes)
      .where(and(eq(noteTypes.collectionId, collectionId), eq(noteTypes.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Note Type "${id}" not found.`);
    }

    // ADR-0005: block deleting a Note Type while ANY active OR trashed Note references it
    const referencingNote = connection.db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), eq(notes.noteTypeId, id)))
      .get();
    if (referencingNote) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Cannot delete Note Type while active or trashed Notes still reference it.",
      );
    }

    connection.db
      .delete(noteTypes)
      .where(and(eq(noteTypes.collectionId, collectionId), eq(noteTypes.id, id)))
      .run();

    // Record intentionally deleted built-in Note Type kind so seeding/backfill never resurrects it
    if (target.builtInKind) {
      const colRow = connection.db
        .select({ deletedBuiltinKindsJson: collections.deletedBuiltinKindsJson })
        .from(collections)
        .where(eq(collections.id, collectionId))
        .get();
      const parsed = parseJsonSafe<unknown>(colRow?.deletedBuiltinKindsJson ?? "[]", []);
      const nextKinds = new Set(
        Array.isArray(parsed)
          ? parsed.filter((item): item is string => typeof item === "string")
          : [],
      );
      nextKinds.add(target.builtInKind);
      connection.db
        .update(collections)
        .set({
          deletedBuiltinKindsJson: JSON.stringify([...nextKinds]),
          updatedAt: now,
        })
        .where(eq(collections.id, collectionId))
        .run();
    }

    return [id];
  },
};
