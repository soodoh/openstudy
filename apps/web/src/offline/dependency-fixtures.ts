// Test-only: a replica and named Pending Changes for the dependency matrix in
// `pending-dependencies.test.ts`. Writers and readers are saved through the real planners, so
// the matrix runs through the same entry point the enqueue uses. Kept apart from
// `pending-fixtures.ts`, so the contract suite's fixtures stay small.
import {
  type Card,
  type CollectionSnapshot,
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type Note,
  type NoteType,
  OFFLINE_NOTE_EDIT_VERSION,
  type OfflineTrashChange,
  type ReviewRating,
  type SupportedPendingChange,
} from "@openstudy/domain";
import { getStudyDay, LEECH_TAG } from "@openstudy/scheduler";
import type { LocalMediaAsset } from "./local-media-assets";
import { NO_REQUIRES } from "./pending-dependencies";
import { basic, checkpoint, collectionId, fixtureSnapshot } from "./pending-fixtures";
import { buildMediaUpload } from "./pending-kinds/media-upload";
import { projectPendingSnapshot } from "./pending-overlay";
import {
  noteEditorPendingKeys,
  planAutomaticTimezone,
  planDeckChange,
  planNoteAuthoring,
  planNoteChange,
  planRating,
  planReviewUndo,
  planStudySettings,
  planTrashChanges,
} from "./pending-plans";
import { type PendingPlanner, type StagedChanges, stagePendingChanges } from "./pending-queue";
import type { OfflineReplicaView } from "./replica-access";
import { latestOfflineReview } from "./review-undo";
import { readOfflineStudy, studyCardCheckpoint } from "./study-state";
import {
  type OfflinePendingChange,
  type OfflineSyncLedger,
  type PlannedChange,
  pendingEntry,
} from "./sync-ledger";

export const NOW = Date.UTC(2050, 0, 1, 12);
const generation = "generation";

function deck(
  id: string,
  parentDeckId: string | null,
  presetId: string,
  trashedAt: number | null = null,
): Deck {
  return {
    id,
    collectionId,
    parentDeckId,
    name: id,
    presetId,
    isDefault: id === "deck",
    overrides: {},
    trashedAt,
    createdAt: 1,
    updatedAt: 1,
  };
}

/** Two Cards per Note, so the studied Card has a Sibling. */
export const reversed: NoteType = {
  ...basic,
  id: "reversed",
  name: "Reversed",
  builtInKind: "basic_reversed",
  cardTemplates: [
    { ...basic.cardTemplates[0], id: "rev-1", noteTypeId: "reversed", ordinal: 0 },
    {
      ...basic.cardTemplates[0],
      id: "rev-2",
      noteTypeId: "reversed",
      name: "Card 2",
      ordinal: 1,
      frontTemplate: "{{Back}}",
      backTemplate: "{{Front}}",
    },
  ],
} as NoteType;

