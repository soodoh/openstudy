import {
  imageOcclusionNoteFieldError,
  listCardsSync,
  sanitizeNoteFields,
} from "@openstudy/card-runtime";
import {
  canonicalizeTagKey,
  computeSortFieldNormalized,
  createInitialSchedulingState,
  isOfflineEditableField,
  mergeOfflineNoteTags,
  type NoteType,
  normalizeTagList,
} from "@openstudy/domain";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { computeBulkChangeNoteTypePlan, computeBulkFindReplacePlan } from "../bulk-previews";
import { applyCardReconciliation, planCollectionNoteCards } from "../card-reconciliation";
import { getNoteTypeById } from "../collection-queries";
import { findMissingNoteMediaAssetIds } from "../media-queries";
import { loadCollectionTagNamesByNoteId } from "../note-tag-queries";
import { noteEdit, openOfflineBase } from "../replica-history";
import { parseJsonSafe } from "../row-mappers";
import { cards, decks, notes, noteTags, tags } from "../schema";
import { runTrashChange, runTrashChanges } from "../trash-rows";
import { applyOfflineNoteAuthoring } from "./note-authoring";
import { applyPlannedNoteTypeConversion } from "./note-type-conversion";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  nextNewCardPosition,
  requireUnusedCardIds,
  schedulingColumns,
  upsertCollectionTag,
} from "./shared";

function validateImageOcclusionNoteFields(
  noteType: NoteType,
  fields: Readonly<Record<string, string>>,
): void {
  const error = imageOcclusionNoteFieldError(noteType, fields);
  if (error) throw new CommandExecutionError("INVARIANT_VIOLATION", error);
}

function syncNoteTags(
  ctx: CommandExecutionContext,
  noteId: string,
  rawTags: readonly string[],
): string[] {
  const { connection, collectionId } = ctx;
  const normalized = normalizeTagList(rawTags);
  connection.db
    .delete(noteTags)
    .where(and(eq(noteTags.collectionId, collectionId), eq(noteTags.noteId, noteId)))
    .run();

  const createdTagIds: string[] = [];
  for (const tagName of normalized) {
    const { id: tagId, created } = upsertCollectionTag(ctx, tagName);
    connection.db
      .insert(noteTags)
      .values({ collectionId, noteId, tagId })
      .onConflictDoNothing()
      .run();
    if (created) createdTagIds.push(tagId);
  }
  return createdTagIds;
}

function changedTagKeys(before: readonly string[], after: readonly string[]): string[] {
  const previous = new Set(before.map(canonicalizeTagKey).filter(Boolean));
  const next = new Set(after.map(canonicalizeTagKey).filter(Boolean));
  return [...previous]
    .filter((key) => !next.has(key))
    .concat([...next].filter((key) => !previous.has(key)));
}

function changedFieldNames(before: string, after: string): string[] {
  const previous = parseJsonSafe<Record<string, string>>(before, {});
  const next = parseJsonSafe<Record<string, string>>(after, {});
  const names = new Set([...Object.keys(previous), ...Object.keys(next)]);
  return [...names].filter((name) => previous[name] !== next[name]);
}

function loadActiveNote({ connection, collectionId }: CommandExecutionContext, id: string) {
  return connection.db
    .select()
    .from(notes)
    .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id), isNull(notes.trashedAt)))
    .get();
}

