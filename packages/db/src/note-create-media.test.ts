import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { eq } from "drizzle-orm";
import {
  cardTemplates,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  mediaAssets,
  migrateDatabase,
  notes,
  openDatabase,
  user,
} from "./index";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function openTempDatabase() {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-note-media-"));
  tempDirs.push(dir);
  const conn = openDatabase({ dataDir: dir });
  migrateDatabase(conn);
  return conn;
}

function seedUser(conn: ReturnType<typeof openDatabase>, id: string) {
  const now = new Date();
  conn.db
    .insert(user)
    .values({
      id,
      name: id,
      email: `${id}@example.com`,
      emailVerified: false,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return ensureUserCollectionSeeded(conn, id);
}

function storeAsset(conn: ReturnType<typeof openDatabase>, collectionId: string, id: string) {
  conn.db
    .insert(mediaAssets)
    .values({
      id,
      collectionId,
      originalFilename: `${id}.png`,
      mimeType: "image/png",
      byteSize: 1,
      sha256: id,
      createdAt: Date.now(),
    })
    .run();
}

function createBasicNote(
  conn: ReturnType<typeof openDatabase>,
  seed: ReturnType<typeof seedUser> & { readonly userId: string },
  noteId: string,
  front: string,
) {
  const template = conn.db
    .select()
    .from(cardTemplates)
    .where(eq(cardTemplates.noteTypeId, seed.standardNoteTypeIds.basic))
    .get();
  if (!template) throw new Error("Expected a Basic Card Template");
  return executeCollectionCommand(
    conn,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: `op-${noteId}`,
      collectionId: seed.collectionId,
      command: {
        type: "note.create",
        payload: {
          id: noteId,
          noteTypeId: seed.standardNoteTypeIds.basic,
          fields: { Front: front, Back: "B" },
          tags: [],
          cards: [{ id: `${noteId}-card`, generationKey: template.id, deckId: seed.defaultDeckId }],
        },
      },
    },
    { actorUserId: seed.userId },
  );
}

describe("note.create Media Asset references", () => {
  test("accepts references to Media Assets stored in the Collection", () => {
    const conn = openTempDatabase();
    const alice = { ...seedUser(conn, "alice"), userId: "alice" };
    storeAsset(conn, alice.collectionId, "asset-cell");

    const result = createBasicNote(
      conn,
      alice,
      "note-ok",
      '<img src="openstudy-media://asset-cell"> [sound:openstudy-media://asset-cell]',
    );

    expect(result.ok).toBe(true);
  });

  test.each([
    ["missing", "asset-missing"],
    ["in another Collection", "asset-bob"],
  ])("rejects a reference to a Media Asset that is %s and writes nothing", (_label, assetId) => {
    const conn = openTempDatabase();
    const alice = { ...seedUser(conn, "alice"), userId: "alice" };
    const bob = seedUser(conn, "bob");
    storeAsset(conn, alice.collectionId, "asset-cell");
    storeAsset(conn, bob.collectionId, "asset-bob");

    const result = createBasicNote(
      conn,
      alice,
      "note-bad",
      `<img src="openstudy-media://asset-cell"><img src="openstudy-media://${assetId}">`,
    );

    expect(result).toMatchObject({ ok: false, code: "INVARIANT_VIOLATION" });
    expect(conn.db.select().from(notes).where(eq(notes.id, "note-bad")).get()).toBeUndefined();
  });
});

describe("note.update Media Asset references", () => {
  function updateFront(
    conn: ReturnType<typeof openDatabase>,
    seed: ReturnType<typeof seedUser> & { readonly userId: string },
    noteId: string,
    front: string,
  ) {
    return executeCollectionCommand(
      conn,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: `op-update-${front}`,
        collectionId: seed.collectionId,
        command: {
          type: "note.update",
          payload: { id: noteId, fields: { Front: front, Back: "B" } },
        },
      },
      { actorUserId: seed.userId },
    );
  }

  function frontOf(conn: ReturnType<typeof openDatabase>, noteId: string): string | undefined {
    const row = conn.db.select().from(notes).where(eq(notes.id, noteId)).get();
    return row ? (JSON.parse(row.fieldsJson) as Record<string, string>).Front : undefined;
  }

  test.each([
    ["missing", "asset-missing"],
    ["in another Collection", "asset-bob"],
  ])(
    "rejects adding a reference to a Media Asset that is %s and writes nothing",
    (_label, assetId) => {
      const conn = openTempDatabase();
      const alice = { ...seedUser(conn, "alice"), userId: "alice" };
      const bob = seedUser(conn, "bob");
      storeAsset(conn, bob.collectionId, "asset-bob");
      expect(createBasicNote(conn, alice, "note-cell", "Cell").ok).toBe(true);

      const result = updateFront(
        conn,
        alice,
        "note-cell",
        `<img src="openstudy-media://${assetId}">`,
      );

      expect(result).toMatchObject({ ok: false, code: "INVARIANT_VIOLATION" });
      expect(frontOf(conn, "note-cell")).toBe("Cell");
    },
  );

  test("accepts an added reference to a stored Media Asset, and an edit that keeps a reference to one since deleted", () => {
    const conn = openTempDatabase();
    const alice = { ...seedUser(conn, "alice"), userId: "alice" };
    storeAsset(conn, alice.collectionId, "asset-cell");
    expect(createBasicNote(conn, alice, "note-cell", "Cell").ok).toBe(true);

    const added = updateFront(conn, alice, "note-cell", '<img src="openstudy-media://asset-cell">');
    expect(added.ok).toBe(true);
    conn.db.delete(mediaAssets).where(eq(mediaAssets.id, "asset-cell")).run();
    const kept = updateFront(
      conn,
      alice,
      "note-cell",
      'A <img src="openstudy-media://asset-cell">',
    );

    expect(kept.ok).toBe(true);
    expect(frontOf(conn, "note-cell")).toBe('A <img src="openstudy-media://asset-cell">');
  });
});
