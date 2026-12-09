import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialSchedulingState,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  type DomainCommandErrorCode,
  type DomainCommandResult,
  type SchedulingState,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import {
  commandReceipts,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionOverview,
  loadCardStudyDetail,
  migrateDatabase,
  openDatabase,
  user,
} from "../index";

const DAY_MS = 86_400_000;
/** 2026-07-10 12:00 UTC: Study Day 2026-07-10 with the default 04:00 rollover. */
const NOW = Date.UTC(2026, 6, 10, 12, 0, 0);
const TODAY = "2026-07-10";
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const reviewScheduling: SchedulingState = {
  ...createInitialSchedulingState(0),
  state: "review",
  dueAt: NOW - DAY_MS,
  dueDay: TODAY,
  scheduledDays: 6,
  stability: 6,
  difficulty: 5,
  reps: 4,
  lapses: 0,
  lastReviewAt: NOW - 6 * DAY_MS,
  lastReviewStudyDay: "2026-07-04",
};

/** One Basic (and reversed) Note: `card-front` is a due review Card, `card-back` its new Sibling. */
function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "openstudy-db-card-actions-test-"));
  tempDirs.push(dataDir);
  const conn = openDatabase({ dataDir });
  migrateDatabase(conn);
  const created = new Date(NOW - 30 * DAY_MS);
  conn.db
    .insert(user)
    .values({
      id: "user-actions",
      name: "Studier",
      email: "studier@example.com",
      emailVerified: true,
      role: "user",
      createdAt: created,
      updatedAt: created,
    })
    .run();
  const seeded = ensureUserCollectionSeeded(conn, "user-actions", {
    now: created.getTime(),
    timezone: "UTC",
  });
  const reversed = getCollectionOverview(conn, seeded.collectionId, {
    now: NOW,
  })?.noteTypes.find((noteType) => noteType.builtInKind === "basic_reversed");
  const [frontTemplate, backTemplate] = reversed?.cardTemplates ?? [];
  if (!reversed || !frontTemplate || !backTemplate) throw new Error("Expected Basic (reversed)");

  const world = {
    run(command: DomainCommand, options: { operationId?: string; now?: number } = {}) {
      return executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: options.operationId ?? crypto.randomUUID(),
          collectionId: seeded.collectionId,
          command,
        },
        { actorUserId: "user-actions", now: options.now ?? NOW },
      );
    },
    scheduling(id: string): SchedulingState {
      const detail = loadCardStudyDetail(conn, seeded.collectionId, id);
      if (!detail) throw new Error(`Card ${id} missing`);
      return detail.card.scheduling;
    },
    replicaCardIds(operationId: string): readonly string[] | null {
      const row = conn.db
        .select({ json: commandReceipts.replicaChangesJson })
        .from(commandReceipts)
        .where(
          and(
            eq(commandReceipts.collectionId, seeded.collectionId),
            eq(commandReceipts.operationId, operationId),
          ),
        )
        .get();
      const changes = JSON.parse(row?.json ?? "null") as { cardIds: string[] } | null;
      return changes?.cardIds ?? null;
    },
  };

  const note = world.run({
    type: "note.create",
    payload: {
      id: "note-actions",
      noteTypeId: reversed.id,
      fields: { Front: "Question", Back: "Answer" },
      tags: [],
      cards: [
        {
          id: "card-front",
          generationKey: frontTemplate.id,
          deckId: seeded.defaultDeckId,
          scheduling: reviewScheduling,
        },
        {
          id: "card-back",
          generationKey: backTemplate.id,
          deckId: seeded.defaultDeckId,
          scheduling: createInitialSchedulingState(1),
        },
      ],
    },
  });
  if (!note.ok) throw new Error(note.message);
  return world;
}

function expectOk(result: DomainCommandResult) {
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return result.receipt;
}

function expectRefused(result: DomainCommandResult, code: DomainCommandErrorCode, message: string) {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect({ code: result.code, message: result.message }).toEqual({ code, message });
}

