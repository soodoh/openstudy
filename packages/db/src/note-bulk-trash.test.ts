import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOMAIN_COMMAND_SCHEMA_VERSION, type DomainCommand } from "@openstudy/domain";
import { eq } from "drizzle-orm";
import { openDatabase } from "./client";
import { executeCollectionCommand } from "./commands";
import { migrateDatabase } from "./migrations";
import { readReplicaHistory } from "./replica-history";
import { cards, collections, notes, user } from "./schema";
import { ensureUserCollectionSeeded } from "./seeding";

const dirs: string[] = [];
const connections: ReturnType<typeof openDatabase>[] = [];

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const CREATED = 1_750_000_000_000;
const EARLIER = CREATED + 1_000;
const NOW = CREATED + 60_000;

/**
 * Active Note "active" (an active Card and an Orphaned Card), a Note "old" already in Trash
 * since EARLIER that still has an active Card (set directly: no command leaves that state),
 * and a second Note already in Trash, "old-2".
 */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-note-bulk-trash-"));
  dirs.push(dir);
  const connection = openDatabase({ dataDir: dir });
  connections.push(connection);
  migrateDatabase(connection);
  connection.db
    .insert(user)
    .values({
      id: "learner",
      name: "Learner",
      email: "learner@example.test",
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .run();
  const seed = ensureUserCollectionSeeded(connection, "learner", { now: CREATED });
  let operation = 0;
  const run = (command: DomainCommand, now: number) =>
    executeCollectionCommand(
      connection,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: `op-${++operation}`,
        collectionId: seed.collectionId,
        command,
      },
      { actorUserId: "learner", now },
    );
  const create = (id: string, cardIds: readonly string[]) => {
    const result = run(
      {
        type: "note.create",
        payload: {
          id,
          noteTypeId: seed.clozeNoteTypeId,
          fields: { Text: cardIds.map((_, i) => `{{c${i + 1}::x}}`).join(" "), "Back Extra": "" },
          tags: [],
          cards: cardIds.map((cardId, i) => ({
            id: cardId,
            generationKey: `c${i + 1}`,
            deckId: seed.defaultDeckId,
          })),
        },
      },
      CREATED,
    );
    if (!result.ok) throw new Error(result.message);
  };
  create("active", ["active-1", "active-orphan"]);
  create("old", ["old-1"]);
  create("old-2", ["old-2-1"]);
  connection.db
    .update(cards)
    .set({ trashedAt: EARLIER, trashReason: "orphan" })
    .where(eq(cards.id, "active-orphan"))
    .run();
  for (const id of ["old", "old-2"]) {
    connection.db.update(notes).set({ trashedAt: EARLIER }).where(eq(notes.id, id)).run();
  }
  const revision = () =>
    connection.db
      .select({ revision: collections.revision })
      .from(collections)
      .where(eq(collections.id, seed.collectionId))
      .get()?.revision ?? 0;
  const before = revision();
  const rows = () => ({
    notes: connection.db
      .select({ id: notes.id, trashedAt: notes.trashedAt, updatedAt: notes.updatedAt })
      .from(notes)
      .orderBy(notes.id)
      .all(),
    cards: connection.db
      .select({
        id: cards.id,
        trashedAt: cards.trashedAt,
        trashReason: cards.trashReason,
        updatedAt: cards.updatedAt,
      })
      .from(cards)
      .orderBy(cards.id)
      .all(),
  });
  /** The Note and Card ids a pull since `before` would resolve. */
  const touched = () => {
    const history = readReplicaHistory(connection, seed.collectionId, before, revision());
    if (!history) throw new Error("No replica history");
    return {
      noteIds: [...history.touched.noteIds].sort(),
      cardIds: [...history.touched.cardIds].sort(),
    };
  };
  return { run, rows, touched };
}

type Setup = ReturnType<typeof setup>;

function trash(
  { run }: Setup,
  command: "note.bulk_trash" | "note.trash",
  noteIds: readonly string[],
) {
  return run(
    command === "note.trash"
      ? { type: "note.trash", payload: { id: noteIds[0] ?? "" } }
      : { type: "note.bulk_trash", payload: { noteIds: [...noteIds] } },
    NOW,
  );
}

describe("note.bulk_trash", () => {
  test("trashes an active Note and its Cards, and leaves a Note already in Trash and its Card alone", () => {
    const s = setup();
    const result = trash(s, "note.bulk_trash", ["active", "old"]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.receipt.entityIds).toEqual(["active", "old"]);

    const { notes: noteRows, cards: cardRows } = s.rows();
    const note = (id: string) => noteRows.find((row) => row.id === id);
    const card = (id: string) => cardRows.find((row) => row.id === id);
    expect(note("active")?.trashedAt).toBe(NOW);
    expect(card("active-1")).toMatchObject({ trashedAt: NOW, trashReason: "note", updatedAt: NOW });
    // An Orphaned Card keeps its reason and time.
    expect(card("active-orphan")).toMatchObject({ trashedAt: EARLIER, trashReason: "orphan" });
    // ADR-0005: already in Trash keeps its own Trash time, and its Card stays as it was.
    expect(note("old")).toMatchObject({ trashedAt: EARLIER, updatedAt: CREATED });
    expect(card("old-1")).toMatchObject({ trashedAt: null, trashReason: null, updatedAt: CREATED });

    // A pull sees only the rows that were written.
    expect(s.touched()).toEqual({ noteIds: ["active"], cardIds: ["active-1"] });
  });

  test("writes nothing and records no replica change when every Note is already in Trash", () => {
    const s = setup();
    const seeded = s.rows();
    expect(trash(s, "note.bulk_trash", ["old", "old-2"]).ok).toBe(true);
    expect(s.rows()).toEqual(seeded);
    expect(s.touched()).toEqual({ noteIds: [], cardIds: [] });
  });

  test("fails with ENTITY_NOT_FOUND when a selected Note is missing, and writes nothing", () => {
    const s = setup();
    const seeded = s.rows();
    const result = trash(s, "note.bulk_trash", ["active", "missing"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("ENTITY_NOT_FOUND");
    expect(s.rows()).toEqual(seeded);
  });

  // The per-Note rule is `planTrashNote`'s; these pin bulk and single trash to each other.
  test.each([
    ["an active Note", "active"],
    ["a Note already in Trash with an active Card", "old"],
  ])("trashing %s leaves the same rows and replica changes as note.trash", (_name, noteId) => {
    const bulk = setup();
    const single = setup();
    expect(trash(bulk, "note.bulk_trash", [noteId]).ok).toBe(true);
    expect(trash(single, "note.trash", [noteId]).ok).toBe(true);
    expect(bulk.rows()).toEqual(single.rows());
    expect(bulk.touched()).toEqual(single.touched());
  });
});