function note(id: string): Note {
  return {
    id,
    collectionId,
    noteTypeId: reversed.id,
    fields: { Front: `${id} question`, Back: `${id} answer` },
    tags: [],
    sortFieldNormalized: id,
    trashedAt: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function card(id: string, noteId: string, generationKey: string, deckId: string, position: number) {
  return {
    id,
    collectionId,
    noteId,
    generationKey,
    deckId,
    scheduling: createInitialSchedulingState(position),
    trashedAt: null,
    trashReason: null,
    createdAt: 1,
    updatedAt: 1,
  } satisfies Card;
}

/**
 * Decks: `deck` (the default) with subdeck `child`, `other` on the second Deck Preset, and
 * `trashed` in Trash. Note `note` has Cards `card` and `sibling` in `deck`; `child-note` has
 * `child-card` in `child`.
 */
export const dependencySnapshot: CollectionSnapshot = {
  ...fixtureSnapshot,
  decks: [
    deck("deck", null, "default"),
    deck("child", "deck", "default"),
    deck("other", null, "second"),
    deck("trashed", null, "default", 2),
  ],
  deckPresets: [
    ...fixtureSnapshot.deckPresets,
    {
      id: "second",
      collectionId,
      name: "Second",
      isDefault: false,
      config: DEFAULT_DECK_PRESET_CONFIG,
      createdAt: 1,
      updatedAt: 1,
    },
  ],
  noteTypes: [basic, reversed],
  notes: [note("note"), note("child-note")],
  cards: [
    card("card", "note", "rev-1", "deck", 0),
    card("sibling", "note", "rev-2", "deck", 1),
    card("child-card", "child-note", "rev-1", "child", 2),
  ],
  studyUsage: { studyDay: getStudyDay(NOW, fixtureSnapshot.collection), byCardId: {} },
};

/** The ready replica a planner sees, as `access.ready` gives it. */
export function replicaView(
  sync: OfflineSyncLedger,
  snapshot: CollectionSnapshot = dependencySnapshot,
): OfflineReplicaView {
  return { generation, replicaId: "replica", grant: "grant", writesAllowed: true, snapshot, sync };
}

/** Runs a planner through the queue's pure core, as `enqueue` does. */
export function stage<R>(view: OfflineReplicaView, planner: PendingPlanner<R>): StagedChanges<R> {
  return stagePendingChanges(view, { generation }, planner, NOW);
}

/** The ledger after saving `planner` over `sync`; throws when it saves nothing. */
export function save(
  sync: OfflineSyncLedger,
  planner: PendingPlanner<unknown>,
  snapshot: CollectionSnapshot = dependencySnapshot,
): OfflineSyncLedger {
  const staged = stage(replicaView(sync, snapshot), planner);
  if (staged.status !== "saved" || !staged.ledger)
    throw new Error(`Expected a saved change, got ${staged.status}`);
  return staged.ledger;
}

const local = (view: OfflineReplicaView) => projectPendingSnapshot(view.snapshot, view.sync);

/** An attached file shared by the upload writer and the authoring reader. */
export const queuedAsset: LocalMediaAsset = {
  id: "queued-asset",
  blob: new Blob(["png"], { type: "image/png" }),
  originalFilename: "queued.png",
  mimeType: "image/png",
  byteSize: 3,
  sha256: "c".repeat(64),
};

/** A rating of the Card Offline Study shows in `deckId`, as its screen would save it. */
export function rate(
  view: OfflineReplicaView,
  {
    deckId = "deck",
    skipped = new Set<string>(),
    at = NOW,
    rating = 3,
  }: {
    readonly deckId?: string;
    readonly skipped?: ReadonlySet<string>;
    readonly at?: number;
    readonly rating?: ReviewRating;
  } = {},
) {
  const study = readOfflineStudy(view, deckId, at, false, skipped);
  return planRating({
    deckId,
    studyCardCheckpoint: study?.studyCard ? studyCardCheckpoint(study.studyCard) : "",
    reviewedAt: at,
    durationMs: 900,
    rating,
    studyEarly: false,
    sessionSkippedCardIds: skipped,
  });
}

export function undo(view: OfflineReplicaView): PendingPlanner<unknown> {
  const target = latestOfflineReview(view.snapshot, view.sync, "deck");
  return target
    ? planReviewUndo("deck", target.reviewId)
    : { plan: () => ({ status: "unavailable" }) };
}

const empty: OfflineSyncLedger = { pending: [], verified: [] };
const saveOn = (planner: (view: OfflineReplicaView) => PendingPlanner<unknown>) => () =>
  save(empty, planner(replicaView(empty)));

function withLeech(ledger: OfflineSyncLedger): OfflineSyncLedger {
  return {
    ...ledger,
    pending: ledger.pending.map((entry) =>
      entry.localRating
        ? { ...entry, localRating: { ...entry.localRating, addedLeechTag: true } }
        : entry,
    ),
  };
}

function append(ledger: OfflineSyncLedger, change: PlannedChange): OfflineSyncLedger {
  return { ...ledger, pending: [...ledger.pending, pendingEntry(change, NOW)] };
}

/** A V1 field edit saved by an older version of the device. */
const legacyEdit: SupportedPendingChange = {
  version: OFFLINE_NOTE_EDIT_VERSION,
  ...checkpoint("legacy-edit"),
  dependsOn: [],
  command: { type: "note.edit_field", payload: { id: "note", fieldName: "Back", value: "Legacy" } },
};

const trashOf = (change: OfflineTrashChange) => saveOn(() => planTrashChanges([change]));

/**
 * One ledger per earlier local change a new change may read. The last entry is the named writer;
 * earlier entries are what it needed (Undo's rating).
 */
export const WRITERS = {
  "v1-back": () => append(empty, { edit: legacyEdit, requires: NO_REQUIRES }),
  "v2-back": saveOn((view) =>
    planNoteChange("note", {
      kind: "field",
      fieldName: "Back",
      before: local(view).notes[0]?.fields.Back ?? "",
      value: "Mine",
    }),
  ),
  "v2-front": saveOn(() =>
    planNoteChange("note", {
      kind: "field",
      fieldName: "Front",
      before: "note question",
      value: "Mine",
    }),
  ),
  "v2-tags-leech": saveOn(() =>
    planNoteChange("note", { kind: "tags", add: [LEECH_TAG], remove: [] }),
  ),
  "v2-tags-x": saveOn(() => planNoteChange("note", { kind: "tags", add: ["x"], remove: [] })),
  "v2-trash": saveOn(() => planNoteChange("note", { kind: "trash" })),
  "v3-update": saveOn((view) =>
    planNoteAuthoring(
      {
        noteId: "note",
        noteTypeId: reversed.id,
        deckId: "deck",
        fields: { Front: "note question", Back: "Authored" },
        tags: [],
        confirmOrphanCards: false,
      },
      new Map(),
      noteEditorPendingKeys(view.sync, "note"),
    ),
  ),
  "v3-convert": saveOn((view) =>
    planNoteAuthoring(
      {
        noteId: "note",
        targetNoteTypeId: basic.id,
        fieldMapping: { Front: "Front", Back: "Back" },
        templateMapping: { "rev-1": "card-1", "rev-2": null },
        confirmOrphanCards: true,
      },
      new Map(),
      noteEditorPendingKeys(view.sync, "note"),
    ),
  ),
  "v4-rate": saveOn((view) => rate(view)),
  "v4-rate-leech": () => withLeech(saveOn((view) => rate(view))()),
  "v4-rate-sibling": saveOn((view) => rate(view, { skipped: new Set(["card"]) })),
  "v5-undo": () => {
    const rated = saveOn((view) => rate(view))();
    return save(rated, undo(replicaView(rated)));
  },
  "v5-undo-leech": () => {
    const rated = withLeech(saveOn((view) => rate(view))());
    return save(rated, undo(replicaView(rated)));
  },
  "v6-trash-card": trashOf({ kind: "trash_card", id: "sibling" }),
  "v6-trash-deck": trashOf({ kind: "trash_deck", id: "child" }),
  "v6-restore-deck": trashOf({ kind: "restore_deck", id: "trashed" }),
  "v7-create": saveOn(() =>
    planDeckChange({ kind: "create", name: "Created", parentDeckId: "child" }),
  ),
  "v7-rename": saveOn(() => planDeckChange({ kind: "rename", deckId: "child", name: "Renamed" })),
  "v7-move": saveOn(() => planDeckChange({ kind: "move", deckId: "child", parentDeckId: "other" })),
  "v8-deck-settings": saveOn(() =>
    planStudySettings({ kind: "deck_settings", deckId: "child", presetId: "second" }),
  ),
  "v8-preset-update": saveOn(() =>
    planStudySettings({
      kind: "deck_preset_update",
      presetId: "second",
      name: "Second",
      config: { ...DEFAULT_DECK_PRESET_CONFIG, newPerDay: 5 },
    }),
  ),
  "v8-preset-create": saveOn(() =>
    planStudySettings({
      kind: "deck_preset_create",
      name: "Created",
      config: DEFAULT_DECK_PRESET_CONFIG,
    }),
  ),
  "v8-subdecks": saveOn(() =>
    planStudySettings({
      kind: "deck_preset_apply_to_subdecks",
      deckId: "deck",
      presetId: "second",
    }),
  ),
  "v8-collection": saveOn(() =>
    planStudySettings({
      kind: "collection_preferences",
      after: { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 5 },
    }),
  ),
  "v9-upload": () => {
    const edit = buildMediaUpload(dependencySnapshot.cursor, {
      id: queuedAsset.id,
      originalFilename: queuedAsset.originalFilename,
      mimeType: queuedAsset.mimeType,
      byteSize: queuedAsset.byteSize,
      sha256: queuedAsset.sha256,
      isStaticTemplateAsset: false,
    });
    if (!edit) throw new Error("Expected an upload");
    return append(empty, { edit, requires: NO_REQUIRES });
  },
  /** Saved by a newer version of OpenStudy: this version cannot read it. */
  unsupported: () =>
    append(empty, {
      edit: { ...legacyEdit, operationId: "unsupported", version: 99 } as never,
      requires: NO_REQUIRES,
    }),
} satisfies Record<string, () => OfflineSyncLedger>;

export type Writer = keyof typeof WRITERS;

function activeDeck(view: OfflineReplicaView, ...ids: string[]): string {
  const decks = local(view).decks.filter(({ trashedAt }) => trashedAt === null);
  for (const id of ids) {
    const found = decks.find((deck) => deck.id === id || deck.name === id);
    if (found) return found.id;
  }
  return "deck";
}

function noteOf(view: OfflineReplicaView) {
  return local(view).notes.find(({ id }) => id === "note");
}

function toggleTag(view: OfflineReplicaView, tag: string) {
  const present = noteOf(view)?.tags.includes(tag) ?? false;
  return planNoteChange("note", {
    kind: "tags",
    add: present ? [] : [tag],
    remove: present ? [tag] : [],
  });
}

function field(view: OfflineReplicaView, fieldName: "Back" | "Front") {
  return planNoteChange("note", {
    kind: "field",
    fieldName,
    before: noteOf(view)?.fields[fieldName] ?? "",
    value: "Reader",
  });
}

/**
 * One new User intent per reader, built from what the local view shows (as its screen would), so
 * a reader is stale only when the earlier change made it so.
 */
export const READERS = {
  "note-back": (view) => field(view, "Back"),
  "note-front": (view) => field(view, "Front"),
  "note-tags-leech": (view) => toggleTag(view, LEECH_TAG),
  "note-tags-x": (view) => toggleTag(view, "x"),
  "note-trash": () => planNoteChange("note", { kind: "trash" }),
  "author-edit": (view) => {
    const shown = noteOf(view);
    return planNoteAuthoring(
      {
        noteId: "note",
        noteTypeId: shown?.noteTypeId ?? reversed.id,
        deckId: "deck",
        fields: { ...shown?.fields, Back: "Reader" },
        tags: shown?.tags ?? [],
        confirmOrphanCards: true,
      },
      new Map(),
      noteEditorPendingKeys(view.sync, "note"),
    );
  },
  "author-convert": (view) =>
    planNoteAuthoring(
      {
        noteId: "note",
        targetNoteTypeId: noteOf(view)?.noteTypeId === basic.id ? reversed.id : basic.id,
        fieldMapping: { Front: "Front", Back: "Back" },
        templateMapping:
          noteOf(view)?.noteTypeId === basic.id
            ? { "card-1": "rev-1" }
            : { "rev-1": "card-1", "rev-2": null },
        confirmOrphanCards: true,
      },
      new Map(),
      noteEditorPendingKeys(view.sync, "note"),
    ),
  /** A new Note showing an attached file, in a Deck created or restored here when there is one. */
  "author-create": (view) =>
    planNoteAuthoring(
      {
        noteTypeId: reversed.id,
        deckId: activeDeck(view, "Created", "trashed", "child"),
        fields: { Front: `New<img src="openstudy-media://${queuedAsset.id}">`, Back: "Answer" },
        tags: [],
        confirmOrphanCards: false,
      },
      new Map([[queuedAsset.id, queuedAsset]]),
    ),
  "trash-card": () => planTrashChanges([{ kind: "trash_card", id: "card" }]),
  "trash-deck": () => planTrashChanges([{ kind: "trash_deck", id: "child" }]),
  "restore-deck": () => planTrashChanges([{ kind: "restore_deck", id: "trashed" }]),
  "deck-create": () => planDeckChange({ kind: "create", name: "Reader", parentDeckId: "child" }),
  "deck-rename": () => planDeckChange({ kind: "rename", deckId: "child", name: "Reader" }),
  "deck-move": (view) =>
    planDeckChange({
      kind: "move",
      deckId: "child",
      parentDeckId:
        local(view).decks.find(({ id }) => id === "child")?.parentDeckId === "other"
          ? null
          : "other",
    }),
  "settings-deck": (view) =>
    planStudySettings({
      kind: "deck_settings",
      deckId: "child",
      overrides: {
        desiredRetention:
          local(view).decks.find(({ id }) => id === "child")?.overrides.desiredRetention === 0.8
            ? 0.85
            : 0.8,
      },
    }),
  "settings-subdecks": () =>
    planStudySettings({
      kind: "deck_preset_apply_to_subdecks",
      deckId: "deck",
      presetId: "second",
    }),
  "settings-preset-delete": () =>
    planStudySettings({ kind: "deck_preset_delete", presetId: "second" }),
  "settings-collection": (view) =>
    planStudySettings({
      kind: "collection_preferences",
      after: {
        timezone: "UTC",
        timezoneAutomatic: true,
        dayRolloverHour: local(view).collection.dayRolloverHour === 6 ? 7 : 6,
      },
    }),
  "automatic-timezone": () => planAutomaticTimezone("Asia/Tokyo"),
  rating: (view) => rate(view),
  undo,
} satisfies Record<string, (view: OfflineReplicaView) => PendingPlanner<unknown>>;

export type Reader = keyof typeof READERS;

/**
 * What saving `planner` over `view` does: `stale`, `invalid` or `unavailable`; `none` when it
 * saves nothing; otherwise the names of the entries its last saved change requires, in order
 * (empty when it requires none). `names` maps ledger IDs to names; anything else is `new`.
 */
export function outcome(
  view: OfflineReplicaView,
  planner: PendingPlanner<unknown>,
  names: ReadonlyMap<string, string>,
): string {
  const staged = stage(view, planner);
  if (staged.status !== "saved") return staged.status;
  const saved = staged.ledger?.pending.at(-1);
  if (!saved) return "none";
  return saved.requires.map((id) => names.get(id) ?? "new").join(" ");
}

/** `outcome` of a matrix reader saved after `ledger`. */
export function readerOutcome(
  ledger: OfflineSyncLedger,
  reader: Reader,
  names: ReadonlyMap<string, string>,
): string {
  const view = replicaView(ledger);
  return outcome(view, READERS[reader](view), names);
}

/** A writer's ledger with its entries named: the last is the writer, earlier ones `<writer>~N`. */
export function namedWriter(
  writer: Writer,
  problem?: OfflinePendingChange["problem"],
): { readonly ledger: OfflineSyncLedger; readonly names: ReadonlyMap<string, string> } {
  const ledger = WRITERS[writer]();
  const last = ledger.pending.length - 1;
  const names = new Map(
    ledger.pending.map(({ id }, index) => [id, index === last ? writer : `${writer}~${index}`]),
  );
  return {
    ledger: problem
      ? {
          ...ledger,
          pending: ledger.pending.map((entry, index) =>
            index === last ? { ...entry, problem } : entry,
          ),
        }
      : ledger,
    names,
  };
}
