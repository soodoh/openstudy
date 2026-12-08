import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureUserCollectionSeeded,
  getCollectionByUserId,
  hasMissingBuiltInNoteTypes,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import type { DomainCommand } from "@openstudy/domain";
import { type CollectionContext, openCollectionContext } from "./collection-context";

const tempDirs: string[] = [];
const openDbs: OpenStudyDatabase[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setupDb(): OpenStudyDatabase {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-collection-context-"));
  tempDirs.push(dir);
  const db = openDatabase({ dataDir: dir });
  openDbs.push(db);
  migrateDatabase(db);
  return db;
}

function insertUser(db: OpenStudyDatabase, id: string, options: { disabled?: boolean } = {}) {
  const now = new Date();
  db.db
    .insert(user)
    .values({
      id,
      name: `User ${id}`,
      email: `${id}@example.com`,
      emailVerified: true,
      role: "user",
      disabledAt: options.disabled ? now : null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

function open(db: OpenStudyDatabase, userId: string, now?: number): CollectionContext {
  const opened = openCollectionContext(db, userId, now === undefined ? undefined : { now });
  if (!opened.ok) throw new Error(opened.message);
  return opened.context;
}

function receiptCount(db: OpenStudyDatabase, collectionId: string): number {
  return (
    db.sqlite
      .query<{ n: number }, [string]>(
        "SELECT COUNT(*) AS n FROM command_receipts WHERE collection_id = ?",
      )
      .get(collectionId)?.n ?? 0
  );
}

function deckRow(db: OpenStudyDatabase, id: string) {
  return db.sqlite
    .query<{ name: string; parent_deck_id: string | null; updated_at: number }, [string]>(
      "SELECT name, parent_deck_id, updated_at FROM decks WHERE id = ?",
    )
    .get(id);
}

function defaultPresetId(db: OpenStudyDatabase, userId: string): string {
  const collection = getCollectionByUserId(db, userId);
  if (!collection) throw new Error("no Collection");
  const row = db.sqlite
    .query<{ id: string }, [string]>(
      "SELECT id FROM deck_presets WHERE collection_id = ? ORDER BY created_at LIMIT 1",
    )
    .get(collection.id);
  if (!row) throw new Error("no Deck Preset");
  return row.id;
}

function deckCreate(db: OpenStudyDatabase, userId: string, id: string, name: string) {
  return {
    type: "deck.create",
    payload: { id, name, parentDeckId: null, presetId: defaultPresetId(db, userId) },
  } as const satisfies DomainCommand;
}

describe("openCollectionContext", () => {
  it("opens an active User's existing Collection", () => {
    const db = setupDb();
    insertUser(db, "u1");
    const seeded = ensureUserCollectionSeeded(db, "u1");
    const ctx = open(db, "u1", 1234);
    expect(ctx.userId).toBe("u1");
    expect(ctx.collectionId).toBe(seeded.collectionId);
    expect(ctx.now).toBe(1234);
    expect(ctx.database).toBe(db);
  });

  it("seeds a missing Collection", () => {
    const db = setupDb();
    insertUser(db, "u1");
    expect(getCollectionByUserId(db, "u1")).toBeNull();
    const ctx = open(db, "u1");
    expect(getCollectionByUserId(db, "u1")?.id).toBe(ctx.collectionId);
  });

  it("repairs missing built-in Note Types", () => {
    const db = setupDb();
    insertUser(db, "u1");
    const seeded = ensureUserCollectionSeeded(db, "u1");
    db.sqlite.query("DELETE FROM note_types WHERE id = ?").run(seeded.clozeNoteTypeId);
    expect(hasMissingBuiltInNoteTypes(db, seeded.collectionId)).toBe(true);
    open(db, "u1");
    expect(hasMissingBuiltInNoteTypes(db, seeded.collectionId)).toBe(false);
  });

  it("refuses a missing or disabled User", () => {
    const db = setupDb();
    insertUser(db, "disabled", { disabled: true });
    const refused = { ok: false, code: "FORBIDDEN", message: "Active User required." } as const;
    expect(openCollectionContext(db, "disabled")).toEqual(refused);
    expect(openCollectionContext(db, "nobody")).toEqual(refused);
    expect(getCollectionByUserId(db, "disabled")).toBeNull();
  });
});

describe("CollectionContext.run", () => {
  it("gives each call a new operation ID; a given one is trimmed and replays", () => {
    const db = setupDb();
    insertUser(db, "u1");
    const ctx = open(db, "u1");
    const first = ctx.run(deckCreate(db, "u1", "d1", "One"));
    const second = ctx.run(deckCreate(db, "u1", "d2", "Two"));
    if (!first.ok || !second.ok) throw new Error("expected success");
    expect(first.receipt.operationId).not.toBe(second.receipt.operationId);

    const named = ctx.run(deckCreate(db, "u1", "d3", "Three"), { operationId: "  op-3  " });
    if (!named.ok) throw new Error(named.message);
    expect(named.receipt.operationId).toBe("op-3");
    const replay = ctx.run(deckCreate(db, "u1", "d3", "Three"), { operationId: "op-3" });
    expect(replay).toMatchObject({ ok: true, receipt: { operationId: "op-3", replayed: true } });

    const blank = ctx.run(deckCreate(db, "u1", "d4", "Four"), { operationId: "   " });
    if (!blank.ok) throw new Error(blank.message);
    expect(blank.receipt.operationId.trim()).not.toBe("");
  });

  it("defaults baseRevision to null and rejects a stale one", () => {
    const db = setupDb();
    insertUser(db, "u1");
    const ctx = open(db, "u1");
    const unchecked = ctx.run(deckCreate(db, "u1", "d1", "One"));
    if (!unchecked.ok) throw new Error(unchecked.message);
    expect(unchecked.receipt.baseRevision).toBeNull();

    const stale = ctx.run(deckCreate(db, "u1", "d2", "Two"), {
      baseRevision: unchecked.receipt.resultingRevision - 1,
    });
    expect(stale).toMatchObject({
      ok: false,
      code: "STALE_BASE_REVISION",
      currentRevision: unchecked.receipt.resultingRevision,
    });
  });

  it("runs at the context's request time unless a command overrides it", () => {
    const db = setupDb();
    insertUser(db, "u1");
    const ctx = open(db, "u1", 1_700_000_000_000);
    const atContext = ctx.run(deckCreate(db, "u1", "d1", "One"));
    if (!atContext.ok) throw new Error(atContext.message);
    expect(atContext.receipt.appliedAt).toBe(1_700_000_000_000);
    expect(deckRow(db, "d1")?.updated_at).toBe(1_700_000_000_000);

    const overridden = ctx.run(deckCreate(db, "u1", "d2", "Two"), { now: 1_700_000_000_500 });
    if (!overridden.ok) throw new Error(overridden.message);
    expect(overridden.receipt.appliedAt).toBe(1_700_000_000_500);
    expect(deckRow(db, "d2")?.updated_at).toBe(1_700_000_000_500);
  });

  it("answers a command naming another User's Deck as a missing Deck and changes nothing", () => {
    const db = setupDb();
    insertUser(db, "alice");
    insertUser(db, "bob");
    const bob = open(db, "bob");
    const created = bob.run(deckCreate(db, "bob", "bob-deck", "Bob's"));
    if (!created.ok) throw new Error(created.message);

    const alice = open(db, "alice");
    const rename = alice.run({ type: "deck.rename", payload: { id: "bob-deck", name: "Mine" } });
    expect(rename).toMatchObject({ ok: false, code: "ENTITY_NOT_FOUND" });
    expect(deckRow(db, "bob-deck")?.name).toBe("Bob's");
  });

  it("returns INVALID_COMMAND for a payload that fails validation", () => {
    const db = setupDb();
    insertUser(db, "u1");
    const ctx = open(db, "u1");
    const invalid = ctx.run(deckCreate(db, "u1", "d1", ""));
    expect(invalid).toMatchObject({ ok: false, code: "INVALID_COMMAND" });
  });
});

describe("CollectionContext.atomically", () => {
  function failingPair(ctx: CollectionContext, db: OpenStudyDatabase) {
    return () => {
      const created = ctx.run(deckCreate(db, ctx.userId, "d1", "One"), { operationId: "op-1" });
      if (!created.ok) return created;
      // A Deck cannot be its own parent: the second command fails.
      return ctx.run({ type: "deck.move", payload: { id: "d1", parentDeckId: "d1" } });
    };
  }

  it("rolls back every command when a later one fails and returns the failure as is", () => {
    const db = setupDb();
    insertUser(db, "u1");
    const ctx = open(db, "u1");
    const before = getCollectionByUserId(db, ctx.userId)?.revision;
    const receiptsBefore = receiptCount(db, ctx.collectionId);

    const result = ctx.atomically(failingPair(ctx, db));

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("INVARIANT_VIOLATION");
    expect(getCollectionByUserId(db, ctx.userId)?.revision).toBe(before);
    expect(deckRow(db, "d1")).toBeNull();
    expect(receiptCount(db, ctx.collectionId)).toBe(receiptsBefore);
  });

  it("commits when every command succeeds", () => {
    const db = setupDb();
    insertUser(db, "u1");
    const ctx = open(db, "u1");
    const result = ctx.atomically(() => {
      const created = ctx.run(deckCreate(db, "u1", "d1", "One"));
      if (!created.ok) return created;
      return ctx.run({ type: "deck.rename", payload: { id: "d1", name: "Renamed" } });
    });
    expect(result.ok).toBe(true);
    expect(deckRow(db, "d1")?.name).toBe("Renamed");
  });

  it("rolls back and rethrows when the work throws", () => {
    const db = setupDb();
    insertUser(db, "u1");
    const ctx = open(db, "u1");
    expect(() =>
      ctx.atomically(() => {
        ctx.run(deckCreate(db, "u1", "d1", "One"));
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(deckRow(db, "d1")).toBeNull();
  });

  it("nested in an outer transaction, rolls back only its own savepoint", () => {
    const db = setupDb();
    insertUser(db, "u1");
    const ctx = open(db, "u1");
    const outer = db.sqlite
      .transaction(() => {
        const kept = ctx.run(deckCreate(db, "u1", "kept", "Kept"));
        const inner = ctx.atomically(failingPair(ctx, db));
        return { kept, inner };
      })
      .immediate();
    expect(outer.kept.ok).toBe(true);
    expect(outer.inner.ok).toBe(false);
    expect(deckRow(db, "kept")?.name).toBe("Kept");
    expect(deckRow(db, "d1")).toBeNull();
  });
});
