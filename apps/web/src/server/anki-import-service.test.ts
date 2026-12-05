import { afterEach, expect, test } from "bun:test";
import { buildAnkiArchiveFixture } from "@openstudy/anki-interop/test-fixtures";
import {
  cleanupExpiredAnkiImports,
  ensureUserCollectionSeeded,
  getNoteDetailById,
  loadCardReviewHistory,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import {
  cancelCollectionAnkiImport,
  confirmCollectionAnkiImport,
  stageCollectionAnkiImport,
} from "./anki-import-service";
import {
  createCollectionDeck,
  getUserCollectionOverview,
  updateCollectionNote,
} from "./collection-service";
import { rateStudyCard } from "./study-service";
import { createTempDirTracker } from "./test-helpers";
import { purgeCollectionTrashItems, trashCollectionCard } from "./trash-service";

const dirs = createTempDirTracker("openstudy-anki-import-");
const connections: OpenStudyDatabase[] = [];
const NOW = Date.UTC(2026, 0, 8, 10);

afterEach(() => {
  for (const database of connections.splice(0)) database.close();
  dirs.cleanup();
});

function setup() {
  const database = openDatabase({ dataDir: dirs.create() });
  connections.push(database);
  migrateDatabase(database);
  for (const id of ["alice", "bob"]) {
    database.db
      .insert(user)
      .values({
        id,
        name: id,
        email: `${id}@test.invalid`,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      })
      .run();
    ensureUserCollectionSeeded(database, id);
  }
  return database;
}

function success<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

test("stages V1, V2, and V3 without mutating the Collection; only its User can confirm", async () => {
  for (const version of [1, 2, 3] as const) {
    const database = setup();
    const seed = ensureUserCollectionSeeded(database, "alice");
    const staged = success(
      await stageCollectionAnkiImport(
        database,
        "alice",
        {
          filename: version === 2 ? "notes.colpkg" : "notes.apkg",
          mode: "additive",
          body: new Blob([new Uint8Array(buildAnkiArchiveFixture({ version }))]).stream(),
        },
        NOW,
      ),
    );
    const noteId = staged.report.entries.find(
      (entry) => entry.category === "create" && entry.entity === "Note",
    )?.items[0]?.id;
    if (!noteId) throw new Error("Preflight did not identify the created Note");
    expect(staged.report.packageVersion).toBe(version);
    expect(getNoteDetailById(database, seed.collectionId, noteId)).toBeNull();
    expect(confirmCollectionAnkiImport(database, "bob", staged.sessionId, NOW)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(success(confirmCollectionAnkiImport(database, "alice", staged.sessionId, NOW))).toEqual(
      staged.report,
    );
    const committed = getNoteDetailById(database, seed.collectionId, noteId);
    expect(committed?.note.fields.Front).toBe(`Front V${version}`);
    expect(committed?.cards).toHaveLength(1);
    expect(committed?.cards[0]?.scheduling.state).toBe("new");
    expect(confirmCollectionAnkiImport(database, "alice", staged.sessionId, NOW)).toMatchObject({
      ok: false,
      status: 404,
    });
  }
});

function archiveInput(
  mode: "additive" | "skip_existing" | "copies",
  front: string,
  options?: { cloze?: boolean; reduced?: boolean; anotherDeck?: boolean },
) {
  const bytes = buildAnkiArchiveFixture({
    version: 1,
    media: [],
    configureDatabase(db) {
      db.run("UPDATE notes SET flds = ?, tags = ' existing Marked ', flags = 1", [
        `${front}\x1fBack`,
      ]);
      db.run("UPDATE cards SET id = ?, flags = 7", [options?.anotherDeck ? 77 : 99]);
      if (options?.anotherDeck)
        db.run("UPDATE col SET decks = json_set(decks, '$.\"1\".name', 'New Home')");
      if (options?.cloze) {
        db.run(
          `UPDATE col SET models = json_set(models, '$."100".type', 1, '$."100".tmpls[0].qfmt', '{{cloze:Front}}', '$."100".tmpls[0].afmt', '{{cloze:Front}}')`,
        );
        if (!options.reduced)
          db.run(
            "INSERT INTO cards SELECT 101,nid,did,1,mod,usn,type,queue,due,ivl,factor,reps,lapses,left,odue,odid,flags,data FROM cards",
          );
      }
    },
  });
  return { filename: "notes.apkg", mode, body: new Blob([new Uint8Array(bytes)]).stream() };
}

function createdNoteId(report: {
  entries: readonly { category: string; entity: string; items: readonly { id: string }[] }[];
}): string {
  const id = report.entries.find((entry) => entry.category === "create" && entry.entity === "Note")
    ?.items[0]?.id;
  if (!id) throw new Error("Preflight did not identify a created Note");
  return id;
}

test("uses GUID and generation identity across changed source Card IDs; keeps Scheduling State, Review, Home Deck and local Tags, and retires a Cloze Card", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const first = success(
    await stageCollectionAnkiImport(
      database,
      "alice",
      archiveInput("additive", "{{c1::Earth}} and {{c2::Mars}}", { cloze: true }),
      NOW,
    ),
  );
  const noteId = createdNoteId(first.report);
  success(confirmCollectionAnkiImport(database, "alice", first.sessionId, NOW));
  const initial = getNoteDetailById(database, collectionId, noteId);
  const firstCard = initial?.cards.find((card) => card.generationKey === "c1");
  const secondCard = initial?.cards.find((card) => card.generationKey === "c2");
  if (!firstCard || !secondCard) throw new Error("Expected both Cloze Cards");
  expect(initial?.note.tags).toEqual(["existing"]);
  const rated = success(
    await rateStudyCard(database, "alice", {
      deckId: firstCard.deckId,
      cardId: firstCard.id,
      rating: 4,
      durationMs: 1_000,
      attemptId: null,
      now: NOW + 1_000,
    }),
  );
  success(updateCollectionNote(database, "alice", { noteId, tags: ["local"] }));
  const second = success(
    await stageCollectionAnkiImport(
      database,
      "alice",
      archiveInput("additive", "{{c1::Updated Earth}}", {
        cloze: true,
        reduced: true,
        anotherDeck: true,
      }),
      NOW + 2_000,
    ),
  );
  expect(second.report.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        category: "update",
        entity: "Card",
        reason: "Orphaned Card moved to Trash",
        count: 1,
      }),
    ]),
  );
  success(confirmCollectionAnkiImport(database, "alice", second.sessionId, NOW + 2_000));
  const merged = getNoteDetailById(database, collectionId, noteId);
  expect(merged?.note.fields.Front).toBe("{{c1::Updated Earth}}");
  expect(merged?.note.tags).toEqual(["existing", "local"]);
  expect(merged?.cards.find((card) => card.id === firstCard.id)).toMatchObject({
    deckId: firstCard.deckId,
    scheduling: rated.nextScheduling,
  });
  expect(merged?.cards.find((card) => card.id === secondCard.id)?.trashReason).toBe("orphan");
  expect(
    loadCardReviewHistory(database, collectionId, firstCard.id).map((review) => review.id),
  ).toEqual([rated.reviewId]);
});

