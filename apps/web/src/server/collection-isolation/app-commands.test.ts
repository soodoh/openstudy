import { afterEach, describe, expect, test } from "bun:test";
import { executeCollectionCommand, openDatabase } from "@openstudy/db";
import {
  type CollectionSnapshot,
  type DeckPresetConfig,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  type OnlineCommandType,
  type SchedulingState,
} from "@openstudy/domain";
import {
  type CollectionIds,
  commandsAs,
  createIsolationWorlds,
  expectIndistinguishableFromMissing,
  expectIndistinguishableFromOwn,
  type IsolationWorld,
} from "./fixture";

const worlds = createIsolationWorlds();

afterEach(() => worlds.cleanup());

function envelope(collectionId: string, command: DomainCommand) {
  return {
    schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
    operationId: crypto.randomUUID(),
    collectionId,
    command,
  } as const;
}

interface AliceContext {
  readonly ids: CollectionIds;
  readonly scheduling: SchedulingState;
  readonly studyDay: string;
  readonly basicTemplateId: string;
  readonly presetConfig: DeckPresetConfig;
  /** One new ID per name, shared by both runs of a probe. */
  readonly fresh: (name: string) => string;
}

type CommandAttack = (target: CollectionIds, alice: AliceContext) => DomainCommand;

/**
 * Every online command, with each way it can name another User's data. A new online command
 * type fails typechecking here until its cross-Collection references are listed. Offline
 * commands are probed through sync in `offline-sync.test.ts`.
 */
