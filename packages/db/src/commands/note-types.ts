import { sanitizeNoteFields } from "@openstudy/card-runtime";
import {
  type CardTemplateInput,
  computeSortFieldNormalized,
  type NoteFieldDefinition,
  type NoteType,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import {
  applyCardReconciliation,
  type NoteCardReconciliationTarget,
  planCollectionNoteCards,
} from "../card-reconciliation";
import { getNoteTypeById } from "../collection-queries";
import { parseJsonSafe } from "../row-mappers";
import { cardTemplates, collections, decks, notes, noteTypes } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
} from "./shared";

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

    const noteFieldUpdates: Array<{
      readonly noteId: string;
      readonly fieldsJson: string;
      readonly sortFieldNormalized: string;
    }> = [];
    const cardTargets: NoteCardReconciliationTarget[] = [];

    for (const noteRow of noteRows) {
      const rawFields = parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {});
      const effectiveFields = fieldsChanged
        ? migrateNoteFieldsForUpdatedSchema(previousNoteType.fields, updatedNoteType, rawFields)
        : rawFields;

      if (fieldsChanged) {
        const nextFieldsJson = JSON.stringify(effectiveFields);
        const nextSortField = computeSortFieldNormalized(updatedNoteType.fields, effectiveFields);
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
      if (noteRow.trashedAt !== null) {
        continue;
      }

      // Orphan names come from the previous Note Type so removed templates keep theirs.
      cardTargets.push({
        noteId: noteRow.id,
        noteType: updatedNoteType,
        fields: effectiveFields,
        noteActive: true,
        orphanLabelNoteType: previousNoteType,
      });
    }

    const cardPlan = planCollectionNoteCards(ctx, cardTargets);
    const touchedCardIds = applyCardReconciliation(ctx, cardPlan, {
      confirmOrphanCards,
      actionLabel: "Saving this Note Type",
      writeParents: () => {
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
            .where(
              and(eq(cardTemplates.collectionId, collectionId), eq(cardTemplates.noteTypeId, id)),
            )
            .run();
          insertCardTemplates(ctx, id, templatesInput);
        }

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
      },
    });

    return [id, ...touchedCardIds];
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
