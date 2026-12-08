import { afterEach, describe, expect, test } from "bun:test";
import type {
  AccountHandle,
  AdminHandle,
  CollectionHandle,
  InstanceRuntimeHandle,
} from "../runtime-registry";
import {
  type CollectionIds,
  createIsolationWorlds,
  expectIndistinguishableFromMissing,
} from "./fixture";

const worlds = createIsolationWorlds();

afterEach(() => worlds.cleanup());

/** Calls one method of Alice's bound Collection handle, naming the target's IDs. */
type CollectionProbe = (alice: BoundLearner, target: CollectionIds) => unknown;

/** Alice as a session route sees her: a Collection handle bound to her, and her own IDs. */
interface BoundLearner {
  readonly collection: CollectionHandle;
  readonly ids: CollectionIds;
}

/**
 * Every method of the session-bound Collection handle, with each way it can name another User's
 * data. A string explains why a method has no probe here. A new method fails typechecking until
 * it is classified. No method can name another User: the handle is bound to Alice.
 */
const COLLECTION_PROBES: Record<keyof CollectionHandle, readonly CollectionProbe[] | string> = {
  prepareAnkiExport: "covered by anki-export.test.ts",
  stageAnkiImport:
    "reads an uploaded file; foreign Media Asset references are covered by anki-import-service.test.ts",
  confirmAnkiImport: [
    (alice, t) => alice.collection.confirmAnkiImport(t.ankiImportSessionId, false),
    (alice, t) => alice.collection.confirmAnkiImport(t.ankiImportSessionId, true),
  ],
  cancelAnkiImport: [(alice, t) => alice.collection.cancelAnkiImport(t.ankiImportSessionId)],
  getUserCollection: "returns the caller's own Collection; see the whole-Collection reads test",
  getCollectionSnapshot: "names no item; see the whole-Collection reads test",
  reseedCollection: "covered by offline-sync.test.ts",
  getCollectionChanges: "covered by offline-sync.test.ts",
  applyOfflineChange: "covered by offline-sync.test.ts",
  getCollectionOverview: "names no item; see the whole-Collection reads test",
  getCollectionStats: [
    (alice, t) =>
      alice.collection.getCollectionStats({
        scope: { kind: "deck", deckId: t.deckId },
        historicalWindow: "1m",
      }),
    (alice, t) =>
      alice.collection.getCollectionStats({
        scope: { kind: "search", query: t.searchText },
        historicalWindow: "1m",
      }),
  ],
  createDeck: [
    (alice, t) => alice.collection.createDeck({ name: "x", parentDeckId: t.deckId }),
    (alice, t) => alice.collection.createDeck({ name: "x", presetId: t.presetId }),
  ],
  patchDeck: [
    (alice, t) => alice.collection.patchDeck({ deckId: t.deckId, name: "x" }),
    (alice, t) => alice.collection.patchDeck({ deckId: t.childDeckId, parentDeckId: null }),
    (alice, t) => alice.collection.patchDeck({ deckId: alice.ids.deckId, parentDeckId: t.deckId }),
    (alice, t) => alice.collection.patchDeck({ deckId: alice.ids.deckId, presetId: t.presetId }),
  ],
  renameDeck: [(alice, t) => alice.collection.renameDeck({ deckId: t.deckId, name: "x" })],
  moveDeck: [
    (alice, t) => alice.collection.moveDeck({ deckId: t.childDeckId, parentDeckId: null }),
    (alice, t) => alice.collection.moveDeck({ deckId: alice.ids.deckId, parentDeckId: t.deckId }),
  ],
  updateDeckSettings: [
    (alice, t) =>
      alice.collection.updateDeckSettings({ deckId: t.deckId, presetId: alice.ids.presetId }),
    (alice, t) =>
      alice.collection.updateDeckSettings({ deckId: alice.ids.deckId, presetId: t.presetId }),
  ],
  applyPresetToSubdecks: [
    (alice, t) =>
      alice.collection.applyPresetToSubdecks({
        deckId: t.deckId,
        presetId: alice.ids.presetId,
      }),
    (alice, t) =>
      alice.collection.applyPresetToSubdecks({
        deckId: alice.ids.deckId,
        presetId: t.presetId,
      }),
  ],
  unburyDeck: [(alice, t) => alice.collection.unburyDeck({ deckId: t.deckId })],
  previewFilteredDeck: [
    (alice, t) =>
      alice.collection.previewFilteredDeck({
        filters: [{ search: t.searchText, limit: 10, order: "order_added" }],
      }),
    (alice, t) =>
      alice.collection.previewFilteredDeck({
        filters: [{ search: "tag:filtered", limit: 10, order: "order_added" }],
        excludeFilteredDeckId: t.filteredDeckId,
      }),
  ],
  createFilteredDeck:
    "filters are search text; their scoping is probed through previewFilteredDeck, and the ID through app-commands.test.ts",
  updateFilteredDeck: [
    (alice, t) =>
      alice.collection.updateFilteredDeck({ filteredDeckId: t.filteredDeckId, name: "x" }),
  ],
  rebuildFilteredDeck: [
    (alice, t) => alice.collection.rebuildFilteredDeck({ filteredDeckId: t.filteredDeckId }),
  ],
  emptyFilteredDeck: [
    (alice, t) => alice.collection.emptyFilteredDeck({ filteredDeckId: t.filteredDeckId }),
  ],
  deleteFilteredDeck: [
    (alice, t) => alice.collection.deleteFilteredDeck({ filteredDeckId: t.filteredDeckId }),
  ],
  createDeckPreset: "names only its own new ID; see app-commands.test.ts",
  updateDeckPreset: [
    (alice, t) => alice.collection.updateDeckPreset({ presetId: t.presetId, name: "x" }),
  ],
  deleteDeckPreset: [(alice, t) => alice.collection.deleteDeckPreset({ presetId: t.presetId })],
  previewDeckPresetReschedule: [
    (alice, t) =>
      alice.collection.previewDeckPresetReschedule({
        presetId: t.presetId,
        mode: "memory_state",
      }),
  ],
  rescheduleDeckPresetCards: [
    (alice, t) =>
      alice.collection.rescheduleDeckPresetCards({
        presetId: t.presetId,
        mode: "memory_state",
      }),
  ],
  trashDeck: [(alice, t) => alice.collection.trashDeck({ deckId: t.deckId })],
  restoreDeck: [(alice, t) => alice.collection.restoreDeck({ deckId: t.trashedDeckId })],
  getNoteDetail: [(alice, t) => alice.collection.getNoteDetail(t.noteId)],
  updateNote: [
    (alice, t) =>
      alice.collection.updateNote({ noteId: t.noteId, fields: { Front: "x", Back: "y" } }),
    (alice, t) =>
      alice.collection.updateNote({
        noteId: alice.ids.noteId,
        fields: { Front: `<img src="openstudy-media://${t.mediaAssetId}">`, Back: "y" },
      }),
  ],
  trashNote: [(alice, t) => alice.collection.trashNote({ noteId: t.noteId })],
  restoreNote: [
    (alice, t) => alice.collection.restoreNote({ noteId: t.trashedNoteId }),
    (alice, t) =>
      alice.collection.restoreNote({
        noteId: alice.ids.trashedNoteId,
        targetDeckId: t.deckId,
      }),
  ],
  trashCard: [(alice, t) => alice.collection.trashCard({ cardId: t.cardId })],
  restoreCard: [
    (alice, t) => alice.collection.restoreCard({ cardId: t.trashedCardId }),
    (alice, t) =>
      alice.collection.restoreCard({
        cardId: alice.ids.trashedCardId,
        targetDeckId: t.deckId,
      }),
  ],
  getNoteTypesOverview: "names no item; see the whole-Collection reads test",
  createNoteType: "names only its own new IDs; see app-commands.test.ts",
  updateNoteType: [
    (alice, t) => alice.collection.updateNoteType({ noteTypeId: t.customNoteTypeId, name: "x" }),
    (alice, t) => alice.collection.updateNoteType({ noteTypeId: t.basicNoteTypeId, css: "x" }),
  ],
  deleteNoteType: [
    (alice, t) => alice.collection.deleteNoteType({ noteTypeId: t.customNoteTypeId }),
    (alice, t) => alice.collection.deleteNoteType({ noteTypeId: t.basicNoteTypeId }),
  ],
  getCollectionTrash: "names no item; see the whole-Collection reads test",
  queryCollectionBrowser: [
    (alice, t) => alice.collection.queryCollectionBrowser({ mode: "cards", query: t.searchText }),
    (alice, t) => alice.collection.queryCollectionBrowser({ mode: "notes", query: t.searchText }),
  ],
  executeBrowserBulkAction: [
    (alice, t) =>
      alice.collection.executeBrowserBulkAction({
        action: "change_home_deck",
        mode: "cards",
        ids: [t.cardId],
        targetDeckId: alice.ids.deckId,
      }),
    (alice, t) =>
      alice.collection.executeBrowserBulkAction({
        action: "change_home_deck",
        mode: "notes",
        ids: [alice.ids.noteId],
        targetDeckId: t.deckId,
      }),
    (alice, t) =>
      alice.collection.executeBrowserBulkAction({
        action: "set_card_state",
        cardIds: [t.cardId],
        stateAction: "suspend",
      }),
    (alice, t) =>
      alice.collection.executeBrowserBulkAction({
        action: "set_due_date",
        cardIds: [t.reviewedCardId],
        minOffsetDays: 1,
        maxOffsetDays: 1,
        updateInterval: false,
      }),
    (alice, t) =>
      alice.collection.executeBrowserBulkAction({
        action: "reset_cards",
        cardIds: [t.reviewedCardId],
        restoreNewPosition: false,
        resetCounts: true,
      }),
    (alice, t) =>
      alice.collection.executeBrowserBulkAction({
        action: "update_tags",
        mode: "notes",
        ids: [t.noteId],
        addTags: ["x"],
      }),
    (alice, t) =>
      alice.collection.executeBrowserBulkAction({
        action: "trash_notes",
        mode: "cards",
        ids: [t.cardId],
      }),
    (alice, t) =>
      alice.collection.executeBrowserBulkAction({
        action: "change_note_type",
        noteIds: [t.noteId],
        targetNoteTypeId: alice.ids.customNoteTypeId,
        fieldMapping: {},
        templateMapping: {},
        confirmOrphanCards: true,
      }),
    (alice, t) =>
      alice.collection.executeBrowserBulkAction({
        action: "change_note_type",
        noteIds: [alice.ids.noteId],
        targetNoteTypeId: t.customNoteTypeId,
        fieldMapping: {},
        templateMapping: {},
        confirmOrphanCards: true,
      }),
    (alice, t) =>
      alice.collection.executeBrowserBulkAction({
        action: "find_replace",
        noteIds: [t.noteId],
        find: t.searchText,
        replace: "x",
        fieldName: null,
        useRegex: false,
        caseSensitive: false,
      }),
  ],
  previewBrowserChangeNoteType: [
    (alice, t) =>
      alice.collection.previewBrowserChangeNoteType({
        noteIds: [t.noteId],
        targetNoteTypeId: alice.ids.customNoteTypeId,
        fieldMapping: {},
        templateMapping: {},
      }),
    (alice, t) =>
      alice.collection.previewBrowserChangeNoteType({
        noteIds: [alice.ids.noteId],
        targetNoteTypeId: t.customNoteTypeId,
        fieldMapping: {},
        templateMapping: {},
      }),
  ],
  previewBrowserFindReplace: [
    (alice, t) =>
      alice.collection.previewBrowserFindReplace({
        noteIds: [t.noteId],
        find: t.searchText,
        replace: "x",
        fieldName: null,
        useRegex: false,
        caseSensitive: false,
      }),
  ],
  restoreTrashItems: [
    (alice, t) => alice.collection.restoreTrashItems({ deckIds: [t.trashedDeckId] }),
    (alice, t) => alice.collection.restoreTrashItems({ noteIds: [t.trashedNoteId] }),
    (alice, t) => alice.collection.restoreTrashItems({ cardIds: [t.trashedCardId] }),
    (alice, t) =>
      alice.collection.restoreTrashItems({
        cardIds: [alice.ids.trashedCardId],
        targetDeckId: t.deckId,
      }),
  ],
  purgeTrashItems: [
    (alice, t) => alice.collection.purgeTrashItems({ deckIds: [t.trashedDeckId] }),
    (alice, t) => alice.collection.purgeTrashItems({ noteIds: [t.trashedNoteId] }),
    (alice, t) => alice.collection.purgeTrashItems({ cardIds: [t.trashedCardId] }),
  ],
  emptyTrash: "empties the caller's own Trash; names no item",
  updateCollectionPreferences: "changes the caller's own preferences; names no item",
  checkNoteDuplicate: [
    (alice, t) =>
      alice.collection.checkNoteDuplicate({
        noteTypeId: t.basicNoteTypeId,
        sortFieldValue: "x",
      }),
    (alice, t) =>
      alice.collection.checkNoteDuplicate({
        noteTypeId: alice.ids.basicNoteTypeId,
        sortFieldValue: `${t.searchText} front`,
      }),
  ],
  createStandardNote: [
    (alice, t) =>
      alice.collection.createStandardNote({
        noteTypeId: t.basicNoteTypeId,
        deckId: alice.ids.deckId,
        fields: { Front: "x", Back: "y" },
        tags: [],
      }),
    (alice, t) =>
      alice.collection.createStandardNote({
        noteTypeId: alice.ids.basicNoteTypeId,
        deckId: t.deckId,
        fields: { Front: "x", Back: "y" },
        tags: [],
      }),
    (alice, t) =>
      alice.collection.createStandardNote({
        noteTypeId: alice.ids.basicNoteTypeId,
        deckId: alice.ids.deckId,
        fields: { Front: `<img src="openstudy-media://${t.mediaAssetId}">`, Back: "y" },
        tags: [],
      }),
  ],
  executeCollectionCommand: "covered by app-commands.test.ts",
  getStudySession: [
    (alice, t) => alice.collection.getStudySession({ deckId: t.deckId }),
    (alice, t) => alice.collection.getStudySession({ filteredDeckId: t.filteredDeckId }),
    (alice, t) =>
      alice.collection.getStudySession({
        deckId: alice.ids.deckId,
        preferredCardId: t.cardId,
      }),
    (alice, t) =>
      alice.collection.getStudySession({
        lastActiveTarget: { kind: "deck", deckId: t.deckId },
      }),
  ],
  revealStudyCard: [
    (alice, t) => alice.collection.revealStudyCard({ deckId: alice.ids.deckId, cardId: t.cardId }),
    (alice, t) => alice.collection.revealStudyCard({ deckId: t.deckId, cardId: t.cardId }),
    (alice, t) =>
      alice.collection.revealStudyCard({
        filteredDeckId: t.filteredDeckId,
        cardId: alice.ids.cardId,
      }),
    (alice, t) =>
      alice.collection.revealStudyCard({
        deckId: alice.ids.deckId,
        cardId: alice.ids.reviewedCardId,
        submittedAnswer: "x",
        refreshOnly: true,
        existingAttemptId: t.attemptId,
      }),
  ],
  rateStudyCard: [
    (alice, t) =>
      alice.collection.rateStudyCard({
        deckId: alice.ids.deckId,
        cardId: t.cardId,
        rating: 3,
        durationMs: 1,
      }),
    (alice, t) =>
      alice.collection.rateStudyCard({
        deckId: alice.ids.deckId,
        cardId: alice.ids.cardId,
        attemptId: t.attemptId,
        rating: 3,
        durationMs: 1,
      }),
  ],
  applyStudyCardAction: [
    (alice, t) =>
      alice.collection.applyStudyCardAction({
        deckId: alice.ids.deckId,
        cardId: t.cardId,
        action: "suspend_note",
      }),
    (alice, t) =>
      alice.collection.applyStudyCardAction({
        deckId: alice.ids.deckId,
        cardId: t.cardId,
        action: "trash_note",
      }),
  ],
  undoStudyAction: [
    (alice, t) =>
      alice.collection.undoStudyAction({
        deckId: alice.ids.deckId,
        entry: {
          id: "undo",
          label: "Undo",
          cardId: t.reviewedCardId,
          action: { kind: "review", reviewId: t.reviewId },
        },
      }),
    (alice, t) =>
      alice.collection.undoStudyAction({
        deckId: alice.ids.deckId,
        entry: {
          id: "undo",
          label: "Undo",
          cardId: t.noteId,
          action: { kind: "note_restore", noteId: t.trashedNoteId },
        },
      }),
    (alice, t) => {
      const scheduling = aliceScheduling(alice);
      return alice.collection.undoStudyAction({
        deckId: alice.ids.deckId,
        entry: {
          id: "undo",
          label: "Undo",
          cardId: t.reviewedCardId,
          action: {
            kind: "scheduling_restore",
            actionKind: "suspend_card",
            snapshots: [{ cardId: t.reviewedCardId, previousScheduling: scheduling }],
          },
        },
      });
    },
  ],
  getStudyCardInfo: [(alice, t) => alice.collection.getStudyCardInfo(t.reviewedCardId)],
  uploadMediaAsset: "names only its own new ID; see media.test.ts",
  uploadOfflineMediaAsset: "covered by offline-sync.test.ts",
  signMediaAssets: "covered by media.test.ts",
  deleteMediaAsset: [
    (alice, t) => alice.collection.deleteMediaAsset({ mediaAssetId: t.mediaAssetId }),
  ],
};