const COMMAND_ATTACKS: Record<OnlineCommandType, readonly CommandAttack[]> = {
  // Collection preferences name no item.
  "collection.update_preferences": [],
  // Names only its own new ID; see ID_COLLISIONS.
  "deck_preset.create": [],
  "deck_preset.update": [
    (t) => ({ type: "deck_preset.update", payload: { id: t.presetId, name: "x" } }),
  ],
  "deck_preset.delete": [(t) => ({ type: "deck_preset.delete", payload: { id: t.presetId } })],
  "deck_preset.reschedule_cards": [
    (t) => ({
      type: "deck_preset.reschedule_cards",
      payload: { presetId: t.presetId, mode: "memory_state" },
    }),
  ],
  "deck.create": [
    (t, a) => ({
      type: "deck.create",
      payload: {
        id: a.fresh("deck"),
        parentDeckId: t.deckId,
        name: "x",
        presetId: a.ids.presetId,
      },
    }),
    (t, a) => ({
      type: "deck.create",
      payload: { id: a.fresh("deck"), parentDeckId: null, name: "x", presetId: t.presetId },
    }),
  ],
  "deck.rename": [(t) => ({ type: "deck.rename", payload: { id: t.deckId, name: "x" } })],
  "deck.move": [
    (t) => ({ type: "deck.move", payload: { id: t.childDeckId, parentDeckId: null } }),
    (t, a) => ({ type: "deck.move", payload: { id: a.ids.deckId, parentDeckId: t.deckId } }),
  ],
  "deck.update": [
    (t, a) => ({ type: "deck.update", payload: { id: t.deckId, presetId: a.ids.presetId } }),
    (t, a) => ({ type: "deck.update", payload: { id: a.ids.deckId, presetId: t.presetId } }),
  ],
  "deck.apply_preset_to_subdecks": [
    (t, a) => ({
      type: "deck.apply_preset_to_subdecks",
      payload: { id: t.deckId, presetId: a.ids.presetId },
    }),
    (t, a) => ({
      type: "deck.apply_preset_to_subdecks",
      payload: { id: a.ids.deckId, presetId: t.presetId },
    }),
  ],
  "deck.unbury": [(t) => ({ type: "deck.unbury", payload: { id: t.deckId } })],
  "deck.trash": [(t) => ({ type: "deck.trash", payload: { id: t.deckId } })],
  "deck.restore": [(t) => ({ type: "deck.restore", payload: { id: t.trashedDeckId } })],
  // Filters are search text, scoped like every search; see ID_COLLISIONS for its ID.
  "filtered_deck.create": [],
  "filtered_deck.update": [
    (t) => ({ type: "filtered_deck.update", payload: { id: t.filteredDeckId, name: "x" } }),
  ],
  "filtered_deck.build": [
    (t) => ({ type: "filtered_deck.build", payload: { id: t.filteredDeckId } }),
  ],
  "filtered_deck.empty": [
    (t) => ({ type: "filtered_deck.empty", payload: { id: t.filteredDeckId } }),
  ],
  "filtered_deck.delete": [
    (t) => ({ type: "filtered_deck.delete", payload: { id: t.filteredDeckId } }),
  ],
  // Names only its own new IDs; see ID_COLLISIONS.
  "note_type.create": [],
  "note_type.update": [
    (t) => ({ type: "note_type.update", payload: { id: t.customNoteTypeId, name: "x" } }),
    (t) => ({ type: "note_type.update", payload: { id: t.basicNoteTypeId, css: "x" } }),
  ],
  "note_type.delete": [
    (t) => ({ type: "note_type.delete", payload: { id: t.customNoteTypeId } }),
    (t) => ({ type: "note_type.delete", payload: { id: t.basicNoteTypeId } }),
  ],
  "note.create": [
    (t, a) => ({
      type: "note.create",
      payload: {
        id: a.fresh("note"),
        noteTypeId: t.basicNoteTypeId,
        fields: { Front: "x", Back: "y" },
        tags: [],
        cards: [{ id: a.fresh("card"), generationKey: a.basicTemplateId, deckId: a.ids.deckId }],
      },
    }),
    (t, a) => ({
      type: "note.create",
      payload: {
        id: a.fresh("note"),
        noteTypeId: a.ids.basicNoteTypeId,
        fields: { Front: "x", Back: "y" },
        tags: [],
        cards: [{ id: a.fresh("card"), generationKey: a.basicTemplateId, deckId: t.deckId }],
      },
    }),
    (t, a) => ({
      type: "note.create",
      payload: {
        id: a.fresh("note"),
        noteTypeId: a.ids.basicNoteTypeId,
        fields: { Front: `<img src="openstudy-media://${t.mediaAssetId}">`, Back: "y" },
        tags: [],
        cards: [{ id: a.fresh("card"), generationKey: a.basicTemplateId, deckId: a.ids.deckId }],
      },
    }),
  ],
  "note.update": [
    (t) => ({
      type: "note.update",
      payload: { id: t.noteId, fields: { Front: "x", Back: "y" } },
    }),
    (t) => ({ type: "note.update", payload: { id: t.noteId, tags: ["x"] } }),
    (t, a) => ({
      type: "note.update",
      payload: {
        id: a.ids.noteId,
        fields: { Front: `<img src="openstudy-media://${t.mediaAssetId}">`, Back: "y" },
      },
    }),
  ],
  "note.trash": [(t) => ({ type: "note.trash", payload: { id: t.noteId } })],
  "note.restore": [
    (t) => ({ type: "note.restore", payload: { id: t.trashedNoteId } }),
    (t, a) => ({
      type: "note.restore",
      payload: { id: a.ids.trashedNoteId, targetDeckId: t.deckId },
    }),
  ],
  "note.bulk_update_tags": [
    (t) => ({ type: "note.bulk_update_tags", payload: { noteIds: [t.noteId], addTags: ["x"] } }),
  ],
  "note.bulk_trash": [(t) => ({ type: "note.bulk_trash", payload: { noteIds: [t.noteId] } })],
  "note.bulk_change_note_type": [
    (t, a) => ({
      type: "note.bulk_change_note_type",
      payload: {
        noteIds: [t.noteId],
        targetNoteTypeId: a.ids.customNoteTypeId,
        fieldMapping: {},
        templateMapping: {},
        confirmOrphanCards: true,
      },
    }),
    (t, a) => ({
      type: "note.bulk_change_note_type",
      payload: {
        noteIds: [a.ids.noteId],
        targetNoteTypeId: t.customNoteTypeId,
        fieldMapping: {},
        templateMapping: {},
        confirmOrphanCards: true,
      },
    }),
  ],
  "note.bulk_find_replace": [
    (t) => ({
      type: "note.bulk_find_replace",
      payload: {
        noteIds: [t.noteId],
        find: "bob",
        replace: "x",
        fieldName: null,
        useRegex: false,
        caseSensitive: false,
        confirmOrphanCards: true,
      },
    }),
  ],
  "card.trash": [(t) => ({ type: "card.trash", payload: { id: t.cardId } })],
  "card.restore": [
    (t) => ({ type: "card.restore", payload: { id: t.trashedCardId } }),
    (t, a) => ({
      type: "card.restore",
      payload: { id: a.ids.trashedCardId, targetDeckId: t.deckId },
    }),
  ],
  "trash.purge_items": [
    (t) => ({ type: "trash.purge_items", payload: { noteIds: [t.trashedNoteId] } }),
    (t) => ({ type: "trash.purge_items", payload: { cardIds: [t.trashedCardId] } }),
    (t) => ({ type: "trash.purge_items", payload: { deckIds: [t.trashedDeckId] } }),
  ],
  // Emptying Trash names no item.
  "trash.empty": [],
  "card.update_scheduling": [
    (t, a) => ({
      type: "card.update_scheduling",
      payload: { id: t.cardId, scheduling: a.scheduling },
    }),
    (t, a) => ({
      type: "card.update_scheduling",
      payload: { id: a.ids.cardId, deckId: t.deckId, scheduling: a.scheduling },
    }),
  ],
  "card.batch_update_scheduling": [
    (t, a) => ({
      type: "card.batch_update_scheduling",
      payload: { updates: [{ id: t.cardId, scheduling: a.scheduling }] },
    }),
  ],
  "card.set_due_date": [
    (t) => ({
      type: "card.set_due_date",
      payload: { cardIds: [t.cardId], minOffsetDays: 1, maxOffsetDays: 1, updateInterval: false },
    }),
  ],
  "card.reset": [
    (t) => ({
      type: "card.reset",
      payload: { cardIds: [t.cardId], restoreNewPosition: false, resetCounts: true },
    }),
  ],
  "card.bulk_change_home_deck": [
    (t, a) => ({
      type: "card.bulk_change_home_deck",
      payload: { cardIds: [t.cardId], targetDeckId: a.ids.deckId },
    }),
    (t, a) => ({
      type: "card.bulk_change_home_deck",
      payload: { cardIds: [a.ids.cardId], targetDeckId: t.deckId },
    }),
  ],
  "card.bulk_set_state": [
    (t) => ({ type: "card.bulk_set_state", payload: { cardIds: [t.cardId], action: "suspend" } }),
  ],
  "card.bury": [
    (t) => ({ type: "card.bury", payload: { cardId: t.cardId, scope: "card" } }),
    (t) => ({ type: "card.bury", payload: { cardId: t.cardId, scope: "note" } }),
  ],
  "card.suspend": [
    (t) => ({ type: "card.suspend", payload: { cardId: t.cardId, scope: "card" } }),
    (t) => ({ type: "card.suspend", payload: { cardId: t.cardId, scope: "note" } }),
  ],
  "card.unbury": [
    (t) => ({ type: "card.unbury", payload: { cardIds: [t.cardId] } }),
    (t, a) => ({ type: "card.unbury", payload: { cardIds: [a.ids.cardId, t.cardId] } }),
  ],
  "card.unsuspend": [
    (t) => ({ type: "card.unsuspend", payload: { cardIds: [t.cardId] } }),
    (t, a) => ({ type: "card.unsuspend", payload: { cardIds: [a.ids.cardId, t.cardId] } }),
  ],
  "attempt.create": [
    (t, a) => ({
      type: "attempt.create",
      payload: {
        id: a.fresh("attempt"),
        cardId: t.cardId,
        seed: "seed",
        submittedAnswer: "x",
        gradingResult: { passed: true, expected: "x", submitted: "x" },
      },
    }),
  ],
  "review.record": [
    (t, a) => reviewRecord(a, { cardId: t.reviewedCardId }),
    (t, a) => reviewRecord(a, { attemptId: t.attemptId }),
    (t, a) => reviewRecord(a, { expectedFilteredDeckId: t.filteredDeckId }),
  ],
  "review.rate": [
    (t, a) => reviewRate(a, { cardId: t.reviewedCardId }),
    (t, a) => reviewRate(a, { cardId: a.ids.cardId, attemptId: t.attemptId }),
    (t, a) => reviewRate(a, { cardId: a.ids.cardId, filteredDeckId: t.filteredDeckId }),
    (t, a) => reviewRate(a, { cardId: a.ids.cardId, targetDeckId: t.deckId }),
  ],
  "review.undo": [(t) => ({ type: "review.undo", payload: { reviewId: t.reviewId } })],
  // Names only its own new ID; see ID_COLLISIONS.
  "media_asset.create": [],
  "media_asset.delete": [(t) => ({ type: "media_asset.delete", payload: { id: t.mediaAssetId } })],
};

