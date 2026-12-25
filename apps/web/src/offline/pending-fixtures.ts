// Test-only fixtures: one saved Pending Change per version over one small replica, so suites
// that run over every kind cover a new version as soon as its entry exists here.
import {
  type Card,
  type CollectionSnapshot,
  createInitialSchedulingState,
  DEFAULT_COLLECTION_UI_PREFERENCES,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type DomainCommandReceipt,
  type Note,
  type NoteType,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type PendingChangeCheckpoint,
  type PendingVersion,
  type SupportedPendingChange,
} from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  getStudyDay,
  offlineCardPrecondition,
  offlineStudyRules,
  planOfflineRating,
} from "@openstudy/scheduler";
import type { OfflinePendingChange } from "./sync-ledger";

export const collectionId = "collection";
export const syncEpoch = "epoch";
export const fixtureRevision = 10;

function deck(id: string, name: string, parentDeckId: string | null = null): Deck {
  return {
    id,
    collectionId,
    parentDeckId,
    name,
    presetId: "default",
    isDefault: id === "deck",
    overrides: {},
    trashedAt: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

export const basic: NoteType = {
  id: "basic",
  collectionId,
  name: "Basic",
  kind: "standard",
  builtInKind: "basic",
  css: "",
  fields: [
    { id: "front", name: "Front", kind: "rich_text", ordinal: 0, sticky: false, rtl: false },
    { id: "back", name: "Back", kind: "rich_text", ordinal: 1, sticky: false, rtl: false },
  ],
  cardTemplates: [
    {
      id: "card-1",
      noteTypeId: "basic",
      name: "Card 1",
      ordinal: 0,
      frontTemplate: "{{Front}}",
      backTemplate: "{{Back}}",
      deckOverrideId: null,
    },
  ],
  createdAt: 1,
  updatedAt: 1,
};

export const note: Note = {
  id: "note",
  collectionId,
  noteTypeId: basic.id,
  fields: { Front: "Question", Back: "Instance answer" },
  tags: [],
  sortFieldNormalized: "question",
  trashedAt: null,
  createdAt: 1,
  updatedAt: 1,
};

export const card: Card = {
  id: "card",
  collectionId,
  noteId: note.id,
  generationKey: "card-1",
  deckId: "deck",
  scheduling: createInitialSchedulingState(0),
  trashedAt: null,
  trashReason: null,
  createdAt: 1,
  updatedAt: 1,
};

const reviewedAt = Date.UTC(2050, 0, 1, 12);

export const fixtureSnapshot: CollectionSnapshot = {
  version: 1,
  instanceOrigin: "https://openstudy.test",
  cursor: { collectionId, revision: fixtureRevision, syncEpoch },
  collection: {
    id: collectionId,
    userId: "learner",
    timezone: "UTC",
    timezoneAutomatic: true,
    dayRolloverHour: 4,
    trashRetentionDays: 30,
    unusedMediaCleanupEnabled: true,
    unusedMediaCleanupHour: 3,
    unusedMediaGraceHours: 24,
    uiPreferences: DEFAULT_COLLECTION_UI_PREFERENCES,
    revision: fixtureRevision,
    createdAt: 1,
    updatedAt: 1,
  },
  decks: [deck("deck", "Default"), deck("other", "Other")],
  deckPresets: [
    {
      id: "default",
      collectionId,
      name: "Default",
      isDefault: true,
      config: DEFAULT_DECK_PRESET_CONFIG,
      createdAt: 1,
      updatedAt: 1,
    },
  ],
  filteredDecks: [],
  noteTypes: [basic],
  notes: [note],
  cards: [card],
  tags: [],
  mediaAssets: [],
  studyUsage: { studyDay: getStudyDay(reviewedAt, { timezone: "UTC", dayRolloverHour: 4 }) },
};

export function checkpoint(operationId: string): PendingChangeCheckpoint {
  return { operationId, collectionId, baseRevision: fixtureRevision, syncEpoch };
}

function entry<E extends SupportedPendingChange>(
  edit: E,
  extra: Partial<Omit<OfflinePendingChange, "edit">> = {},
): OfflinePendingChange & { readonly edit: E } {
  return {
    id: edit.operationId,
    requires: [],
    releasesDependents: true,
    authoredAt: 5,
    ...extra,
    edit,
  };
}

function rating() {
  const source = {
    ...fixtureSnapshot,
    presets: fixtureSnapshot.deckPresets,
    studyDay: getStudyDay(reviewedAt, fixtureSnapshot.collection),
  };
  const context = buildScheduleContextForCard(source, card, reviewedAt);
  const { scheduled, dayLoad } = planOfflineRating({ card, rating: 3, durationMs: 900, context });
  return entry(
    {
      version: OFFLINE_RATING_VERSION,
      ...checkpoint("rate"),
      command: {
        type: "review.offline_rate",
        payload: {
          id: "review",
          cardId: card.id,
          targetDeckId: card.deckId,
          reviewedAt,
          studyDay: scheduled.studyDay,
          rating: 3,
          durationMs: scheduled.durationMs,
          studyEarly: false,
          before: offlineCardPrecondition(card),
          rules: offlineStudyRules(source, card, card.deckId, context),
          buriedSiblingIds: [],
          dayLoad,
          dependsOn: [],
        },
      },
    },
    { localRating: { ...scheduled, noteId: note.id } },
  );
}

type Fixture<V extends PendingVersion> = OfflinePendingChange & {
  readonly edit: Extract<SupportedPendingChange, { version: V }>;
};

/** One saved Pending Change per version, each applicable to `fixtureSnapshot`. */
export const PENDING_FIXTURES = {
  [OFFLINE_NOTE_EDIT_VERSION]: entry({
    version: OFFLINE_NOTE_EDIT_VERSION,
    ...checkpoint("edit-field"),
    dependsOn: [],
    command: {
      type: "note.edit_field",
      payload: { id: note.id, fieldName: "Back", value: "Legacy answer" },
    },
  }),
  [OFFLINE_NOTE_CHANGE_VERSION]: entry({
    version: OFFLINE_NOTE_CHANGE_VERSION,
    ...checkpoint("change-field"),
    command: {
      type: "note.offline_change",
      payload: {
        id: note.id,
        resolution: false,
        dependsOn: [],
        change: { kind: "field", fieldName: "Back", before: "Instance answer", value: "Mine" },
      },
    },
  }),
  [OFFLINE_NOTE_AUTHOR_VERSION]: entry({
    version: OFFLINE_NOTE_AUTHOR_VERSION,
    ...checkpoint("author"),
    command: {
      type: "note.offline_author",
      payload: {
        id: note.id,
        noteTypeId: basic.id,
        noteTypeName: basic.name,
        noteTypeUpdatedAt: basic.updatedAt,
        fields: { Front: "New question", Back: "New answer" },
        tags: ["authored"],
        cards: [],
        transitions: [],
        dependsOn: [],
        intent: { kind: "update", deckId: "deck" },
      },
    },
  }),
  [OFFLINE_RATING_VERSION]: rating(),
  [OFFLINE_REVIEW_UNDO_VERSION]: entry(
    {
      version: OFFLINE_REVIEW_UNDO_VERSION,
      ...checkpoint("undo"),
      command: {
        type: "review.offline_undo",
        payload: { reviewId: "review", ratingOperationId: "rate" },
      },
    },
    {
      requires: ["rate"],
      localUndo: { noteId: note.id, cardIds: [card.id], addedLeechTag: false },
    },
  ),
  [OFFLINE_TRASH_VERSION]: entry({
    version: OFFLINE_TRASH_VERSION,
    ...checkpoint("trash"),
    command: {
      type: "trash.offline_change",
      payload: { change: { kind: "trash_card", id: card.id }, dependsOn: [] },
    },
  }),
  [OFFLINE_DECK_CHANGE_VERSION]: entry({
    version: OFFLINE_DECK_CHANGE_VERSION,
    ...checkpoint("deck"),
    command: {
      type: "deck.offline_change",
      payload: {
        id: "other",
        change: { kind: "rename", before: "Other", name: "Renamed" },
        dependsOn: [],
      },
    },
  }),
  [OFFLINE_STUDY_SETTINGS_VERSION]: entry({
    version: OFFLINE_STUDY_SETTINGS_VERSION,
    ...checkpoint("settings"),
    command: {
      type: "study_settings.offline_change",
      payload: {
        change: {
          kind: "collection_preferences",
          before: { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
          after: { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 5 },
        },
        dependsOn: [],
      },
    },
  }),
  [OFFLINE_MEDIA_UPLOAD_VERSION]: entry({
    version: OFFLINE_MEDIA_UPLOAD_VERSION,
    ...checkpoint("attach"),
    command: {
      type: "media_asset.create",
      payload: {
        id: "diagram",
        originalFilename: "diagram.png",
        mimeType: "image/png",
        byteSize: 4,
        sha256: "a".repeat(64),
        isStaticTemplateAsset: false,
      },
    },
  }),
} as const satisfies { readonly [V in PendingVersion]: Fixture<V> };

/** Every fixture with its version, for `describe.each`/`test.each`. */
export const pendingFixtures = Object.values(PENDING_FIXTURES).map(
  (fixture) => [fixture.edit.version, fixture] as const,
);

/** A V2 field change resolved in Sync Hub: a new operation against the Instance value. */
export const noteResolution = entry(
  {
    version: OFFLINE_NOTE_CHANGE_VERSION,
    ...checkpoint("resolution"),
    command: {
      type: "note.offline_change",
      payload: {
        id: note.id,
        resolution: true,
        dependsOn: [],
        change: { kind: "field", fieldName: "Back", before: "Instance answer", value: "Merged" },
      },
    },
  },
  { id: "change-field", original: PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION].edit },
);

/** The receipt the Instance answers for a verified upload of `edit`. */
export function receiptFor(
  edit: SupportedPendingChange,
  overrides: Partial<DomainCommandReceipt> = {},
): DomainCommandReceipt {
  return {
    operationId: edit.operationId,
    collectionId: edit.collectionId,
    commandType: edit.command.type,
    baseRevision: edit.version === OFFLINE_MEDIA_UPLOAD_VERSION ? null : edit.baseRevision,
    resultingRevision: edit.baseRevision + 1,
    appliedAt: 7,
    entityIds: [],
    replayed: false,
    ...overrides,
  };
}
