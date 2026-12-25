import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_DAY_ROLLOVER_HOUR,
  DEFAULT_DECK_NAME,
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_DECK_PRESET_NAME,
  DEFAULT_TIMEZONE,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import {
  cardTemplates,
  collections,
  commandReceipts,
  deckPresets,
  decks,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionOverview,
  hasMissingBuiltInNoteTypes,
  migrateDatabase,
  noteTypes,
  openDatabase,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-seed-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function insertUser(conn: ReturnType<typeof openDatabase>, id: string, email: string): void {
  const now = new Date();
  conn.db
    .insert(user)
    .values({
      id,
      name: email,
      email,
      emailVerified: false,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

describe("@openstudy/db per-User Default Collection seeding", () => {
  test("seeds Default Deck Preset, Default Deck, and 4 Standard built-in Note Types idempotently", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      insertUser(conn, "usr-1", "alice@example.com");

      const first = ensureUserCollectionSeeded(conn, "usr-1", {
        timezone: "America/New_York",
      });
      expect(first.seeded).toBe(true);

      const col = conn.db
        .select()
        .from(collections)
        .where(eq(collections.id, first.collectionId))
        .get();
      expect(col).toBeDefined();
      expect(col?.userId).toBe("usr-1");
      expect(col?.timezone).toBe("America/New_York");
      expect(col?.dayRolloverHour).toBe(DEFAULT_DAY_ROLLOVER_HOUR);
      expect(col?.revision).toBe(0);

      const presets = conn.db
        .select()
        .from(deckPresets)
        .where(eq(deckPresets.collectionId, first.collectionId))
        .all();
      expect(presets).toHaveLength(1);
      expect(presets[0]?.id).toBe(first.defaultPresetId);
      expect(presets[0]?.name).toBe(DEFAULT_DECK_PRESET_NAME);
      expect(presets[0]?.isDefault).toBe(true);
      expect(JSON.parse(presets[0]?.configJson ?? "{}")).toEqual(DEFAULT_DECK_PRESET_CONFIG);

      const deckRows = conn.db
        .select()
        .from(decks)
        .where(eq(decks.collectionId, first.collectionId))
        .all();
      expect(deckRows).toHaveLength(1);
      expect(deckRows[0]?.id).toBe(first.defaultDeckId);
      expect(deckRows[0]?.name).toBe(DEFAULT_DECK_NAME);
      expect(deckRows[0]?.parentDeckId).toBeNull();
      expect(deckRows[0]?.presetId).toBe(first.defaultPresetId);
      expect(deckRows[0]?.isDefault).toBe(true);

      const ntRows = conn.db
        .select()
        .from(noteTypes)
        .where(eq(noteTypes.collectionId, first.collectionId))
        .all();
      expect(ntRows).toHaveLength(6);
      expect(ntRows.map((nt) => nt.name).sort()).toEqual([
        "Basic",
        "Basic (and reversed card)",
        "Basic (optional reversed card)",
        "Basic (type in the answer)",
        "Cloze",
        "Image Occlusion",
      ]);

      const clozeRow = ntRows.find((nt) => nt.builtInKind === "cloze");
      expect(clozeRow?.id).toBe(first.clozeNoteTypeId);
      expect(clozeRow?.kind).toBe("cloze");
      expect(first.builtInNoteTypeIds.cloze).toBe(first.clozeNoteTypeId);

      const ioRow = ntRows.find((nt) => nt.builtInKind === "image_occlusion");
      expect(ioRow?.id).toBe(first.imageOcclusionNoteTypeId);
      expect(ioRow?.kind).toBe("image_occlusion");
      expect(first.builtInNoteTypeIds.image_occlusion).toBe(first.imageOcclusionNoteTypeId);

      const tplRows = conn.db
        .select()
        .from(cardTemplates)
        .where(eq(cardTemplates.collectionId, first.collectionId))
        .all();
      // Basic (1) + Reversed (2) + Optional Reversed (2) + Type-in (1) + Cloze (1) + Image Occlusion (1) = 8 templates
      expect(tplRows).toHaveLength(8);

      // Second call is strictly idempotent: returns exact same IDs, no duplicate rows
      const second = ensureUserCollectionSeeded(conn, "usr-1", { timezone: "Asia/Tokyo" });
      expect(second.seeded).toBe(false);
      expect(second.collectionId).toBe(first.collectionId);
      expect(second.defaultPresetId).toBe(first.defaultPresetId);
      expect(second.defaultDeckId).toBe(first.defaultDeckId);
      expect(second.standardNoteTypeIds).toEqual(first.standardNoteTypeIds);
      expect(second.clozeNoteTypeId).toBe(first.clozeNoteTypeId);
      expect(second.imageOcclusionNoteTypeId).toBe(first.imageOcclusionNoteTypeId);
      expect(second.builtInNoteTypeIds).toEqual(first.builtInNoteTypeIds);

      // Preferences preserved on idempotent re-run
      const colAfter = conn.db
        .select()
        .from(collections)
        .where(eq(collections.id, first.collectionId))
        .get();
      expect(colAfter?.timezone).toBe("America/New_York");
      expect(conn.db.select().from(deckPresets).all()).toHaveLength(1);
      expect(conn.db.select().from(decks).all()).toHaveLength(1);
      expect(conn.db.select().from(noteTypes).all()).toHaveLength(6);
      expect(conn.db.select().from(cardTemplates).all()).toHaveLength(8);
    } finally {
      conn.close();
    }
  });

  test("creates completely isolated per-User rows with zero shared IDs and falls back on invalid timezone", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      insertUser(conn, "usr-a", "a@example.com");
      insertUser(conn, "usr-b", "b@example.com");

      const seedA = ensureUserCollectionSeeded(conn, "usr-a", { timezone: "Not/A_Zone" });
      const seedB = ensureUserCollectionSeeded(conn, "usr-b");

      const colA = conn.db
        .select()
        .from(collections)
        .where(eq(collections.id, seedA.collectionId))
        .get();
      expect(colA?.timezone).toBe(DEFAULT_TIMEZONE);

      // Zero shared IDs between User A and User B
      expect(seedA.collectionId).not.toBe(seedB.collectionId);
      expect(seedA.defaultPresetId).not.toBe(seedB.defaultPresetId);
      expect(seedA.defaultDeckId).not.toBe(seedB.defaultDeckId);
      expect(seedA.standardNoteTypeIds.basic).not.toBe(seedB.standardNoteTypeIds.basic);
      expect(seedA.standardNoteTypeIds.basic_reversed).not.toBe(
        seedB.standardNoteTypeIds.basic_reversed,
      );
      expect(seedA.standardNoteTypeIds.basic_optional_reversed).not.toBe(
        seedB.standardNoteTypeIds.basic_optional_reversed,
      );
      expect(seedA.standardNoteTypeIds.basic_type_in).not.toBe(
        seedB.standardNoteTypeIds.basic_type_in,
      );
      expect(seedA.clozeNoteTypeId).not.toBe(seedB.clozeNoteTypeId);
      expect(seedA.imageOcclusionNoteTypeId).not.toBe(seedB.imageOcclusionNoteTypeId);

      // Mutating User A's Basic, Cloze, and Image Occlusion Note Types does NOT affect User B's copies
      conn.db
        .update(noteTypes)
        .set({ name: "My Custom Basic" })
        .where(eq(noteTypes.id, seedA.standardNoteTypeIds.basic))
        .run();
      conn.db
        .update(noteTypes)
        .set({ name: "My Custom Cloze" })
        .where(eq(noteTypes.id, seedA.clozeNoteTypeId))
        .run();
      conn.db
        .update(noteTypes)
        .set({ name: "My Custom IO" })
        .where(eq(noteTypes.id, seedA.imageOcclusionNoteTypeId))
        .run();

      const userBBasic = conn.db
        .select()
        .from(noteTypes)
        .where(eq(noteTypes.id, seedB.standardNoteTypeIds.basic))
        .get();
      expect(userBBasic?.name).toBe("Basic");
      const userBCloze = conn.db
        .select()
        .from(noteTypes)
        .where(eq(noteTypes.id, seedB.clozeNoteTypeId))
        .get();
      expect(userBCloze?.name).toBe("Cloze");
      const userBIo = conn.db
        .select()
        .from(noteTypes)
        .where(eq(noteTypes.id, seedB.imageOcclusionNoteTypeId))
        .get();
      expect(userBIo?.name).toBe("Image Occlusion");
    } finally {
      conn.close();
    }
  });

  test("backfills Cloze & Image Occlusion built-in Note Types onto existing M2 Collections without duplicating Standard Note Types", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      insertUser(conn, "usr-m2", "m2@example.com");

      // Simulate an existing M2 Collection by seeding and then removing Cloze & Image Occlusion
      const initial = ensureUserCollectionSeeded(conn, "usr-m2");
      conn.db.delete(noteTypes).where(eq(noteTypes.id, initial.clozeNoteTypeId)).run();
      conn.db.delete(noteTypes).where(eq(noteTypes.id, initial.imageOcclusionNoteTypeId)).run();

      const beforeBackfill = conn.db
        .select()
        .from(noteTypes)
        .where(eq(noteTypes.collectionId, initial.collectionId))
        .all();
      expect(beforeBackfill).toHaveLength(4);

      // Re-seeding backfills only the missing built-in Note Types without altering existing IDs
      const backfilled = ensureUserCollectionSeeded(conn, "usr-m2");
      expect(backfilled.seeded).toBe(true);
      expect(backfilled.collectionId).toBe(initial.collectionId);
      expect(backfilled.standardNoteTypeIds).toEqual(initial.standardNoteTypeIds);
      expect(backfilled.clozeNoteTypeId).not.toBe(initial.clozeNoteTypeId);
      expect(backfilled.imageOcclusionNoteTypeId).not.toBe(initial.imageOcclusionNoteTypeId);

      const afterBackfill = conn.db
        .select()
        .from(noteTypes)
        .where(eq(noteTypes.collectionId, initial.collectionId))
        .all();
      expect(afterBackfill).toHaveLength(6);

      // Repeated call after backfill is a no-op
      const repeated = ensureUserCollectionSeeded(conn, "usr-m2");
      expect(repeated.seeded).toBe(false);
      expect(repeated.clozeNoteTypeId).toBe(backfilled.clozeNoteTypeId);
      expect(repeated.imageOcclusionNoteTypeId).toBe(backfilled.imageOcclusionNoteTypeId);
    } finally {
      conn.close();
    }
  });

  test("does NOT re-seed a built-in Note Type that the User intentionally deleted via note_type.delete", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      insertUser(conn, "usr-del", "del@example.com");

      const initial = ensureUserCollectionSeeded(conn, "usr-del");
      expect(hasMissingBuiltInNoteTypes(conn, initial.collectionId)).toBe(false);

      // Delete the built-in Cloze Note Type and Basic (type in the answer) Note Type
      const del1 = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-del-cloze",
          collectionId: initial.collectionId,
          command: { type: "note_type.delete", payload: { id: initial.clozeNoteTypeId } },
        },
        { actorUserId: "usr-del" },
      );
      expect(del1.ok).toBe(true);

      const del2 = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-del-typein",
          collectionId: initial.collectionId,
          command: {
            type: "note_type.delete",
            payload: { id: initial.standardNoteTypeIds.basic_type_in },
          },
        },
        { actorUserId: "usr-del" },
      );
      expect(del2.ok).toBe(true);

      // Must NOT report missing built-ins or resurrect deleted built-ins on re-seed / sign-in
      expect(hasMissingBuiltInNoteTypes(conn, initial.collectionId)).toBe(false);

      const reseeded = ensureUserCollectionSeeded(conn, "usr-del");
      expect(reseeded.seeded).toBe(false);

      const remaining = conn.db
        .select()
        .from(noteTypes)
        .where(eq(noteTypes.collectionId, initial.collectionId))
        .all();
      expect(remaining).toHaveLength(4);
      expect(remaining.some((nt) => nt.builtInKind === "cloze")).toBe(false);
      expect(remaining.some((nt) => nt.builtInKind === "basic_type_in")).toBe(false);
    } finally {
      conn.close();
    }
  });
});

