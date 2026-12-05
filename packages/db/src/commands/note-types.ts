import type { CardTemplateInput } from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import { cardTemplates, decks, notes, noteTypes } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
} from "./shared";

function assertTemplateDeckOverridesExist(
  ctx: CommandExecutionContext,
  templatesInput: readonly CardTemplateInput[],
): void {
  const { connection, collectionId } = ctx;
  for (const tpl of templatesInput) {
    if (tpl.deckOverrideId !== null) {
      const overrideDeck = connection.db
        .select({ id: decks.id })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, tpl.deckOverrideId)))
        .get();
      if (!overrideDeck) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Deck override "${tpl.deckOverrideId}" not found in Collection.`,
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
    const { id, name, css, fields, cardTemplates: templatesInput } = payload;
    const target = connection.db
      .select({ id: noteTypes.id })
      .from(noteTypes)
      .where(and(eq(noteTypes.collectionId, collectionId), eq(noteTypes.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Note Type "${id}" not found.`);
    }

    const updates: { name?: string; css?: string; fieldsJson?: string; updatedAt: number } = {
      updatedAt: now,
    };
    if (name !== undefined) updates.name = name.trim();
    if (css !== undefined) updates.css = css;
    if (fields !== undefined) updates.fieldsJson = JSON.stringify(fields);

    connection.db
      .update(noteTypes)
      .set(updates)
      .where(and(eq(noteTypes.collectionId, collectionId), eq(noteTypes.id, id)))
      .run();

    if (templatesInput !== undefined) {
      assertTemplateDeckOverridesExist(ctx, templatesInput);
      connection.db
        .delete(cardTemplates)
        .where(and(eq(cardTemplates.collectionId, collectionId), eq(cardTemplates.noteTypeId, id)))
        .run();
      insertCardTemplates(ctx, id, templatesInput);
    }

    return [id];
  },

  "note_type.delete"({ connection, collectionId }, payload) {
    const { id } = payload;
    const target = connection.db
      .select({ id: noteTypes.id })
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

    return [id];
  },
};