/**
 * The bound User's own account. Each method acts only on the bound User's tokens and grant, so
 * none can name another User's data.
 */
const ACCOUNT_METHODS: Record<keyof AccountHandle, string> = {
  createPersonalAccessToken: "creates the caller's own PAT",
  listPersonalAccessTokens: "lists the caller's own PATs",
  revokePersonalAccessToken: "covered by personal-access-tokens.test.ts",
  getOfflineGrantCookieUpdate: "the bound User's own offline browser grant",
};

/** Instance administration names other Users by design; the services require an active admin. */
const ADMIN_METHODS: Record<keyof AdminHandle, string> = {
  createInvitation: "Instance administration; no Collection data",
  listInvitations: "Instance administration; no Collection data",
  revokeInvitation: "Instance administration; no Collection data",
  listUsers: "Instance administration; no Collection data",
  setUserRole: "Instance administration; no Collection data",
  setUserDisabled: "Instance administration; no Collection data",
};

/** Instance-wide methods take no User, so none acts on a Collection as anyone. */
const INSTANCE_WIDE_METHODS: Record<keyof InstanceRuntimeHandle, string> = {
  checkReadiness: "Instance health; no Collection data",
  admit: "binds handles to the session User; see session-user-handle.test.ts",
  isAdmittingTraffic: "Instance readiness; no Collection data",
  getAuthMetadata: "Instance authentication settings; no Collection data",
  isTrustedRequestOrigin: "request origin check; no Collection data",
  handleAuthRequest: "Better Auth routes; no Collection data",
  handlePublicApiRequest: "covered by public-api.test.ts",
  getActiveSession: "resolves the caller's own session",
  getOfflineGrantCookieUpdate: "refreshes or locks the request's own offline grant; issues none",
  previewInvitation: "Instance administration; no Collection data",
  redeemInvitation: "Instance administration; no Collection data",
  allowsOfflineNoteEdits: "Instance setting; no Collection data",
  serveSignedMediaRequest: "covered by media.test.ts",
};