function editOfflineField(
  { connection, collectionId, now, recordReplicaChanges }: CommandExecutionContext,
  target: NonNullable<ReturnType<typeof loadActiveNote>>,
  { fieldName, value, before }: { fieldName: string; value: string; before?: string },
  fieldChangedOnInstance = false,
  resolution = false,
): string[] {
  const { id } = target;
  const noteType = getNoteTypeById(connection, collectionId, target.noteTypeId);
  const field = noteType?.fields.find(({ name }) => name === fieldName);
  const fields = parseJsonSafe<Record<string, string>>(target.fieldsJson, {});
  if (
    !noteType ||
    !field ||
    !isOfflineEditableField(field.kind) ||
    !Object.hasOwn(fields, fieldName)
  ) {
    throw new CommandExecutionError(
      "INVARIANT_VIOLATION",
      "This Note field cannot be edited offline.",
    );
  }
  const editedField = sanitizeNoteFields(noteType, { [fieldName]: value });
  const current = fields[fieldName];
  if (
    before !== undefined &&
    current !== editedField[fieldName] &&
    (fieldChangedOnInstance ||
      (current !== before &&
        current !== sanitizeNoteFields(noteType, { [fieldName]: before })[fieldName]))
  ) {
    throw new CommandExecutionError(
      "OFFLINE_NOTE_CONFLICT",
      "This Note field changed on the Instance.",
    );
  }
  const nextFields = { ...fields, ...editedField };
  const previousKeys = new Set(
    listCardsSync(noteType, { fields }).map(({ generationKey }) => generationKey),
  );
  const nextCards = listCardsSync(noteType, { fields: nextFields });
  if (
    nextCards.length !== previousKeys.size ||
    nextCards.some(({ generationKey }) => !previousKeys.has(generationKey))
  ) {
    throw new CommandExecutionError(
      "INVARIANT_VIOLATION",
      "This edit changes Card generation and must be made online.",
    );
  }
  connection.db
    .update(notes)
    .set({
      fieldsJson: JSON.stringify(nextFields),
      sortFieldNormalized: computeSortFieldNormalized(noteType.fields, nextFields),
      updatedAt: now,
    })
    .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
    .run();
  recordReplicaChanges({
    noteIds: [id],
    cardIds: [],
    tagIds: [],
    noteEdits:
      resolution || current !== editedField[fieldName]
        ? [noteEdit.values(id, { fields: [fieldName] })]
        : [],
  });
  return [id];
}