describe("card.bury", () => {
  test("buries the studied Card until the end of the Study Day and keeps the rest of its state", () => {
    const world = setup();
    const operationId = "op-bury-card";
    const receipt = expectOk(
      world.run(
        { type: "card.bury", payload: { cardId: "card-front", scope: "card" } },
        {
          operationId,
        },
      ),
    );

    expect(receipt.entityIds).toEqual(["card-front"]);
    expect(world.scheduling("card-front")).toEqual({
      ...reviewScheduling,
      buriedUntilDay: TODAY,
      buryKind: "manual",
    });
    expect(world.scheduling("card-back").buriedUntilDay).toBeNull();
    expect(world.replicaCardIds(operationId)).toEqual(["card-front"]);
  });

  test("note scope buries every Sibling except one already suspended", () => {
    const world = setup();
    expectOk(world.run({ type: "card.suspend", payload: { cardId: "card-back", scope: "card" } }));

    const receipt = expectOk(
      world.run({ type: "card.bury", payload: { cardId: "card-front", scope: "note" } }),
    );

    expect(receipt.entityIds).toEqual(["card-front"]);
    expect(world.scheduling("card-back")).toMatchObject({
      suspended: true,
      buriedUntilDay: null,
      buryKind: null,
    });
  });

  test("note scope leaves a Sibling already buried today as it was", () => {
    const world = setup();
    expectOk(world.run({ type: "card.bury", payload: { cardId: "card-back", scope: "card" } }));
    const before = world.scheduling("card-back");

    const receipt = expectOk(
      world.run({ type: "card.bury", payload: { cardId: "card-front", scope: "note" } }),
    );

    expect(receipt.entityIds).toEqual(["card-front"]);
    expect(world.scheduling("card-back")).toEqual(before);
  });

  test("refuses a suspended, already buried or missing Card", () => {
    const world = setup();
    expectOk(world.run({ type: "card.suspend", payload: { cardId: "card-back", scope: "card" } }));
    expectRefused(
      world.run({ type: "card.bury", payload: { cardId: "card-back", scope: "note" } }),
      "INVARIANT_VIOLATION",
      "Cannot bury a suspended Card.",
    );

    expectOk(world.run({ type: "card.bury", payload: { cardId: "card-front", scope: "card" } }));
    expectRefused(
      world.run({ type: "card.bury", payload: { cardId: "card-front", scope: "card" } }),
      "INVARIANT_VIOLATION",
      "Card is already buried.",
    );

    expectRefused(
      world.run({ type: "card.bury", payload: { cardId: "card-missing", scope: "card" } }),
      "ENTITY_NOT_FOUND",
      'Active Card "card-missing" not found.',
    );
  });

  test("buries the Card's state as it is at write time, not as a caller last saw it", () => {
    const world = setup();
    // Another writer moves the due date after the study screen loaded the Card.
    expectOk(
      world.run({
        type: "card.set_due_date",
        payload: {
          cardIds: ["card-front"],
          minOffsetDays: 9,
          maxOffsetDays: 9,
          updateInterval: false,
        },
      }),
    );
    const moved = world.scheduling("card-front");
    expect(moved.dueDay).toBe("2026-07-19");

    expectOk(world.run({ type: "card.bury", payload: { cardId: "card-front", scope: "card" } }));

    expect(world.scheduling("card-front")).toEqual({
      ...moved,
      buriedUntilDay: TODAY,
      buryKind: "manual",
    });
  });
});

describe("card.suspend", () => {
  test("note scope suspends every Sibling not already suspended, and clears its burial", () => {
    const world = setup();
    expectOk(world.run({ type: "card.bury", payload: { cardId: "card-back", scope: "card" } }));
    const operationId = "op-suspend-note";

    const receipt = expectOk(
      world.run(
        { type: "card.suspend", payload: { cardId: "card-front", scope: "note" } },
        {
          operationId,
        },
      ),
    );

    expect([...receipt.entityIds].sort()).toEqual(["card-back", "card-front"]);
    expect(world.scheduling("card-front")).toEqual({ ...reviewScheduling, suspended: true });
    expect(world.scheduling("card-back")).toMatchObject({
      suspended: true,
      buriedUntilDay: null,
      buryKind: null,
    });
    expect([...(world.replicaCardIds(operationId) ?? [])].sort()).toEqual([
      "card-back",
      "card-front",
    ]);
  });

  test("note scope skips a Sibling already suspended, so its Undo leaves it suspended", () => {
    const world = setup();
    expectOk(world.run({ type: "card.suspend", payload: { cardId: "card-back", scope: "card" } }));

    const suspended = expectOk(
      world.run({ type: "card.suspend", payload: { cardId: "card-front", scope: "note" } }),
    );
    expect(suspended.entityIds).toEqual(["card-front"]);

    expectOk(world.run({ type: "card.unsuspend", payload: { cardIds: suspended.entityIds } }));
    expect(world.scheduling("card-front")).toEqual(reviewScheduling);
    expect(world.scheduling("card-back").suspended).toBe(true);
  });

  test("refuses a Card already suspended", () => {
    const world = setup();
    expectOk(world.run({ type: "card.suspend", payload: { cardId: "card-front", scope: "card" } }));
    expectRefused(
      world.run({ type: "card.suspend", payload: { cardId: "card-front", scope: "note" } }),
      "INVARIANT_VIOLATION",
      "Card is already suspended.",
    );
  });
});