/**
 * Commands that take a caller-chosen ID for a new item. IDs are unique across the Instance,
 * so reusing another User's ID must fail exactly as reusing one of your own does.
 */
const ID_COLLISIONS: Partial<Record<DomainCommand["type"], readonly CommandAttack[]>> = {
  "deck_preset.create": [
    (t, a) => ({
      type: "deck_preset.create",
      payload: { id: t.presetId, name: "x", config: a.presetConfig },
    }),
  ],
  "deck.create": [
    (t, a) => ({
      type: "deck.create",
      payload: { id: t.deckId, parentDeckId: null, name: "x", presetId: a.ids.presetId },
    }),
  ],
  "filtered_deck.create": [
    (t) => ({
      type: "filtered_deck.create",
      payload: {
        id: t.filteredDeckId,
        name: "x",
        filters: [{ search: "x", limit: 1, order: "order_added" }],
        reschedule: false,
      },
    }),
  ],
  "note_type.create": [
    (t, a) => ({
      type: "note_type.create",
      payload: {
        id: t.customNoteTypeId,
        name: "x",
        kind: "standard",
        css: "",
        fields: [
          {
            id: a.fresh("field"),
            name: "Front",
            kind: "rich_text",
            ordinal: 0,
            sticky: false,
            rtl: false,
            isSortField: true,
          },
        ],
        cardTemplates: [
          {
            id: a.fresh("template"),
            name: "Card 1",
            ordinal: 0,
            frontTemplate: "{{Front}}",
            backTemplate: "{{Front}}",
            deckOverrideId: null,
          },
        ],
      },
    }),
  ],
  "note.create": [
    (t, a) => ({
      type: "note.create",
      payload: {
        id: t.noteId,
        noteTypeId: a.ids.basicNoteTypeId,
        fields: { Front: "x", Back: "y" },
        tags: [],
        cards: [{ id: a.fresh("card"), generationKey: a.basicTemplateId, deckId: a.ids.deckId }],
      },
    }),
    (t, a) => ({
      type: "note.create",
      payload: {
        id: a.fresh("note"),
        noteTypeId: a.ids.basicNoteTypeId,
        fields: { Front: "x", Back: "y" },
        tags: [],
        cards: [{ id: t.cardId, generationKey: a.basicTemplateId, deckId: a.ids.deckId }],
      },
    }),
  ],
  "card.set_due_date": [
    (t, a) => ({
      type: "card.set_due_date",
      payload: {
        cardIds: [a.ids.cardId],
        minOffsetDays: 1,
        maxOffsetDays: 1,
        updateInterval: false,
        reviewIds: [t.reviewId],
      },
    }),
  ],
  "card.reset": [
    (t, a) => ({
      type: "card.reset",
      payload: {
        cardIds: [a.ids.cardId],
        restoreNewPosition: false,
        resetCounts: true,
        reviewIds: [t.reviewId],
      },
    }),
  ],
  "attempt.create": [
    (t, a) => ({
      type: "attempt.create",
      payload: {
        id: t.attemptId,
        cardId: a.ids.cardId,
        seed: "seed",
        submittedAnswer: "x",
        gradingResult: { passed: true, expected: "x", submitted: "x" },
      },
    }),
  ],
  "review.record": [(t, a) => reviewRecord(a, { id: t.reviewId })],
  "media_asset.create": [
    (t) => ({
      type: "media_asset.create",
      payload: {
        id: t.mediaAssetId,
        originalFilename: "x.png",
        mimeType: "image/png",
        byteSize: 1,
        sha256: "0".repeat(64),
      },
    }),
  ],
};