export const noteCommandHandlers: CommandHandlerMap<
  | "note.create"
  | "note.update"
  | "note.edit_field"
  | "note.offline_change"
  | "note.offline_author"
  | "note.trash"
  | "note.restore"
  | "note.bulk_update_tags"
  | "note.bulk_trash"
  | "note.bulk_change_note_type"
  | "note.bulk_find_replace"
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
    requireUnusedCardIds(
      connection,
      cardsInput.map((card) => card.id),
    );
    const noteType = getNoteTypeById(connection, collectionId, noteTypeId);
    if (!noteType) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        `Note Type "${noteTypeId}" not found in Collection.`,
      );
    }

    const sanitizedFields = sanitizeNoteFields(noteType, fields);
    validateImageOcclusionNoteFields(noteType, sanitizedFields);
    if (findMissingNoteMediaAssetIds(connection, collectionId, noteType, sanitizedFields).length) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "A Media Asset this Note references is not stored in the Collection.",
      );
    }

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

      if (!ctx.importNoteCardsOnly && providedKeys.size !== expectedKeys.size) {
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

    const sortFieldNormalized = computeSortFieldNormalized(noteType.fields, sanitizedFields);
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

    const tagIds = syncNoteTags(ctx, id, rawTags);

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

    ctx.recordReplicaChanges({
      noteIds: [id],
      cardIds: createdCardIds,
      tagIds,
      noteEdits: [
        noteEdit.values(id, {
          fields: Object.keys(sanitizedFields),
          tagKeys: changedTagKeys([], rawTags),
        }),
      ],
    });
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
        fieldsJson: notes.fieldsJson,
      })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
      .get();
    if (!existing) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Note "${id}" not found.`);
    }

    const touchedCardIds: string[] = [];
    const updates: {
      fieldsJson?: string;
      sortFieldNormalized?: string;
      updatedAt: number;
    } = { updatedAt: now };

    if (fields !== undefined || (ctx.importNoteCardsOnly && createCards?.length)) {
      const noteType = getNoteTypeById(connection, collectionId, existing.noteTypeId);
      const sanitizedFields =
        fields === undefined
          ? parseJsonSafe<Record<string, string>>(existing.fieldsJson, {})
          : noteType
            ? sanitizeNoteFields(noteType, fields)
            : fields;
      if (fields !== undefined) {
        if (noteType) {
          validateImageOcclusionNoteFields(noteType, sanitizedFields);
          // Only references this edit adds are checked, so keeping one never fails.
          const previous = {
            noteType,
            fields: parseJsonSafe<Record<string, string>>(existing.fieldsJson, {}),
          };
          if (
            findMissingNoteMediaAssetIds(
              connection,
              collectionId,
              noteType,
              sanitizedFields,
              previous,
            ).length
          ) {
            throw new CommandExecutionError(
              "INVARIANT_VIOLATION",
              "A Media Asset this Note references is not stored in the Collection.",
            );
          }
        }
        updates.fieldsJson = JSON.stringify(sanitizedFields);
        updates.sortFieldNormalized = computeSortFieldNormalized(
          noteType?.fields ?? [],
          sanitizedFields,
        );
      }

      const cardPlan = planCollectionNoteCards(
        ctx,
        noteType
          ? [
              {
                noteId: id,
                noteType,
                fields: sanitizedFields,
                noteActive: existing.trashedAt === null,
                preferredDeckId: defaultDeckId,
                createCards,
                // An import that only adds Cards neither orphans nor restores.
                createOnly: fields === undefined,
                restrictCreateToOverrides: ctx.importNoteCardsOnly === true,
              },
            ]
          : [],
      );
      touchedCardIds.push(
        ...applyCardReconciliation(ctx, cardPlan, {
          confirmOrphanCards,
          actionLabel: "Saving this Note",
          writeParents: () => {
            if (
              defaultDeckId !== undefined &&
              cardPlan.activeDecks !== null &&
              !cardPlan.activeDecks.activeIds.has(defaultDeckId)
            ) {
              throw new CommandExecutionError(
                "ENTITY_NOT_FOUND",
                `Active Home Deck "${defaultDeckId}" not found in Collection.`,
              );
            }
            connection.db
              .update(notes)
              .set(updates)
              .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
              .run();
          },
        }),
      );
    } else {
      connection.db
        .update(notes)
        .set(updates)
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
        .run();
    }

    const tagKeys =
      rawTags === undefined
        ? []
        : changedTagKeys(
            loadCollectionTagNamesByNoteId(connection, collectionId, [id]).get(id) ?? [],
            rawTags,
          );
    const tagIds = rawTags === undefined ? [] : syncNoteTags(ctx, id, rawTags);
    const changedFields =
      updates.fieldsJson === undefined
        ? []
        : changedFieldNames(existing.fieldsJson, updates.fieldsJson);
    ctx.recordReplicaChanges({
      noteIds: [id],
      cardIds: touchedCardIds,
      tagIds,
      noteEdits:
        changedFields.length || tagKeys.length
          ? [noteEdit.values(id, { fields: changedFields, tagKeys })]
          : [],
    });
    return [id, ...touchedCardIds];
  },

  "note.edit_field"(ctx, payload) {
    const target = loadActiveNote(ctx, payload.id);
    if (!target) throw new CommandExecutionError("ENTITY_NOT_FOUND", "Active Note not found.");
    return editOfflineField(ctx, target, payload);
  },

  "note.offline_author"(ctx, payload) {
    return applyOfflineNoteAuthoring(ctx, payload, noteCommandHandlers);
  },

  "note.offline_change"(ctx, { id, change, dependsOn, resolution }) {
    const { connection, collectionId, now, baseRevision, currentRevision } = ctx;
    if (resolution && baseRevision !== currentRevision) {
      throw new CommandExecutionError(
        "OFFLINE_NOTE_CONFLICT",
        "The Collection changed while resolving this Pending Change.",
      );
    }
    const base = openOfflineBase(ctx, dependsOn);
    const target = loadActiveNote(ctx, id);
    if (!target) {
      throw new CommandExecutionError(
        "OFFLINE_NOTE_CONFLICT",
        "This Note is no longer available on the Instance.",
      );
    }
    switch (change.kind) {
      case "field":
        if (base.noteTypeChangedExternally(id))
          throw new CommandExecutionError(
            "OFFLINE_NOTE_CONFLICT",
            "The Note Type changed on the Instance.",
          );
        return editOfflineField(
          ctx,
          target,
          change,
          base.fieldChangedExternally(id, change.fieldName),
          resolution,
        );
      case "tags": {
        const current =
          loadCollectionTagNamesByNoteId(connection, collectionId, [id]).get(id) ?? [];
        const merged = mergeOfflineNoteTags(current, change);
        const tagKeys = resolution
          ? [...new Set([...change.add, ...change.remove].map(canonicalizeTagKey))]
          : changedTagKeys(current, merged);
        if (tagKeys.some((key) => base.tagChangedExternally(id, key))) {
          throw new CommandExecutionError(
            "OFFLINE_NOTE_CONFLICT",
            "These Tags changed on the Instance.",
          );
        }
        const tagIds = syncNoteTags(ctx, id, merged);
        connection.db
          .update(notes)
          .set({ updatedAt: now })
          .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
          .run();
        ctx.recordReplicaChanges({
          noteIds: [id],
          cardIds: [],
          tagIds,
          // Record intent even for a convergent no-op; only real membership transitions are writers.
          noteEdits: [noteEdit.tags(id, tagKeys)],
        });
        return [id];
      }
      case "trash": {
        if (base.changedExternally("note", id)) {
          throw new CommandExecutionError(
            "OFFLINE_NOTE_CONFLICT",
            "This Note changed on the Instance before it could be moved to Trash.",
          );
        }
        return noteCommandHandlers["note.trash"](ctx, { id });
      }
    }
  },

  "note.trash"(ctx, { id }) {
    // A Note already in Trash is a no-op: it still returns `[id]` (like `card.trash`) but records
    // an empty replica change set, since no row was written.
    runTrashChange(ctx, { kind: "trash_note", id });
    return [id];
  },

  "note.restore"(ctx, { id, targetDeckId }) {
    const patch = runTrashChange(ctx, {
      kind: "restore_note",
      id,
      targetDeckId: targetDeckId ?? null,
    });
    return [id, ...patch.cards.map((card) => card.id)];
  },

  "note.bulk_update_tags"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { noteIds, addTags = [], removeTags = [] } = payload;

    const foundNotes = connection.db
      .select({ id: notes.id, trashedAt: notes.trashedAt })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, [...noteIds])))
      .all();

    if (foundNotes.length !== noteIds.length) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        "One or more selected Notes were not found in this Collection.",
      );
    }
    for (const noteRow of foundNotes) {
      if (noteRow.trashedAt !== null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Cannot update Tags for trashed Note "${noteRow.id}".`,
        );
      }
    }

    const before = loadCollectionTagNamesByNoteId(connection, collectionId, noteIds);
    const normalizedToAdd = normalizeTagList(addTags);
    const removeKeys = normalizeTagList(removeTags).map((tag) => canonicalizeTagKey(tag));

    // Resolve Tag IDs to add
    const addedTags = normalizedToAdd.map((tagName) => upsertCollectionTag(ctx, tagName));
    const addTagIds = addedTags.map(({ id }) => id);

    // Resolve Tag IDs to remove (case-insensitive via nameNormalized)
    const removeTagIds =
      removeKeys.length > 0
        ? connection.db
            .select({ id: tags.id })
            .from(tags)
            .where(
              and(eq(tags.collectionId, collectionId), inArray(tags.nameNormalized, removeKeys)),
            )
            .all()
            .map((t) => t.id)
        : [];

    if (removeTagIds.length > 0) {
      connection.db
        .delete(noteTags)
        .where(
          and(
            eq(noteTags.collectionId, collectionId),
            inArray(noteTags.noteId, [...noteIds]),
            inArray(noteTags.tagId, removeTagIds),
          ),
        )
        .run();
    }

    for (const noteId of noteIds) {
      for (const tagId of addTagIds) {
        connection.db
          .insert(noteTags)
          .values({ collectionId, noteId, tagId })
          .onConflictDoNothing()
          .run();
      }
    }

    connection.db
      .update(notes)
      .set({ updatedAt: now })
      .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, [...noteIds])))
      .run();

    ctx.recordReplicaChanges({
      noteIds,
      cardIds: [],
      tagIds: addedTags.filter(({ created }) => created).map(({ id }) => id),
      noteEdits: noteIds.flatMap((id) => {
        const current = before.get(id) ?? [];
        const tagKeys = changedTagKeys(
          current,
          mergeOfflineNoteTags(current, { add: normalizedToAdd, remove: removeKeys }),
        );
        return tagKeys.length ? [noteEdit.values(id, { tagKeys })] : [];
      }),
    });
    return [...noteIds];
  },

  "note.bulk_trash"(ctx, payload) {
    const { connection, collectionId } = ctx;
    const { noteIds } = payload;
    const foundNotes = connection.db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, [...noteIds])))
      .all();

    if (foundNotes.length !== noteIds.length) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        "One or more selected Notes were not found in this Collection.",
      );
    }

    // Each Note is planned exactly as `note.trash` plans it, so a Note already in Trash and its
    // Cards are left alone and record no replica change.
    runTrashChanges(
      ctx,
      noteIds.map((id) => ({ kind: "trash_note", id })),
    );
    return [...noteIds];
  },

  "note.bulk_change_note_type"(ctx, payload) {
    const { connection, collectionId } = ctx;
    const { noteIds, targetNoteTypeId, fieldMapping, templateMapping, confirmOrphanCards } =
      payload;

    const computed = computeBulkChangeNoteTypePlan(connection, collectionId, {
      noteIds,
      targetNoteTypeId,
      fieldMapping,
      templateMapping,
    });
    if (!computed.ok) {
      throw new CommandExecutionError(computed.code, computed.message);
    }

    return applyPlannedNoteTypeConversion(ctx, computed.plan, confirmOrphanCards);
  },

  "note.bulk_find_replace"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { noteIds, find, replace, fieldName, useRegex, caseSensitive, confirmOrphanCards } =
      payload;

    const computed = computeBulkFindReplacePlan(connection, collectionId, {
      noteIds,
      find,
      replace,
      fieldName,
      useRegex,
      caseSensitive,
    });
    if (!computed.ok) {
      throw new CommandExecutionError(computed.code, computed.message);
    }

    const { plan } = computed;
    const updatedNoteIds: string[] = [];
    const touchedCardIds = applyCardReconciliation(ctx, plan.cardPlan, {
      confirmOrphanCards,
      actionLabel: "Applying Find & Replace",
      writeParents: () => {
        for (const update of plan.noteUpdates) {
          connection.db
            .update(notes)
            .set({
              fieldsJson: update.fieldsJson,
              sortFieldNormalized: update.sortFieldNormalized,
              updatedAt: now,
            })
            .where(and(eq(notes.collectionId, collectionId), eq(notes.id, update.noteId)))
            .run();
          updatedNoteIds.push(update.noteId);
        }
      },
    });

    ctx.recordReplicaChanges({
      noteIds: updatedNoteIds,
      cardIds: touchedCardIds,
      tagIds: [],
      noteEdits: plan.noteUpdates.flatMap(({ noteId, previousFieldsJson, fieldsJson }) => {
        const fields = changedFieldNames(previousFieldsJson, fieldsJson);
        return fields.length ? [noteEdit.values(noteId, { fields })] : [];
      }),
    });
    return [...updatedNoteIds, ...touchedCardIds];
  },
};