describe("card.unbury", () => {
  test("lifts the manual burial and restores the Card's Scheduling State", () => {
    const world = setup();
    const buried = expectOk(
      world.run({ type: "card.bury", payload: { cardId: "card-front", scope: "note" } }),
    );
    const operationId = "op-unbury";

    const receipt = expectOk(
      world.run({ type: "card.unbury", payload: { cardIds: buried.entityIds } }, { operationId }),
    );

    expect([...receipt.entityIds].sort()).toEqual(["card-back", "card-front"]);
    expect(world.scheduling("card-front")).toEqual(reviewScheduling);
    expect(world.scheduling("card-back")).toEqual(createInitialSchedulingState(1));
    expect([...(world.replicaCardIds(operationId) ?? [])].sort()).toEqual([
      "card-back",
      "card-front",
    ]);
  });

  test("keeps a change made after the burial, and skips a Card no longer buried", () => {
    const world = setup();
    const buried = expectOk(
      world.run({ type: "card.bury", payload: { cardId: "card-front", scope: "note" } }),
    );
    // After the burial: the browser moves one Card's due date and unburies the other.
    expectOk(
      world.run({
        type: "card.set_due_date",
        payload: {
          cardIds: ["card-front"],
          minOffsetDays: 9,
          maxOffsetDays: 9,
          updateInterval: false,
        },
      }),
    );
    expectOk(
      world.run({
        type: "card.bulk_set_state",
        payload: { cardIds: ["card-back"], action: "unbury" },
      }),
    );
    const moved = world.scheduling("card-front");

    const receipt = expectOk(
      world.run({ type: "card.unbury", payload: { cardIds: buried.entityIds } }),
    );

    expect(receipt.entityIds).toEqual(["card-front"]);
    expect(world.scheduling("card-front")).toEqual({
      ...moved,
      buriedUntilDay: null,
      buryKind: null,
    });
    expect(world.scheduling("card-front").dueDay).toBe("2026-07-19");
  });

  test("refuses a Card outside the Collection", () => {
    const world = setup();
    expectRefused(
      world.run({ type: "card.unbury", payload: { cardIds: ["card-front", "card-missing"] } }),
      "ENTITY_NOT_FOUND",
      'Card "card-missing" not found.',
    );
  });
});

describe("card.unsuspend", () => {
  test("keeps a change made after the suspension", () => {
    const world = setup();
    const suspended = expectOk(
      world.run({ type: "card.suspend", payload: { cardId: "card-front", scope: "card" } }),
    );
    expectOk(
      world.run({
        type: "card.set_due_date",
        payload: {
          cardIds: ["card-front"],
          minOffsetDays: 9,
          maxOffsetDays: 9,
          updateInterval: false,
        },
      }),
    );
    const moved = world.scheduling("card-front");

    expectOk(world.run({ type: "card.unsuspend", payload: { cardIds: suspended.entityIds } }));

    expect(world.scheduling("card-front")).toEqual({ ...moved, suspended: false });
  });

  test("refuses a Card outside the Collection", () => {
    const world = setup();
    expectRefused(
      world.run({ type: "card.unsuspend", payload: { cardIds: ["card-missing"] } }),
      "ENTITY_NOT_FOUND",
      'Card "card-missing" not found.',
    );
  });
});
