import { createHash, randomUUID } from "node:crypto";
import { listStandardCards, sanitizeNoteFields } from "@openstudy/card-runtime";
import {
  createInitialSchedulingState,
  type DomainCommand,
  type DomainCommandEnvelope,
  type DomainCommandErrorCode,
  type DomainCommandReceipt,
  type DomainCommandResult,
  type NoteFieldDefinition,
  normalizeDeckSegment,
  normalizeSortField,
  normalizeTagList,
  type ReviewStateBeforeSnapshot,
  type SchedulingState,
  validateDomainCommandEnvelope,
  wouldCreateDeckCycle,
} from "@openstudy/domain";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { getNoteTypeById } from "./collection-queries";
import {
  attempts,
  cards,
  cardTemplates,
  collections,
  commandReceipts,
  deckPresets,
  decks,
  notes,
  noteTags,
  noteTypes,
  reviews,
  tags,
} from "./schema";

export interface ExecuteCommandOptions {
  /** When set, verifies that envelope.collectionId is owned by this authenticated User. */
  readonly actorUserId?: string;
  readonly now?: number;
}

class CommandExecutionError extends Error {
  readonly code: DomainCommandErrorCode;

  constructor(code: DomainCommandErrorCode, message: string) {
    super(message);
    this.name = "CommandExecutionError";
    this.code = code;
  }
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryVal]) => entryVal !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([key, entryVal]) => `${JSON.stringify(key)}:${canonicalStringify(entryVal)}`)
    .join(",")}}`;
}

function hashCommandPayload(envelope: DomainCommandEnvelope): string {
  const canonical = canonicalStringify({
    schemaVersion: envelope.schemaVersion,
    command: envelope.command,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function schedulingColumns(scheduling: SchedulingState) {
  return {
    state: scheduling.state,
    dueAt: scheduling.dueAt,
    dueDay: scheduling.dueDay,
    newPosition: scheduling.newPosition,
    stepIndex: scheduling.stepIndex,
    stability: scheduling.stability,
    difficulty: scheduling.difficulty,
    reps: scheduling.reps,
    lapses: scheduling.lapses,
    scheduledDays: scheduling.scheduledDays,
    lastReviewAt: scheduling.lastReviewAt,
    lastReviewStudyDay: scheduling.lastReviewStudyDay,
    suspended: scheduling.suspended,
    buriedUntilDay: scheduling.buriedUntilDay,
    buryKind: scheduling.buryKind,
    filteredDeckId: scheduling.filteredDeckId,
    filteredOrder: scheduling.filteredOrder,
    filteredCramDueAt: scheduling.filteredCramDueAt,
  };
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

function upsertCollectionTag(
  connection: OpenStudyDatabase,
  collectionId: string,
  normalizedTagName: string,
  now: number,
): string {
  const nameNormalized = normalizedTagName.toLowerCase();
  const existing = connection.db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.collectionId, collectionId), eq(tags.nameNormalized, nameNormalized)))
    .get();
  if (existing) {
    return existing.id;
  }
  const tagId = randomUUID();
  connection.db
    .insert(tags)
    .values({
      id: tagId,
      collectionId,
      name: normalizedTagName,
      nameNormalized,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return tagId;
}

function syncNoteTags(
  connection: OpenStudyDatabase,
  collectionId: string,
  noteId: string,
  rawTags: readonly string[],
  now: number,
): void {
  const normalized = normalizeTagList(rawTags);
  connection.db
    .delete(noteTags)
    .where(and(eq(noteTags.collectionId, collectionId), eq(noteTags.noteId, noteId)))
    .run();

  for (const tagName of normalized) {
    const tagId = upsertCollectionTag(connection, collectionId, tagName, now);
    connection.db
      .insert(noteTags)
      .values({ collectionId, noteId, tagId })
      .onConflictDoNothing()
      .run();
  }
}

function nextNewCardPosition(connection: OpenStudyDatabase, collectionId: string): number {
  const row = connection.db
    .select({ maxPos: sql<number | null>`max(${cards.newPosition})` })
    .from(cards)
    .where(eq(cards.collectionId, collectionId))
    .get();
  return (row?.maxPos ?? -1) + 1;
}

function collectDeckSubtreeIds(
  connection: OpenStudyDatabase,
  collectionId: string,
  rootDeckId: string,
): string[] {
  const allDecks = connection.db
    .select({ id: decks.id, parentDeckId: decks.parentDeckId })
    .from(decks)
    .where(eq(decks.collectionId, collectionId))
    .all();

  const childrenByParent = new Map<string, string[]>();
  for (const deck of allDecks) {
    if (deck.parentDeckId) {
      const list = childrenByParent.get(deck.parentDeckId);
      if (list) {
        list.push(deck.id);
      } else {
        childrenByParent.set(deck.parentDeckId, [deck.id]);
      }
    }
  }

  const visited = new Set<string>([rootDeckId]);
  const queue = [rootDeckId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return [...visited];
}

function applyCommand(
  connection: OpenStudyDatabase,
  collectionId: string,
  command: DomainCommand,
  now: number,
): string[] {
  switch (command.type) {
    case "collection.update_preferences": {
      const updates: { timezone?: string; dayRolloverHour?: number; updatedAt: number } = {
        updatedAt: now,
      };
      if (command.payload.timezone !== undefined) {
        updates.timezone = command.payload.timezone;
      }
      if (command.payload.dayRolloverHour !== undefined) {
        updates.dayRolloverHour = command.payload.dayRolloverHour;
      }
      connection.db.update(collections).set(updates).where(eq(collections.id, collectionId)).run();
      return [collectionId];
    }

    case "deck_preset.create": {
      const { id, name, config } = command.payload;
      const existing = connection.db
        .select({ id: deckPresets.id })
        .from(deckPresets)
        .where(eq(deckPresets.id, id))
        .get();
      if (existing) {
        throw new CommandExecutionError(
          "ENTITY_ALREADY_EXISTS",
          `Deck Preset "${id}" already exists.`,
        );
      }
      connection.db
        .insert(deckPresets)
        .values({
          id,
          collectionId,
          name: name.trim(),
          isDefault: false,
          configJson: JSON.stringify(config),
          createdAt: now,
          updatedAt: now,
        })
        .run();
      return [id];
    }

    case "deck_preset.update": {
      const { id, name, config } = command.payload;
      const existing = connection.db
        .select({ id: deckPresets.id })
        .from(deckPresets)
        .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
        .get();
      if (!existing) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck Preset "${id}" not found.`);
      }
      const updates: { name?: string; configJson?: string; updatedAt: number } = { updatedAt: now };
      if (name !== undefined) {
        updates.name = name.trim();
      }
      if (config !== undefined) {
        updates.configJson = JSON.stringify(config);
      }
      connection.db
        .update(deckPresets)
        .set(updates)
        .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
        .run();
      return [id];
    }

    case "deck_preset.delete": {
      const { id } = command.payload;
      const target = connection.db
        .select({ id: deckPresets.id, isDefault: deckPresets.isDefault })
        .from(deckPresets)
        .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck Preset "${id}" not found.`);
      }
      if (target.isDefault) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Cannot delete the Collection's Default Deck Preset.",
        );
      }

      const defaultPreset = connection.db
        .select({ id: deckPresets.id })
        .from(deckPresets)
        .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.isDefault, true)))
        .get();
      if (!defaultPreset) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Collection is missing its Default Deck Preset.",
        );
      }

      // Reassign any Decks using this preset to the Collection's Default preset
      connection.db
        .update(decks)
        .set({ presetId: defaultPreset.id, updatedAt: now })
        .where(and(eq(decks.collectionId, collectionId), eq(decks.presetId, id)))
        .run();

      connection.db
        .delete(deckPresets)
        .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
        .run();

      return [id];
    }

    case "deck.create": {
      const { id, parentDeckId, name, presetId, overrides } = command.payload;
      const normalizedName = normalizeDeckSegment(name);
      if (!normalizedName) {
        throw new CommandExecutionError("INVALID_COMMAND", "Invalid Deck name.");
      }
      const existing = connection.db
        .select({ id: decks.id })
        .from(decks)
        .where(eq(decks.id, id))
        .get();
      if (existing) {
        throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Deck "${id}" already exists.`);
      }
      const preset = connection.db
        .select({ id: deckPresets.id })
        .from(deckPresets)
        .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, presetId)))
        .get();
      if (!preset) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Deck Preset "${presetId}" not found in Collection.`,
        );
      }
      if (parentDeckId !== null) {
        const parent = connection.db
          .select({ id: decks.id, trashedAt: decks.trashedAt })
          .from(decks)
          .where(and(eq(decks.collectionId, collectionId), eq(decks.id, parentDeckId)))
          .get();
        if (!parent) {
          throw new CommandExecutionError(
            "ENTITY_NOT_FOUND",
            `Parent Deck "${parentDeckId}" not found in Collection.`,
          );
        }
        if (parent.trashedAt !== null) {
          throw new CommandExecutionError(
            "INVARIANT_VIOLATION",
            "Cannot create a subdeck under a trashed Deck.",
          );
        }
      }

      connection.db
        .insert(decks)
        .values({
          id,
          collectionId,
          parentDeckId,
          name: normalizedName,
          presetId,
          isDefault: false,
          overridesJson: JSON.stringify(overrides ?? {}),
          trashedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      return [id];
    }

    case "deck.rename": {
      const { id, name } = command.payload;
      const normalizedName = normalizeDeckSegment(name);
      if (!normalizedName) {
        throw new CommandExecutionError("INVALID_COMMAND", "Invalid Deck name.");
      }
      const target = connection.db
        .select({ id: decks.id })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
      }
      connection.db
        .update(decks)
        .set({ name: normalizedName, updatedAt: now })
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .run();
      return [id];
    }

    case "deck.move": {
      const { id, parentDeckId } = command.payload;
      const allDecks = connection.db
        .select({ id: decks.id, parentDeckId: decks.parentDeckId, trashedAt: decks.trashedAt })
        .from(decks)
        .where(eq(decks.collectionId, collectionId))
        .all();

      const byId = new Map(allDecks.map((d) => [d.id, d]));
      if (!byId.has(id)) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
      }
      if (parentDeckId !== null) {
        const parent = byId.get(parentDeckId);
        if (!parent) {
          throw new CommandExecutionError(
            "ENTITY_NOT_FOUND",
            `Parent Deck "${parentDeckId}" not found in Collection.`,
          );
        }
        if (parent.trashedAt !== null) {
          throw new CommandExecutionError(
            "INVARIANT_VIOLATION",
            "Cannot move a Deck under a trashed Deck.",
          );
        }
      }
      if (wouldCreateDeckCycle(id, parentDeckId, byId)) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Moving a Deck under itself or one of its descendants would create a cycle.",
        );
      }

      connection.db
        .update(decks)
        .set({ parentDeckId, updatedAt: now })
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .run();
      return [id];
    }

    case "deck.update": {
      const { id, presetId, overrides } = command.payload;
      const target = connection.db
        .select({ id: decks.id })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
      }
      const updates: { presetId?: string; overridesJson?: string; updatedAt: number } = {
        updatedAt: now,
      };
      if (presetId !== undefined) {
        const preset = connection.db
          .select({ id: deckPresets.id })
          .from(deckPresets)
          .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, presetId)))
          .get();
        if (!preset) {
          throw new CommandExecutionError(
            "ENTITY_NOT_FOUND",
            `Deck Preset "${presetId}" not found in Collection.`,
          );
        }
        updates.presetId = presetId;
      }
      if (overrides !== undefined) {
        updates.overridesJson = JSON.stringify(overrides);
      }
      connection.db
        .update(decks)
        .set(updates)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .run();
      return [id];
    }

    case "deck.trash": {
      const { id } = command.payload;
      const target = connection.db
        .select({ id: decks.id, isDefault: decks.isDefault })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
      }
      if (target.isDefault) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Cannot trash the Collection's Default Deck.",
        );
      }

      const subtreeIds = collectDeckSubtreeIds(connection, collectionId, id);
      const defaultInSubtree = connection.db
        .select({ id: decks.id })
        .from(decks)
        .where(
          and(
            eq(decks.collectionId, collectionId),
            eq(decks.isDefault, true),
            inArray(decks.id, subtreeIds),
          ),
        )
        .get();
      if (defaultInSubtree) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Cannot trash a Deck subtree containing the Default Deck.",
        );
      }

      connection.db
        .update(decks)
        .set({ trashedAt: now, updatedAt: now })
        .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, subtreeIds)))
        .run();

      const affectedCards = connection.db
        .select({ id: cards.id, noteId: cards.noteId })
        .from(cards)
        .where(
          and(
            eq(cards.collectionId, collectionId),
            inArray(cards.deckId, subtreeIds),
            isNull(cards.trashedAt),
          ),
        )
        .all();

      if (affectedCards.length > 0) {
        connection.db
          .update(cards)
          .set({ trashedAt: now, updatedAt: now })
          .where(
            and(
              eq(cards.collectionId, collectionId),
              inArray(
                cards.id,
                affectedCards.map((c) => c.id),
              ),
            ),
          )
          .run();

        // ADR-0005: keep Notes active when surviving sibling Cards exist outside the trashed subtree
        const affectedNoteIds = [...new Set(affectedCards.map((c) => c.noteId))];
        for (const noteId of affectedNoteIds) {
          const survivingSibling = connection.db
            .select({ id: cards.id })
            .from(cards)
            .where(
              and(
                eq(cards.collectionId, collectionId),
                eq(cards.noteId, noteId),
                isNull(cards.trashedAt),
              ),
            )
            .get();
          if (!survivingSibling) {
            connection.db
              .update(notes)
              .set({ trashedAt: now, updatedAt: now })
              .where(and(eq(notes.collectionId, collectionId), eq(notes.id, noteId)))
              .run();
          }
        }
      }

      return subtreeIds;
    }

    case "deck.restore": {
      const { id } = command.payload;
      const target = connection.db
        .select({ id: decks.id, parentDeckId: decks.parentDeckId })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
      }

      let nextParentId = target.parentDeckId;
      if (nextParentId !== null) {
        const parent = connection.db
          .select({ trashedAt: decks.trashedAt })
          .from(decks)
          .where(and(eq(decks.collectionId, collectionId), eq(decks.id, nextParentId)))
          .get();
        if (!parent || parent.trashedAt !== null) {
          nextParentId = null;
        }
      }

      const subtreeIds = collectDeckSubtreeIds(connection, collectionId, id);
      connection.db
        .update(decks)
        .set({ trashedAt: null, updatedAt: now })
        .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, subtreeIds)))
        .run();

      if (nextParentId !== target.parentDeckId) {
        connection.db
          .update(decks)
          .set({ parentDeckId: nextParentId, updatedAt: now })
          .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
          .run();
      }

      return subtreeIds;
    }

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

      for (const tpl of templatesInput) {
        connection.db
          .insert(cardTemplates)
          .values({
            id: tpl.id,
            collectionId,
            noteTypeId: id,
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
        connection.db
          .delete(cardTemplates)
          .where(
            and(eq(cardTemplates.collectionId, collectionId), eq(cardTemplates.noteTypeId, id)),
          )
          .run();
        for (const tpl of templatesInput) {
          connection.db
            .insert(cardTemplates)
            .values({
              id: tpl.id,
              collectionId,
              noteTypeId: id,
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

      return [id];
    }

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

      syncNoteTags(connection, collectionId, id, rawTags, now);

      let nextPosition = nextNewCardPosition(connection, collectionId);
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
        syncNoteTags(connection, collectionId, id, rawTags, now);
      }

      const touchedIds = [id];

      if (createCards && createCards.length > 0) {
        let nextPosition = nextNewCardPosition(connection, collectionId);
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

    case "card.update_scheduling": {
      const { id, deckId, scheduling } = command.payload;
      const target = connection.db
        .select({ id: cards.id })
        .from(cards)
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Card "${id}" not found.`);
      }
      if (deckId !== undefined) {
        const deck = connection.db
          .select({ id: decks.id, trashedAt: decks.trashedAt })
          .from(decks)
          .where(and(eq(decks.collectionId, collectionId), eq(decks.id, deckId)))
          .get();
        if (!deck || deck.trashedAt !== null) {
          throw new CommandExecutionError(
            "ENTITY_NOT_FOUND",
            `Active Home Deck "${deckId}" not found in Collection.`,
          );
        }
      }

      connection.db
        .update(cards)
        .set({
          ...(deckId !== undefined ? { deckId } : {}),
          ...schedulingColumns(scheduling),
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
        .run();
      return [id];
    }

    case "card.batch_update_scheduling": {
      const touchedIds: string[] = [];
      for (const update of command.payload.updates) {
        const target = connection.db
          .select({ id: cards.id })
          .from(cards)
          .where(and(eq(cards.collectionId, collectionId), eq(cards.id, update.id)))
          .get();
        if (!target) {
          throw new CommandExecutionError("ENTITY_NOT_FOUND", `Card "${update.id}" not found.`);
        }
        connection.db
          .update(cards)
          .set({
            ...schedulingColumns(update.scheduling),
            updatedAt: now,
          })
          .where(and(eq(cards.collectionId, collectionId), eq(cards.id, update.id)))
          .run();
        touchedIds.push(update.id);
      }
      return touchedIds;
    }

    case "attempt.create": {
      const { id, cardId, seed, submittedAnswer, gradingResult, createdAt } = command.payload;
      const existing = connection.db
        .select({ id: attempts.id })
        .from(attempts)
        .where(eq(attempts.id, id))
        .get();
      if (existing) {
        throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Attempt "${id}" already exists.`);
      }
      const card = connection.db
        .select({ id: cards.id })
        .from(cards)
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
        .get();
      if (!card) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Card "${cardId}" not found.`);
      }

      connection.db
        .insert(attempts)
        .values({
          id,
          collectionId,
          cardId,
          seed,
          submittedAnswer,
          gradingResultJson: JSON.stringify(gradingResult),
          createdAt: createdAt ?? now,
        })
        .run();
      return [id];
    }

    case "review.record": {
      const {
        id,
        cardId,
        attemptId,
        reviewedAt,
        studyDay,
        kind,
        rating,
        durationMs,
        cardStateBefore,
        scheduledDaysBefore,
        elapsedDays,
        stateBefore,
        nextScheduling,
        burySiblings,
        addLeechTagToNote,
      } = command.payload;

      const existing = connection.db
        .select({ id: reviews.id })
        .from(reviews)
        .where(eq(reviews.id, id))
        .get();
      if (existing) {
        throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Review "${id}" already exists.`);
      }

      const card = connection.db
        .select({ id: cards.id, noteId: cards.noteId, trashedAt: cards.trashedAt })
        .from(cards)
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
        .get();
      if (!card || card.trashedAt !== null) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Active Card "${cardId}" not found.`);
      }

      if (attemptId !== null) {
        const attemptRow = connection.db
          .select({ id: attempts.id, cardId: attempts.cardId })
          .from(attempts)
          .where(and(eq(attempts.collectionId, collectionId), eq(attempts.id, attemptId)))
          .get();
        if (!attemptRow) {
          throw new CommandExecutionError(
            "ENTITY_NOT_FOUND",
            `Attempt "${attemptId}" not found in Collection.`,
          );
        }
        if (attemptRow.cardId !== cardId) {
          throw new CommandExecutionError(
            "INVARIANT_VIOLATION",
            `Attempt "${attemptId}" does not belong to Card "${cardId}".`,
          );
        }
      }

      // 1. Insert immutable append-only Review
      connection.db
        .insert(reviews)
        .values({
          id,
          collectionId,
          cardId,
          attemptId,
          reviewedAt,
          studyDay,
          kind,
          rating,
          durationMs,
          cardStateBefore,
          scheduledDaysBefore,
          elapsedDays,
          undoneAt: null,
          stateBeforeJson: JSON.stringify(stateBefore),
        })
        .run();

      // 2. Update Card Scheduling State
      connection.db
        .update(cards)
        .set({
          ...schedulingColumns(nextScheduling),
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
        .run();

      // 3. Optionally bury eligible Sibling Cards of the same Note
      if (burySiblings && burySiblings.cardIds.length > 0) {
        connection.db
          .update(cards)
          .set({
            buriedUntilDay: burySiblings.untilDay,
            buryKind: "sibling",
            updatedAt: now,
          })
          .where(
            and(
              eq(cards.collectionId, collectionId),
              eq(cards.noteId, card.noteId),
              inArray(cards.id, [...burySiblings.cardIds]),
            ),
          )
          .run();
      }

      // 4. Optionally attach idempotent `leech` Tag to the Card's Note
      if (addLeechTagToNote) {
        const leechTagId = upsertCollectionTag(connection, collectionId, "leech", now);
        connection.db
          .insert(noteTags)
          .values({
            collectionId,
            noteId: card.noteId,
            tagId: leechTagId,
          })
          .onConflictDoNothing()
          .run();
      }

      return [id, cardId];
    }

    case "review.undo": {
      const { reviewId, undoneAt } = command.payload;
      const reviewRow = connection.db
        .select()
        .from(reviews)
        .where(and(eq(reviews.collectionId, collectionId), eq(reviews.id, reviewId)))
        .get();
      if (!reviewRow) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Review "${reviewId}" not found.`);
      }
      if (reviewRow.undoneAt !== null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Review "${reviewId}" has already been undone.`,
        );
      }

      let snapshot: ReviewStateBeforeSnapshot;
      try {
        snapshot = JSON.parse(reviewRow.stateBeforeJson) as ReviewStateBeforeSnapshot;
      } catch {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Review "${reviewId}" has an unreadable stateBefore snapshot.`,
        );
      }

      const effectiveUndoneAt = undoneAt ?? now;

      // Soft-retract Review (never hard-delete per ADR-0007 & ADR-0014)
      connection.db
        .update(reviews)
        .set({ undoneAt: effectiveUndoneAt })
        .where(and(eq(reviews.collectionId, collectionId), eq(reviews.id, reviewId)))
        .run();

      const touchedIds = [reviewId];

      if (reviewRow.cardId !== null) {
        const cardRow = connection.db
          .select({ id: cards.id, noteId: cards.noteId })
          .from(cards)
          .where(and(eq(cards.collectionId, collectionId), eq(cards.id, reviewRow.cardId)))
          .get();

        if (cardRow) {
          connection.db
            .update(cards)
            .set({
              ...schedulingColumns(snapshot.scheduling),
              updatedAt: now,
            })
            .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardRow.id)))
            .run();
          touchedIds.push(cardRow.id);

          if (snapshot.buriedSiblingIds.length > 0) {
            connection.db
              .update(cards)
              .set({
                buriedUntilDay: null,
                buryKind: null,
                updatedAt: now,
              })
              .where(
                and(
                  eq(cards.collectionId, collectionId),
                  eq(cards.noteId, cardRow.noteId),
                  eq(cards.buryKind, "sibling"),
                  inArray(cards.id, [...snapshot.buriedSiblingIds]),
                ),
              )
              .run();
          }

          if (snapshot.addedLeechTag) {
            const leechTag = connection.db
              .select({ id: tags.id })
              .from(tags)
              .where(and(eq(tags.collectionId, collectionId), eq(tags.nameNormalized, "leech")))
              .get();
            if (leechTag) {
              connection.db
                .delete(noteTags)
                .where(
                  and(
                    eq(noteTags.collectionId, collectionId),
                    eq(noteTags.noteId, cardRow.noteId),
                    eq(noteTags.tagId, leechTag.id),
                  ),
                )
                .run();
            }
          }
        }
      }

      return touchedIds;
    }
  }
}

/**
 * Executes a Collection-scoped domain command atomically in SQLite with:
 * - idempotent receipt replay by (collectionId, operationId)
 * - payload-hash conflict detection on mismatched retries
 * - optional optimistic baseRevision checking
 * - monotonic per-Collection revision increment & receipt ledger persistence
 */
export function executeCollectionCommand(
  connection: OpenStudyDatabase,
  envelope: DomainCommandEnvelope,
  options?: ExecuteCommandOptions,
): DomainCommandResult {
  const validated = validateDomainCommandEnvelope(envelope);
  if (!validated.ok) {
    const firstIssue = validated.issues[0];
    return {
      ok: false,
      code: "INVALID_COMMAND",
      message: firstIssue
        ? `Invalid command at ${firstIssue.path}: ${firstIssue.message}`
        : "Invalid domain command.",
    };
  }

  const payloadHash = hashCommandPayload(envelope);
  const now = options?.now ?? Date.now();
  const baseRevision = envelope.baseRevision ?? null;

  const runTx = connection.sqlite.transaction((): DomainCommandResult => {
    const col = connection.db
      .select({
        id: collections.id,
        userId: collections.userId,
        revision: collections.revision,
      })
      .from(collections)
      .where(eq(collections.id, envelope.collectionId))
      .get();

    if (!col) {
      return {
        ok: false,
        code: "COLLECTION_NOT_FOUND",
        message: `Collection "${envelope.collectionId}" not found.`,
      };
    }

    if (options?.actorUserId !== undefined && col.userId !== options.actorUserId) {
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "You do not have access to this Collection.",
      };
    }

    // 1. Check receipt ledger BEFORE baseRevision so legitimate retries after commit replay cleanly
    const existingReceipt = connection.db
      .select()
      .from(commandReceipts)
      .where(
        and(
          eq(commandReceipts.collectionId, col.id),
          eq(commandReceipts.operationId, envelope.operationId),
        ),
      )
      .get();

    if (existingReceipt) {
      if (existingReceipt.payloadHash !== payloadHash) {
        return {
          ok: false,
          code: "IDEMPOTENCY_CONFLICT",
          message: `Operation ID "${envelope.operationId}" was already used with a different command payload.`,
          currentRevision: col.revision,
        };
      }

      const saved = JSON.parse(existingReceipt.resultJson) as DomainCommandReceipt;
      return {
        ok: true,
        receipt: {
          ...saved,
          replayed: true,
        },
      };
    }

    // 2. Check optional optimistic baseRevision
    if (baseRevision !== null && baseRevision !== col.revision) {
      return {
        ok: false,
        code: "STALE_BASE_REVISION",
        message: `Expected Collection revision ${baseRevision}, but current revision is ${col.revision}.`,
        currentRevision: col.revision,
      };
    }

    // 3. Apply mutation atomically
    const entityIds = applyCommand(connection, col.id, envelope.command, now);

    // 4. Advance monotonic Collection revision & record receipt
    const resultingRevision = col.revision + 1;
    connection.db
      .update(collections)
      .set({ revision: resultingRevision, updatedAt: now })
      .where(eq(collections.id, col.id))
      .run();

    const receipt: DomainCommandReceipt = {
      operationId: envelope.operationId,
      collectionId: col.id,
      commandType: envelope.command.type,
      baseRevision,
      resultingRevision,
      appliedAt: now,
      entityIds,
      replayed: false,
    };

    connection.db
      .insert(commandReceipts)
      .values({
        collectionId: col.id,
        operationId: envelope.operationId,
        commandType: envelope.command.type,
        commandSchemaVersion: envelope.schemaVersion,
        baseRevision,
        resultingRevision,
        payloadHash,
        resultJson: JSON.stringify(receipt),
        appliedAt: now,
      })
      .run();

    return { ok: true, receipt };
  });

  try {
    return runTx.immediate();
  } catch (error) {
    if (error instanceof CommandExecutionError) {
      const current = connection.db
        .select({ revision: collections.revision })
        .from(collections)
        .where(eq(collections.id, envelope.collectionId))
        .get();
      return {
        ok: false,
        code: error.code,
        message: error.message,
        ...(current ? { currentRevision: current.revision } : {}),
      };
    }
    throw error;
  }
}
