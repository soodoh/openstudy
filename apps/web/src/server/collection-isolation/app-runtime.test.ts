import { afterEach, describe, expect, test } from "bun:test";
import type { InstanceRuntimeHandle } from "../runtime-registry";
import {
  type CollectionIds,
  createIsolationWorlds,
  expectIndistinguishableFromMissing,
  type IsolationWorld,
  type SeededLearner,
} from "./fixture";

const worlds = createIsolationWorlds();

afterEach(() => worlds.cleanup());

/** Calls one runtime handle method as Alice, naming the target's IDs. */
type RuntimeProbe = (
  runtime: InstanceRuntimeHandle,
  alice: Pick<SeededLearner, "userId" | "viewer" | "ids">,
  target: CollectionIds,
) => unknown;

/**
 * Every runtime handle method the session routes and server functions call with the signed-in
 * User's ID, with each way it can name another User's data. A string explains why a method
 * has no probe here. A new handle method fails typechecking until it is classified.
 */
const RUNTIME_PROBES: Record<keyof InstanceRuntimeHandle, readonly RuntimeProbe[] | string> = {
  checkReadiness: "Instance health; no Collection data",
  admit: "binds handles to the session User; see session-user-handle.test.ts",
  isAdmittingTraffic: "Instance readiness; no Collection data",
  getAuthMetadata: "Instance authentication settings; no Collection data",
  isTrustedRequestOrigin: "request origin check; no Collection data",
  handleAuthRequest: "Better Auth routes; no Collection data",
  handlePublicApiRequest: "covered by public-api.test.ts",
  getActiveSession: "resolves the caller's own session",
  getOfflineGrantCookieUpdate: "the caller's own offline browser grant",
  previewInvitation: "Instance administration; no Collection data",
  redeemInvitation: "Instance administration; no Collection data",
  createInvitation: "Instance administration; no Collection data",
  listInvitations: "Instance administration; no Collection data",
  revokeInvitation: "Instance administration; no Collection data",
  listUsers: "Instance administration; no Collection data",
  setUserRole: "Instance administration; no Collection data",
  setUserDisabled: "Instance administration; no Collection data",
  createPersonalAccessToken: "creates the caller's own PAT",
  listPersonalAccessTokens: "lists the caller's own PATs",
  revokePersonalAccessToken: "covered by personal-access-tokens.test.ts",
  prepareAnkiExport: "covered by anki-export.test.ts",
  stageAnkiImport:
    "reads an uploaded file; foreign Media Asset references are covered by anki-import-service.test.ts",
  confirmAnkiImport: [
    (runtime, alice, t) => runtime.confirmAnkiImport(alice.userId, t.ankiImportSessionId, false),
    (runtime, alice, t) => runtime.confirmAnkiImport(alice.userId, t.ankiImportSessionId, true),
  ],
  cancelAnkiImport: [
    (runtime, alice, t) => runtime.cancelAnkiImport(alice.userId, t.ankiImportSessionId),
  ],
  getUserCollection: "returns the caller's own Collection; see the whole-Collection reads test",
  getCollectionSnapshot: "names no item; see the whole-Collection reads test",
  reseedCollection: "covered by offline-sync.test.ts",
  getCollectionChanges: "covered by offline-sync.test.ts",
  allowsOfflineNoteEdits: "Instance setting; no Collection data",
  applyOfflineChange: "covered by offline-sync.test.ts",
  getCollectionOverview: "names no item; see the whole-Collection reads test",
  getCollectionStats: [
    (runtime, alice, t) =>
      runtime.getCollectionStats(alice.userId, {
        scope: { kind: "deck", deckId: t.deckId },
        historicalWindow: "1m",
      }),
    (runtime, alice, t) =>
      runtime.getCollectionStats(alice.userId, {
        scope: { kind: "search", query: t.searchText },
        historicalWindow: "1m",
      }),
  ],
  createDeck: [
    (runtime, alice, t) => runtime.createDeck(alice.userId, { name: "x", parentDeckId: t.deckId }),
    (runtime, alice, t) => runtime.createDeck(alice.userId, { name: "x", presetId: t.presetId }),
  ],
  renameDeck: [
    (runtime, alice, t) => runtime.renameDeck(alice.userId, { deckId: t.deckId, name: "x" }),
  ],
  moveDeck: [
    (runtime, alice, t) =>
      runtime.moveDeck(alice.userId, { deckId: t.childDeckId, parentDeckId: null }),
    (runtime, alice, t) =>
      runtime.moveDeck(alice.userId, { deckId: alice.ids.deckId, parentDeckId: t.deckId }),
  ],
  updateDeckSettings: [
    (runtime, alice, t) =>
      runtime.updateDeckSettings(alice.userId, { deckId: t.deckId, presetId: alice.ids.presetId }),
    (runtime, alice, t) =>
      runtime.updateDeckSettings(alice.userId, { deckId: alice.ids.deckId, presetId: t.presetId }),
  ],
  applyPresetToSubdecks: [
    (runtime, alice, t) =>
      runtime.applyPresetToSubdecks(alice.userId, {
        deckId: t.deckId,
        presetId: alice.ids.presetId,
      }),
    (runtime, alice, t) =>
      runtime.applyPresetToSubdecks(alice.userId, {
        deckId: alice.ids.deckId,
        presetId: t.presetId,
      }),
  ],
  unburyDeck: [(runtime, alice, t) => runtime.unburyDeck(alice.userId, { deckId: t.deckId })],
  previewFilteredDeck: [
    (runtime, alice, t) =>
      runtime.previewFilteredDeck(alice.userId, {
        filters: [{ search: t.searchText, limit: 10, order: "order_added" }],
      }),
    (runtime, alice, t) =>
      runtime.previewFilteredDeck(alice.userId, {
        filters: [{ search: "tag:filtered", limit: 10, order: "order_added" }],
        excludeFilteredDeckId: t.filteredDeckId,
      }),
  ],
  createFilteredDeck:
    "filters are search text; their scoping is probed through previewFilteredDeck, and the ID through app-commands.test.ts",
  updateFilteredDeck: [
    (runtime, alice, t) =>
      runtime.updateFilteredDeck(alice.userId, { filteredDeckId: t.filteredDeckId, name: "x" }),
  ],
  rebuildFilteredDeck: [
    (runtime, alice, t) =>
      runtime.rebuildFilteredDeck(alice.userId, { filteredDeckId: t.filteredDeckId }),
  ],
  emptyFilteredDeck: [
    (runtime, alice, t) =>
      runtime.emptyFilteredDeck(alice.userId, { filteredDeckId: t.filteredDeckId }),
  ],
  deleteFilteredDeck: [
    (runtime, alice, t) =>
      runtime.deleteFilteredDeck(alice.userId, { filteredDeckId: t.filteredDeckId }),
  ],
  createDeckPreset: "names only its own new ID; see app-commands.test.ts",
  updateDeckPreset: [
    (runtime, alice, t) =>
      runtime.updateDeckPreset(alice.userId, { presetId: t.presetId, name: "x" }),
  ],
  deleteDeckPreset: [
    (runtime, alice, t) => runtime.deleteDeckPreset(alice.userId, { presetId: t.presetId }),
  ],
  previewDeckPresetReschedule: [
    (runtime, alice, t) =>
      runtime.previewDeckPresetReschedule(alice.userId, {
        presetId: t.presetId,
        mode: "memory_state",
      }),
  ],
  rescheduleDeckPresetCards: [
    (runtime, alice, t) =>
      runtime.rescheduleDeckPresetCards(alice.userId, {
        presetId: t.presetId,
        mode: "memory_state",
      }),
  ],
  trashDeck: [(runtime, alice, t) => runtime.trashDeck(alice.userId, { deckId: t.deckId })],
  restoreDeck: [
    (runtime, alice, t) => runtime.restoreDeck(alice.userId, { deckId: t.trashedDeckId }),
  ],
  getNoteDetail: [(runtime, alice, t) => runtime.getNoteDetail(alice.userId, t.noteId)],
  updateNote: [
    (runtime, alice, t) =>
      runtime.updateNote(alice.userId, { noteId: t.noteId, fields: { Front: "x", Back: "y" } }),
    (runtime, alice, t) =>
      runtime.updateNote(alice.userId, {
        noteId: alice.ids.noteId,
        fields: { Front: `<img src="openstudy-media://${t.mediaAssetId}">`, Back: "y" },
      }),
  ],
  trashNote: [(runtime, alice, t) => runtime.trashNote(alice.userId, { noteId: t.noteId })],
  restoreNote: [
    (runtime, alice, t) => runtime.restoreNote(alice.userId, { noteId: t.trashedNoteId }),
    (runtime, alice, t) =>
      runtime.restoreNote(alice.userId, {
        noteId: alice.ids.trashedNoteId,
        targetDeckId: t.deckId,
      }),
  ],
  trashCard: [(runtime, alice, t) => runtime.trashCard(alice.userId, { cardId: t.cardId })],
  restoreCard: [
    (runtime, alice, t) => runtime.restoreCard(alice.userId, { cardId: t.trashedCardId }),
    (runtime, alice, t) =>
      runtime.restoreCard(alice.userId, {
        cardId: alice.ids.trashedCardId,
        targetDeckId: t.deckId,
      }),
  ],
  getNoteTypesOverview: "names no item; see the whole-Collection reads test",
  createNoteType: "names only its own new IDs; see app-commands.test.ts",
  updateNoteType: [
    (runtime, alice, t) =>
      runtime.updateNoteType(alice.userId, { noteTypeId: t.customNoteTypeId, name: "x" }),
    (runtime, alice, t) =>
      runtime.updateNoteType(alice.userId, { noteTypeId: t.basicNoteTypeId, css: "x" }),
  ],
  deleteNoteType: [
    (runtime, alice, t) => runtime.deleteNoteType(alice.userId, { noteTypeId: t.customNoteTypeId }),
    (runtime, alice, t) => runtime.deleteNoteType(alice.userId, { noteTypeId: t.basicNoteTypeId }),
  ],
  getCollectionTrash: "names no item; see the whole-Collection reads test",
  queryCollectionBrowser: [
    (runtime, alice, t) =>
      runtime.queryCollectionBrowser(alice.userId, { mode: "cards", query: t.searchText }),
    (runtime, alice, t) =>
      runtime.queryCollectionBrowser(alice.userId, { mode: "notes", query: t.searchText }),
  ],
  executeBrowserBulkAction: [
    (runtime, alice, t) =>
      runtime.executeBrowserBulkAction(alice.userId, {
        action: "change_home_deck",
        mode: "cards",
        ids: [t.cardId],
        targetDeckId: alice.ids.deckId,
      }),
    (runtime, alice, t) =>
      runtime.executeBrowserBulkAction(alice.userId, {
        action: "change_home_deck",
        mode: "notes",
        ids: [alice.ids.noteId],
        targetDeckId: t.deckId,
      }),
    (runtime, alice, t) =>
      runtime.executeBrowserBulkAction(alice.userId, {
        action: "set_card_state",
        cardIds: [t.cardId],
        stateAction: "suspend",
      }),
    (runtime, alice, t) =>
      runtime.executeBrowserBulkAction(alice.userId, {
        action: "set_due_date",
        cardIds: [t.reviewedCardId],
        minOffsetDays: 1,
        maxOffsetDays: 1,
        updateInterval: false,
      }),
    (runtime, alice, t) =>
      runtime.executeBrowserBulkAction(alice.userId, {
        action: "reset_cards",
        cardIds: [t.reviewedCardId],
        restoreNewPosition: false,
        resetCounts: true,
      }),
    (runtime, alice, t) =>
      runtime.executeBrowserBulkAction(alice.userId, {
        action: "update_tags",
        mode: "notes",
        ids: [t.noteId],
        addTags: ["x"],
      }),
    (runtime, alice, t) =>
      runtime.executeBrowserBulkAction(alice.userId, {
        action: "trash_notes",
        mode: "cards",
        ids: [t.cardId],
      }),
    (runtime, alice, t) =>
      runtime.executeBrowserBulkAction(alice.userId, {
        action: "change_note_type",
        noteIds: [t.noteId],
        targetNoteTypeId: alice.ids.customNoteTypeId,
        fieldMapping: {},
        templateMapping: {},
        confirmOrphanCards: true,
      }),
    (runtime, alice, t) =>
      runtime.executeBrowserBulkAction(alice.userId, {
        action: "change_note_type",
        noteIds: [alice.ids.noteId],
        targetNoteTypeId: t.customNoteTypeId,
        fieldMapping: {},
        templateMapping: {},
        confirmOrphanCards: true,
      }),
    (runtime, alice, t) =>
      runtime.executeBrowserBulkAction(alice.userId, {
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
    (runtime, alice, t) =>
      runtime.previewBrowserChangeNoteType(alice.userId, {
        noteIds: [t.noteId],
        targetNoteTypeId: alice.ids.customNoteTypeId,
        fieldMapping: {},
        templateMapping: {},
      }),
    (runtime, alice, t) =>
      runtime.previewBrowserChangeNoteType(alice.userId, {
        noteIds: [alice.ids.noteId],
        targetNoteTypeId: t.customNoteTypeId,
        fieldMapping: {},
        templateMapping: {},
      }),
  ],
  previewBrowserFindReplace: [
    (runtime, alice, t) =>
      runtime.previewBrowserFindReplace(alice.userId, {
        noteIds: [t.noteId],
        find: t.searchText,
        replace: "x",
        fieldName: null,
        useRegex: false,
        caseSensitive: false,
      }),
  ],
  restoreTrashItems: [
    (runtime, alice, t) => runtime.restoreTrashItems(alice.userId, { deckIds: [t.trashedDeckId] }),
    (runtime, alice, t) => runtime.restoreTrashItems(alice.userId, { noteIds: [t.trashedNoteId] }),
    (runtime, alice, t) => runtime.restoreTrashItems(alice.userId, { cardIds: [t.trashedCardId] }),
    (runtime, alice, t) =>
      runtime.restoreTrashItems(alice.userId, {
        cardIds: [alice.ids.trashedCardId],
        targetDeckId: t.deckId,
      }),
  ],
  purgeTrashItems: [
    (runtime, alice, t) => runtime.purgeTrashItems(alice.userId, { deckIds: [t.trashedDeckId] }),
    (runtime, alice, t) => runtime.purgeTrashItems(alice.userId, { noteIds: [t.trashedNoteId] }),
    (runtime, alice, t) => runtime.purgeTrashItems(alice.userId, { cardIds: [t.trashedCardId] }),
  ],
  emptyTrash: "empties the caller's own Trash; names no item",
  updateCollectionPreferences: "changes the caller's own preferences; names no item",
  checkNoteDuplicate: [
    (runtime, alice, t) =>
      runtime.checkNoteDuplicate(alice.userId, {
        noteTypeId: t.basicNoteTypeId,
        sortFieldValue: "x",
      }),
    (runtime, alice, t) =>
      runtime.checkNoteDuplicate(alice.userId, {
        noteTypeId: alice.ids.basicNoteTypeId,
        sortFieldValue: `${t.searchText} front`,
      }),
  ],
  createStandardNote: [
    (runtime, alice, t) =>
      runtime.createStandardNote(alice.userId, {
        noteTypeId: t.basicNoteTypeId,
        deckId: alice.ids.deckId,
        fields: { Front: "x", Back: "y" },
        tags: [],
      }),
    (runtime, alice, t) =>
      runtime.createStandardNote(alice.userId, {
        noteTypeId: alice.ids.basicNoteTypeId,
        deckId: t.deckId,
        fields: { Front: "x", Back: "y" },
        tags: [],
      }),
    (runtime, alice, t) =>
      runtime.createStandardNote(alice.userId, {
        noteTypeId: alice.ids.basicNoteTypeId,
        deckId: alice.ids.deckId,
        fields: { Front: `<img src="openstudy-media://${t.mediaAssetId}">`, Back: "y" },
        tags: [],
      }),
  ],
  executeCollectionCommand: "covered by app-commands.test.ts",
  getStudySession: [
    (runtime, alice, t) => runtime.getStudySession(alice.viewer, { deckId: t.deckId }),
    (runtime, alice, t) =>
      runtime.getStudySession(alice.viewer, { filteredDeckId: t.filteredDeckId }),
    (runtime, alice, t) =>
      runtime.getStudySession(alice.viewer, {
        deckId: alice.ids.deckId,
        preferredCardId: t.cardId,
      }),
    (runtime, alice, t) =>
      runtime.getStudySession(alice.viewer, {
        lastActiveTarget: { kind: "deck", deckId: t.deckId },
      }),
  ],
  revealStudyCard: [
    (runtime, alice, t) =>
      runtime.revealStudyCard(alice.viewer, { deckId: alice.ids.deckId, cardId: t.cardId }),
    (runtime, alice, t) =>
      runtime.revealStudyCard(alice.viewer, { deckId: t.deckId, cardId: t.cardId }),
    (runtime, alice, t) =>
      runtime.revealStudyCard(alice.viewer, {
        filteredDeckId: t.filteredDeckId,
        cardId: alice.ids.cardId,
      }),
    (runtime, alice, t) =>
      runtime.revealStudyCard(alice.viewer, {
        deckId: alice.ids.deckId,
        cardId: alice.ids.reviewedCardId,
        submittedAnswer: "x",
        refreshOnly: true,
        existingAttemptId: t.attemptId,
      }),
  ],
  rateStudyCard: [
    (runtime, alice, t) =>
      runtime.rateStudyCard(alice.viewer, {
        deckId: alice.ids.deckId,
        cardId: t.cardId,
        rating: 3,
        durationMs: 1,
      }),
    (runtime, alice, t) =>
      runtime.rateStudyCard(alice.viewer, {
        deckId: alice.ids.deckId,
        cardId: alice.ids.cardId,
        attemptId: t.attemptId,
        rating: 3,
        durationMs: 1,
      }),
  ],
  applyStudyCardAction: [
    (runtime, alice, t) =>
      runtime.applyStudyCardAction(alice.viewer, {
        deckId: alice.ids.deckId,
        cardId: t.cardId,
        action: "suspend_note",
      }),
    (runtime, alice, t) =>
      runtime.applyStudyCardAction(alice.viewer, {
        deckId: alice.ids.deckId,
        cardId: t.cardId,
        action: "trash_note",
      }),
  ],
  undoStudyAction: [
    (runtime, alice, t) =>
      runtime.undoStudyAction(alice.viewer, {
        deckId: alice.ids.deckId,
        entry: {
          id: "undo",
          label: "Undo",
          cardId: t.reviewedCardId,
          action: { kind: "review", reviewId: t.reviewId },
        },
      }),
    (runtime, alice, t) =>
      runtime.undoStudyAction(alice.viewer, {
        deckId: alice.ids.deckId,
        entry: {
          id: "undo",
          label: "Undo",
          cardId: t.noteId,
          action: { kind: "note_restore", noteId: t.trashedNoteId },
        },
      }),
    (runtime, alice, t) => {
      const scheduling = aliceScheduling(runtime, alice);
      return runtime.undoStudyAction(alice.viewer, {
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
  getStudyCardInfo: [
    (runtime, alice, t) => runtime.getStudyCardInfo(alice.userId, t.reviewedCardId),
  ],
  uploadMediaAsset: "names only its own new ID; see media.test.ts",
  uploadOfflineMediaAsset: "covered by offline-sync.test.ts",
  signMediaAssets: "covered by media.test.ts",
  deleteMediaAsset: [
    (runtime, alice, t) => runtime.deleteMediaAsset(alice.userId, { mediaAssetId: t.mediaAssetId }),
  ],
  serveSignedMediaRequest: "covered by media.test.ts",
};

function aliceScheduling(
  runtime: InstanceRuntimeHandle,
  alice: Pick<SeededLearner, "userId" | "viewer" | "ids">,
) {
  const snapshot = runtime.getCollectionSnapshot(alice.userId);
  if (!snapshot.ok) throw new Error(snapshot.error);
  const card = snapshot.data.cards.find((row) => row.id === alice.ids.cardId);
  if (!card) throw new Error("No Card");
  return { ...card.scheduling, suspended: true };
}

function aliceOf(world: IsolationWorld) {
  return { userId: world.alice.userId, viewer: world.alice.viewer, ids: world.alice.ids };
}

describe("app server functions and session routes", () => {
  test("every runtime call naming another User's item answers as if it were missing and changes nothing", async () => {
    const world = await worlds.start();
    const probes = Object.entries(RUNTIME_PROBES).flatMap(([method, entry]) =>
      typeof entry === "string"
        ? []
        : entry.map((probe, index) => ({ label: `${method}#${index}`, probe })),
    );

    for (const { label, probe } of probes) {
      await expectIndistinguishableFromMissing(
        world,
        (target) => probe(world.harness.runtime, aliceOf(world), target),
        label,
      );
    }
  });

  test("whole-Collection reads return only the caller's data", async () => {
    const world = await worlds.start();
    const runtime = world.harness.runtime;
    const userId = world.alice.userId;
    // Each read, and whether it shows something identifying Alice's own Collection.
    const reads: Record<string, readonly [unknown, boolean]> = {
      getUserCollection: [runtime.getUserCollection(userId), true],
      getCollectionSnapshot: [runtime.getCollectionSnapshot(userId), true],
      getCollectionOverview: [runtime.getCollectionOverview(userId), true],
      getNoteTypesOverview: [runtime.getNoteTypesOverview(world.alice.viewer), true],
      getCollectionTrash: [runtime.getCollectionTrash(userId), true],
      queryCollectionBrowserCards: [
        runtime.queryCollectionBrowser(userId, { mode: "cards" }),
        true,
      ],
      queryCollectionBrowserNotes: [
        runtime.queryCollectionBrowser(userId, { mode: "notes" }),
        true,
      ],
      getCollectionStats: [
        runtime.getCollectionStats(userId, {
          scope: { kind: "collection" },
          historicalWindow: "1m",
        }),
        false,
      ],
      getStudySession: [await runtime.getStudySession(world.alice.viewer), true],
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