test("Skip existing does not modify its Note and copies do not repoint GUID provenance", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const importContent = async (mode: "additive" | "skip_existing" | "copies", front: string) => {
    const staged = success(
      await stageCollectionAnkiImport(database, "alice", archiveInput(mode, front), NOW),
    );
    return success(confirmCollectionAnkiImport(database, "alice", staged.sessionId, NOW));
  };
  const original = createdNoteId(await importContent("additive", "Original"));
  const skipped = await importContent("skip_existing", "Skipped");
  expect(skipped.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ category: "skip", entity: "Note", count: 1 }),
    ]),
  );
  expect(getNoteDetailById(database, collectionId, original)?.note.fields.Front).toBe("Original");
  const copy = createdNoteId(await importContent("copies", "Copy"));
  const copyCard = getNoteDetailById(database, collectionId, copy)?.cards[0]?.id;
  await importContent("additive", "Update the original");
  expect(getNoteDetailById(database, collectionId, original)?.note.fields.Front).toBe(
    "Update the original",
  );
  expect(getNoteDetailById(database, collectionId, copy)?.note.fields.Front).toBe("Copy");
  expect(getNoteDetailById(database, collectionId, original)?.cards[0]?.id).not.toBe(copyCard);
  success(
    updateCollectionNote(database, "alice", {
      noteId: original,
      fields: { Front: "Local edit", Back: "Back" },
    }),
  );
  const conflict = await importContent("additive", "Divergent source edit");
  expect(conflict.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        category: "degradation",
        entity: "Note",
        reason: "Conflicting fields kept their local values",
      }),
    ]),
  );
  expect(getNoteDetailById(database, collectionId, original)?.note.fields.Front).toBe("Local edit");
});

