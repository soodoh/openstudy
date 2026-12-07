import {
  activeCardDeckOverride,
  extractMediaAssetIdsFromNote,
  listCardsSync,
  reconcileNoteCards,
  sanitizeNoteFields,
} from "@openstudy/card-runtime";
import {
  type AuthoredCard,
  type AuthoredCardTransition,
  isOfflineAuthorableNoteType,
  type OfflineNoteAuthoring,
} from "@openstudy/domain";
import { and, eq, inArray } from "drizzle-orm";
import { computeBulkChangeNoteTypePlan } from "../bulk-previews";
import { getNoteTypeById } from "../collection-queries";
import { type ReplicaHistoryChange, readReplicaHistory } from "../collection-sync";
import { parseJsonSafe } from "../row-mappers";
import { cards, commandReceipts, mediaAssets, notes } from "../schema";
import { applyPlannedNoteTypeConversion } from "./note-type-conversion";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  loadActiveDeckSet,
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

function sameCard(a: AuthoredCard, b: AuthoredCard) {
  return a.id === b.id && a.generationKey === b.generationKey && a.deckId === b.deckId;
}

function assertCardImpact(
  ctx: CommandExecutionContext,
  payload: OfflineNoteAuthoring,
  before: ReturnType<typeof loadNoteCards>,
) {
  const beforeById = new Map(before.map((card) => [card.id, card]));
  const after = loadNoteCards(ctx, payload.id);
  const additions = after.filter(({ id }) => !beforeById.has(id));
  const created = new Map(payload.cards.map((card) => [card.id, card]));
  if (
    additions.length !== created.size ||
    additions.some((card) => {
      const intended = created.get(card.id);
      return !intended || !sameCard(card, intended) || card.trashedAt !== null;
    })
  )
    generationConflict();
  const changed = after.filter((card) => {
    const previous = beforeById.get(card.id);
    return (
      previous &&
      (!sameCard(previous, card) ||
        previous.trashedAt !== card.trashedAt ||
        previous.trashReason !== card.trashReason)
    );
  });
  const expected = new Map<string, AuthoredCardTransition>(
    payload.transitions.map((card) => [card.id, card]),
  );
  if (
    changed.length !== expected.size ||
    changed.some((card) => {
      const transition = expected.get(card.id);
      return (
        !transition ||
        !sameCard(card, transition) ||
        card.trashReason !== transition.trashReason ||
        (card.trashedAt !== null) !== transition.trashed
      );
    })
  )
    generationConflict();
}

function applyOfflineConversion(
  ctx: CommandExecutionContext,
  payload: OfflineNoteAuthoring,
  intent: Extract<OfflineNoteAuthoring["intent"], { kind: "convert" }>,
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
  const ids = new Map(created.map((card) => [card.generationKey, card.id]));
  if (
    plan.newCards.length !== ids.size ||
    plan.newCards.some(({ generationKey }) => !ids.has(generationKey))
  )
    generationConflict();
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
  const before = new Set<string>();
  const previousType = existing && getNoteTypeById(connection, collectionId, existing.noteTypeId);
  if (existing && previousType) {
    const previous = parseJsonSafe<Record<string, string>>(existing.fieldsJson, {});
    for (const assetId of extractMediaAssetIdsFromNote(previousType, previous)) before.add(assetId);
  }
  const added = [...extractMediaAssetIdsFromNote(type, fields)].filter((id) => !before.has(id));
  if (!added.length) return;
  const stored = connection.db
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.collectionId, collectionId), inArray(mediaAssets.id, added)))
    .all();
  if (stored.length !== added.length) {
    throw new CommandExecutionError(
      "OFFLINE_DEPENDENCY_UNVERIFIED",
      "A Media Asset this Note references is no longer on the Instance.",
    );
  }
}

/** Apply the existing online commands, rejecting the whole transaction if their impact differs. */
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
  const dependencies = new Set(dependsOn);
  if (
    dependencies.size &&
    connection.db
      .select({ id: commandReceipts.operationId })
      .from(commandReceipts)
      .where(
        and(
          eq(commandReceipts.collectionId, collectionId),
          inArray(commandReceipts.operationId, dependsOn),
        ),
      )
      .all().length !== dependencies.size
  ) {
    throw new CommandExecutionError(
      "OFFLINE_DEPENDENCY_UNVERIFIED",
      "A required Pending Change has not been verified.",
    );
  }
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
  if (intent.kind === "convert") {
    const ids = applyOfflineConversion(ctx, payload, intent);
    assertCardImpact(ctx, payload, before);
    return ids;
  }
  const { activeIds } = loadActiveDeckSet(ctx);
  if (!activeIds.has(intent.deckId)) generationConflict();
  const specs = listCardsSync(type, { fields: sanitizeNoteFields(type, fields) });
  const needed = reconcileNoteCards(specs, before).create;
  const byKey = new Map(created.map((card) => [card.generationKey, card]));
  if (
    needed.length !== created.length ||
    needed.some(
      (spec) =>
        byKey.get(spec.generationKey)?.deckId !==
        (activeCardDeckOverride(spec, activeIds) ?? intent.deckId),
    )
  )
    generationConflict();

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
  const ids = commands["note.update"](ctx, {
    id,
    fields,
    tags,
    defaultDeckId: intent.deckId,
    createCards: created,
    confirmOrphanCards: true,
  });
  assertCardImpact(ctx, payload, before);
  return ids;
}
