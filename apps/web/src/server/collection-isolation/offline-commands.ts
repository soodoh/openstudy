import type {
  CollectionCursor,
  CollectionSnapshot,
  DomainCommand,
  SupportedPendingChange,
} from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  getStudyDay,
  offlineCardPrecondition,
  offlineStudyRules,
  planOfflineRating,
} from "@openstudy/scheduler";
import type { IsolationWorld } from "./fixture";

/** A Pending Change body before it is bound to a device checkpoint. */
export interface OfflineCommand {
  readonly command: DomainCommand;
  readonly version: SupportedPendingChange["version"];
}

export type SyncCursor = CollectionCursor & { readonly syncEpoch: string };

export function snapshotOf(world: IsolationWorld, userId: string): CollectionSnapshot {
  const result = world.harness.actAs(userId).collection.getCollectionSnapshot();
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

export function find<T extends { readonly id: string }>(rows: readonly T[], id: string): T {
  const row = rows.find((candidate) => candidate.id === id);
  if (!row) throw new Error(`No row ${id}`);
  return row;
}

export function syncCursorOf(snapshot: CollectionSnapshot): SyncCursor {
  const { cursor } = snapshot;
  if (!cursor.syncEpoch) throw new Error("No sync epoch");
  return { ...cursor, syncEpoch: cursor.syncEpoch };
}

/** Binds an offline command to the checkpoint a device saved it against. */
export function pendingChange(
  cursor: SyncCursor,
  change: OfflineCommand,
  operationId: string = crypto.randomUUID(),
): SupportedPendingChange {
  return {
    version: change.version,
    operationId,
    collectionId: cursor.collectionId,
    baseRevision: cursor.revision,
    syncEpoch: cursor.syncEpoch,
    ...(change.version === 1 ? { dependsOn: [] } : {}),
    command: change.command,
  } as SupportedPendingChange;
}

export function deckSettings(snapshot: CollectionSnapshot, id: string) {
  const row = find(snapshot.decks, id);
  return { presetId: row.presetId, overrides: row.overrides };
}

export function presetSettings(snapshot: CollectionSnapshot, id: string) {
  const row = find(snapshot.deckPresets, id);
  return { name: row.name, config: row.config };
}

export function trash(
  change: Extract<DomainCommand, { type: "trash.offline_change" }>["payload"]["change"],
) {
  return {
    version: 6,
    command: { type: "trash.offline_change", payload: { change, dependsOn: [] } },
  } as const;
}

export function deck(
  id: string,
  change: Extract<DomainCommand, { type: "deck.offline_change" }>["payload"]["change"],
) {
  return {
    version: 7,
    command: { type: "deck.offline_change", payload: { id, change, dependsOn: [] } },
  } as const;
}

export function settings(
  change: Extract<DomainCommand, { type: "study_settings.offline_change" }>["payload"]["change"],
) {
  return {
    version: 8,
    command: { type: "study_settings.offline_change", payload: { change, dependsOn: [] } },
  } as const;
}

/**
 * Offline Note authoring as the device holding `snapshot` would save it. The Note Type defaults
 * to `noteTypeId` when the device holds it, and to `fallbackNoteTypeId` otherwise.
 */
export function authoring(
  snapshot: CollectionSnapshot,
  fallbackNoteTypeId: string,
  input: {
    id: string;
    noteTypeId: string;
    fields: Record<string, string>;
    cards: { id: string; generationKey: string; deckId: string }[];
    intent: Extract<DomainCommand, { type: "note.offline_author" }>["payload"]["intent"];
    noteType?: { readonly name: string; readonly updatedAt: number };
  },
): Extract<DomainCommand, { type: "note.offline_author" }>["payload"] {
  const noteType =
    input.noteType ??
    snapshot.noteTypes.find((row) => row.id === input.noteTypeId) ??
    find(snapshot.noteTypes, fallbackNoteTypeId);
  return {
    id: input.id,
    noteTypeId: input.noteTypeId,
    noteTypeName: noteType.name,
    noteTypeUpdatedAt: noteType.updatedAt,
    fields: input.fields,
    tags: [],
    cards: input.cards,
    transitions: [],
    dependsOn: [],
    intent: input.intent,
  };
}

/** An offline rating of `cardId`, built exactly as the device holding `snapshot` would. */
export function rating(snapshot: CollectionSnapshot, cardId: string, id: string): DomainCommand {
  const card = find(snapshot.cards, cardId);
  const reviewedAt = Date.now();
  const studyDay = getStudyDay(reviewedAt, snapshot.collection);
  const source = { ...snapshot, presets: snapshot.deckPresets, studyDay };
  const context = buildScheduleContextForCard(source, card, reviewedAt);
  return {
    type: "review.offline_rate",
    payload: {
      id,
      cardId: card.id,
      targetDeckId: card.deckId,
      reviewedAt,
      studyDay,
      rating: 3,
      durationMs: 900,
      studyEarly: true,
      before: offlineCardPrecondition(card),
      rules: offlineStudyRules(source, card, card.deckId, context),
      buriedSiblingIds: [],
      dayLoad: planOfflineRating({ card, rating: 3, durationMs: 900, context }).dayLoad,
      dependsOn: [],
    },
  };
}