test("rejects changed Collection revision and Study Day, and expires and cancels staged preflights", async () => {
  const database = setup();
  const stage = async (now: number) =>
    success(
      await stageCollectionAnkiImport(database, "alice", archiveInput("additive", "Front"), now),
    );
  const revision = await stage(NOW);
  success(createCollectionDeck(database, "alice", { name: "Local change" }));
  expect(confirmCollectionAnkiImport(database, "alice", revision.sessionId, NOW)).toMatchObject({
    ok: false,
    status: 409,
    error: expect.stringContaining("Refresh preflight"),
  });
  const rollover = Date.UTC(2026, 0, 8, 4);
  const day = await stage(rollover - 1);
  expect(confirmCollectionAnkiImport(database, "alice", day.sessionId, rollover)).toMatchObject({
    ok: false,
    status: 409,
  });
  const expiry = await stage(NOW);
  cleanupExpiredAnkiImports(database, expiry.expiresAt);
  expect(
    confirmCollectionAnkiImport(database, "alice", expiry.sessionId, expiry.expiresAt - 1),
  ).toMatchObject({ ok: false, status: 404 });
  const cancelled = await stage(NOW);
  success(cancelCollectionAnkiImport(database, "alice", cancelled.sessionId));
  expect(confirmCollectionAnkiImport(database, "alice", cancelled.sessionId, NOW)).toMatchObject({
    ok: false,
    status: 404,
  });
});

test("a failure after Deck, Note Type, Note and Card writes rolls back the entire Collection", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const before = success(getUserCollectionOverview(database, "alice", NOW));
  const staged = success(
    await stageCollectionAnkiImport(
      database,
      "alice",
      archiveInput("additive", "Front", { anotherDeck: true }),
      NOW,
    ),
  );
  const noteId = createdNoteId(staged.report);
  database.sqlite.exec(
    "CREATE TRIGGER reject_import_binding BEFORE INSERT ON anki_card_provenance BEGIN SELECT RAISE(ABORT, 'test storage failure'); END",
  );
  expect(confirmCollectionAnkiImport(database, "alice", staged.sessionId, NOW)).toMatchObject({
    ok: false,
    status: 500,
  });
  expect(success(getUserCollectionOverview(database, "alice", NOW))).toEqual(before);
  expect(getNoteDetailById(database, collectionId, noteId)).toBeNull();
  database.sqlite.exec("DROP TRIGGER reject_import_binding");
  success(confirmCollectionAnkiImport(database, "alice", staged.sessionId, NOW));
  expect(getNoteDetailById(database, collectionId, noteId)?.cards).toHaveLength(1);
});

test("does not recreate a locally purged Card when imported Note fields are unchanged", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const stage = async () =>
    success(
      await stageCollectionAnkiImport(database, "alice", archiveInput("additive", "Original"), NOW),
    );
  const original = await stage();
  const noteId = createdNoteId(original.report);
  success(confirmCollectionAnkiImport(database, "alice", original.sessionId, NOW));
  const cardId = getNoteDetailById(database, collectionId, noteId)?.cards[0]?.id;
  if (!cardId) throw new Error("Expected an imported Card");
  success(trashCollectionCard(database, "alice", { cardId }));
  success(purgeCollectionTrashItems(database, "alice", { cardIds: [cardId] }));
  const repeat = await stage();
  success(confirmCollectionAnkiImport(database, "alice", repeat.sessionId, NOW));
  expect(getNoteDetailById(database, collectionId, noteId)?.cards).toEqual([]);
});
