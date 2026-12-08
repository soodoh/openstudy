import {
  planConversionCardChanges,
  planNoteCards,
  sanitizeNoteFields,
} from "@openstudy/card-runtime";
import {
  type AuthoredCardTransition,
  isOfflineAuthorableNoteType,
  type OfflineNoteAuthoring,
} from "@openstudy/domain";
import { and, eq, inArray } from "drizzle-orm";
import { computeBulkChangeNoteTypePlan } from "../bulk-previews";
import { getNoteTypeById } from "../collection-queries";
import { type ReplicaHistoryChange, readReplicaHistory } from "../collection-sync";
import { findMissingNoteMediaAssetIds } from "../media-queries";
import { parseJsonSafe } from "../row-mappers";
import { cards, notes } from "../schema";
import { applyPlannedNoteTypeConversion } from "./note-type-conversion";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  loadActiveDeckSet,
  requireUnusedCardIds,
  requireVerifiedDependencies,
} from "./shared";

function generationConflict(): never {
  throw new CommandExecutionError(
    "OFFLINE_NOTE_CONFLICT",
    "The Note or its Card generation inputs changed on the Instance.",
  );
}

function loadNoteCards({ connection, collectionId }: CommandExecutionContext, noteId: string) {
  return connection.db
    .select({
      id: cards.id,
      generationKey: cards.generationKey,
      deckId: cards.deckId,
      trashedAt: cards.trashedAt,
      trashReason: cards.trashReason,
    })
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), eq(cards.noteId, noteId)))
    .all();
}

/**
 * The saved Card changes must be exactly what the Instance plans from its current rows: the
 * same new Cards (by generation key, with the same Home Deck) and the same transitions (by Card
 * ID). Order is irrelevant, so changes saved by older browsers still compare equal.
 */
function requirePlannedCardChanges(
  planned: {
    readonly create: readonly { readonly generationKey: string; readonly deckId: string | null }[];
    readonly transitions: readonly AuthoredCardTransition[];
  },
  { cards: created, transitions }: OfflineNoteAuthoring,
) {
  const createdByKey = new Map(created.map((card) => [card.generationKey, card]));
  const transitionsById = new Map(transitions.map((card) => [card.id, card]));
  if (
    planned.create.length !== created.length ||
    createdByKey.size !== created.length ||
    planned.create.some(
      ({ generationKey, deckId }) => createdByKey.get(generationKey)?.deckId !== deckId,
    ) ||
    planned.transitions.length !== transitions.length ||
    transitionsById.size !== transitions.length ||
    planned.transitions.some((card) => {
      const saved = transitionsById.get(card.id);
      return (
        !saved ||
        saved.generationKey !== card.generationKey ||
        saved.deckId !== card.deckId ||
        saved.trashed !== card.trashed ||
        saved.trashReason !== card.trashReason
      );
    })
  )
    generationConflict();
}

function applyOfflineConversion(
  ctx: CommandExecutionContext,
  payload: OfflineNoteAuthoring,
  intent: Extract<OfflineNoteAuthoring["intent"], { kind: "convert" }>,
  before: ReturnType<typeof loadNoteCards>,
) {
  const { id, noteTypeId, fields, cards: created } = payload;
  const { connection, collectionId } = ctx;
  const computed = computeBulkChangeNoteTypePlan(connection, collectionId, {
    noteIds: [id],
    targetNoteTypeId: noteTypeId,
    ...intent,
  });
  if (
    !computed.ok ||
    computed.plan.sourceNoteType.id !== intent.sourceNoteTypeId ||
    !isOfflineAuthorableNoteType(computed.plan.sourceNoteType.kind)
  )
    generationConflict();
  const { plan } = computed;
  const remapped = parseJsonSafe<Record<string, string>>(
    plan.noteUpdates[0]?.fieldsJson ?? null,
    {},
  );
  if (
    Object.keys(remapped).length !== Object.keys(fields).length ||
    Object.entries(remapped).some(
      ([key, value]) => !Object.hasOwn(fields, key) || fields[key] !== value,
    )
  )
    generationConflict();
  requirePlannedCardChanges(
    planConversionCardChanges(plan, before, loadActiveDeckSet(ctx)),
    payload,
  );
  const ids = new Map(created.map((card) => [card.generationKey, card.id]));
  requireUnusedCardIds(connection, [...ids.values()]);
  return applyPlannedNoteTypeConversion(
    ctx,
    plan,
    true,
    (key) => ids.get(key) ?? generationConflict(),
  );
}

// Conversion maps fields and Cards, but never writes Tags.
function isIndependentTagChange(change: ReplicaHistoryChange, noteId: string): boolean {
  if (change.commandType === "note.bulk_update_tags") return true;
  // A Review can change Scheduling State and add a Tag, but not Card generation.
  if (
    change.cardIds.length &&
    change.commandType !== "review.record" &&
    change.commandType !== "review.offline_rate"
  )
    return false;
  const edit = change.noteEdits?.find(({ id }) => id === noteId);
  return Boolean(
    edit && !edit.noteTypeChanged && !edit.fields.length && (edit.tagsOnly || edit.tagKeys.length),
  );
}