function aliceScheduling(alice: BoundLearner) {
  const snapshot = alice.collection.getCollectionSnapshot();
  if (!snapshot.ok) throw new Error(snapshot.error);
  const card = snapshot.data.cards.find((row) => row.id === alice.ids.cardId);
  if (!card) throw new Error("No Card");
  return { ...card.scheduling, suspended: true };
}

/** Members of `InstanceRuntime` that are not on the route-reachable handle. */
const IN_PROCESS_ONLY = ["actAs", "bootstrap", "runScheduledCleanupTick", "close"];

describe("app server functions and session routes", () => {
  test("classifies every member of the runtime handle and of each session-bound handle", async () => {
    const world = await worlds.start();
    const sorted = (keys: Iterable<string>) => [...keys].sort();
    const runtime = Object.keys(world.harness.runtime).filter(
      (member) => !IN_PROCESS_ONLY.includes(member),
    );
    expect(sorted(runtime)).toEqual(sorted(Object.keys(INSTANCE_WIDE_METHODS)));
    const { handle } = world.alice;
    expect(sorted(Object.keys(handle.collection))).toEqual(sorted(Object.keys(COLLECTION_PROBES)));
    expect(sorted(Object.keys(handle.account))).toEqual(sorted(Object.keys(ACCOUNT_METHODS)));
    expect(sorted(Object.keys(handle.admin))).toEqual(sorted(Object.keys(ADMIN_METHODS)));
  });

  test("every runtime call naming another User's item answers as if it were missing and changes nothing", async () => {
    const world = await worlds.start();
    const probes = Object.entries(COLLECTION_PROBES).flatMap(([method, entry]) =>
      typeof entry === "string"
        ? []
        : entry.map((probe, index) => ({ label: `${method}#${index}`, probe })),
    );

    for (const { label, probe } of probes) {
      await expectIndistinguishableFromMissing(
        world,
        (target) =>
          probe({ collection: world.alice.handle.collection, ids: world.alice.ids }, target),
        label,
      );
    }
  });

  test("whole-Collection reads return only the caller's data", async () => {
    const world = await worlds.start();
    const collection = world.alice.handle.collection;
    // Each read, and whether it shows something identifying Alice's own Collection.
    const reads: Record<string, readonly [unknown, boolean]> = {
      getUserCollection: [collection.getUserCollection(), true],
      getCollectionSnapshot: [collection.getCollectionSnapshot(), true],
      getCollectionOverview: [collection.getCollectionOverview(), true],
      getNoteTypesOverview: [collection.getNoteTypesOverview(), true],
      getCollectionTrash: [collection.getCollectionTrash(), true],
      queryCollectionBrowserCards: [collection.queryCollectionBrowser({ mode: "cards" }), true],
      queryCollectionBrowserNotes: [collection.queryCollectionBrowser({ mode: "notes" }), true],
      getCollectionStats: [
        collection.getCollectionStats({
          scope: { kind: "collection" },
          historicalWindow: "1m",
        }),
        false,
      ],
      getStudySession: [await collection.getStudySession(), true],
    };

    for (const [read, [result, showsOwnData]] of Object.entries(reads)) {
      expect({ read, ok: (result as { ok?: boolean } | null)?.ok ?? true }).toEqual({
        read,
        ok: true,
      });
      const text = JSON.stringify(result);
      const leaked = Object.entries(world.bob.ids).filter(([, id]) => text.includes(id));
      expect({ read, leaked }).toEqual({ read, leaked: [] });
      const own = Object.values(world.alice.ids).some((id) => text.includes(id));
      expect({ read, own }).toEqual({ read, own: showsOwnData });
    }
  });
});
