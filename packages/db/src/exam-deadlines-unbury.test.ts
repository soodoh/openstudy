import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  DOMAIN_COMMAND_SCHEMA_VERSION,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import {
  cards,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionOverview,
  getNoteTypeById,
  migrateDatabase,
  openDatabase,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-exam-unbury-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function setupSeededUser(conn: ReturnType<typeof openDatabase>, id: string, email: string) {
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
  return ensureUserCollectionSeeded(conn, id);
}

describe("@openstudy/db Exam Deadlines override invariants, subtree deck.unbury & overview metrics", () => {
  test("deck.update merges overrides atomically so updating examDeadline preserves dailyLimits/desiredRetention and vice versa", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "alice@example.com");

      // 1. Set dailyLimits + desiredRetention
      const res1 = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-set-limits",
          collectionId: seed.collectionId,
          command: {
            type: "deck.update",
            payload: {
              id: seed.defaultDeckId,
              overrides: {
                dailyLimits: { newPerDay: 35, reviewsPerDay: 150, studyDay: "2026-06-01" },
                desiredRetention: 0.93,
              },
            },
          },
        },
        { actorUserId: "usr-1" },
      );
      expect(res1.ok).toBe(true);

      // 2. Attach examDeadline ONLY -> dailyLimits & desiredRetention MUST be preserved
      const res2 = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-set-exam",
          collectionId: seed.collectionId,
          command: {
            type: "deck.update",
            payload: {
              id: seed.defaultDeckId,
              overrides: {
                examDeadline: { targetDate: "2026-06-20", leadTimeDays: 2 },
              },
            },
          },
        },
        { actorUserId: "usr-1" },
      );
      expect(res2.ok).toBe(true);

      let overview = getCollectionOverview(conn, seed.collectionId, {
        now: Date.UTC(2026, 5, 1, 12, 0, 0),
      });
      let deck = overview?.decks.find((d) => d.id === seed.defaultDeckId);
      expect(deck?.overrides).toEqual({
        dailyLimits: { newPerDay: 35, reviewsPerDay: 150, studyDay: "2026-06-01" },
        desiredRetention: 0.93,
        examDeadline: { targetDate: "2026-06-20", leadTimeDays: 2 },
      });

      // 3. Clear dailyLimits & desiredRetention explicitly via null -> examDeadline MUST remain intact
      const res3 = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-clear-limits",
          collectionId: seed.collectionId,
          command: {
            type: "deck.update",
            payload: {
              id: seed.defaultDeckId,
              overrides: {
                dailyLimits: null,
                desiredRetention: null,
              },
            },
          },
        },
        { actorUserId: "usr-1" },
      );
      expect(res3.ok).toBe(true);

      overview = getCollectionOverview(conn, seed.collectionId, {
        now: Date.UTC(2026, 5, 1, 12, 0, 0),
      });
      deck = overview?.decks.find((d) => d.id === seed.defaultDeckId);
      expect(deck?.overrides).toEqual({
        examDeadline: { targetDate: "2026-06-20", leadTimeDays: 2 },
      });

      // 4. Re-add dailyLimits, then clear examDeadline via null -> dailyLimits MUST remain intact
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-readd-limits",
            collectionId: seed.collectionId,
            command: {
              type: "deck.update",
              payload: {
                id: seed.defaultDeckId,
                overrides: {
                  dailyLimits: { newPerDay: 40, studyDay: null },
                },
              },
            },
          },
          { actorUserId: "usr-1" },
        ).ok,
      ).toBe(true);

      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-clear-exam",
            collectionId: seed.collectionId,
            command: {
              type: "deck.update",
              payload: {
                id: seed.defaultDeckId,
                overrides: {
                  examDeadline: null,
                },
              },
            },
          },
          { actorUserId: "usr-1" },
        ).ok,
      ).toBe(true);

      overview = getCollectionOverview(conn, seed.collectionId, {
        now: Date.UTC(2026, 5, 1, 12, 0, 0),
      });
      deck = overview?.decks.find((d) => d.id === seed.defaultDeckId);
      expect(deck?.overrides).toEqual({
        dailyLimits: { newPerDay: 40, studyDay: null },
      });
    } finally {
      conn.close();
    }
  });

  test("deck.unbury clears active manual and sibling burials across active subtree while respecting orthogonal guards", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "alice@example.com");
      const now = Date.UTC(2026, 5, 1, 12, 0, 0); // 2026-06-01

      // Create Medicine -> Neurology (active), Medicine -> TrashedSub (trashed), OtherDeck (unrelated)
      for (const spec of [
        { id: "d-med", parentDeckId: null, name: "Medicine" },
        { id: "d-neuro", parentDeckId: "d-med", name: "Neurology" },
        { id: "d-trashed-sub", parentDeckId: "d-med", name: "OldNotes" },
        { id: "d-other", parentDeckId: null, name: "Other" },
      ]) {
        expect(
          executeCollectionCommand(conn, {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: `op-create-${spec.id}`,
            collectionId: seed.collectionId,
            command: {
              type: "deck.create",
              payload: {
                id: spec.id,
                parentDeckId: spec.parentDeckId,
                name: spec.name,
                presetId: seed.defaultPresetId,
              },
            },
          }).ok,
        ).toBe(true);
      }

      const basicType = getNoteTypeById(conn, seed.collectionId, seed.standardNoteTypeIds.basic);
      const tplId = basicType?.cardTemplates[0]?.id;
      if (!tplId) throw new Error("Expected Basic template");

      const cardSpecs = [
        // Eligible: manually buried today in parent Medicine
        {
          id: "c-med-manual",
          deckId: "d-med",
          sched: { buriedUntilDay: "2026-06-01", buryKind: "manual" as const },
        },
        // Eligible: sibling buried today in child Neurology
        {
          id: "c-neuro-sibling",
          deckId: "d-neuro",
          sched: { buriedUntilDay: "2026-06-01", buryKind: "sibling" as const },
        },
        // Ineligible: expired burial (yesterday)
        {
          id: "c-med-expired",
          deckId: "d-med",
          sched: { buriedUntilDay: "2026-05-31", buryKind: "manual" as const },
        },
        // Ineligible: suspended
        {
          id: "c-neuro-susp",
          deckId: "d-neuro",
          sched: { suspended: true, buriedUntilDay: null, buryKind: null },
        },
        // Ineligible: in a Filtered Deck
        {
          id: "c-neuro-filtered",
          deckId: "d-neuro",
          sched: {
            filteredDeckId: "fd-1",
            buriedUntilDay: "2026-06-01",
            buryKind: "manual" as const,
          },
        },
        // Ineligible: in trashed subdeck
        {
          id: "c-trashed-sub",
          deckId: "d-trashed-sub",
          sched: { buriedUntilDay: "2026-06-01", buryKind: "manual" as const },
        },
        // Ineligible: in unrelated OtherDeck
        {
          id: "c-other-manual",
          deckId: "d-other",
          sched: { buriedUntilDay: "2026-06-01", buryKind: "manual" as const },
        },
      ];

      for (const spec of cardSpecs) {
        expect(
          executeCollectionCommand(
            conn,
            {
              schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
              operationId: `op-note-${spec.id}`,
              collectionId: seed.collectionId,
              command: {
                type: "note.create",
                payload: {
                  id: `note-${spec.id}`,
                  noteTypeId: seed.standardNoteTypeIds.basic,
                  fields: { Front: spec.id, Back: "Answer" },
                  tags: [],
                  cards: [
                    {
                      id: spec.id,
                      generationKey: tplId,
                      deckId: spec.deckId,
                      scheduling: {
                        ...createInitialSchedulingState(0),
                        ...spec.sched,
                      },
                    },
                  ],
                },
              },
            },
            { now },
          ).ok,
        ).toBe(true);
      }

      // Trash d-trashed-sub
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-trash-sub",
            collectionId: seed.collectionId,
            command: { type: "deck.trash", payload: { id: "d-trashed-sub" } },
          },
          { now },
        ).ok,
      ).toBe(true);

      // Overview before unbury reports buriedCount = 2 on d-med, 1 on d-neuro, 1 on d-other
      const beforeOverview = getCollectionOverview(conn, seed.collectionId, { now });
      expect(beforeOverview?.decks.find((d) => d.id === "d-med")?.buriedCount).toBe(2);
      expect(beforeOverview?.decks.find((d) => d.id === "d-neuro")?.buriedCount).toBe(1);
      expect(beforeOverview?.decks.find((d) => d.id === "d-other")?.buriedCount).toBe(1);
      // Only the expired card is due on d-med before unbury
      expect(beforeOverview?.decks.find((d) => d.id === "d-med")?.counts.newCount).toBe(1);

      // Reject unbury on trashed deck
      const trashedRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-unbury-trashed",
          collectionId: seed.collectionId,
          command: { type: "deck.unbury", payload: { id: "d-trashed-sub" } },
        },
        { now },
      );
      expect(trashedRes.ok).toBe(false);
      if (!trashedRes.ok) {
        expect(trashedRes.code).toBe("ENTITY_NOT_FOUND");
      }

      // Execute deck.unbury on Medicine subtree
      const unburyRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-unbury-med",
          collectionId: seed.collectionId,
          command: { type: "deck.unbury", payload: { id: "d-med" } },
        },
        { actorUserId: "usr-1", now },
      );
      expect(unburyRes.ok).toBe(true);
      if (unburyRes.ok) {
        expect([...unburyRes.receipt.entityIds].sort()).toEqual([
          "c-med-manual",
          "c-neuro-sibling",
        ]);
      }

      // Verify after overview: Medicine buriedCount = 0, newCount jumps from 1 -> 3!
      const afterOverview = getCollectionOverview(conn, seed.collectionId, { now });
      expect(afterOverview?.decks.find((d) => d.id === "d-med")?.buriedCount).toBe(0);
      expect(afterOverview?.decks.find((d) => d.id === "d-neuro")?.buriedCount).toBe(0);
      expect(afterOverview?.decks.find((d) => d.id === "d-med")?.counts.newCount).toBe(3);
      // OtherDeck remains untouched
      expect(afterOverview?.decks.find((d) => d.id === "d-other")?.buriedCount).toBe(1);

      // Verify filtered card was NOT modified
      const filteredRow = conn.db
        .select({ buriedUntilDay: cards.buriedUntilDay, buryKind: cards.buryKind })
        .from(cards)
        .where(and(eq(cards.collectionId, seed.collectionId), eq(cards.id, "c-neuro-filtered")))
        .get();
      expect(filteredRow).toEqual({ buriedUntilDay: "2026-06-01", buryKind: "manual" });

      // Calling deck.unbury again when 0 cards are buried succeeds cleanly with empty entityIds
      const noopRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-unbury-med-noop",
          collectionId: seed.collectionId,
          command: { type: "deck.unbury", payload: { id: "d-med" } },
        },
        { actorUserId: "usr-1", now },
      );
      expect(noopRes.ok).toBe(true);
      if (noopRes.ok) {
        expect(noopRes.receipt.entityIds).toEqual([]);
      }
    } finally {
      conn.close();
    }
  });

  test("getCollectionOverview populates upcomingExamDeadlines (active future own deadlines sorted soonest-first) and inherited deck status", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "alice@example.com");
      const now = Date.UTC(2026, 5, 1, 12, 0, 0); // 2026-06-01

      // Create low-newPerDay preset (newPerDay = 2)
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-preset-low",
          collectionId: seed.collectionId,
          command: {
            type: "deck_preset.create",
            payload: {
              id: "p-low",
              name: "Slow Pace",
              config: { ...DEFAULT_DECK_PRESET_CONFIG, newPerDay: 2 },
            },
          },
        }).ok,
      ).toBe(true);

      // Medicine (2026-06-20, lead 2) -> Neurology (inherits), Cardiology (overrides to 2026-06-06, lead 1, low preset), History (expired 2026-05-30)
      for (const spec of [
        {
          id: "d-med",
          parentDeckId: null,
          name: "Medicine",
          presetId: seed.defaultPresetId,
          overrides: { examDeadline: { targetDate: "2026-06-20", leadTimeDays: 2 } },
        },
        {
          id: "d-neuro",
          parentDeckId: "d-med",
          name: "Neurology",
          presetId: seed.defaultPresetId,
          overrides: {},
        },
        {
          id: "d-cardio",
          parentDeckId: "d-med",
          name: "Cardiology",
          presetId: "p-low",
          overrides: { examDeadline: { targetDate: "2026-06-06", leadTimeDays: 1 } },
        },
        {
          id: "d-history",
          parentDeckId: null,
          name: "History",
          presetId: seed.defaultPresetId,
          overrides: { examDeadline: { targetDate: "2026-05-30", leadTimeDays: 1 } },
        },
      ]) {
        expect(
          executeCollectionCommand(conn, {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: `op-create-${spec.id}`,
            collectionId: seed.collectionId,
            command: { type: "deck.create", payload: spec },
          }).ok,
        ).toBe(true);
      }

      // Add 10 new cards to Cardiology -> 4 paceDays * 2 new/day = 8 < 10 -> lowNewPerDayWarning = true!
      const basicType = getNoteTypeById(conn, seed.collectionId, seed.standardNoteTypeIds.basic);
      const tplId = basicType?.cardTemplates[0]?.id;
      if (!tplId) throw new Error("Expected Basic template");

      for (let i = 0; i < 10; i += 1) {
        expect(
          executeCollectionCommand(
            conn,
            {
              schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
              operationId: `op-cardio-note-${i}`,
              collectionId: seed.collectionId,
              command: {
                type: "note.create",
                payload: {
                  id: `note-cardio-${i}`,
                  noteTypeId: seed.standardNoteTypeIds.basic,
                  fields: { Front: `Cardio Q${i}`, Back: `A${i}` },
                  tags: [],
                  cards: [{ id: `c-cardio-${i}`, generationKey: tplId, deckId: "d-cardio" }],
                },
              },
            },
            { now },
          ).ok,
        ).toBe(true);
      }

      const overview = getCollectionOverview(conn, seed.collectionId, { now });
      expect(overview).not.toBeNull();

      // Upcoming strip lists only active future own deadlines sorted soonest-first (Cardiology then Medicine; excludes inherited-only Neurology and expired History)
      expect(overview?.upcomingExamDeadlines.map((item) => item.deckId)).toEqual([
        "d-cardio",
        "d-med",
      ]);

      const cardioStrip = overview?.upcomingExamDeadlines[0];
      expect(cardioStrip?.deckPath).toBe("Medicine::Cardiology");
      expect(cardioStrip?.daysUntilTarget).toBe(5);
      expect(cardioStrip?.paceDays).toBe(4);
      expect(cardioStrip?.backlogCount).toBe(10);
      expect(cardioStrip?.requiredDailyPace).toBe(3);
      expect(cardioStrip?.effectiveNewPerDay).toBe(2);
      expect(cardioStrip?.lowNewPerDayWarning).toBe(true);

      // Deck rows include effective status (both own & inherited) AND inherited fallback info
      const neuroDeck = overview?.decks.find((d) => d.id === "d-neuro");
      expect(neuroDeck?.examDeadlineStatus?.isInherited).toBe(true);
      expect(neuroDeck?.examDeadlineStatus?.sourceDeckPath).toBe("Medicine");
      expect(neuroDeck?.inheritedExamDeadline).toEqual({
        examDeadline: { targetDate: "2026-06-20", leadTimeDays: 2 },
        sourceDeckId: "d-med",
        sourceDeckPath: "Medicine",
      });

      const cardioDeck = overview?.decks.find((d) => d.id === "d-cardio");
      expect(cardioDeck?.examDeadlineStatus?.isInherited).toBe(false);
      expect(cardioDeck?.inheritedExamDeadline).toEqual({
        examDeadline: { targetDate: "2026-06-20", leadTimeDays: 2 },
        sourceDeckId: "d-med",
        sourceDeckPath: "Medicine",
      });

      const historyDeck = overview?.decks.find((d) => d.id === "d-history");
      expect(historyDeck?.examDeadlineStatus?.isActiveFuture).toBe(false);
    } finally {
      conn.close();
    }
  });
});
