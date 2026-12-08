import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  COLLECTION_PULL_VERSION,
  type CollectionCursor,
  type CollectionSnapshot,
  type DomainCommand,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  type SupportedPendingChange,
} from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  getStudyDay,
  offlineCardPrecondition,
  offlineStudyRules,
  planOfflineRating,
} from "@openstudy/scheduler";
import {
  type CollectionIds,
  collectionState,
  createIsolationWorlds,
  expectIndistinguishableFromMissing,
  expectIndistinguishableFromOwn,
  ghostIds,
  type IsolationWorld,
  labelled,
  redactIds,
} from "./fixture";

const worlds = createIsolationWorlds();

afterEach(() => worlds.cleanup());

function snapshotOf(world: IsolationWorld, userId: string): CollectionSnapshot {
  const result = world.harness.runtime.getCollectionSnapshot(userId);
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

function find<T extends { readonly id: string }>(rows: readonly T[], id: string): T {
  const row = rows.find((candidate) => candidate.id === id);
  if (!row) throw new Error(`No row ${id}`);
  return row;
}

/** What Alice's device holds, plus Bob's real values to use as preconditions. */
interface SyncContext {
  readonly alice: CollectionIds;
  readonly aliceCursor: CollectionCursor & { readonly syncEpoch: string };
  readonly aliceBasicTemplateId: string;
  readonly aliceSnapshot: CollectionSnapshot;
  readonly bob: CollectionSnapshot;
  readonly bobIds: CollectionIds;
  /** One new ID per name, shared by both runs of a probe. */
  readonly fresh: (name: string) => string;
}

type SyncAttack = (
  target: CollectionIds,
  ctx: SyncContext,
) => { readonly command: DomainCommand; readonly version: SupportedPendingChange["version"] };

/** Rewrites a value built from Bob's real IDs so it names the target's IDs instead. */
function retarget<T>(value: T, from: CollectionIds, to: CollectionIds): T {
  let text = JSON.stringify(value);
  for (const key of Object.keys(from) as (keyof CollectionIds)[]) {
    text = text.split(from[key]).join(to[key]);
  }
  return JSON.parse(text) as T;
}

/**
 * Every Pending Change version, with each way it can name another User's data. Preconditions
 * carry Bob's real values, so only Collection scoping can stop the change.
 */
const SYNC_ATTACKS: Record<SupportedPendingChange["version"], readonly SyncAttack[]> = {
  1: [
    (t) => ({
      version: 1,
      command: {
        type: "note.edit_field",
        payload: { id: t.noteId, fieldName: "Front", value: "x" },
      },
    }),
  ],
  2: [
    (t, ctx) => ({
      version: 2,
      command: {
        type: "note.offline_change",
        payload: {
          id: t.noteId,
          change: {
            kind: "field",
            fieldName: "Front",
            before: find(ctx.bob.notes, ctx.bobIds.noteId).fields.Front ?? "",
            value: "x",
          },
          dependsOn: [],
          resolution: false,
        },
      },
    }),
    (t) => ({
      version: 2,
      command: {
        type: "note.offline_change",
        payload: {
          id: t.noteId,
          change: { kind: "tags", add: ["x"], remove: [] },
          dependsOn: [],
          resolution: false,
        },
      },
    }),
    (t) => ({
      version: 2,
      command: {
        type: "note.offline_change",
        payload: { id: t.noteId, change: { kind: "trash" }, dependsOn: [], resolution: false },
      },
    }),
  ],
  3: [
    (t, ctx) => ({
      version: 3,
      command: {
        type: "note.offline_author",
        payload: authoring(ctx, {
          id: ctx.fresh("note"),
          noteTypeId: ctx.alice.basicNoteTypeId,
          fields: { Front: "x", Back: "y" },
          cards: [
            { id: ctx.fresh("card"), generationKey: ctx.aliceBasicTemplateId, deckId: t.deckId },
          ],
          intent: { kind: "create", deckId: t.deckId },
        }),
      },
    }),
    (t, ctx) => ({
      version: 3,
      command: {
        type: "note.offline_author",
        payload: authoring(ctx, {
          id: ctx.fresh("note"),
          noteTypeId: ctx.alice.basicNoteTypeId,
          fields: { Front: `<img src="openstudy-media://${t.mediaAssetId}">`, Back: "y" },
          cards: [
            {
              id: ctx.fresh("card"),
              generationKey: ctx.aliceBasicTemplateId,
              deckId: ctx.alice.deckId,
            },
          ],
          intent: { kind: "create", deckId: ctx.alice.deckId },
        }),
      },
    }),
    (t, ctx) => ({
      version: 3,
      command: {
        type: "note.offline_author",
        payload: retarget(
          authoring(ctx, {
            id: ctx.bobIds.noteId,
            noteTypeId: ctx.bobIds.basicNoteTypeId,
            fields: { Front: "x", Back: "y" },
            cards: [],
            intent: { kind: "update", deckId: ctx.bobIds.deckId },
            noteType: find(ctx.bob.noteTypes, ctx.bobIds.basicNoteTypeId),
          }),
          ctx.bobIds,
          t,
        ),
      },
    }),
    (t, ctx) => ({
      version: 3,
      command: {
        type: "note.offline_author",
        payload: authoring(ctx, {
          id: t.noteId,
          noteTypeId: ctx.alice.customNoteTypeId,
          fields: { Term: "x", Definition: "y" },
          cards: [],
          intent: {
            kind: "convert",
            sourceNoteTypeId: t.basicNoteTypeId,
            fieldMapping: { Front: "Term", Back: "Definition" },
            templateMapping: {},
          },
        }),
      },
    }),
  ],
  4: [
    (t, ctx) => ({
      version: 4,
      command: retarget(rating(ctx), ctx.bobIds, t),
    }),
  ],
  5: [
    (t) => ({
      version: 5,
      command: {
        type: "review.offline_undo",
        payload: { reviewId: t.reviewId, ratingOperationId: t.operationId },
      },
    }),
  ],
  6: [
    (t) => trash({ kind: "trash_card", id: t.cardId }),
    (t) => trash({ kind: "trash_deck", id: t.deckId }),
    (t) => trash({ kind: "restore_note", id: t.trashedNoteId, targetDeckId: null }),
    (t) => trash({ kind: "restore_card", id: t.trashedCardId, targetDeckId: null }),
    (t) => trash({ kind: "restore_deck", id: t.trashedDeckId }),
    (t, ctx) =>
      trash({ kind: "restore_card", id: ctx.alice.trashedCardId, targetDeckId: t.deckId }),
  ],
  7: [
    (t, ctx) =>
      deck(ctx.fresh("deck"), {
        kind: "create",
        parentDeckId: t.deckId,
        name: "x",
        presetId: ctx.alice.presetId,
      }),
    (t, ctx) =>
      deck(ctx.fresh("deck"), {
        kind: "create",
        parentDeckId: null,
        name: "x",
        presetId: t.presetId,
      }),
    (t, ctx) =>
      deck(t.deckId, {
        kind: "rename",
        before: find(ctx.bob.decks, ctx.bobIds.deckId).name,
        name: "x",
      }),
    (t) => deck(t.childDeckId, { kind: "move", before: t.deckId, parentDeckId: null }),
    (t, ctx) => deck(ctx.alice.deckId, { kind: "move", before: null, parentDeckId: t.deckId }),
  ],
  8: [
    (t, ctx) => {
      const before = deckSettings(ctx.bob, ctx.bobIds.deckId);
      return settings({
        kind: "deck_settings",
        deckId: t.deckId,
        before: retarget(before, ctx.bobIds, t),
        after: { ...retarget(before, ctx.bobIds, t), presetId: t.defaultPresetId },
      });
    },
    (t, ctx) => {
      const before = deckSettings(ctx.bob, ctx.bobIds.deckId);
      return settings({
        kind: "deck_settings",
        deckId: ctx.alice.deckId,
        before: deckSettings(ctx.aliceSnapshot, ctx.alice.deckId),
        after: { ...before, presetId: t.presetId },
      });
    },
    (t, ctx) => {
      const before = presetSettings(ctx.bob, ctx.bobIds.presetId);
      return settings({
        kind: "deck_preset_update",
        presetId: t.presetId,
        before,
        after: { ...before, name: "x" },
      });
    },
    // Deleting a Deck Preset that is already gone is accepted; see its own test.
    (t, ctx) =>
      settings({
        kind: "deck_preset_apply_to_subdecks",
        deckId: t.deckId,
        presetId: ctx.alice.presetId,
        before: { [t.deckId]: t.presetId, [t.childDeckId]: t.defaultPresetId },
      }),
  ],
  // Offline uploads carry their bytes through `uploadOfflineMediaAsset`; see its own tests.
  9: [],
};

function deckSettings(snapshot: CollectionSnapshot, id: string) {
  const row = find(snapshot.decks, id);
  return { presetId: row.presetId, overrides: row.overrides };
}

function presetSettings(snapshot: CollectionSnapshot, id: string) {
  const row = find(snapshot.deckPresets, id);
  return { name: row.name, config: row.config };
}

function trash(
  change: Extract<DomainCommand, { type: "trash.offline_change" }>["payload"]["change"],
) {
  return {
    version: 6,
    command: { type: "trash.offline_change", payload: { change, dependsOn: [] } },
  } as const;
}

function deck(
  id: string,
  change: Extract<DomainCommand, { type: "deck.offline_change" }>["payload"]["change"],
) {
  return {
    version: 7,
    command: { type: "deck.offline_change", payload: { id, change, dependsOn: [] } },
  } as const;
}

function settings(
  change: Extract<DomainCommand, { type: "study_settings.offline_change" }>["payload"]["change"],
) {
  return {
    version: 8,
    command: { type: "study_settings.offline_change", payload: { change, dependsOn: [] } },
  } as const;
}

function authoring(
  ctx: SyncContext,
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
    ctx.aliceSnapshot.noteTypes.find((row) => row.id === input.noteTypeId) ??
    find(ctx.aliceSnapshot.noteTypes, ctx.alice.basicNoteTypeId);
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

/** An offline rating of Bob's reviewed Card, built exactly as Bob's own device would. */
function rating(ctx: SyncContext): DomainCommand {
  const card = find(ctx.bob.cards, ctx.bobIds.reviewedCardId);
  const reviewedAt = Date.now();
  const studyDay = getStudyDay(reviewedAt, ctx.bob.collection);
  const source = { ...ctx.bob, presets: ctx.bob.deckPresets, studyDay };
  const context = buildScheduleContextForCard(source, card, reviewedAt);
  return {
    type: "review.offline_rate",
    payload: {
      id: ctx.fresh("review"),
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

function syncContext(world: IsolationWorld): SyncContext {
  const alice = snapshotOf(world, world.alice.userId);
  const { syncEpoch } = alice.cursor;
  if (!syncEpoch) throw new Error("No sync epoch");
  const template = find(alice.noteTypes, world.alice.ids.basicNoteTypeId).cardTemplates[0];
  if (!template) throw new Error("No Card Template");
  const freshIds = new Map<string, string>();
  return {
    alice: world.alice.ids,
    aliceCursor: { ...alice.cursor, syncEpoch },
    aliceSnapshot: alice,
    aliceBasicTemplateId: template.id,
    bob: snapshotOf(world, world.bob.userId),
    bobIds: world.bob.ids,
    fresh(name) {
      const id = freshIds.get(name) ?? crypto.randomUUID();
      freshIds.set(name, id);
      return id;
    },
  };
}

function pendingChange(
  cursor: CollectionCursor & { readonly syncEpoch: string },
  attack: ReturnType<SyncAttack>,
  operationId: string = crypto.randomUUID(),
): SupportedPendingChange {
  return {
    version: attack.version,
    operationId,
    collectionId: cursor.collectionId,
    baseRevision: cursor.revision,
    syncEpoch: cursor.syncEpoch,
    ...(attack.version === 1 ? { dependsOn: [] } : {}),
    command: attack.command,
  } as SupportedPendingChange;
}

function bobCursor(world: IsolationWorld) {
  const { cursor } = snapshotOf(world, world.bob.userId);
  if (!cursor.syncEpoch) throw new Error("No sync epoch");
  return { ...cursor, syncEpoch: cursor.syncEpoch };
}

describe("offline sync", () => {
  test("every Pending Change naming another User's item is rejected as if it were missing, changing neither Collection", async () => {
    const world = await worlds.start();
    const attacks = Object.entries(SYNC_ATTACKS).flatMap(([version, entries]) =>
      entries.map((attack, index) => ({ label: `v${version}#${index}`, attack })),
    );

    for (const { label, attack } of attacks) {
      const ctx = syncContext(world);
      const outcome = (await expectIndistinguishableFromMissing(
        world,
        (target) =>
          world.harness.runtime.applyOfflineChange(
            world.alice.userId,
            pendingChange(ctx.aliceCursor, attack(target, ctx)),
          ),
        label,
      )) as { ok: boolean; status?: number; error?: string };
      labelled(label, () => {
        expect(outcome.ok).toBe(false);
        // A malformed change would be refused both ways before reaching its command.
        expect(outcome.error).not.toBe("Unsupported Pending Change.");
      });
    }
  });

  test("a Pending Change on another User's Collection checkpoint is rejected as a missing Collection", async () => {
    const world = await worlds.start();
    const cursor = bobCursor(world);

    await expectIndistinguishableFromMissing(world, (target) =>
      world.harness.runtime.applyOfflineChange(
        world.alice.userId,
        pendingChange(
          { ...cursor, collectionId: target.collectionId },
          trash({ kind: "trash_card", id: target.cardId }),
        ),
      ),
    );
  });

  test("pulling or recovering another User's Collection checkpoint is refused as a missing one", async () => {
    const world = await worlds.start();
    const cursor = bobCursor(world);

    const pull = (await expectIndistinguishableFromMissing(world, (target) =>
      world.harness.runtime.getCollectionChanges(
        world.alice.userId,
        { ...cursor, collectionId: target.collectionId, revision: 0 },
        COLLECTION_PULL_VERSION,
      ),
    )) as { ok: boolean };
    expect(pull.ok).toBe(false);

    const reseed = (await expectIndistinguishableFromMissing(world, (target) =>
      world.harness.runtime.reseedCollection(world.alice.userId, {
        collectionId: target.collectionId,
        syncEpoch: cursor.syncEpoch,
        pending: [],
      }),
    )) as { ok: boolean };
    expect(reseed.ok).toBe(false);
  });

  test("recovery never verifies a Pending Change against another User's receipt", async () => {
    const world = await worlds.start();
    const ctx = syncContext(world);

    const outcome = (await expectIndistinguishableFromMissing(world, (target) => {
      const change = pendingChange(
        ctx.aliceCursor,
        trash({ kind: "trash_deck", id: target.trashedDeckId }),
        target.operationId,
      );
      const result = world.harness.runtime.reseedCollection(world.alice.userId, {
        collectionId: ctx.alice.collectionId,
        syncEpoch: ctx.aliceCursor.syncEpoch,
        pending: [change],
      });
      if (!result.ok) return result;
      const { verified, held } = result.data as unknown as { verified: unknown; held?: unknown };
      return { verified, held };
    })) as { verified: unknown };
    expect(outcome.verified).toEqual([]);
  });

  test("an offline upload reusing another User's Media Asset ID fails as reusing your own does", async () => {
    const world = await worlds.start();
    const ctx = syncContext(world);
    const bytes = new TextEncoder().encode("offline upload");

    await expectIndistinguishableFromOwn(world, (taken) =>
      world.harness.runtime.uploadOfflineMediaAsset(
        world.alice.viewer,
        {
          version: OFFLINE_MEDIA_UPLOAD_VERSION,
          operationId: ctx.fresh("upload"),
          collectionId: ctx.alice.collectionId,
          baseRevision: ctx.aliceCursor.revision,
          syncEpoch: ctx.aliceCursor.syncEpoch,
          command: {
            type: "media_asset.create",
            payload: {
              id: taken.mediaAssetId,
              originalFilename: "x.txt",
              mimeType: "text/plain",
              byteSize: bytes.byteLength,
              sha256: createHash("sha256").update(bytes).digest("hex"),
              isStaticTemplateAsset: false,
            },
          },
        },
        bytes,
      ),
    );
  });

  test("an offline upload naming another User's Collection is refused as a missing one", async () => {
    const world = await worlds.start();
    const cursor = bobCursor(world);
    const bytes = new TextEncoder().encode("offline upload");

    const outcome = (await expectIndistinguishableFromMissing(world, (target) =>
      world.harness.runtime.uploadOfflineMediaAsset(
        world.alice.viewer,
        {
          version: OFFLINE_MEDIA_UPLOAD_VERSION,
          operationId: crypto.randomUUID(),
          collectionId: target.collectionId,
          baseRevision: cursor.revision,
          syncEpoch: cursor.syncEpoch,
          command: {
            type: "media_asset.create",
            payload: {
              id: crypto.randomUUID(),
              originalFilename: "x.txt",
              mimeType: "text/plain",
              byteSize: bytes.byteLength,
              sha256: createHash("sha256").update(bytes).digest("hex"),
              isStaticTemplateAsset: false,
            },
          },
        },
        bytes,
      ),
    )) as { ok: boolean };
    expect(outcome.ok).toBe(false);
  });

  test("deleting another User's Deck Preset offline only acknowledges it as already gone", async () => {
    const world = await worlds.start();
    const bobBefore = collectionState(world, world.bob);
    const ctx = syncContext(world);
    const attempt = (target: CollectionIds) => {
      const result = world.harness.runtime.applyOfflineChange(
        world.alice.userId,
        pendingChange(
          syncContext(world).aliceCursor,
          settings({
            kind: "deck_preset_delete",
            presetId: target.presetId,
            before: presetSettings(ctx.bob, ctx.bobIds.presetId),
            reassignedDeckIds: [target.deckId],
          }),
        ),
      );
      if (!result.ok) return result;
      return { ok: true, entityIds: result.receipt.entityIds };
    };
    const ghosts = ghostIds(world.bob.ids);

    const foreign = redactIds(attempt(world.bob.ids), world.bob.ids);
    const missing = redactIds(attempt(ghosts), ghosts);

    expect(foreign).toEqual(missing);
    expect(foreign).toEqual({ ok: true, entityIds: ["<presetId>"] });
    expect(collectionState(world, world.bob)).toEqual(bobBefore);
    const alice = snapshotOf(world, world.alice.userId);
    expect(alice.deckPresets.map((preset) => preset.id)).not.toContain(world.bob.ids.presetId);
  });
});
