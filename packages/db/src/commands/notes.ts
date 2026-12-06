import { randomUUID } from "node:crypto";
import {
  listCardsSync,
  resolveCardTemplateName,
  sanitizeNoteFields,
} from "@openstudy/card-runtime";
import {
  applyFindReplaceToNoteFields,
  type CreateCardInput,
  canonicalizeTagKey,
  compileFindReplacePattern,
  createInitialSchedulingState,
  isOfflineEditableField,
  mergeOfflineNoteTags,
  type NoteType,
  type NoteTypeKind,
  normalizeTagList,
  type OrphanedCardImpactEntry,
  parseImageOcclusionPayload,
} from "@openstudy/domain";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { computeBulkChangeNoteTypePlan } from "../bulk-previews";
import { getNoteTypeById } from "../collection-queries";
import { readReplicaHistory } from "../collection-sync";
import { loadCollectionTagNamesByNoteId } from "../note-tag-queries";
import { parseJsonSafe } from "../row-mappers";
import { cards, commandReceipts, decks, notes, noteTags, tags } from "../schema";
import { registerCommandHandlers } from "./registry";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  loadActiveDeckSet,
  nextNewCardPosition,
  resolveFallbackActiveDeckId,
  resolveSortFieldNormalized,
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
      sortFieldNormalized: resolveSortFieldNormalized(noteType.fields, nextFields),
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
        ? [{ id, fields: [fieldName], tagKeys: [] }]
        : [],
  });
  return [id];
}