describe("choosing the Collection time zone", () => {
  function setup(options?: { readonly timezone?: string; readonly timezoneAutomatic?: boolean }) {
    const conn = openDatabase({ dataDir: createTempDir() });
    migrateDatabase(conn);
    insertUser(conn, "usr-tz", "tz@example.com");
    const seed = ensureUserCollectionSeeded(conn, "usr-tz", options);
    const run = (command: DomainCommand, now?: number) =>
      executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: crypto.randomUUID(),
          collectionId: seed.collectionId,
          command,
        },
        { actorUserId: "usr-tz", ...(now !== undefined ? { now } : {}) },
      );
    return {
      ...seed,
      run,
      templateId:
        conn.db
          .select({ id: cardTemplates.id })
          .from(cardTemplates)
          .where(eq(cardTemplates.noteTypeId, seed.standardNoteTypeIds.basic))
          .get()?.id ?? "",
      state() {
        const overview = getCollectionOverview(conn, seed.collectionId);
        return {
          timezone: overview?.collection.timezone,
          automatic: overview?.collection.timezoneAutomatic,
          awaiting: overview?.timezoneAwaitingChoice,
        };
      },
      replicaChanges(operationId: string) {
        const receipt = conn.db
          .select({ json: commandReceipts.replicaChangesJson })
          .from(commandReceipts)
          .where(
            and(
              eq(commandReceipts.collectionId, seed.collectionId),
              eq(commandReceipts.operationId, operationId),
            ),
          )
          .get();
        return receipt?.json ? (JSON.parse(receipt.json) as Record<string, unknown>) : null;
      },
      close: () => conn.close(),
    };
  }

  test("a Collection seeded with a time zone, UTC included, awaits no choice; without a valid one it does, and Automatic defaults on", () => {
    for (const [options, expected] of [
      [
        { timezone: "Europe/Paris" },
        { timezone: "Europe/Paris", automatic: true, awaiting: false },
      ],
      [
        { timezone: "Europe/Paris", timezoneAutomatic: false },
        { timezone: "Europe/Paris", automatic: false, awaiting: false },
      ],
      [{ timezone: "UTC" }, { timezone: "UTC", automatic: true, awaiting: false }],
      [{ timezone: "Mars/Olympus_Mons" }, { timezone: "UTC", automatic: true, awaiting: true }],
      [undefined, { timezone: "UTC", automatic: true, awaiting: true }],
    ] as const) {
      const collection = setup(options);
      try {
        expect(collection.state()).toEqual(expected);
      } finally {
        collection.close();
      }
    }
  });

  test("no command records a Review until the User saves a time zone, even UTC", () => {
    const collection = setup();
    try {
      const { run, standardNoteTypeIds, defaultDeckId, defaultPresetId, templateId } = collection;
      const created = run({
        type: "note.create",
        payload: {
          id: "note",
          noteTypeId: standardNoteTypeIds.basic,
          fields: { Front: "Question", Back: "Answer" },
          tags: [],
          cards: [{ id: "card", generationKey: templateId, deckId: defaultDeckId }],
        },
      });
      if (!created.ok) throw new Error(created.message);
      const cardId = "card";
      const rate: DomainCommand = {
        type: "review.rate",
        payload: {
          cardId,
          targetDeckId: defaultDeckId,
          rating: 3,
          durationMs: 900,
          attemptId: null,
          filteredDeckId: null,
          studyEarly: false,
        },
      };
      const recording: DomainCommand[] = [
        rate,
        {
          type: "card.set_due_date",
          payload: {
            cardIds: [cardId],
            minOffsetDays: 1,
            maxOffsetDays: 1,
            updateInterval: false,
            reviewIds: ["due"],
          },
        },
        {
          type: "card.reset",
          payload: {
            cardIds: [cardId],
            restoreNewPosition: false,
            resetCounts: true,
            reviewIds: ["reset"],
          },
        },
        {
          type: "deck_preset.reschedule_cards",
          payload: { presetId: defaultPresetId, mode: "memory_state" },
        },
      ];
      run({ type: "collection.update_preferences", payload: { trashRetentionDays: 10 } });
      expect(collection.state()).toEqual({ timezone: "UTC", automatic: true, awaiting: true });
      // An automatic update is refused while timezoneAwaitingChoice is set and never advances revision.
      expect(
        run(
          {
            type: "collection.update_preferences",
            payload: { timezone: "Asia/Tokyo", automaticUpdate: true },
          },
          Date.UTC(2026, 0, 15, 20, 0, 0),
        ),
      ).toMatchObject({
        ok: false,
        code: "INVARIANT_VIOLATION",
        message: "Choose your time zone before studying.",
      });
      expect(collection.state()).toEqual({ timezone: "UTC", automatic: true, awaiting: true });
      for (const command of recording) {
        expect(run(command)).toMatchObject({
          ok: false,
          code: "INVARIANT_VIOLATION",
          message: "Choose your time zone before studying.",
        });
      }

      run({ type: "collection.update_preferences", payload: { timezone: "UTC" } });

      expect(collection.state()).toEqual({ timezone: "UTC", automatic: true, awaiting: false });
      expect(run(rate)).toMatchObject({ ok: true });
    } finally {
      collection.close();
    }
  });

  test("automatic time zone command moves forward, waits on backward Study Day, and ignores fixed Collections", () => {
    const collection = setup({ timezone: "America/Los_Angeles", timezoneAutomatic: true });
    try {
      // LA -> Tokyo at 2026-01-15T20:00:00Z moves Study Day 2026-01-15 -> 2026-01-16: applies immediately.
      expect(
        collection.run(
          {
            type: "collection.update_preferences",
            payload: { timezone: "Asia/Tokyo", automaticUpdate: true },
          },
          Date.UTC(2026, 0, 15, 20, 0, 0),
        ).ok,
      ).toBe(true);
      expect(collection.state()).toEqual({
        timezone: "Asia/Tokyo",
        automatic: true,
        awaiting: false,
      });

      // Tokyo -> LA at 2026-01-15T20:00:00Z would move Study Day 2026-01-16 -> 2026-01-15: waits.
      expect(
        collection.run(
          {
            type: "collection.update_preferences",
            payload: { timezone: "America/Los_Angeles", automaticUpdate: true },
          },
          Date.UTC(2026, 0, 15, 20, 0, 0),
        ).ok,
      ).toBe(true);
      expect(collection.state()).toEqual({
        timezone: "Asia/Tokyo",
        automatic: true,
        awaiting: false,
      });

      // Once LA catches up at 2026-01-16T12:00:00Z (04:00 LA / 21:00 Tokyo, both 2026-01-16): applies.
      expect(
        collection.run(
          {
            type: "collection.update_preferences",
            payload: { timezone: "America/Los_Angeles", automaticUpdate: true },
          },
          Date.UTC(2026, 0, 16, 12, 0, 0),
        ).ok,
      ).toBe(true);
      expect(collection.state()).toEqual({
        timezone: "America/Los_Angeles",
        automatic: true,
        awaiting: false,
      });

      // Switching to a fixed zone stops automatic changes.
      expect(
        collection.run({
          type: "collection.update_preferences",
          payload: { timezone: "America/Los_Angeles", timezoneAutomatic: false },
        }).ok,
      ).toBe(true);
      expect(
        collection.run(
          {
            type: "collection.update_preferences",
            payload: { timezone: "Asia/Tokyo", automaticUpdate: true },
          },
          Date.UTC(2026, 0, 16, 20, 0, 0),
        ).ok,
      ).toBe(true);
      expect(collection.state()).toEqual({
        timezone: "America/Los_Angeles",
        automatic: false,
        awaiting: false,
      });

      // Switching Fixed -> Automatic enforces Study Day monotonicity on the server command seam.
      expect(
        collection.run({
          type: "collection.update_preferences",
          payload: { timezone: "Asia/Tokyo", timezoneAutomatic: false },
        }).ok,
      ).toBe(true);
      // At 2026-01-15T20:00:00Z, Tokyo is on 2026-01-16 while LA is on 2026-01-15: keep Tokyo.
      const waitResult = collection.run(
        {
          type: "collection.update_preferences",
          payload: { timezone: "America/Los_Angeles", timezoneAutomatic: true },
        },
        Date.UTC(2026, 0, 15, 20, 0, 0),
      );
      expect(waitResult.ok).toBe(true);
      if (!waitResult.ok) throw new Error(waitResult.message);
      expect(collection.state()).toEqual({
        timezone: "Asia/Tokyo",
        automatic: true,
        awaiting: false,
      });
      const waitReplicaChanges = collection.replicaChanges(waitResult.receipt.operationId);
      expect(waitReplicaChanges).toMatchObject({ collection: true });
      expect(waitReplicaChanges?.timezoneChange).toBeUndefined();

      // Fixed LA -> Automatic with forward Tokyo applies Tokyo right away.
      expect(
        collection.run({
          type: "collection.update_preferences",
          payload: { timezone: "America/Los_Angeles", timezoneAutomatic: false },
        }).ok,
      ).toBe(true);
      expect(
        collection.run(
          {
            type: "collection.update_preferences",
            payload: { timezone: "Asia/Tokyo", timezoneAutomatic: true },
          },
          Date.UTC(2026, 0, 15, 20, 0, 0),
        ).ok,
      ).toBe(true);
      expect(collection.state()).toEqual({
        timezone: "Asia/Tokyo",
        automatic: true,
        awaiting: false,
      });
    } finally {
      collection.close();
    }
  });
});