function reviewRecord(
  a: AliceContext,
  overrides: Partial<Extract<DomainCommand, { type: "review.record" }>["payload"]>,
): DomainCommand {
  return {
    type: "review.record",
    payload: {
      id: a.fresh("review"),
      cardId: a.ids.cardId,
      attemptId: null,
      reviewedAt: Date.now(),
      studyDay: a.studyDay,
      kind: "manual",
      rating: null,
      durationMs: 0,
      cardStateBefore: a.scheduling.state,
      scheduledDaysBefore: null,
      elapsedDays: null,
      stateBefore: { scheduling: a.scheduling, buriedSiblingIds: [], addedLeechTag: false },
      nextScheduling: a.scheduling,
      ...overrides,
    },
  };
}

function reviewRate(
  a: AliceContext,
  payload: Pick<Extract<DomainCommand, { type: "review.rate" }>["payload"], "cardId"> &
    Partial<Extract<DomainCommand, { type: "review.rate" }>["payload"]>,
): DomainCommand {
  return {
    type: "review.rate",
    payload: {
      rating: 3,
      durationMs: 1_000,
      attemptId: null,
      filteredDeckId: null,
      // A Filtered Deck rating names no target Deck.
      targetDeckId: payload.filteredDeckId ? null : a.ids.deckId,
      studyEarly: false,
      ...payload,
    },
  };
}

