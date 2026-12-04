import type { CardTemplateInput, DomainCommand } from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import { cardTemplates, decks, noteTypes } from "../schema";
import { type CommandExecutionContext, CommandExecutionError } from "./shared";

export type NoteTypeCommand = Extract<
  DomainCommand,
  { type: "note_type.create" | "note_type.update" }
>;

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

export function applyNoteTypeCommand(
  ctx: CommandExecutionContext,
  command: NoteTypeCommand,
): string[] {
  const { connection, collectionId, now } = ctx;

  switch (command.type) {
    case "note_type.create": {
      const {
        id,
        name,
        kind,
        builtInKind,
        css,
        fields,
        cardTemplates: templatesInput,
      } = command.payload;
      const existing = connection.db
        .select({ id: noteTypes.id })
        .from(noteTypes)
        .where(eq(noteTypes.id, id))
        .get();
      if (existing) {
        throw new CommandExecutionError(
          "ENTITY_ALREADY_EXISTS",
          `Note Type "${id}" already exists.`,
        );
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
    }

    case "note_type.update": {
      const { id, name, css, fields, cardTemplates: templatesInput } = command.payload;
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
          .where(
            and(eq(cardTemplates.collectionId, collectionId), eq(cardTemplates.noteTypeId, id)),
          )
          .run();
        insertCardTemplates(ctx, id, templatesInput);
      }

      return [id];
    }
  }
}