/**
 * A verified upload receipt is not enough: unused-media cleanup may have collected the file while
 * this change was held. Never write a reference the Note did not already have to a missing asset.
 */
function requireReferencedMediaAssets(
  { connection, collectionId }: CommandExecutionContext,
  type: NonNullable<ReturnType<typeof getNoteTypeById>>,
  fields: Readonly<Record<string, string>>,
  existing: { readonly noteTypeId: string; readonly fieldsJson: string } | undefined,
) {
  const previousType = existing && getNoteTypeById(connection, collectionId, existing.noteTypeId);
  const previous =
    existing && previousType
      ? {
          noteType: previousType,
          fields: parseJsonSafe<Record<string, string>>(existing.fieldsJson, {}),
        }
      : undefined;
  if (findMissingNoteMediaAssetIds(connection, collectionId, type, fields, previous).length) {
    throw new CommandExecutionError(
      "OFFLINE_DEPENDENCY_UNVERIFIED",
      "A Media Asset this Note references is no longer on the Instance.",
    );
  }
}

/**
 * Apply the existing online commands after checking the saved Card changes against the
 * Instance's own plan; any difference rejects the whole change before anything is written.
 */
export function applyOfflineNoteAuthoring(
  ctx: CommandExecutionContext,
  payload: OfflineNoteAuthoring,
  commands: CommandHandlerMap<"note.create" | "note.update">,
): string[] {
  const { connection, collectionId, baseRevision, currentRevision } = ctx;
  const {
    id,
    noteTypeId,
    noteTypeUpdatedAt,
    fields,
    tags,
    cards: created,
    intent,
    dependsOn,
  } = payload;
  const history =
    baseRevision === null
      ? null
      : readReplicaHistory(connection, collectionId, baseRevision, currentRevision);
  if (!history)
    throw new CommandExecutionError(
      "STALE_BASE_REVISION",
      "The offline Collection checkpoint is no longer valid.",
    );
  requireVerifiedDependencies(ctx, dependsOn);
  const dependencies = new Set(dependsOn);
  if (
    history.changes.some(
      (change) =>
        change.noteIds.includes(id) &&
        !(intent.kind === "convert" && isIndependentTagChange(change, id)) &&
        !(
          dependencies.has(change.operationId) &&
          [
            "note.offline_author",
            "note.offline_change",
            "note.edit_field",
            "review.offline_rate",
            "trash.offline_change",
          ].includes(change.commandType)
        ),
    )
  )
    generationConflict();

  const type = getNoteTypeById(connection, collectionId, noteTypeId);
  if (!type || type.updatedAt !== noteTypeUpdatedAt || !isOfflineAuthorableNoteType(type.kind))
    generationConflict();
  const existing = connection.db
    .select({
      collectionId: notes.collectionId,
      noteTypeId: notes.noteTypeId,
      trashedAt: notes.trashedAt,
      fieldsJson: notes.fieldsJson,
    })
    .from(notes)
    .where(eq(notes.id, id))
    .get();
  requireReferencedMediaAssets(ctx, type, fields, existing);
  if (
    created.length &&
    connection.db
      .select({ id: cards.id })
      .from(cards)
      .where(
        inArray(
          cards.id,
          created.map(({ id }) => id),
        ),
      )
      .get()
  )
    generationConflict();
  const before = intent.kind === "create" ? [] : loadNoteCards(ctx, id);
  if (intent.kind === "convert") return applyOfflineConversion(ctx, payload, intent, before);
  const decks = loadActiveDeckSet(ctx);
  if (!decks.activeIds.has(intent.deckId)) generationConflict();
  const plan = planNoteCards({
    noteId: id,
    noteType: type,
    fields: sanitizeNoteFields(type, fields),
    existingCards: before,
    noteActive: true,
    decks,
    preferredDeckId: intent.deckId,
  });
  requirePlannedCardChanges(
    {
      create: plan.create.map(({ spec, deckId }) => ({
        generationKey: spec.generationKey,
        deckId,
      })),
      transitions: plan.transitions,
    },
    payload,
  );

  if (intent.kind === "create") {
    if (existing || !created.length) generationConflict();
    return commands["note.create"](ctx, { id, noteTypeId, fields, tags, cards: created });
  }
  if (
    !existing ||
    existing.collectionId !== collectionId ||
    existing.trashedAt !== null ||
    existing.noteTypeId !== noteTypeId
  )
    generationConflict();
  return commands["note.update"](ctx, {
    id,
    fields,
    tags,
    defaultDeckId: intent.deckId,
    createCards: created,
    confirmOrphanCards: true,
  });
}