function aliceContext(world: IsolationWorld): AliceContext {
  const snapshot = world.alice.handle.collection.getCollectionSnapshot();
  if (!snapshot.ok) throw new Error(snapshot.error);
  const data: CollectionSnapshot = snapshot.data;
  const card = data.cards.find((row) => row.id === world.alice.ids.cardId);
  const basic = data.noteTypes.find((row) => row.id === world.alice.ids.basicNoteTypeId);
  const template = basic?.cardTemplates[0];
  const preset = data.deckPresets.find((row) => row.id === world.alice.ids.presetId);
  if (!card || !template || !preset) throw new Error("Unexpected seeded Collection");
  const freshIds = new Map<string, string>();
  return {
    ids: world.alice.ids,
    scheduling: card.scheduling,
    studyDay: card.scheduling.lastReviewStudyDay ?? "2026-01-01",
    basicTemplateId: template.id,
    presetConfig: preset.config,
    fresh(name) {
      const existing = freshIds.get(name);
      if (existing) return existing;
      const id = crypto.randomUUID();
      freshIds.set(name, id);
      return id;
    },
  };
}

describe("Collection commands", () => {
  test("a command naming another User's Collection is indistinguishable from a missing one", async () => {
    const world = await worlds.start();
    // `actorUserId` is the executor's own defence, under every Collection context and sync upload.
    const database = openDatabase({ dataDir: world.harness.dataDir });
    try {
      const outcome = await expectIndistinguishableFromMissing(world, (target) =>
        executeCollectionCommand(
          database,
          envelope(target.collectionId, {
            type: "deck.rename",
            payload: { id: target.deckId, name: "Renamed" },
          }),
          { actorUserId: world.alice.userId },
        ),
      );
      expect(outcome).toMatchObject({ ok: false });
    } finally {
      database.close();
    }
  });

  test("every command that names another User's item in your own Collection fails as if it were missing", async () => {
    const world = await worlds.start();
    const run = commandsAs(world, world.alice);
    const attacks = Object.entries(COMMAND_ATTACKS).flatMap(([type, entry]) =>
      entry.map((attack, index) => ({ label: `${type}#${index}`, attack })),
    );

    for (const { label, attack } of attacks) {
      const alice = aliceContext(world);
      const outcome = (await expectIndistinguishableFromMissing(
        world,
        (target) => run(attack(target, alice)),
        label,
      )) as { ok: boolean; code?: string };
      expect({ label, ok: outcome.ok }).toEqual({ label, ok: false });
      // A malformed command would fail both ways without reaching the handler.
      expect({ label, code: outcome.code }).not.toEqual({ label, code: "INVALID_COMMAND" });
    }
  });

  test("creating an item with another User's ID fails exactly as reusing your own ID does", async () => {
    const world = await worlds.start();
    const run = commandsAs(world, world.alice);
    const collisions = Object.entries(ID_COLLISIONS).flatMap(([type, entry]) =>
      (entry ?? []).map((attack, index) => ({ label: `${type}#${index}`, attack })),
    );

    for (const { label, attack } of collisions) {
      const alice = aliceContext(world);
      const outcome = (await expectIndistinguishableFromOwn(
        world,
        (taken) => run(attack(taken, alice)),
        label,
      )) as { ok: boolean; code?: string };
      expect({ label, ok: outcome.ok, code: outcome.code }).toEqual({
        label,
        ok: false,
        code: "ENTITY_ALREADY_EXISTS",
      });
    }
  });
});