const noteCommandHandlers: CommandHandlerMap<
  | "note.create"
  | "note.update"
  | "note.edit_field"
  | "note.offline_change"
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
        if (noteType) validateImageOcclusionNoteFields(noteType, sanitizedFields);
        updates.fieldsJson = JSON.stringify(sanitizedFields);
        updates.sortFieldNormalized = resolveSortFieldNormalized(
          noteType?.fields ?? [],
          sanitizedFields,
        );
      }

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
        const toOrphan =
          fields === undefined
            ? []
            : existingCards.filter(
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
          touchedCardIds.push(...orphanIds);
        }

        // 3. Seamlessly reactivate previously Orphaned Cards whose generationKey has returned
        //    (preserving FSRS Scheduling State completely intact; only when Note itself is active)
        if (existing.trashedAt === null) {
          const toReactivate =
            fields === undefined
              ? []
              : existingCards.filter(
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
            touchedCardIds.push(card.id);
          }

          // 4. Create newly generated Cards for generationKeys that have never existed on this Note
          const callerCreateByKey = new Map<string, CreateCardInput>();
          for (const item of createCards ?? []) {
            callerCreateByKey.set(item.generationKey, item);
          }

          const toCreateSpecs = expectedSpecs.filter(
            (spec) =>
              !existingByKey.has(spec.generationKey) &&
              (!ctx.importNoteCardsOnly || callerCreateByKey.has(spec.generationKey)),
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
              touchedCardIds.push(newCardId);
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
        changedFields.length || tagKeys.length ? [{ id, fields: changedFields, tagKeys }] : [],
    });
    return [id, ...touchedCardIds];
  },

  "note.edit_field"(ctx, payload) {
    const target = loadActiveNote(ctx, payload.id);
    if (!target) throw new CommandExecutionError("ENTITY_NOT_FOUND", "Active Note not found.");
    return editOfflineField(ctx, target, payload);
  },

  "note.offline_change"(ctx, { id, change, dependsOn, resolution }) {
    const { connection, collectionId, now, baseRevision, currentRevision } = ctx;
    if (resolution && baseRevision !== currentRevision) {
      throw new CommandExecutionError(
        "OFFLINE_NOTE_CONFLICT",
        "The Collection changed while resolving this Pending Change.",
      );
    }
    const history =
      baseRevision === null
        ? null
        : readReplicaHistory(connection, collectionId, baseRevision, currentRevision);
    if (!history) {
      throw new CommandExecutionError(
        "STALE_BASE_REVISION",
        "The offline Collection checkpoint is no longer valid.",
      );
    }
    if (dependsOn.length > 0) {
      const verified = connection.db
        .select({ id: commandReceipts.operationId })
        .from(commandReceipts)
        .where(
          and(
            eq(commandReceipts.collectionId, collectionId),
            inArray(commandReceipts.operationId, dependsOn),
          ),
        )
        .all();
      if (verified.length !== dependsOn.length) {
        throw new CommandExecutionError(
          "OFFLINE_DEPENDENCY_UNVERIFIED",
          "A required Pending Change has not been verified.",
        );
      }
    }
    const target = loadActiveNote(ctx, id);
    if (!target) {
      throw new CommandExecutionError(
        "OFFLINE_NOTE_CONFLICT",
        "This Note is no longer available on the Instance.",
      );
    }
    // Only verified offline changes to this Note can account for its local base.
    // An ordinary Instance write is concurrent even if its receipt ID was supplied.
    const prerequisites = new Set(dependsOn);
    const fieldWriters = new Map<string, boolean>();
    const tagWriters = new Map<string, boolean>();
    let concurrentNoteChange = false;
    for (const { operationId, commandType, noteIds, noteEdits } of history.changes) {
      if (!noteIds.includes(id)) continue;
      const external = !(
        prerequisites.has(operationId) &&
        (commandType === "note.offline_change" || commandType === "note.edit_field")
      );
      if (external) concurrentNoteChange = true;
      // A verified dependency accounts for a value only if it actually changed
      // that field/Tag (or the User explicitly confirmed the current value).
      const touch = noteEdits?.find((entry) => entry.id === id);
      for (const field of touch?.fields ?? []) fieldWriters.set(field, external);
      for (const key of touch?.tagKeys ?? []) tagWriters.set(key, external);
    }
    switch (change.kind) {
      case "field":
        return editOfflineField(
          ctx,
          target,
          change,
          fieldWriters.get(change.fieldName),
          resolution,
        );
      case "tags": {
        const current =
          loadCollectionTagNamesByNoteId(connection, collectionId, [id]).get(id) ?? [];
        const merged = mergeOfflineNoteTags(current, change);
        const tagKeys = resolution
          ? [...new Set([...change.add, ...change.remove].map(canonicalizeTagKey))]
          : changedTagKeys(current, merged);
        if (tagKeys.some((key) => tagWriters.get(key))) {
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
          noteEdits: tagKeys.length ? [{ id, fields: [], tagKeys }] : [],
        });
        return [id];
      }
      case "trash": {
        if (concurrentNoteChange) {
          throw new CommandExecutionError(
            "OFFLINE_NOTE_CONFLICT",
            "This Note changed on the Instance before it could be moved to Trash.",
          );
        }
        return noteCommandHandlers["note.trash"](ctx, { id });
      }
    }
  },

  "note.trash"({ connection, collectionId, now, recordReplicaChanges }, payload) {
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
    const trashedCards = connection.db
      .update(cards)
      .set({ trashedAt: now, trashReason: "note", updatedAt: now })
      .where(
        and(eq(cards.collectionId, collectionId), eq(cards.noteId, id), isNull(cards.trashedAt)),
      )
      .returning({ id: cards.id })
      .all();
    recordReplicaChanges({
      noteIds: [id],
      cardIds: trashedCards.map((card) => card.id),
      tagIds: [],
    });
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
        return tagKeys.length ? [{ id, fields: [], tagKeys }] : [];
      }),
    });
    return [...noteIds];
  },

  "note.bulk_trash"({ connection, collectionId, now, recordReplicaChanges }, payload) {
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

    connection.db
      .update(notes)
      .set({ trashedAt: now, updatedAt: now })
      .where(
        and(
          eq(notes.collectionId, collectionId),
          inArray(notes.id, [...noteIds]),
          isNull(notes.trashedAt),
        ),
      )
      .run();

    // Only stamp currently active Cards with trashReason = "note"; preserve already-orphaned Cards
    const trashedCards = connection.db
      .update(cards)
      .set({ trashedAt: now, trashReason: "note", updatedAt: now })
      .where(
        and(
          eq(cards.collectionId, collectionId),
          inArray(cards.noteId, [...noteIds]),
          isNull(cards.trashedAt),
        ),
      )
      .returning({ id: cards.id })
      .all();
    recordReplicaChanges({ noteIds, cardIds: trashedCards.map(({ id }) => id), tagIds: [] });
    return [...noteIds];
  },

  "note.bulk_change_note_type"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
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

    const { plan } = computed;
    if (plan.orphanedCards.length > 0 && confirmOrphanCards !== true) {
      throw new CommandExecutionError(
        "ORPHAN_CONFIRMATION_REQUIRED",
        `Changing Note Type will move ${plan.orphanedCards.length} Orphaned ${plan.orphanedCards.length === 1 ? "Card" : "Cards"} to Trash. Confirm to proceed.`,
        {
          kind: "orphan_cards_confirmation_required",
          affectedCards: plan.orphanedCards,
          affectedCount: plan.orphanedCards.length,
        },
      );
    }

    const touchedIds: string[] = [...noteIds];

    // 1. Update Note Type & remapped sanitized fields on all Notes
    for (const update of plan.noteUpdates) {
      connection.db
        .update(notes)
        .set({
          noteTypeId: targetNoteTypeId,
          fieldsJson: update.fieldsJson,
          sortFieldNormalized: update.sortFieldNormalized,
          updatedAt: now,
        })
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, update.noteId)))
        .run();
    }

    // 2. Disambiguate any already-trashed Cards whose generationKey collides with target keys
    for (const collision of plan.trashedCollisions) {
      connection.db
        .update(cards)
        .set({
          generationKey: `trashed:${collision.previousGenerationKey}:${collision.cardId}`,
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, collision.cardId)))
        .run();
    }

    // 3. Move confirmed Orphaned Cards to Trash (and disambiguate if their old key collides with a migrated/new key)
    if (plan.orphanedCards.length > 0) {
      const claimedKeysByNote = new Map<string, Set<string>>();
      for (const m of plan.cardMigrations) {
        const set = claimedKeysByNote.get(m.noteId) ?? new Set<string>();
        set.add(m.nextGenerationKey);
        claimedKeysByNote.set(m.noteId, set);
      }
      for (const c of plan.newCards) {
        const set = claimedKeysByNote.get(c.noteId) ?? new Set<string>();
        set.add(c.generationKey);
        claimedKeysByNote.set(c.noteId, set);
      }

      for (const orphan of plan.orphanedCards) {
        const collides = claimedKeysByNote.get(orphan.noteId)?.has(orphan.generationKey) ?? false;
        connection.db
          .update(cards)
          .set({
            ...(collides
              ? { generationKey: `orphan:${orphan.generationKey}:${orphan.cardId}` }
              : {}),
            trashedAt: now,
            trashReason: "orphan",
            updatedAt: now,
          })
          .where(and(eq(cards.collectionId, collectionId), eq(cards.id, orphan.cardId)))
          .run();
        touchedIds.push(orphan.cardId);
      }
    }

    // 4. Two-phase re-key for migrated active Cards so swaps never trip UNIQUE(noteId, generationKey)
    const rekeyedMigrations = plan.cardMigrations.filter(
      (m) => m.previousGenerationKey !== m.nextGenerationKey,
    );
    for (const migration of rekeyedMigrations) {
      connection.db
        .update(cards)
        .set({
          generationKey: `__migrate__:${migration.cardId}`,
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, migration.cardId)))
        .run();
    }
    for (const migration of rekeyedMigrations) {
      connection.db
        .update(cards)
        .set({
          generationKey: migration.nextGenerationKey,
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, migration.cardId)))
        .run();
      touchedIds.push(migration.cardId);
    }

    // 5. Create newly generated Cards for unmapped target templates/ordinals
    if (plan.newCards.length > 0) {
      const { activeIds: activeDeckIds, defaultDeckId: collectionDefaultDeckId } =
        loadActiveDeckSet(ctx);
      let nextPosition = nextNewCardPosition(ctx);
      for (const item of plan.newCards) {
        const resolvedDeckId =
          item.deckOverrideId && activeDeckIds.has(item.deckOverrideId)
            ? item.deckOverrideId
            : resolveFallbackActiveDeckId(
                undefined,
                item.siblingDeckIds,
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
            noteId: item.noteId,
            generationKey: item.generationKey,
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

  "note.bulk_find_replace"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { noteIds, find, replace, fieldName, useRegex, caseSensitive, confirmOrphanCards } =
      payload;

    const compiledRes = compileFindReplacePattern({ find, useRegex, caseSensitive });
    if (!compiledRes.ok) {
      throw new CommandExecutionError("INVARIANT_VIOLATION", compiledRes.error);
    }

    const noteRows = connection.db
      .select({
        id: notes.id,
        noteTypeId: notes.noteTypeId,
        fieldsJson: notes.fieldsJson,
        trashedAt: notes.trashedAt,
      })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, [...noteIds])))
      .all();

    if (noteRows.length !== noteIds.length) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        "One or more selected Notes were not found in this Collection.",
      );
    }
    for (const row of noteRows) {
      if (row.trashedAt !== null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Cannot run Find & Replace on trashed Note "${row.id}".`,
        );
      }
    }

    const noteTypeCache = new Map<string, NoteType>();
    const allCardRows = connection.db
      .select({
        id: cards.id,
        noteId: cards.noteId,
        generationKey: cards.generationKey,
        deckId: cards.deckId,
        trashedAt: cards.trashedAt,
        trashReason: cards.trashReason,
      })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.noteId, [...noteIds])))
      .all();

    const cardsByNoteId = new Map<string, typeof allCardRows>();
    for (const cardRow of allCardRows) {
      const list = cardsByNoteId.get(cardRow.noteId);
      if (list) {
        list.push(cardRow);
      } else {
        cardsByNoteId.set(cardRow.noteId, [cardRow]);
      }
    }

    const plannedNoteUpdates: Array<{
      readonly noteId: string;
      readonly fieldsJson: string;
      readonly sortFieldNormalized: string;
    }> = [];
    const plannedOrphans: OrphanedCardImpactEntry[] = [];
    const plannedReactivations: Array<{
      readonly cardId: string;
      readonly deckId: string;
      readonly siblingDeckIds: readonly string[];
    }> = [];
    const plannedCreations: Array<{
      readonly noteId: string;
      readonly generationKey: string;
      readonly deckOverrideId: string | null;
      readonly siblingDeckIds: readonly string[];
    }> = [];

    for (const noteRow of noteRows) {
      let noteType = noteTypeCache.get(noteRow.noteTypeId);
      if (!noteType) {
        const loaded = getNoteTypeById(connection, collectionId, noteRow.noteTypeId);
        if (loaded) {
          noteType = loaded;
          noteTypeCache.set(noteRow.noteTypeId, loaded);
        }
      }
      if (!noteType) {
        continue;
      }

      const rawFields = parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {});
      const applied = applyFindReplaceToNoteFields({
        fields: rawFields,
        fieldDefinitions: noteType.fields,
        compiled: compiledRes.pattern,
        replace,
        fieldName,
      });

      if (!applied.changed) {
        continue;
      }

      const sanitizedFields = sanitizeNoteFields(noteType, applied.nextFields);
      validateImageOcclusionNoteFields(noteType, sanitizedFields);
      const nextFieldsJson = JSON.stringify(sanitizedFields);
      const nextSortField = resolveSortFieldNormalized(noteType.fields, sanitizedFields);

      plannedNoteUpdates.push({
        noteId: noteRow.id,
        fieldsJson: nextFieldsJson,
        sortFieldNormalized: nextSortField,
      });

      const kind: NoteTypeKind = noteType.kind;
      switch (kind) {
        case "standard":
        case "cloze":
        case "image_occlusion": {
          const expectedSpecs = listCardsSync(noteType, { fields: sanitizedFields });
          const expectedByKey = new Map(expectedSpecs.map((spec) => [spec.generationKey, spec]));
          const existingCards = cardsByNoteId.get(noteRow.id) ?? [];
          const existingByKey = new Map(existingCards.map((c) => [c.generationKey, c]));
          const siblingDeckIds = existingCards
            .filter((c) => c.trashedAt === null)
            .map((c) => c.deckId);

          for (const card of existingCards) {
            if (card.trashedAt === null && !expectedByKey.has(card.generationKey)) {
              plannedOrphans.push({
                cardId: card.id,
                noteId: noteRow.id,
                generationKey: card.generationKey,
                templateName: resolveCardTemplateName(noteType, card.generationKey),
                deckId: card.deckId,
              });
            } else if (
              card.trashedAt !== null &&
              card.trashReason === "orphan" &&
              expectedByKey.has(card.generationKey)
            ) {
              plannedReactivations.push({
                cardId: card.id,
                deckId: card.deckId,
                siblingDeckIds,
              });
            }
          }

          for (const spec of expectedSpecs) {
            if (!existingByKey.has(spec.generationKey)) {
              plannedCreations.push({
                noteId: noteRow.id,
                generationKey: spec.generationKey,
                deckOverrideId: spec.deckOverrideId,
                siblingDeckIds,
              });
            }
          }
          break;
        }
        case "programmable":
          break;
        default: {
          const exhaustive: never = kind;
          throw new Error(`Unhandled NoteTypeKind: ${String(exhaustive)}`);
        }
      }
    }

    if (plannedOrphans.length > 0 && confirmOrphanCards !== true) {
      throw new CommandExecutionError(
        "ORPHAN_CONFIRMATION_REQUIRED",
        `Applying Find & Replace will move ${plannedOrphans.length} Orphaned ${plannedOrphans.length === 1 ? "Card" : "Cards"} to Trash. Confirm to proceed.`,
        {
          kind: "orphan_cards_confirmation_required",
          affectedCards: plannedOrphans,
          affectedCount: plannedOrphans.length,
        },
      );
    }

    const touchedIds: string[] = [];

    for (const update of plannedNoteUpdates) {
      connection.db
        .update(notes)
        .set({
          fieldsJson: update.fieldsJson,
          sortFieldNormalized: update.sortFieldNormalized,
          updatedAt: now,
        })
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, update.noteId)))
        .run();
      touchedIds.push(update.noteId);
    }

    if (plannedOrphans.length > 0) {
      const orphanIds = plannedOrphans.map((o) => o.cardId);
      connection.db
        .update(cards)
        .set({ trashedAt: now, trashReason: "orphan", updatedAt: now })
        .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, orphanIds)))
        .run();
      touchedIds.push(...orphanIds);
    }

    if (plannedReactivations.length > 0 || plannedCreations.length > 0) {
      const { activeIds: activeDeckIds, defaultDeckId: collectionDefaultDeckId } =
        loadActiveDeckSet(ctx);

      for (const reactivate of plannedReactivations) {
        const nextDeckId = activeDeckIds.has(reactivate.deckId)
          ? reactivate.deckId
          : resolveFallbackActiveDeckId(
              undefined,
              reactivate.siblingDeckIds,
              activeDeckIds,
              collectionDefaultDeckId,
            );
        connection.db
          .update(cards)
          .set({ trashedAt: null, trashReason: null, deckId: nextDeckId, updatedAt: now })
          .where(and(eq(cards.collectionId, collectionId), eq(cards.id, reactivate.cardId)))
          .run();
        touchedIds.push(reactivate.cardId);
      }

      if (plannedCreations.length > 0) {
        let nextPosition = nextNewCardPosition(ctx);
        for (const creation of plannedCreations) {
          const resolvedDeckId =
            creation.deckOverrideId && activeDeckIds.has(creation.deckOverrideId)
              ? creation.deckOverrideId
              : resolveFallbackActiveDeckId(
                  undefined,
                  creation.siblingDeckIds,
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
              noteId: creation.noteId,
              generationKey: creation.generationKey,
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

    return touchedIds;
  },
};

export const noteCommands = registerCommandHandlers(noteCommandHandlers, {
  "note.create": "online",
  "note.update": "online",
  "note.edit_field": "offline-exact",
  "note.offline_change": "offline-merge",
  "note.trash": "online",
  "note.restore": "online",
  "note.bulk_update_tags": "online",
  "note.bulk_trash": "online",
  "note.bulk_change_note_type": "online",
  "note.bulk_find_replace": "online",
});
