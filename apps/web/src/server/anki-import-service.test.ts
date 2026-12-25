import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AnkiSourceReview, mapAnkiNoteType, readAnkiArchive } from "@openstudy/anki-interop";
import {
  buildImageOcclusionEnhancedFixture,
  buildNativeImageOcclusionFixture,
} from "@openstudy/anki-interop/image-occlusion-fixtures";
import { buildAnkiArchiveFixture } from "@openstudy/anki-interop/test-fixtures";
import {
  createTestPngBytes,
  createTestTrueTypeFontBytes,
  createTestWavBytes,
  createTestWebmVideoBytes,
} from "@openstudy/config/test-media-fixtures";
import {
  cards,
  cardTemplates,
  cleanupExpiredAnkiImports,
  DEFAULT_MIGRATIONS_FOLDER,
  ensureUserCollectionSeeded,
  evaluateCollectionSearchCardIds,
  executeCollectionCommand,
  getNoteDetailById,
  getNoteTypeById,
  getNoteTypesOverview,
  isMediaAssetReferencedInCollection,
  listMediaAssets,
  loadCardReviewHistory,
  loadCollectionStudySnapshot,
  migrateDatabase,
  notes,
  noteTypes,
  type OpenStudyDatabase,
  openDatabase,
  previewDeckPresetReschedule,
  pullCollectionChanges,
  queryCalendarHeatmap,
  readCollectionSnapshot,
  resolveStatsScope,
  storeMediaAsset,
} from "@openstudy/db";
import {
  DEFAULT_DECK_PRESET_CONFIG,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  type DomainCommandEnvelope,
  parseImageOcclusionPayload,
} from "@openstudy/domain";
import { prepareCollectionAnkiExport } from "./anki-export-service";
import {
  cancelCollectionAnkiImport,
  confirmCollectionAnkiImport,
  stageCollectionAnkiImport,
} from "./anki-import-service";
import {
  createCollectionDeck,
  getUserCollectionOverview,
  patchCollectionDeck,
  updateCollectionNote,
} from "./collection-service";
import { createCollectionFilteredDeck } from "./filtered-deck-service";
import { getStudySession, rateStudyCard } from "./study-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";
import {
  getUserCollectionTrash,
  purgeCollectionTrashItems,
  trashCollectionCard,
} from "./trash-service";

const dirs = createTempDirTracker("openstudy-anki-import-");
const connections: OpenStudyDatabase[] = [];
const NOW = Date.UTC(2026, 0, 8, 10);

afterEach(() => {
  for (const database of connections.splice(0)) database.close();
  dirs.cleanup();
});

/** The User's Collection on a legacy schema, without built-in Note Types. */
function insertLegacyCollection(database: ReturnType<typeof openDatabase>, userId: string) {
  const { collectionId, defaultPresetId, defaultDeckId } = legacyCollectionIds(userId);
  database.sqlite
    .query("INSERT INTO collections (id, user_id, created_at, updated_at) VALUES (?, ?, ?, ?)")
    .run(collectionId, userId, NOW, NOW);
  database.sqlite
    .query(
      "INSERT INTO deck_presets (id, collection_id, name, is_default, config_json, created_at, updated_at) VALUES (?, ?, 'Default', 1, ?, ?, ?)",
    )
    .run(defaultPresetId, collectionId, JSON.stringify(DEFAULT_DECK_PRESET_CONFIG), NOW, NOW);
  database.sqlite
    .query(
      "INSERT INTO decks (id, collection_id, name, preset_id, is_default, created_at, updated_at) VALUES (?, ?, 'Default', ?, 1, ?, ?)",
    )
    .run(defaultDeckId, collectionId, defaultPresetId, NOW, NOW);
}

function legacyCollectionIds(userId: string) {
  return {
    collectionId: `legacy-collection-${userId}`,
    defaultPresetId: `legacy-preset-${userId}`,
    defaultDeckId: `legacy-deck-${userId}`,
  };
}

function setup(migrationsFolder?: string) {
  const database = openDatabase({ dataDir: dirs.create() });
  connections.push(database);
  migrateDatabase(database, { migrationsFolder });
  for (const id of ["alice", "bob"]) {
    // Raw SQL: a legacy `migrationsFolder` lacks columns the current models have.
    database.sqlite
      .query("INSERT INTO user (id, name, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, id, `${id}@test.invalid`, NOW, NOW);
    if (migrationsFolder) insertLegacyCollection(database, id);
    else ensureUserCollectionSeeded(database, id, { timezone: "UTC" });
  }
  return database;
}

function success<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

function countLifetimeReviews(database: OpenStudyDatabase, collectionId: string) {
  return database.sqlite
    .query<{ count: number }, [string]>(
      "SELECT count(*) AS count FROM reviews WHERE collection_id = ?",
    )
    .get(collectionId)?.count;
}

test("stages V1, V2, and V3 without mutating the Collection; only its User can confirm", async () => {
  for (const version of [1, 2, 3] as const) {
    const database = setup();
    const seed = ensureUserCollectionSeeded(database, "alice");
    const staged = success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: version === 2 ? "notes.colpkg" : "notes.apkg",
          mode: "additive",
          body: new Blob([
            new Uint8Array(
              buildAnkiArchiveFixture({
                version,
                configureDatabase(db) {
                  db.run("UPDATE cards SET type = 3");
                },
              }),
            ),
          ]).stream(),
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
    expect(
      confirmCollectionAnkiImport(collectionOf(database, "bob"), staged.sessionId, NOW),
    ).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(
      success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW)),
    ).toEqual(staged.report);
    const committed = getNoteDetailById(database, seed.collectionId, noteId);
    expect(committed?.note.fields.Front).toBe(`Front V${version}`);
    expect(committed?.cards).toHaveLength(1);
    expect(committed?.cards[0]?.scheduling).toMatchObject({
      state: "relearning",
      dueAt: 1_700_000_600_000,
    });
    expect(
      confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW),
    ).toMatchObject({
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
      db.run("UPDATE cards SET id = ?, flags = 7, type = 0, queue = 0, due = ord + 1", [
        options?.anotherDeck ? 77 : 99,
      ]);
      db.run("DELETE FROM revlog");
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

test("refuses an archive until the User has chosen a time zone", async () => {
  const database = setup();
  database.sqlite.run("UPDATE collections SET timezone_awaiting_choice = 1");
  expect(
    await stageCollectionAnkiImport(
      collectionOf(database, "alice"),
      archiveInput("additive", "Original"),
      NOW,
    ),
  ).toEqual({ ok: false, status: 409, error: "Choose your time zone before studying." });
});

test("uses GUID and generation identity across changed source Card IDs; keeps Scheduling State, Review, Home Deck and local Tags, and retires a Cloze Card", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const first = success(
    await stageCollectionAnkiImport(
      collectionOf(database, "alice"),
      archiveInput("additive", "{{c1::Earth}} and {{c2::Mars}}", { cloze: true }),
      NOW,
    ),
  );
  const noteId = createdNoteId(first.report);
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), first.sessionId, NOW));
  const initial = getNoteDetailById(database, collectionId, noteId);
  const firstCard = initial?.cards.find((card) => card.generationKey === "c1");
  const secondCard = initial?.cards.find((card) => card.generationKey === "c2");
  if (!firstCard || !secondCard) throw new Error("Expected both Cloze Cards");
  expect(initial?.note.tags).toEqual(["existing"]);
  const rated = success(
    await rateStudyCard(collectionOf(database, "alice"), {
      deckId: firstCard.deckId,
      cardId: firstCard.id,
      rating: 4,
      durationMs: 1_000,
      attemptId: null,
      now: NOW + 1_000,
    }),
  );
  success(updateCollectionNote(collectionOf(database, "alice"), { noteId, tags: ["local"] }));
  const second = success(
    await stageCollectionAnkiImport(
      collectionOf(database, "alice"),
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
  success(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), second.sessionId, NOW + 2_000),
  );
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

test.each(["{malformed", '{"fields":{},"templates":[]}'])(
  "treats unreadable Note Type provenance as unmatched: %s",
  async (schemaJson) => {
    const database = setup();
    const { collectionId } = ensureUserCollectionSeeded(database, "alice");
    const stage = async (guid: string, front: string) =>
      success(
        await stageCollectionAnkiImport(
          collectionOf(database, "alice"),
          {
            filename: "binding.apkg",
            mode: "additive",
            body: new Blob([
              new Uint8Array(
                buildAnkiArchiveFixture({
                  version: 3,
                  front,
                  media: [],
                  configureDatabase(db) {
                    db.run("UPDATE notes SET guid = ?", [guid]);
                  },
                }),
              ),
            ]).stream(),
          },
          NOW,
        ),
      );
    const first = await stage("matched", "Original fields");
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), first.sessionId, NOW));
    const noteId = createdNoteId(first.report);
    const noteTypeId = getNoteDetailById(database, collectionId, noteId)?.noteType.id;
    if (!noteTypeId) throw new Error("Expected imported Note Type");
    database.sqlite.run(
      "UPDATE anki_note_type_provenance SET schema_json = ? WHERE note_type_id = ?",
      [schemaJson, noteTypeId],
    );

    const repeat = await stage("matched", "Changed fields");
    expect(repeat.report.entries).toContainEqual(
      expect.objectContaining({
        entity: "Note",
        category: "skip",
        reason: "Note Type schema conflicts with the matched Note",
      }),
    );
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), repeat.sessionId, NOW));
    expect(getNoteDetailById(database, collectionId, noteId)?.note.fields.Front).toBe(
      "Original fields",
    );

    const newGuid = await stage("new-guid", "New Note fields");
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), newGuid.sessionId, NOW));
    const detail = getNoteDetailById(database, collectionId, createdNoteId(newGuid.report));
    expect(detail?.noteType.id).not.toBe(noteTypeId);
    expect(detail?.note.fields.Front).toBe("New Note fields");
  },
);

test.each(["{malformed", "null"])(
  "keeps locally diverging fields if Anki field hashes are unreadable: %s",
  async (fieldHashesJson) => {
    const database = setup();
    const { collectionId } = ensureUserCollectionSeeded(database, "alice");
    const stage = async (front: string) =>
      success(
        await stageCollectionAnkiImport(
          collectionOf(database, "alice"),
          archiveInput("additive", front),
          NOW,
        ),
      );
    const first = await stage("Local value");
    const noteId = createdNoteId(first.report);
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), first.sessionId, NOW));
    database.sqlite.run("UPDATE anki_note_provenance SET field_hashes_json = ? WHERE note_id = ?", [
      fieldHashesJson,
      noteId,
    ]);

    const repeat = await stage("Incoming value");
    expect(repeat.report.entries).toContainEqual(
      expect.objectContaining({
        entity: "Note",
        category: "degradation",
        reason: "Conflicting fields kept their local values",
      }),
    );
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), repeat.sessionId, NOW));
    expect(getNoteDetailById(database, collectionId, noteId)?.note.fields.Front).toBe(
      "Local value",
    );
  },
);

test("Skip existing does not modify its Note and copies do not repoint GUID provenance", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const importContent = async (mode: "additive" | "skip_existing" | "copies", front: string) => {
    const staged = success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        archiveInput(mode, front),
        NOW,
      ),
    );
    return success(
      confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW),
    );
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
    updateCollectionNote(collectionOf(database, "alice"), {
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
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        archiveInput("additive", "Front"),
        now,
      ),
    );
  const revision = await stage(NOW);
  success(createCollectionDeck(collectionOf(database, "alice"), { name: "Local change" }));
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), revision.sessionId, NOW),
  ).toMatchObject({
    ok: false,
    status: 409,
    error: expect.stringContaining("Refresh preflight"),
  });
  const rollover = Date.UTC(2026, 0, 8, 4);
  const day = await stage(rollover - 1);
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), day.sessionId, rollover),
  ).toMatchObject({
    ok: false,
    status: 409,
  });
  const expiry = await stage(NOW);
  cleanupExpiredAnkiImports(database, expiry.expiresAt);
  expect(
    confirmCollectionAnkiImport(
      collectionOf(database, "alice"),
      expiry.sessionId,
      expiry.expiresAt - 1,
    ),
  ).toMatchObject({ ok: false, status: 404 });
  const cancelled = await stage(NOW);
  success(cancelCollectionAnkiImport(collectionOf(database, "alice"), cancelled.sessionId));
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), cancelled.sessionId, NOW),
  ).toMatchObject({
    ok: false,
    status: 404,
  });
});

test("a failure after Deck, Note Type, Note and Card writes rolls back the entire Collection", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const before = success(getUserCollectionOverview(collectionOf(database, "alice"), NOW));
  const staged = success(
    await stageCollectionAnkiImport(
      collectionOf(database, "alice"),
      archiveInput("additive", "Front", { anotherDeck: true }),
      NOW,
    ),
  );
  const noteId = createdNoteId(staged.report);
  database.sqlite.exec(
    "CREATE TRIGGER reject_import_binding BEFORE INSERT ON anki_card_provenance BEGIN SELECT RAISE(ABORT, 'test storage failure'); END",
  );
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW),
  ).toMatchObject({
    ok: false,
    status: 500,
  });
  expect(success(getUserCollectionOverview(collectionOf(database, "alice"), NOW))).toEqual(before);
  expect(getNoteDetailById(database, collectionId, noteId)).toBeNull();
  database.sqlite.exec("DROP TRIGGER reject_import_binding");
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
  expect(getNoteDetailById(database, collectionId, noteId)?.cards).toHaveLength(1);
});

test("does not recreate a locally purged Card when imported Note fields are unchanged", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const stage = async () =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        archiveInput("additive", "Original"),
        NOW,
      ),
    );
  const original = await stage();
  const noteId = createdNoteId(original.report);
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), original.sessionId, NOW));
  const cardId = getNoteDetailById(database, collectionId, noteId)?.cards[0]?.id;
  if (!cardId) throw new Error("Expected an imported Card");
  success(trashCollectionCard(collectionOf(database, "alice"), { cardId }));
  success(purgeCollectionTrashItems(collectionOf(database, "alice"), { cardIds: [cardId] }));
  const repeat = await stage();
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), repeat.sessionId, NOW));
  expect(getNoteDetailById(database, collectionId, noteId)?.cards).toEqual([]);
});

test("does not recreate a Card purged before the Anki observation migration", async () => {
  const legacyFolder = join(dirs.create(), "drizzle");
  cpSync(DEFAULT_MIGRATIONS_FOLDER, legacyFolder, { recursive: true });
  const path = join(legacyFolder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(path, "utf8")) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, 11);
  writeFileSync(path, JSON.stringify(journal));
  const database = setup(legacyFolder);
  const { collectionId, defaultDeckId } = legacyCollectionIds("alice");
  const input = () => archiveInput("additive", "Original");
  using archive = readAnkiArchive(new Uint8Array(await new Response(input().body).arrayBuffer()));
  const source = archive.decoded.notetypes[0];
  const guid = archive.decoded.notes[0]?.guid;
  if (!source || !guid) throw new Error("Expected a legacy Note and Note Type");
  const mapped = mapAnkiNoteType(source, {
    collectionId,
    now: NOW,
    newId: () => crypto.randomUUID(),
    deckIds: new Map(),
  });
  if (!mapped.ok) throw new Error(mapped.reason);
  const { noteType, schema } = mapped;
  const noteId = crypto.randomUUID();
  const cardId = crypto.randomUUID();
  const template = noteType.cardTemplates[0];
  if (!template) throw new Error("Expected a legacy Card Template");
  const generationKey = template.id;
  const fields: Record<string, string> = { Front: "Original", Back: "Back" };
  // Seed the historical schema directly; today's command receipt writer requires a newer schema.
  const timestamps = { createdAt: NOW, updatedAt: NOW };
  database.db
    .insert(noteTypes)
    .values({
      id: noteType.id,
      collectionId,
      name: noteType.name,
      kind: noteType.kind,
      css: noteType.css,
      fieldsJson: JSON.stringify(noteType.fields),
      ...timestamps,
    })
    .run();
  database.db
    .insert(cardTemplates)
    .values({
      ...template,
      collectionId,
      noteTypeId: noteType.id,
      ...timestamps,
    })
    .run();
  database.db
    .insert(notes)
    .values({
      id: noteId,
      collectionId,
      noteTypeId: noteType.id,
      fieldsJson: JSON.stringify(fields),
      sortFieldNormalized: "original",
      ...timestamps,
    })
    .run();
  database.db
    .insert(cards)
    .values({
      id: cardId,
      collectionId,
      noteId,
      generationKey,
      deckId: defaultDeckId,
      trashedAt: NOW,
      trashReason: "manual",
      ...timestamps,
    })
    .run();
  const baseline = Object.fromEntries(
    noteType.fields.map(({ id, name }) => [
      id,
      createHash("sha256").update(JSON.stringify(fields[name])).digest("hex"),
    ]),
  );
  database.sqlite.run("INSERT INTO anki_note_type_provenance VALUES (?, ?, ?, ?)", [
    collectionId,
    noteType.id,
    "legacy-type",
    JSON.stringify(schema),
  ]);
  database.sqlite.run("INSERT INTO anki_note_provenance VALUES (?, ?, ?, ?)", [
    collectionId,
    guid,
    noteId,
    JSON.stringify(baseline),
  ]);
  database.sqlite.run("INSERT INTO anki_card_provenance VALUES (?, ?, ?, ?, '99')", [
    collectionId,
    guid,
    generationKey,
    cardId,
  ]);
  // The historical purge detached history (none here) and deleted the Card and its binding.
  database.sqlite.run("DELETE FROM cards WHERE id = ? AND trashed_at IS NOT NULL", [cardId]);
  expect(getNoteDetailById(database, collectionId, noteId)?.cards).toEqual([]);

  migrateDatabase(database);
  const repeat = success(
    await stageCollectionAnkiImport(collectionOf(database, "alice"), input(), NOW),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), repeat.sessionId, NOW));
  const detail = getNoteDetailById(database, collectionId, noteId);
  expect(detail?.note.tags).toEqual(["existing"]);
  expect(detail?.cards).toEqual([]);
});

function scopedSiblingArchive(ordinal: 0 | 1, options?: { danglingHome?: boolean; tags?: string }) {
  const bytes = buildAnkiArchiveFixture({
    version: 1,
    media: [],
    configureDatabase(db) {
      db.run(`UPDATE col SET models = json_insert(models, '$."100".tmpls[1]',
        json('{"name":"Reverse","ord":1,"qfmt":"{{Back}}","afmt":"{{Front}}"}'))`);
      db.run("UPDATE cards SET ord = ?, did = CASE WHEN ? THEN 999 ELSE did END", [
        ordinal,
        Number(options?.danglingHome ?? false),
      ]);
      db.run("UPDATE notes SET tags = ?", [options?.tags ?? ""]);
      db.run("DELETE FROM revlog");
    },
  });
  return {
    filename: "sibling.apkg",
    mode: "additive" as const,
    body: new Blob([new Uint8Array(bytes)]).stream(),
  };
}

test("preserves deletion of a locally generated Sibling when the other Anki scope arrives", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const first = success(
    await stageCollectionAnkiImport(collectionOf(database, "alice"), scopedSiblingArchive(0), NOW),
  );
  const noteId = createdNoteId(first.report);
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), first.sessionId, NOW));
  const original = getNoteDetailById(database, collectionId, noteId);
  const importedCard = original?.cards[0];
  if (!original || !importedCard) throw new Error("Expected the first scoped Card");
  expect(original.cards).toHaveLength(1);
  success(
    updateCollectionNote(collectionOf(database, "alice"), {
      noteId,
      fields: { ...original.note.fields, Back: "Changed" },
    }),
  );
  const local = getNoteDetailById(database, collectionId, noteId)?.cards.find(
    ({ id }) => id !== importedCard.id,
  );
  if (!local) throw new Error("Expected a locally generated Sibling");
  success(
    updateCollectionNote(collectionOf(database, "alice"), { noteId, fields: original.note.fields }),
  );
  success(trashCollectionCard(collectionOf(database, "alice"), { cardId: local.id }));
  success(purgeCollectionTrashItems(collectionOf(database, "alice"), { cardIds: [local.id] }));
  const second = success(
    await stageCollectionAnkiImport(collectionOf(database, "alice"), scopedSiblingArchive(1), NOW),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), second.sessionId, NOW));
  expect(getNoteDetailById(database, collectionId, noteId)?.cards).toEqual([importedCard]);
});

test("merges Tags on an unchanged Note even when a new Sibling has no mappable Home Deck", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const stage = async (ordinal: 0 | 1, options?: { danglingHome?: boolean; tags?: string }) =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        scopedSiblingArchive(ordinal, options),
        NOW,
      ),
    );
  const first = await stage(0, { tags: "original" });
  const noteId = createdNoteId(first.report);
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), first.sessionId, NOW));
  const original = getNoteDetailById(database, collectionId, noteId);
  expect(original?.cards).toHaveLength(1);
  const second = await stage(1, { danglingHome: true, tags: "incoming" });
  expect(second.report.entries).toContainEqual(
    expect.objectContaining({
      entity: "Card",
      category: "omission",
      reason: "Source Card Home Deck could not be recovered unambiguously",
    }),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), second.sessionId, NOW));
  const updated = getNoteDetailById(database, collectionId, noteId);
  expect(updated?.cards).toEqual(original?.cards);
  expect(updated?.note.tags).toEqual(["incoming", "original"]);

  const usable = await stage(1);
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), usable.sessionId, NOW));
  expect(getNoteDetailById(database, collectionId, noteId)?.cards).toHaveLength(2);
});

function mediaArchiveInput(version: 1 | 2 | 3) {
  const image = createTestPngBytes();
  const bytes = buildAnkiArchiveFixture({
    version,
    front: `<img src="caf&#233;.png"><video controls poster="café.png" src="movie.webm"></video>[sound:audio.wav]<p style="background-image: url('café.png')">Front</p>`,
    css: '@font-face { font-family: PackageFont; src: url("_font.ttf") } .card { background-image: url(_back.png) }',
    frontTemplate: '{{Front}}<object data="_back.png"></object>',
    media: [
      { filename: "cafe\u0301.png", bytes: image },
      { filename: "_back.png", bytes: image },
      { filename: "audio.wav", bytes: createTestWavBytes() },
      { filename: "movie.webm", bytes: createTestWebmVideoBytes() },
      { filename: "_font.ttf", bytes: createTestTrueTypeFontBytes() },
    ],
  });
  return {
    filename: "notes.apkg",
    mode: "additive" as const,
    body: new Blob([new Uint8Array(bytes)]).stream(),
  };
}

test.each([1, 2, 3] as const)(
  "imports V%i media using canonical references and reuses identical Collection bytes",
  async (version) => {
    const database = setup();
    const { collectionId } = ensureUserCollectionSeeded(database, "alice");
    const prior = await storeMediaAsset(database, {
      collectionId,
      originalFilename: "already-uploaded.png",
      mimeType: "image/png",
      bytes: createTestPngBytes(),
      maxBytes: 1024 * 1024,
    });
    if (!prior.ok) throw new Error(prior.message);
    const imageId = prior.mediaAsset.id;
    const staged = success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        mediaArchiveInput(version),
        NOW,
      ),
    );
    expect(listMediaAssets(database, collectionId).map(({ id }) => id)).toEqual([imageId]);
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
    const note = getNoteDetailById(database, collectionId, createdNoteId(staged.report));
    const assets = listMediaAssets(database, collectionId);
    expect(assets).toHaveLength(4);
    const image = assets.find(({ mimeType }) => mimeType === "image/png");
    const audio = assets.find(({ mimeType }) => mimeType === "audio/wav");
    const video = assets.find(({ mimeType }) => mimeType === "video/webm");
    const font = assets.find(({ mimeType }) => mimeType === "font/ttf");
    expect(image).toMatchObject({ id: imageId, isStaticTemplateAsset: true });
    expect(audio).toMatchObject({ originalFilename: "audio.wav", isStaticTemplateAsset: false });
    expect(video).toMatchObject({ originalFilename: "movie.webm", isStaticTemplateAsset: false });
    expect(font).toMatchObject({ originalFilename: "_font.ttf", isStaticTemplateAsset: true });
    expect(note?.note.fields.Front).toBe(
      `<img src="openstudy-media://${imageId}"><video controls poster="openstudy-media://${imageId}" src="openstudy-media://${video?.id}"></video>[sound:openstudy-media://${audio?.id}]<p style="background-image: url(&quot;openstudy-media://${imageId}&quot;)">Front</p>`,
    );
    expect(note?.noteType.css).toContain(`url("openstudy-media://${font?.id}")`);
    expect(note?.noteType.css).toContain(`url("openstudy-media://${imageId}")`);
    expect(note?.noteType.cardTemplates[0]?.frontTemplate).toContain(
      `<object data="openstudy-media://${imageId}">`,
    );
    const repeat = success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        mediaArchiveInput(version),
        NOW,
      ),
    );
    expect(repeat.report.entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: "No incoming changes to apply" })]),
    );
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), repeat.sessionId, NOW));
    expect(listMediaAssets(database, collectionId)).toEqual(assets);
  },
);

test("reports blocked external, missing, and dynamic references without fetching or rewriting script text", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const script = '<script>const image = new Image(); image.src = prefix + ".png";</script>';
  const bytes = buildAnkiArchiveFixture({
    version: 3,
    media: [],
    front: '<img src="https://external.invalid/image.png"><img src="missing.png">Front',
    css: ".card { background-image: url(//external.invalid/card.png) }",
    frontTemplate: `{{Front}}<img src="{{Back}}">${script}`,
  });
  const fetch = spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("Unexpected network access"),
  );
  try {
    const staged = success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: "notes.colpkg",
          mode: "additive",
          body: new Blob([new Uint8Array(bytes)]).stream(),
        },
        NOW,
      ),
    );
    expect(staged.report.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entity: "Media Asset",
          reason: "External media URL blocked",
          count: 2,
        }),
        expect.objectContaining({
          entity: "Media Asset",
          reason: "Media filename or payload missing from archive",
          count: 1,
        }),
        expect.objectContaining({
          entity: "Media Asset",
          reason: "Unresolved dynamic media reference",
          count: 1,
        }),
        expect.objectContaining({
          entity: "Media Asset",
          reason: "Unresolved script media dependency",
          count: 1,
        }),
      ]),
    );
    expect(fetch).not.toHaveBeenCalled();
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
    const note = getNoteDetailById(database, collectionId, createdNoteId(staged.report));
    expect(note?.note.fields.Front).not.toContain("external.invalid");
    expect(note?.noteType.css).not.toContain("external.invalid");
    expect(note?.noteType.cardTemplates[0]?.frontTemplate).toContain(script);
    expect(listMediaAssets(database, collectionId)).toEqual([]);
  } finally {
    fetch.mockRestore();
  }
});

test("an .apkg whose Notes reference media missing from the archive still imports, with only stored Media Assets referenced", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const foreignId = "8d7c6b5a-4f3e-4d2c-9b1a-0f9e8d7c6b5a";
  const bytes = buildAnkiArchiveFixture({
    version: 2,
    media: [{ filename: "present.png", bytes: createTestPngBytes() }],
    front: `<img src="present.png"><img src="missing.png">[sound:gone.wav]<img src="openstudy-media://${foreignId}">Front`,
  });

  const staged = success(
    await stageCollectionAnkiImport(
      collectionOf(database, "alice"),
      {
        filename: "notes.apkg",
        mode: "additive",
        body: new Blob([new Uint8Array(bytes)]).stream(),
      },
      NOW,
    ),
  );
  expect(staged.report.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        entity: "Media Asset",
        reason: "Media filename or payload missing from archive",
        count: 2,
      }),
    ]),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));

  const [present] = listMediaAssets(database, collectionId);
  expect(listMediaAssets(database, collectionId)).toHaveLength(1);
  const note = getNoteDetailById(database, collectionId, createdNoteId(staged.report));
  expect(note?.note.fields.Front).toContain(`openstudy-media://${present?.id}`);
  expect(note?.note.fields.Front).not.toContain("missing.png");
  expect(note?.note.fields.Front).not.toContain(foreignId);
  expect(note?.cards).toHaveLength(1);
});

function mediaFiles(mediaDir: string): string[] {
  return readdirSync(mediaDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

test("rolls back all promoted Media Assets and discards the preflight when a later DB write fails", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const { mediaDir } = database.paths;
  const before = success(getUserCollectionOverview(collectionOf(database, "alice"), NOW));
  const staged = success(
    await stageCollectionAnkiImport(collectionOf(database, "alice"), mediaArchiveInput(3), NOW),
  );
  expect(mediaFiles(mediaDir)).toHaveLength(4);
  expect(listMediaAssets(database, collectionId)).toEqual([]);
  database.sqlite.exec(
    "CREATE TRIGGER reject_import_binding BEFORE INSERT ON anki_card_provenance BEGIN SELECT RAISE(ABORT, 'test storage failure'); END",
  );
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW),
  ).toMatchObject({
    ok: false,
    status: 500,
  });
  expect(listMediaAssets(database, collectionId)).toEqual([]);
  expect(mediaFiles(mediaDir)).toEqual([]);
  expect(success(getUserCollectionOverview(collectionOf(database, "alice"), NOW))).toEqual(before);
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW),
  ).toMatchObject({
    ok: false,
    status: 404,
  });
});

test("clears private staged bytes on supersession, cancellation, expiry, and stale confirmation", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const { mediaDir } = database.paths;
  const stage = async () =>
    success(
      await stageCollectionAnkiImport(collectionOf(database, "alice"), mediaArchiveInput(1), NOW),
    );
  const initial = await stage();
  const initialFiles = mediaFiles(mediaDir);
  expect(initialFiles).toHaveLength(4);
  success(cancelCollectionAnkiImport(collectionOf(database, "bob"), initial.sessionId));
  expect(mediaFiles(mediaDir)).toEqual(initialFiles);
  const replacement = await stage();
  const activeFiles = mediaFiles(mediaDir);
  expect(activeFiles).toHaveLength(4);
  expect(activeFiles.some((name) => initialFiles.includes(name))).toBe(false);
  success(cancelCollectionAnkiImport(collectionOf(database, "alice"), replacement.sessionId));
  expect(mediaFiles(mediaDir)).toEqual([]);

  const expiring = await stage();
  cleanupExpiredAnkiImports(database, expiring.expiresAt);
  expect(mediaFiles(mediaDir)).toEqual([]);
  const expired = await stage();
  expect(
    confirmCollectionAnkiImport(
      collectionOf(database, "alice"),
      expired.sessionId,
      expired.expiresAt,
    ),
  ).toMatchObject({ ok: false, status: 404 });
  expect(mediaFiles(mediaDir)).toEqual([]);

  const stale = await stage();
  success(createCollectionDeck(collectionOf(database, "alice"), { name: "Other changes" }));
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), stale.sessionId, NOW),
  ).toMatchObject({
    ok: false,
    status: 409,
  });
  expect(mediaFiles(mediaDir)).toEqual([]);
  expect(listMediaAssets(database, collectionId)).toEqual([]);
});

test("commits explicit Deck Presets without editing same-name local presets and reuses the compatible binding", async () => {
  const database = setup();
  const preview = async (deckPath: string, sourceName: string) =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: "presets.colpkg",
          mode: "additive",
          body: new Blob([
            new Uint8Array(
              buildAnkiArchiveFixture({
                version: 1,
                configureDatabase(db) {
                  db.run(
                    `UPDATE col SET decks = json_set(decks, '$."1".name', ?),
          dconf = json_set(dconf, '$."1".name', ?, '$."1".new.perDay', 31)`,
                    [deckPath, sourceName],
                  );
                },
              }),
            ),
          ]).stream(),
        },
        NOW,
      ),
    );
  const commit = async (deckPath: string, sourceName = "Default") => {
    const staged = await preview(deckPath, sourceName);
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
    return success(getUserCollectionOverview(collectionOf(database, "alice"), NOW));
  };
  const first = await commit("Default::Imported");
  const original = first.presets.find(({ isDefault }) => isDefault);
  const imported = first.presets.find(({ id }) => id !== original?.id);
  expect(original?.config.newPerDay).toBe(20);
  expect(imported?.name).toMatch(/^Default \(Anki import/);
  expect(imported?.config.newPerDay).toBe(31);
  expect(first.decks.find(({ path }) => path === "Default")?.presetId).toBe(original?.id);
  expect(first.decks.find(({ path }) => path === "Default::Imported")?.presetId).toBe(imported?.id);
  const second = await commit("Another Imported Deck");
  expect(second.presets).toHaveLength(2);
  expect(second.decks.find(({ path }) => path === "Another Imported Deck")?.presetId).toBe(
    imported?.id,
  );
  const third = await commit("Equivalent", "Different name");
  expect(third.presets).toHaveLength(2);
  expect(third.decks.find(({ path }) => path === "Equivalent")?.presetId).toBe(imported?.id);
});

test("preserves permanent daily limits and carries verified transient limits and burial only across the same source Study Day", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const { mediaDir } = database.paths;
  const transfer = Date.UTC(2026, 0, 8, 8, 50);
  const sourceCutoff = Date.UTC(2026, 0, 8, 9);
  const input = (suffix: string, withClock = true) => ({
    filename: "limits.colpkg",
    mode: "additive" as const,
    body: new Blob([
      new Uint8Array(
        buildAnkiArchiveFixture({
          version: 2,
          ...(suffix === "stale"
            ? {
                front: '<img src="stale.png">Front',
                media: [{ filename: "stale.png", bytes: createTestPngBytes() }],
              }
            : {}),
          configureDatabase(db) {
            db.run(
              `UPDATE col SET crt = ?, conf = json_set(conf, '$.lastUnburied', 6),
        decks = json_set(decks, '$."1".name', ?, '$."1".newLimit', 12, '$."1".reviewLimit', 80,
          '$."1".desiredRetention', 95, '$."1".newLimitToday', json('{"limit":5,"today":6}'),
          '$."1".reviewLimitToday', json('{"limit":40,"today":5}'),
          '$."2"', json('{"id":2,"name":"Other ${suffix}","dyn":0,"conf":1}'))`,
              [Date.UTC(2026, 0, 1, 5) / 1000, `Limits ${suffix}`],
            );
            if (withClock) db.run("UPDATE col SET conf = json_set(conf, '$.localOffset', 300)");
            db.run("UPDATE cards SET queue = -3, type = 3");
            db.run("UPDATE notes SET guid = ?", [suffix]);
          },
        }),
      ),
    ]).stream(),
  });
  const stage = async (suffix: string, clock = true) =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        input(suffix, clock),
        transfer,
      ),
    );
  const stale = await stage("stale");
  expect(mediaFiles(mediaDir)).toHaveLength(1);
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), stale.sessionId, sourceCutoff),
  ).toMatchObject({ ok: false, status: 409 });
  expect(mediaFiles(mediaDir)).toEqual([]);
  expect(listMediaAssets(database, collectionId)).toEqual([]);
  const active = await stage("active");
  expect(active.report.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        entity: "Deck",
        reason: "Expired today-only daily limit was not imported",
      }),
    ]),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), active.sessionId, transfer));
  const overview = (now: number) =>
    success(getUserCollectionOverview(collectionOf(database, "alice"), now));
  const getDeck = (now: number, path: string) =>
    overview(now).decks.find((deck) => deck.path === path);
  const deck = getDeck(transfer, "Limits active");
  const sibling = getDeck(transfer, "Other active");
  expect(deck?.presetId).toBe(sibling?.presetId);
  expect(sibling?.overrides).toEqual({});
  expect(deck?.overrides).toEqual({
    dailyLimits: { newPerDay: 12, reviewsPerDay: 80 },
    todayDailyLimits: { newPerDay: 5, studyDay: "2026-01-08" },
    desiredRetention: 0.95,
  });
  expect(
    getNoteDetailById(database, collectionId, createdNoteId(active.report))?.cards[0]?.scheduling,
  ).toMatchObject({ state: "relearning", buriedUntilDay: "2026-01-08", buryKind: "manual" });
  if (!deck) throw new Error("Expected imported Deck");
  expect(
    patchCollectionDeck(collectionOf(database, "alice"), {
      deckId: deck.id,
      overrides: { dailyLimits: { reviewsPerDay: 10, studyDay: "2026-01-08" } },
    }),
  ).toMatchObject({ ok: true });
  expect(getDeck(transfer, "Limits active")?.overrides).toEqual({
    dailyLimits: { newPerDay: 12, reviewsPerDay: 80 },
    todayDailyLimits: { reviewsPerDay: 10, studyDay: "2026-01-08" },
    desiredRetention: 0.95,
  });
  expect(
    patchCollectionDeck(collectionOf(database, "alice"), {
      deckId: deck.id,
      overrides: { todayDailyLimits: null },
    }),
  ).toMatchObject({ ok: true });
  expect(getDeck(transfer, "Limits active")?.overrides).toEqual({
    dailyLimits: { newPerDay: 12, reviewsPerDay: 80 },
    desiredRetention: 0.95,
  });
  const unverified = await stage("unverified", false);
  expect(unverified.report.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        entity: "Deck",
        reason: "Unverifiable today-only daily limit was not imported",
      }),
      expect.objectContaining({
        entity: "Card",
        reason: "Expired or unverifiable source burial was not imported",
      }),
    ]),
  );
  success(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), unverified.sessionId, transfer),
  );
  expect(getDeck(transfer, "Limits unverified")?.overrides.todayDailyLimits).toBeUndefined();
  expect(
    getNoteDetailById(database, collectionId, createdNoteId(unverified.report))?.cards[0]
      ?.scheduling.buriedUntilDay,
  ).toBeNull();
});

test("imports supported Filtered Deck definitions without a session and never guesses a Card's Home Deck", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const stage = async () =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: "filtered.apkg",
          mode: "additive",
          body: new Blob([
            new Uint8Array(
              buildAnkiArchiveFixture({
                version: 2,
                configureDatabase(db) {
                  db.run(`UPDATE col SET decks = json_set(decks, '$."1".name', 'Original',
        '$."2"', json('{"id":2,"name":"Focus","dyn":1,"resched":false,"terms":[["deck:Original tag:one",8,6],["is:new",4,1]]}'),
        '$."3"', json('{"id":3,"name":"Wildcard","dyn":1,"resched":true,"terms":[["tag:science*",6,6]]}'),
        '$."4"', json('{"id":4,"name":"Focus Scheduled","dyn":1,"resched":true,"terms":[["tag:one",2,0]]}'))`);
                  db.run("UPDATE cards SET did = 2, odid = 1");
                  db.run(
                    "INSERT INTO notes SELECT 11,'missing-home',mid,mod,usn,tags,flds,sfld,csum,flags,data FROM notes WHERE id=10",
                  );
                  db.run(
                    'INSERT INTO cards SELECT 21,11,did,ord,mod,usn,type,queue,due,ivl,factor,reps,lapses,"left",odue,0,flags,data FROM cards WHERE id=20',
                  );
                },
              }),
            ),
          ]).stream(),
        },
        NOW,
      ),
    );
  const staged = await stage();
  expect(staged.report.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        entity: "Filtered Deck",
        reason: "Unsupported Anki search syntax; definition skipped",
        items: [{ id: "3", label: "Wildcard" }],
      }),
      expect.objectContaining({
        entity: "Card",
        reason: "Source Card Home Deck could not be recovered unambiguously",
        items: [{ id: "21", label: "21" }],
      }),
    ]),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
  const overview = success(getUserCollectionOverview(collectionOf(database, "alice"), NOW));
  expect(overview.filteredDecks).toMatchObject([
    {
      name: "Focus",
      filters: [
        { search: "deck:Original tag:one", limit: 8, order: "order_due" },
        { search: "is:new", limit: 4, order: "random" },
      ],
      reschedule: false,
      lastBuiltAt: null,
      totalCards: 0,
    },
    {
      name: "Focus Scheduled",
      filters: [{ search: "tag:one", limit: 2, order: "oldest_seen_first" }],
      reschedule: true,
      lastBuiltAt: null,
      totalCards: 0,
    },
  ]);
  expect(
    getNoteDetailById(database, collectionId, createdNoteId(staged.report))?.cards[0],
  ).toMatchObject({
    deckId: overview.decks.find(({ path }) => path === "Original")?.id,
    scheduling: { filteredDeckId: null },
  });
  const repeated = await stage();
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), repeated.sessionId, NOW));
  expect(
    success(getUserCollectionOverview(collectionOf(database, "alice"), NOW)).filteredDecks.map(
      ({ id }) => id,
    ),
  ).toEqual(overview.filteredDecks.map(({ id }) => id));
});

function scheduledArchive({
  later = false,
  detached = false,
  overwrite = false,
  rewriteFirstGrade = false,
  filename = "schedule.colpkg",
  guid = "fixture-guid",
} = {}) {
  const bytes = buildAnkiArchiveFixture({
    version: 2,
    media: [],
    configureDatabase(db) {
      db.run(
        "UPDATE col SET crt = ?, conf = json_set(conf, '$.localOffset', 0, '$.creationOffset', 0)",
        [Date.UTC(2026, 0, 1) / 1000],
      );
      db.run("UPDATE notes SET guid = ?", [guid]);
      db.run("UPDATE cards SET type = 2, queue = 2, due = ?, ivl = 10, reps = ?", [
        later ? 10 : 6,
        later ? 2 : 1,
      ]);
      db.run("DELETE FROM revlog");
      db.run("INSERT INTO revlog VALUES (?, 20, 0, ?, 10, 0, 2500, 1200, 0)", [
        NOW - 7_200_000,
        rewriteFirstGrade ? 1 : 3,
      ]);
      if (later)
        db.run("INSERT INTO revlog VALUES (?, 20, 0, 3, 15, 10, 2500, 1200, 1)", [NOW - 1_000]);
      if (detached)
        db.run("INSERT INTO revlog VALUES (?, 100, 0, 3, 4, 2, 2500, 1200, 1)", [NOW - 100]);
    },
  });
  return {
    filename,
    mode: "additive" as const,
    overwriteScheduling: overwrite,
    body: new Blob([new Uint8Array(bytes)]).stream(),
  };
}

test("retains attached and detached historical Reviews once, without Attempts or undo snapshots", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const stage = async (filename: string) =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        scheduledArchive({ detached: true, filename }),
        NOW,
      ),
    );
  const first = await stage("schedule.apkg");
  expect(first.report.entries).toContainEqual(
    expect.objectContaining({
      entity: "Review",
      category: "omission",
      reason: "Detached Review requires a .colpkg archive",
    }),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), first.sessionId, NOW));
  const card = getNoteDetailById(database, collectionId, createdNoteId(first.report))?.cards[0];
  if (!card) throw new Error("Expected imported Card");
  expect(card.scheduling).toMatchObject({
    dueDay: "2026-01-07",
    state: "review",
    stability: 2.3065,
  });
  const next = await stage("schedule.colpkg");
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), next.sessionId, NOW));
  const repeated = await stage("schedule.colpkg");
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), repeated.sessionId, NOW));
  const snapshot = loadCollectionStudySnapshot(database, collectionId, NOW);
  expect(snapshot?.todayReviews).toHaveLength(2);
  expect(snapshot?.todayReviews.find((review) => review.cardId === null)).toMatchObject({
    kind: "review",
    stateBefore: null,
  });
  const history = loadCardReviewHistory(database, collectionId, card.id);
  const [imported] = history;
  if (!imported) throw new Error("Expected imported Review");
  expect(history).toEqual([
    expect.objectContaining({
      kind: "learn",
      cardId: card.id,
      attemptId: null,
      stateBefore: null,
      rating: 3,
    }),
  ]);
  expect(
    executeCollectionCommand(
      database,
      {
        collectionId,
        operationId: "undo-imported",
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        command: { type: "review.undo", payload: { reviewId: imported.id } },
      },
      { actorUserId: "alice", now: NOW },
    ),
  ).toMatchObject({ ok: false, message: expect.stringContaining("cannot be undone") });
  expect(evaluateCollectionSearchCardIds(database, collectionId, "rated:1:3", NOW).cardIds).toEqual(
    [card.id],
  );
});

test.each([
  { config: { schedVer: 2, localOffset: 120, rollover: 6 }, day: "2026-01-07" },
  { config: { schedVer: 2, rollover: 6 }, day: "2026-01-07" },
  { config: { schedVer: 2, localOffset: 120 }, day: "2026-01-07" },
  { config: { schedVer: 2 }, day: "2026-01-08" },
  { config: { schedVer: 1 }, day: "2026-01-07" },
  { config: { schedVer: 1, localOffset: 120, rollover: 6 }, day: "2026-01-08", reviewHour: 7 },
  {
    config: { schedVer: 3, localOffset: 120, rollover: 6 },
    day: "2026-01-07",
    interdayDueUnknown: true,
  },
  { config: { schedVer: "invalid", rollover: 6 }, day: "2026-01-07", interdayDueUnknown: true },
  {
    config: { schedVer: 3, localOffset: 300 },
    day: "2026-01-07",
    interdayDueUnknown: true,
    reviewHour: 7,
  },
  {
    config: { schedVer: 3, localOffset: 1440, rollover: 24 },
    day: "2026-01-08",
    interdayDueUnknown: true,
  },
  { config: { localOffset: 120, rollover: 6 }, day: "2026-01-07", interdayDueUnknown: true },
  { config: { rollover: 6 }, day: "2026-01-07", interdayDueUnknown: true },
  { config: { localOffset: 300 }, day: "2026-01-07", reviewHour: 7 },
])(
  "stamps attached and detached Anki Reviews once using source timing with receiving fallback ($config)",
  async ({ config, day, interdayDueUnknown, reviewHour = 5 }) => {
    const database = setup();
    const { collectionId } = ensureUserCollectionSeeded(database, "alice");
    const setClock = (timezone: string, dayRolloverHour: number) => {
      const result = executeCollectionCommand(
        database,
        {
          collectionId,
          operationId: `import-clock-${timezone}`,
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          command: {
            type: "collection.update_preferences",
            payload: { timezone, dayRolloverHour },
          },
        },
        { actorUserId: "alice", now: NOW },
      );
      if (!result.ok) throw new Error(result.message);
    };
    setClock("UTC", 4);
    const bytes = buildAnkiArchiveFixture({
      version: 2,
      media: [],
      configureDatabase(db) {
        db.run("UPDATE col SET crt = ?, conf = ?", [
          Date.UTC(2026, 0, 1, 6) / 1000,
          JSON.stringify(config),
        ]);
        db.run("UPDATE cards SET type = 2, queue = 2, due = 8, ivl = 10, reps = 1");
        db.run("DELETE FROM revlog");
        db.run(
          "INSERT INTO revlog VALUES (?, 20, 0, 3, 10, 0, 2500, 1200, 0), (?, 100, 0, 3, 4, 2, 2500, 800, 1)",
          [Date.UTC(2026, 0, 8, reviewHour), Date.UTC(2026, 0, 8, reviewHour, 1)],
        );
      },
    });
    const stage = async () =>
      success(
        await stageCollectionAnkiImport(
          collectionOf(database, "alice"),
          {
            filename: "schedule.colpkg",
            mode: "additive",
            overwriteScheduling: true,
            body: new Blob([new Uint8Array(bytes)]).stream(),
          },
          NOW,
        ),
      );
    const importOnce = async () => {
      const staged = await stage();
      success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
      return staged;
    };
    const staged = await importOnce();
    const card = getNoteDetailById(database, collectionId, createdNoteId(staged.report))?.cards[0];
    if (!card) throw new Error("Expected imported Card");
    // Calendar evidence alone does not establish the source scheduler's interday index.
    expect(card.scheduling).toMatchObject(
      interdayDueUnknown
        ? { state: "new", dueDay: null, dueAt: null }
        : { state: "review", dueDay: "2026-01-09", dueAt: null },
    );
    const history = loadCardReviewHistory(database, collectionId, card.id);
    expect(history).toEqual([expect.objectContaining({ studyDay: day })]);

    setClock("America/Los_Angeles", 8);
    await importOnce();
    expect(loadCardReviewHistory(database, collectionId, card.id)).toEqual(history);
    const scope = resolveStatsScope(
      database,
      collectionId,
      { kind: "collection" },
      NOW + 86_400_000,
    );
    if (scope.status !== "ready")
      throw new Error(`Expected a resolved Stats scope: ${scope.status}`);
    expect(queryCalendarHeatmap(database, scope).activeDays).toEqual([
      { studyDay: day, reviewCount: 2, durationMs: 2000, level: 1 },
    ]);
  },
);

test("re-exports attached signed Anki Reviews in target FSRS encoding without detached history", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const bytes = buildAnkiArchiveFixture({
    version: 2,
    configureDatabase(db) {
      db.run("UPDATE col SET conf = json_set(conf, '$.fsrs', 1)");
      db.run("UPDATE cards SET type = 2, queue = 2, due = 1, ivl = 2, left = 0");
      db.run("DELETE FROM revlog");
      for (const [at, cid, rating, interval, previous, factor, duration, kind] of [
        [NOW - 5_000, 20, 2, -90, 3, 600, 412, 3],
        [NOW - 4_000, 20, 1, -30, -90, 0, 456, 3],
        [NOW - 3_000, 20, 0, 0, -90, 0, 0, 4],
        [NOW - 2_000, 20, 3, 2, 0, 2500, 101, 0],
        [NOW - 1_000, 999, 3, 1, 1, 600, 100, 1],
      ] as const)
        db.run("INSERT INTO revlog VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)", [
          at,
          cid,
          rating,
          interval,
          previous,
          factor,
          duration,
          kind,
        ]);
    },
  });
  const staged = success(
    await stageCollectionAnkiImport(
      collectionOf(database, "alice"),
      {
        filename: "history.colpkg",
        mode: "additive",
        body: new Blob([new Uint8Array(bytes)]).stream(),
      },
      NOW,
    ),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
  const card = getNoteDetailById(database, collectionId, createdNoteId(staged.report))?.cards[0];
  if (!card) throw new Error("Expected imported Card");
  const exportFor = (format: "apkg" | "colpkg", includeScheduling?: boolean) =>
    success(
      prepareCollectionAnkiExport(
        collectionOf(database, "alice"),
        {
          scope: format === "apkg" ? { format, deckIds: [card.deckId] } : { format },
          includeMedia: false,
          ...(includeScheduling === undefined ? {} : { includeScheduling }),
        },
        NOW,
      ),
    );
  using content = readAnkiArchive(exportFor("apkg").bytes);
  expect(content.decoded.revlogs).toEqual([]);
  for (const transfer of [exportFor("colpkg"), exportFor("apkg", true)]) {
    using archive = readAnkiArchive(transfer.bytes);
    expect(archive.decoded.revlogs).toEqual([
      expect.objectContaining({
        id: NOW - 5_000,
        ease: 2,
        interval: -90,
        lastInterval: 3,
        factor: 600,
        durationMs: 412,
        reviewKind: 3,
      }),
      expect.objectContaining({
        id: NOW - 4_000,
        ease: 1,
        interval: -30,
        lastInterval: -90,
        factor: 0,
        durationMs: 456,
        reviewKind: 3,
      }),
      expect.objectContaining({
        id: NOW - 3_000,
        ease: 0,
        interval: 0,
        lastInterval: -90,
        factor: 0,
        reviewKind: 4,
      }),
      expect.objectContaining({
        id: NOW - 2_000,
        ease: 3,
        interval: 2,
        lastInterval: 0,
        factor: 0,
        reviewKind: 0,
      }),
    ]);
    const [wireCard] = archive.decoded.cards;
    if (!wireCard) throw new Error("Expected exported Card");
    expect(new Set(archive.decoded.revlogs.map(({ cardId }) => cardId))).toEqual(
      new Set([wireCard.id]),
    );
  }
  const bob = ensureUserCollectionSeeded(database, "bob");
  const transfer = exportFor("colpkg");
  const roundTrip = success(
    await stageCollectionAnkiImport(
      collectionOf(database, "bob"),
      {
        filename: "round-trip.colpkg",
        mode: "additive",
        body: new Blob([new Uint8Array(transfer.bytes)]).stream(),
      },
      NOW,
    ),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "bob"), roundTrip.sessionId, NOW));
  const restored = getNoteDetailById(database, bob.collectionId, createdNoteId(roundTrip.report))
    ?.cards[0];
  if (!restored) throw new Error("Expected round-tripped Card");
  expect(restored.scheduling).toMatchObject({ state: "review", dueDay: card.scheduling.dueDay });
  expect(loadCardReviewHistory(database, bob.collectionId, restored.id)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "review", rating: 2, reviewedAt: NOW - 5_000 }),
      expect.objectContaining({ kind: "cram", rating: 1, reviewedAt: NOW - 4_000 }),
      expect.objectContaining({
        kind: "manual",
        rating: null,
        cardStateBefore: "new",
        reviewedAt: NOW - 3_000,
      }),
    ]),
  );
});

test("imports split-Home-Deck Sibling Cards and their Schedules from sequential scoped V3 exports", async () => {
  const database = setup();
  const alice = ensureUserCollectionSeeded(database, "alice");
  const bob = ensureUserCollectionSeeded(database, "bob");
  const dueAt = NOW + 120_000;
  const bytes = buildAnkiArchiveFixture({
    version: 1,
    media: [],
    configureDatabase(db) {
      db.run(`UPDATE col SET models = json_insert(models, '$."100".tmpls[1]',
      json('{"name":"Reverse","ord":1,"qfmt":"{{Back}}","afmt":"{{Front}}"}')),
      decks = json_insert(decks, '$."2"', json('{"id":2,"name":"Selected","dyn":0,"conf":1}'))`);
      db.run("UPDATE cards SET type = 1 WHERE id = 20");
      db.run(
        `INSERT INTO cards SELECT 21,nid,2,1,mod,usn,1,1,?,ivl,factor,reps,lapses,left,odue,odid,flags,data
      FROM cards WHERE id=20`,
        [dueAt / 1000],
      );
    },
  });
  const stage = async (actor: string, payload: Uint8Array) =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, actor),
        {
          filename: "sibling.apkg",
          mode: "additive",
          body: new Blob([new Uint8Array(payload)]).stream(),
        },
        NOW,
      ),
    );
  const initial = await stage("alice", bytes);
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), initial.sessionId, NOW));
  const detail = getNoteDetailById(database, alice.collectionId, createdNoteId(initial.report));
  expect(detail?.cards).toHaveLength(2);
  const selected = detail?.cards.find(({ scheduling }) => scheduling.dueAt === dueAt);
  if (!detail || !selected)
    throw new Error("Expected a scheduled Sibling Card in the selected Deck");
  const exportScope = (deckId: string) =>
    success(
      prepareCollectionAnkiExport(
        collectionOf(database, "alice"),
        {
          scope: { format: "apkg", deckIds: [deckId] },
          includeMedia: false,
          includeScheduling: true,
        },
        NOW,
      ),
    );
  const transfer = exportScope(selected.deckId);
  using wire = readAnkiArchive(transfer.bytes);
  expect(wire.decoded.cards).toEqual([expect.objectContaining({ ordinal: 1 })]);
  expect(wire.decoded.notetypes[0]?.templates).toHaveLength(2);
  const incoming = await stage("bob", transfer.bytes);
  expect(incoming.report.entries).toContainEqual(
    expect.objectContaining({
      entity: "Note",
      category: "omission",
      reason: "Only Sibling Cards present in the source archive were imported",
    }),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "bob"), incoming.sessionId, NOW));
  const restoredId = createdNoteId(incoming.report);
  const restored = getNoteDetailById(database, bob.collectionId, restoredId);
  expect(restored?.note.fields).toEqual(detail?.note.fields);
  expect(restored?.noteType.cardTemplates).toHaveLength(2);
  expect(restored?.cards).toEqual([
    expect.objectContaining({
      generationKey: restored?.noteType.cardTemplates[1]?.id,
      scheduling: expect.objectContaining({ state: "learning", dueAt }),
    }),
  ]);
  expect(
    success(getUserCollectionOverview(collectionOf(database, "bob"), NOW)).decks.find(
      ({ id }) => id === restored?.cards[0]?.deckId,
    )?.path,
  ).toBe("Selected");

  const sibling = detail.cards.find(({ id }) => id !== selected.id);
  if (!sibling) throw new Error("Expected the other Sibling Card");
  const otherScope = exportScope(sibling.deckId);
  using otherWire = readAnkiArchive(otherScope.bytes);
  expect(otherWire.decoded.cards).toEqual([expect.objectContaining({ ordinal: 0 })]);
  const otherImport = await stage("bob", otherScope.bytes);
  success(confirmCollectionAnkiImport(collectionOf(database, "bob"), otherImport.sessionId, NOW));
  const both = getNoteDetailById(database, bob.collectionId, restoredId);
  expect(both?.note.fields).toEqual(restored?.note.fields);
  expect(both?.cards).toHaveLength(2);
  expect(both?.cards).toContainEqual(restored?.cards[0]);
  const other = both?.cards.find(
    ({ generationKey }) => generationKey === restored?.noteType.cardTemplates[0]?.id,
  );
  if (!other) throw new Error("Expected the newly imported Sibling Card");
  expect(other.scheduling).toMatchObject({ state: "learning", dueAt: 1_700_000_600_000 });
  expect(
    success(getUserCollectionOverview(collectionOf(database, "bob"), NOW)).decks.find(
      ({ id }) => id === other.deckId,
    )?.path,
  ).toBe("Default::Child");

  const updated = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: crypto.randomUUID(),
      collectionId: alice.collectionId,
      command: {
        type: "note.update",
        payload: { id: detail.note.id, fields: { ...detail.note.fields, Back: "Updated Back" } },
      },
    },
    { now: NOW },
  );
  expect(updated.ok).toBe(true);
  const incomingUpdate = await stage("bob", exportScope(selected.deckId).bytes);
  success(
    confirmCollectionAnkiImport(collectionOf(database, "bob"), incomingUpdate.sessionId, NOW),
  );
  const restoredUpdate = getNoteDetailById(database, bob.collectionId, restoredId);
  expect(restoredUpdate?.note.fields.Back).toBe("Updated Back");
  expect(restoredUpdate?.cards).toEqual(both?.cards);

  const firstCard = restored?.cards[0];
  if (!firstCard) throw new Error("Expected the first imported Sibling Card");
  success(trashCollectionCard(collectionOf(database, "bob"), { cardId: firstCard.id }));
  success(purgeCollectionTrashItems(collectionOf(database, "bob"), { cardIds: [firstCard.id] }));
  const repeat = await stage("bob", exportScope(selected.deckId).bytes);
  success(confirmCollectionAnkiImport(collectionOf(database, "bob"), repeat.sessionId, NOW));
  expect(getNoteDetailById(database, bob.collectionId, restoredId)?.cards).toEqual([other]);
});

test("exports fresh native rated and cram Reviews and distinguishes Set Due Date from Reset", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const staged = success(
    await stageCollectionAnkiImport(collectionOf(database, "alice"), scheduledArchive(), NOW),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
  const card = getNoteDetailById(database, collectionId, createdNoteId(staged.report))?.cards[0];
  if (!card) throw new Error("Expected imported Card");
  function command(now: number, value: DomainCommand) {
    expect(
      executeCollectionCommand(
        database,
        {
          collectionId,
          operationId: `command-${now}`,
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          command: value,
        },
        { actorUserId: "alice", now },
      ),
    ).toMatchObject({ ok: true });
  }
  const input = {
    cardId: card.id,
    deckId: card.deckId,
    studyEarly: true,
    durationMs: 775,
    attemptId: null,
  } as const;
  const undone = success(
    await rateStudyCard(collectionOf(database, "alice"), { ...input, rating: 3, now: NOW + 10 }),
  );
  command(NOW + 20, { type: "review.undo", payload: { reviewId: undone.reviewId } });
  success(
    await rateStudyCard(collectionOf(database, "alice"), { ...input, rating: 1, now: NOW + 30 }),
  );

  command(NOW + 40, {
    type: "card.set_due_date",
    payload: {
      cardIds: [card.id],
      minOffsetDays: 2,
      maxOffsetDays: 2,
      updateInterval: true,
    },
  });
  const { filteredDeckId } = success(
    createCollectionFilteredDeck(collectionOf(database, "alice"), {
      name: "Preview",
      filters: [{ search: "is:review", limit: 5, order: "random" }],
      reschedule: false,
      cramDelays: { againMinutes: 2, hardMinutes: 3, goodMinutes: 4 },
      now: NOW + 50,
    }),
  );
  success(
    await rateStudyCard(collectionOf(database, "alice"), {
      ...input,
      filteredDeckId,
      rating: 1,
      now: NOW + 60,
    }),
  );
  command(NOW + 70, {
    type: "card.reset",
    payload: {
      cardIds: [card.id],
      restoreNewPosition: true,
      resetCounts: true,
    },
  });
  // A generic/manual legacy-shaped Review has no evidence that the action was a Reset.
  const afterReset = getNoteDetailById(database, collectionId, createdNoteId(staged.report))
    ?.cards[0];
  if (!afterReset) throw new Error("Expected reset Card");
  // End the temporary session before recording an unrelated manual event.
  command(NOW + 80, { type: "filtered_deck.empty", payload: { id: filteredDeckId } });
  const scheduling = {
    ...afterReset.scheduling,
    filteredDeckId: null,
    filteredCramDueAt: null,
    filteredOrder: null,
  };
  command(NOW + 90, {
    type: "review.record",
    payload: {
      id: "ambiguous-manual",
      cardId: card.id,
      attemptId: null,
      reviewedAt: NOW + 90,
      studyDay: "2026-01-08",
      kind: "manual",
      rating: null,
      durationMs: 0,
      cardStateBefore: "new",
      scheduledDaysBefore: null,
      elapsedDays: null,
      stateBefore: { scheduling, buriedSiblingIds: [], addedLeechTag: false },
      nextScheduling: scheduling,
    },
  });
  const transfer = success(
    prepareCollectionAnkiExport(
      collectionOf(database, "alice"),
      {
        scope: { format: "colpkg" },
        includeMedia: false,
      },
      NOW + 100,
    ),
  );
  using archive = readAnkiArchive(transfer.bytes);
  const rows = archive.decoded.revlogs.filter(({ id }) => id >= NOW);
  expect(rows).toEqual([
    expect.objectContaining({
      id: NOW + 30,
      ease: 1,
      interval: -600,
      lastInterval: 10,
      durationMs: 775,
      reviewKind: 1,
    }),
    expect.objectContaining({
      id: NOW + 40,
      ease: 0,
      interval: 2,
      lastInterval: -600,
      reviewKind: 4,
    }),
    expect.objectContaining({
      id: NOW + 60,
      ease: 1,
      interval: -120,
      lastInterval: 2,
      factor: 0,
      reviewKind: 3,
    }),
    expect.objectContaining({
      id: NOW + 70,
      ease: 0,
      interval: 0,
      lastInterval: 2,
      factor: 0,
      reviewKind: 4,
    }),
  ]);
  expect(rows[0]?.factor).toBeGreaterThanOrEqual(100);
  expect(rows[1]?.factor).toBeGreaterThanOrEqual(100);
  expect(transfer.report.findings).toContainEqual(
    expect.objectContaining({
      count: 1,
      kind: "omission",
      reason: expect.stringMatching(/without enough evidence/),
    }),
  );
});

test("merges unseen source history only with opt-in and protects divergent Reviews and the Home Deck", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const stage = async (options: Parameters<typeof scheduledArchive>[0]) =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        scheduledArchive(options),
        NOW,
      ),
    );
  const first = await stage({});
  const noteId = createdNoteId(first.report);
  const confirm = (id: string) =>
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), id, NOW));
  confirm(first.sessionId);
  const load = () => {
    const card = getNoteDetailById(database, collectionId, noteId)?.cards[0];
    if (!card) throw new Error("Expected matched Card");
    return card;
  };
  const before = load();
  const localDeck = success(
    createCollectionDeck(collectionOf(database, "alice"), { name: "Local Home" }),
  );
  expect(
    executeCollectionCommand(
      database,
      {
        collectionId,
        operationId: "move-local",
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        command: {
          type: "card.bulk_change_home_deck",
          payload: { cardIds: [before.id], targetDeckId: localDeck.deckId },
        },
      },
      { actorUserId: "alice", now: NOW },
    ),
  ).toMatchObject({ ok: true });
  const keep = await stage({ later: true });
  confirm(keep.sessionId);
  expect(load().scheduling).toEqual(before.scheduling);
  const originalHistory = loadCardReviewHistory(database, collectionId, before.id);
  expect(originalHistory).toHaveLength(1);
  const rewritten = await stage({ later: true, overwrite: true, rewriteFirstGrade: true });
  expect(rewritten.report.entries).toContainEqual(
    expect.objectContaining({
      entity: "Card",
      category: "degradation",
      reason: "Scheduling conflict; local Scheduling State and Reviews kept",
    }),
  );
  confirm(rewritten.sessionId);
  expect(load().scheduling).toEqual(before.scheduling);
  expect(loadCardReviewHistory(database, collectionId, before.id)).toEqual(originalHistory);
  const overwrite = await stage({ later: true, overwrite: true });
  expect(overwrite.report.entries).toContainEqual(
    expect.objectContaining({
      entity: "Card",
      category: "update",
      reason: "Imported Scheduling State updated; Home Deck kept",
    }),
  );
  confirm(overwrite.sessionId);
  expect(load()).toMatchObject({
    deckId: localDeck.deckId,
    scheduling: { dueDay: "2026-01-11", reps: 2 },
  });
  expect(loadCardReviewHistory(database, collectionId, before.id)).toHaveLength(2);
  const rated = await rateStudyCard(collectionOf(database, "alice"), {
    cardId: before.id,
    deckId: localDeck.deckId,
    rating: 3,
    durationMs: 1000,
    attemptId: null,
    // The imported Scheduling State is due on 2026-01-11; a rating needs the Card to be due.
    now: Date.UTC(2026, 0, 11, 10),
  });
  success(rated);
  const local = load();
  const conflict = await stage({ overwrite: true });
  expect(conflict.report.entries).toContainEqual(
    expect.objectContaining({
      entity: "Card",
      category: "degradation",
      reason: "Scheduling conflict; local Scheduling State and Reviews kept",
    }),
  );
  confirm(conflict.sessionId);
  expect(load()).toEqual(local);
  expect(loadCardReviewHistory(database, collectionId, before.id)).toHaveLength(3);
});

test("counts attached interday Reviews toward daily limits and does not bulk replay detached or incomplete history", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const bytes = buildAnkiArchiveFixture({
    version: 2,
    media: [],
    configureDatabase(db) {
      db.run(
        "UPDATE col SET crt = ?, conf = json_set(conf, '$.localOffset', 0, '$.creationOffset', 0)",
        [Date.UTC(2026, 0, 1) / 1000],
      );
      db.run(`UPDATE col SET dconf = json_set(dconf, '$."1".rev.perDay', 2)`);
      db.run("UPDATE cards SET type = 2, queue = 2, due = 6, ivl = 10, reps = 2");
      db.run(
        "INSERT INTO notes SELECT 11, 'no-memory', mid, mod, usn, tags, flds, sfld, csum, flags, data FROM notes",
      );
      db.run(
        'INSERT INTO cards SELECT 21, 11, did, ord, mod, usn, type, queue, due, ivl, 600, reps, lapses, "left", odue, odid, flags, data FROM cards',
      );
      db.run("DELETE FROM revlog");
      db.run(
        "INSERT INTO revlog VALUES (?, 20, 0, 3, 10, 2, 2500, 1200, 2), (?, 199, 0, 3, 10, 3, 2500, 1200, 1)",
        [NOW - 7200_000, NOW - 1000],
      );
    },
  });
  const importPlan = success(
    await stageCollectionAnkiImport(
      collectionOf(database, "alice"),
      {
        filename: "daily-usage.colpkg",
        mode: "additive",
        body: new Blob([new Uint8Array(bytes)]).stream(),
      },
      NOW,
    ),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), importPlan.sessionId, NOW));
  const overview = success(getUserCollectionOverview(collectionOf(database, "alice"), NOW));
  const target = overview.decks.find(({ path }) => path === "Default::Child");
  if (!target) throw new Error("Expected imported Home Deck");
  expect(target.counts).toMatchObject({ totalCards: 2, dueCount: 1 });
  const study = success(
    await getStudySession(collectionOf(database, "alice"), { deckId: target.id, now: NOW }),
  );
  expect(study.counts).toMatchObject({ dueCount: 1 });
  const preview = (mode: "memory_state" | "replay_history") =>
    previewDeckPresetReschedule(database, collectionId, {
      presetId: target.presetId,
      mode,
      now: NOW,
    });
  const seeded = preview("memory_state");
  expect(seeded?.sampleChanges).toHaveLength(1);
  expect(preview("replay_history")?.sampleChanges).toEqual(seeded?.sampleChanges);
});

test("imports tagged native Anki IO with exact source ordinals, grouped masks and top-left rotations", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const before = listMediaAssets(database, collectionId);
  const stage = async (bytes: Uint8Array) =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: "native.apkg",
          mode: "additive",
          body: new Blob([new Uint8Array(bytes)]).stream(),
        },
        NOW,
      ),
    );
  const bytes = buildNativeImageOcclusionFixture();
  const first = await stage(bytes);
  const id = createdNoteId(first.report);
  expect(listMediaAssets(database, collectionId)).toEqual(before);
  expect(first.report.entries.map(({ reason }) => reason)).toContain(
    "Native Anki Image Occlusion mask appearance can differ after rendering and quantization",
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), first.sessionId, NOW));
  const imported = getNoteDetailById(database, collectionId, id);
  expect(imported?.noteType.kind).toBe("image_occlusion");
  expect(imported?.note.fields).toMatchObject({
    Header: "<b>Title</b>",
    "Back Extra": "Back information",
    Comments: "Comments",
  });
  const io = JSON.parse(imported?.note.fields.Occlusion ?? "null");
  expect(io).toMatchObject({
    naturalWidth: 100,
    naturalHeight: 50,
    revealMode: "hide-all-guess-one",
  });
  expect(io.shapes.map((shape: { groupId: string }) => shape.groupId)).toEqual(["c1", "c3", "c1"]);
  expect(io.shapes[0].points[2].x).toBeCloseTo(0.2);
  expect(io.shapes[0].points[2].y).toBeCloseTo(0.5);
  expect(io.shapes[1].cx).toBeCloseTo(0.5);
  expect(io.shapes[1].cy).toBeCloseTo(0.3);
  expect(io.shapes[1].rotation).toBe(90);
  expect(io.shapes[2].points[2].x).toBeCloseTo(0.25);
  expect(io.shapes[2].points[2].y).toBeCloseTo(0.7);
  expect(imported?.cards.map(({ generationKey }) => generationKey).sort()).toEqual(["c1", "c3"]);
  expect(listMediaAssets(database, collectionId).some(({ id }) => id === io.imageAssetId)).toBe(
    true,
  );
  const again = await stage(bytes);
  expect(again.report.entries).toContainEqual(
    expect.objectContaining({ entity: "Note", category: "preserve" }),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), again.sessionId, NOW));
  expect(getNoteDetailById(database, collectionId, id)?.cards.map(({ id }) => id)).toEqual(
    imported?.cards.map(({ id }) => id),
  );
});

test.each(["additive", "replace"] as const)(
  "keeps stock native Anki IO masks opaque during %s import",
  async (mode) => {
    const database = setup();
    const { collectionId } = ensureUserCollectionSeeded(database, "alice");
    const staged = success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: "native.colpkg",
          mode,
          body: new Blob([
            new Uint8Array(buildNativeImageOcclusionFixture(undefined, undefined, true)),
          ]).stream(),
        },
        NOW,
      ),
    );
    success(
      confirmCollectionAnkiImport(
        collectionOf(database, "alice"),
        staged.sessionId,
        NOW,
        mode === "replace",
      ),
    );
    const detail = getNoteDetailById(database, collectionId, createdNoteId(staged.report));
    expect(detail?.noteType).toMatchObject({
      kind: "image_occlusion",
      builtInKind: mode === "replace" ? "image_occlusion" : null,
    });
    expect(detail?.cards.map(({ generationKey }) => generationKey).sort()).toEqual(["c1", "c3"]);
    expect(detail?.noteType.css).toMatch(
      /\.openstudy-io-mask-target\[data-io-visible="true"\]\s*\{\s*opacity: 1;/,
    );
    expect(detail?.noteType.css).toMatch(
      /\.openstudy-io-mask-sibling\[data-io-visible="true"\]\s*\{\s*opacity: 1;/,
    );
  },
);

test("retains stock IO Enhanced as one Standard Note per source Note with private PNG masks", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const stage = async () =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: "enhanced.apkg",
          mode: "additive",
          body: new Blob([new Uint8Array(buildImageOcclusionEnhancedFixture())]).stream(),
        },
        NOW,
      ),
    );
  const staged = await stage();
  const created =
    staged.report.entries.find(({ category, entity }) => category === "create" && entity === "Note")
      ?.items ?? [];
  expect(created.map(({ label }) => label)).toEqual(["ioe-1", "ioe-2"]);
  expect(staged.report.entries).toContainEqual(
    expect.objectContaining({
      entity: "Note",
      category: "degradation",
      count: 2,
      reason: "IO Enhanced retained as Standard; SVG masks rasterized to PNG",
    }),
  );
  expect(listMediaAssets(database, collectionId)).toEqual([]);
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
  const notes = created.map(({ id }) => getNoteDetailById(database, collectionId, id));
  expect(notes.map((entry) => entry?.note.fields.Header)).toEqual(["Enhanced 1", "Enhanced 2"]);
  for (const entry of notes) {
    expect(entry?.noteType).toMatchObject({
      kind: "standard",
      builtInKind: null,
      name: "Image Occlusion Enhanced (Legacy IO)",
    });
    expect(entry?.cards).toHaveLength(1);
    expect(entry?.note.fields["Question Mask"]).toMatch(/^<img src="openstudy-media:\/\/[^"]+">$/);
  }
  expect(notes[0]?.note.fields.Image).toBe(notes[1]?.note.fields.Image);
  expect(notes[0]?.note.fields["Question Mask"]).not.toBe(notes[1]?.note.fields["Question Mask"]);
  expect(listMediaAssets(database, collectionId)).toHaveLength(6);
  expect(
    listMediaAssets(database, collectionId).every(
      (asset) => asset.mimeType === "image/png" && asset.originalFilename.endsWith(".png"),
    ),
  ).toBe(true);
  expect((await stage()).report.entries).toContainEqual(
    expect.objectContaining({ entity: "Note", category: "preserve", count: 2 }),
  );
});

test.each(["ao", "oa"] as const)(
  "converts an IO Enhanced %s single-target mask to one native Card and reimports it by provenance",
  async (singleTarget) => {
    const database = setup();
    const alice = ensureUserCollectionSeeded(database, "alice");
    const bob = ensureUserCollectionSeeded(database, "bob");
    const stage = async (actor: string, bytes: Uint8Array) =>
      success(
        await stageCollectionAnkiImport(
          collectionOf(database, actor),
          {
            filename: "enhanced.apkg",
            mode: "additive",
            body: new Blob([new Uint8Array(bytes)]).stream(),
          },
          NOW,
        ),
      );
    const bytes = buildImageOcclusionEnhancedFixture({ singleTarget });
    const staged = await stage("alice", bytes);
    const noteId = createdNoteId(staged.report);
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
    const imported = getNoteDetailById(database, alice.collectionId, noteId);
    expect(imported?.noteType.kind).toBe("image_occlusion");
    expect(imported?.note.fields).toMatchObject({ Header: "Enhanced 1", "Back Extra": "Remarks" });
    expect(imported?.cards).toEqual([
      expect.objectContaining({
        generationKey: "c1",
        scheduling: expect.objectContaining({ dueAt: 1700000600000 }),
      }),
    ]);
    const assets = listMediaAssets(database, alice.collectionId);
    expect(assets.map(({ originalFilename }) => originalFilename)).toEqual(["diagram.png"]);
    expect(parseImageOcclusionPayload(imported?.note.fields.Occlusion ?? "")).toMatchObject({
      ok: true,
      value: {
        imageAssetId: assets[0]?.id,
        revealMode: singleTarget === "ao" ? "hide-all-guess-one" : "hide-one-guess-one",
        shapes: [{ kind: "rect", groupId: "c1", x: 0.1, y: 0.2, width: 0.2, height: 0.4 }],
      },
    });
    const repeated = await stage("alice", bytes);
    expect(repeated.report.entries).toContainEqual(
      expect.objectContaining({ entity: "Note", category: "preserve", count: 1 }),
    );
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), repeated.sessionId, NOW));
    expect(getNoteDetailById(database, alice.collectionId, noteId)?.cards).toEqual(imported?.cards);

    const deckId = imported?.cards[0]?.deckId;
    if (!deckId) throw new Error("Expected an imported Home Deck");
    const exported = success(
      prepareCollectionAnkiExport(
        collectionOf(database, "alice"),
        {
          scope: { format: "apkg", deckIds: [deckId] },
          includeMedia: true,
        },
        NOW,
      ),
    );
    const selfImport = await stage("alice", exported.bytes);
    expect(selfImport.report.entries).toContainEqual(
      expect.objectContaining({ entity: "Card", category: "preserve", count: 1 }),
    );
    expect(selfImport.report.entries).not.toContainEqual(
      expect.objectContaining({ entity: "Note", category: "skip" }),
    );
    success(
      confirmCollectionAnkiImport(collectionOf(database, "alice"), selfImport.sessionId, NOW),
    );
    const merged = getNoteDetailById(database, alice.collectionId, noteId);
    expect(merged?.note.fields).toMatchObject({ Header: "Enhanced 1", "Back Extra": "Remarks" });
    expect(parseImageOcclusionPayload(merged?.note.fields.Occlusion ?? "")).toMatchObject({
      ok: true,
      value: {
        imageAssetId: assets[0]?.id,
        revealMode: singleTarget === "ao" ? "hide-all-guess-one" : "hide-one-guess-one",
        shapes: [{ groupId: "c1" }],
      },
    });
    expect(merged?.cards).toEqual(imported?.cards);

    const roundTrip = await stage("bob", exported.bytes);
    success(confirmCollectionAnkiImport(collectionOf(database, "bob"), roundTrip.sessionId, NOW));
    const roundTripped = getNoteDetailById(
      database,
      bob.collectionId,
      createdNoteId(roundTrip.report),
    );
    expect(roundTripped?.noteType.kind).toBe("image_occlusion");
    expect(roundTripped?.cards).toHaveLength(1);
  },
);

test.each([
  "/* Retain the original mask styling. */",
  "/* Source: stock. { /* */\n\t/* second comment */",
])(
  "keeps a playable Standard IO Enhanced fallback with trailing CSS comments (%s)",
  async (suffix) => {
    const database = setup();
    const { collectionId } = ensureUserCollectionSeeded(database, "alice");
    const staged = success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: "enhanced.apkg",
          mode: "additive",
          body: new Blob([
            new Uint8Array(
              buildImageOcclusionEnhancedFixture({
                singleTarget: "ao",
                shiftedQuestion: true,
                cssSuffix: `\n${suffix}`,
              }),
            ),
          ]).stream(),
        },
        NOW,
      ),
    );
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
    const detail = getNoteDetailById(database, collectionId, createdNoteId(staged.report));
    expect(detail?.noteType.kind).toBe("standard");
    expect(detail?.noteType.css).toEndWith(suffix);
    expect(detail?.note.fields["Question Mask"]).toMatch(/^<img src="openstudy-media:\/\/[^"]+">$/);
    expect(detail?.cards).toHaveLength(1);
  },
);

test("imports hide-one native Anki IO and skips a whole Note with an unsupported mask", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const mask = "{{c3::image-occlusion:rect:left=.1:top=.2:width=.2:height=.2}}";
  const stage = async (masks: string) =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: "native.apkg",
          mode: "additive",
          body: new Blob([new Uint8Array(buildNativeImageOcclusionFixture(masks, [2]))]).stream(),
        },
        NOW,
      ),
    );
  const invalid = await stage(`${mask}<br>${mask.replace("c3", "c0")}`);
  expect(invalid.report.entries).toContainEqual(
    expect.objectContaining({
      category: "skip",
      entity: "Note",
      reason: expect.stringMatching(/non-generating c0/),
    }),
  );
  expect(invalid.report.entries).not.toContainEqual(
    expect.objectContaining({ category: "create", entity: "Note" }),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), invalid.sessionId, NOW));
  expect(listMediaAssets(database, collectionId)).toEqual([]);

  const valid = await stage(mask);
  const id = createdNoteId(valid.report);
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), valid.sessionId, NOW));
  const detail = getNoteDetailById(database, collectionId, id);
  expect(JSON.parse(detail?.note.fields.Occlusion ?? "null")).toMatchObject({
    revealMode: "hide-one-guess-one",
  });
  expect(detail?.cards.map(({ generationKey }) => generationKey)).toEqual(["c3"]);
});

test.each([
  [{ missingMask: true }, 1, "Missing IO Enhanced mask Media Asset"],
  [{ unsafeMask: true }, 1, "Unsafe, unsupported, or oversized IO Enhanced mask"],
  [
    { customTemplate: true },
    2,
    "IO Enhanced templates or styles are not verified playable in the sandbox",
  ],
  [
    { cssSuffix: "\n/* Source: stock. */ #io-overlay { display: none; } /* still active */" },
    2,
    "IO Enhanced templates or styles are not verified playable in the sandbox",
  ],
  [
    { cssSuffix: "\n/* incomplete comment" },
    2,
    "IO Enhanced templates or styles are not verified playable in the sandbox",
  ],
] as const)(
  "skips and diagnoses non-playable IO Enhanced Notes (%j)",
  async (options, skipCount, reason) => {
    const database = setup();
    const { collectionId } = ensureUserCollectionSeeded(database, "alice");
    const staged = success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: "enhanced.apkg",
          mode: "additive",
          body: new Blob([new Uint8Array(buildImageOcclusionEnhancedFixture(options))]).stream(),
        },
        NOW,
      ),
    );
    expect(staged.report.entries).toContainEqual(
      expect.objectContaining({ category: "skip", entity: "Note", count: skipCount, reason }),
    );
    const created =
      staged.report.entries.find(
        ({ category, entity }) => category === "create" && entity === "Note",
      )?.items ?? [];
    expect(created.map(({ label }) => label)).toEqual(skipCount === 1 ? ["ioe-2"] : []);
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
    expect(listMediaAssets(database, collectionId)).toHaveLength(skipCount === 1 ? 4 : 0);
  },
);

test("replaces only the confirmed User's study data and rejects stale offline targets", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  async function stage(userId: string, mode: "additive" | "replace", front: string) {
    return success(
      await stageCollectionAnkiImport(
        collectionOf(database, userId),
        { ...archiveInput("additive", front), filename: "notes.colpkg", mode },
        NOW,
      ),
    );
  }
  const original = await stage("alice", "additive", "Old content");
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), original.sessionId, NOW));
  const oldNoteId = createdNoteId(original.report);
  const old = getNoteDetailById(database, collectionId, oldNoteId);
  if (!old?.cards[0]) throw new Error("Expected original Card");
  success(
    updateCollectionNote(collectionOf(database, "alice"), { noteId: oldNoteId, tags: ["local"] }),
  );
  success(trashCollectionCard(collectionOf(database, "alice"), { cardId: old.cards[0].id }));
  expect(
    success(getUserCollectionTrash(collectionOf(database, "alice"), NOW)).items,
  ).not.toHaveLength(0);
  function applyLocal(command: DomainCommand) {
    expect(
      executeCollectionCommand(
        database,
        {
          collectionId,
          operationId: command.type,
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          command,
        },
        { actorUserId: "alice", now: NOW },
      ).ok,
    ).toBe(true);
  }
  applyLocal({
    type: "collection.update_preferences",
    payload: {
      timezone: "America/Denver",
      dayRolloverHour: 2,
      trashRetentionDays: 21,
      uiPreferences: { study: { wakeLockEnabled: true } },
    },
  });
  applyLocal({
    type: "deck.update",
    payload: {
      id: old.cards[0].deckId,
      overrides: { examDeadline: { targetDate: "2026-06-20", leadTimeDays: 2 } },
    },
  });
  applyLocal({
    type: "filtered_deck.create",
    payload: {
      id: "local-focus",
      name: "Local Focus",
      filters: [{ search: "is:new", limit: 10, order: "order_due" }],
      reschedule: false,
    },
  });
  const bobsImport = await stage("bob", "additive", "Bob's content");
  success(confirmCollectionAnkiImport(collectionOf(database, "bob"), bobsImport.sessionId, NOW));
  const bobBefore = success(getUserCollectionOverview(collectionOf(database, "bob"), NOW));
  const before = success(getUserCollectionOverview(collectionOf(database, "alice"), NOW));
  expect(before.upcomingExamDeadlines).toHaveLength(1);
  expect(before.filteredDecks).toHaveLength(1);
  expect(before.tags).toContain("local");
  const replacement = await stage("alice", "replace", "Replacement content");
  expect(success(getUserCollectionOverview(collectionOf(database, "alice"), NOW))).toEqual(before);
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), replacement.sessionId, NOW),
  ).toMatchObject({
    ok: false,
    status: 400,
  });
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "bob"), replacement.sessionId, NOW, true),
  ).toMatchObject({
    ok: false,
    status: 404,
  });
  expect(success(getUserCollectionOverview(collectionOf(database, "alice"), NOW))).toEqual(before);
  success(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), replacement.sessionId, NOW, true),
  );

  const after = success(getUserCollectionOverview(collectionOf(database, "alice"), NOW));
  expect(after.collection).toEqual({
    ...before.collection,
    revision: expect.any(Number),
    updatedAt: NOW,
  });
  expect(after.collection.revision).toBeGreaterThan(before.collection.revision);
  expect(success(getUserCollectionOverview(collectionOf(database, "bob"), NOW))).toEqual(bobBefore);
  expect(success(getUserCollectionTrash(collectionOf(database, "alice"), NOW)).items).toEqual([]);
  expect(after.upcomingExamDeadlines).toEqual([]);
  expect(after.filteredDecks).toEqual([]);
  expect(after.tags).toEqual(["existing"]);
  expect(getNoteDetailById(database, collectionId, oldNoteId)).toBeNull();
  expect(after.decks.every(({ id }) => !before.decks.some((deck) => deck.id === id))).toBe(true);
  expect(after.presets.every(({ id }) => !before.presets.some((preset) => preset.id === id))).toBe(
    true,
  );
  expect(after.noteTypes.every(({ id }) => !before.noteTypes.some((type) => type.id === id))).toBe(
    true,
  );
  const incoming = getNoteDetailById(database, collectionId, createdNoteId(replacement.report));
  expect(incoming?.note.fields.Front).toBe("Replacement content");
  expect(incoming?.cards[0]?.id).not.toBe(old.cards[0].id);
  const offlineEdit: DomainCommandEnvelope = {
    collectionId,
    operationId: "pending-offline-edit",
    schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
    baseRevision: before.collection.revision,
    command: { type: "note.update", payload: { id: oldNoteId, tags: ["offline"] } },
  };
  const actor = { actorUserId: "alice", now: NOW };
  expect(executeCollectionCommand(database, offlineEdit, actor)).toMatchObject({
    ok: false,
    code: "STALE_BASE_REVISION",
  });
  expect(
    executeCollectionCommand(
      database,
      { ...offlineEdit, baseRevision: after.collection.revision },
      actor,
    ),
  ).toMatchObject({ ok: false, code: "ENTITY_NOT_FOUND" });
  const merge = await stage("alice", "additive", "Replacement content");
  expect(merge.report.entries).toContainEqual(
    expect.objectContaining({
      category: "preserve",
      entity: "Note",
      reason: "No incoming changes to apply",
    }),
  );
});

test("full Collection export and replacement retain unused Note Types and distinct unused Deck Presets", async () => {
  const database = setup();
  const alice = ensureUserCollectionSeeded(database, "alice");
  const bob = ensureUserCollectionSeeded(database, "bob");
  function applyLocal(command: DomainCommand) {
    const result = executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: crypto.randomUUID(),
        collectionId: alice.collectionId,
        command,
      },
      { now: NOW },
    );
    if (!result.ok) throw new Error(result.message);
  }
  for (const name of ["Unused Preset A", "Unused Preset B"])
    applyLocal({
      type: "deck_preset.create",
      payload: { id: crypto.randomUUID(), name, config: DEFAULT_DECK_PRESET_CONFIG },
    });
  const unusedNoteTypeId = crypto.randomUUID();
  applyLocal({
    type: "note_type.create",
    payload: {
      id: unusedNoteTypeId,
      name: "Unused Note Type",
      kind: "standard",
      css: ".card { color: navy; }",
      fields: [
        {
          id: crypto.randomUUID(),
          name: "Unused Field",
          kind: "rich_text",
          ordinal: 0,
          rtl: false,
          sticky: false,
        },
      ],
      cardTemplates: [
        {
          id: crypto.randomUUID(),
          name: "Unused Card",
          frontTemplate: "{{Unused Field}}",
          backTemplate: "{{Unused Field}}",
          ordinal: 0,
          deckOverrideId: null,
        },
      ],
    },
  });
  const transfer = success(
    prepareCollectionAnkiExport(
      collectionOf(database, "alice"),
      {
        scope: { format: "colpkg" },
        includeMedia: false,
      },
      NOW,
    ),
  );
  const replacement = success(
    await stageCollectionAnkiImport(
      collectionOf(database, "bob"),
      {
        filename: "unused.colpkg",
        mode: "replace",
        body: new Blob([new Uint8Array(transfer.bytes)]).stream(),
      },
      NOW,
    ),
  );
  expect(
    getNoteTypesOverview(database, bob.collectionId)?.noteTypes.some(
      ({ name }) => name === "Unused Note Type",
    ),
  ).toBe(false);
  success(
    confirmCollectionAnkiImport(collectionOf(database, "bob"), replacement.sessionId, NOW, true),
  );
  const overview = success(getUserCollectionOverview(collectionOf(database, "bob"), NOW));
  const unusedPresets = overview.presets.filter(({ name }) => name.startsWith("Unused Preset"));
  expect(unusedPresets.map(({ name }) => name).sort()).toEqual([
    "Unused Preset A",
    "Unused Preset B",
  ]);
  expect(
    overview.decks.some(({ presetId }) => unusedPresets.some(({ id }) => id === presetId)),
  ).toBe(false);
  const noteType = getNoteTypesOverview(database, bob.collectionId)?.noteTypes.find(
    ({ name }) => name === "Unused Note Type",
  );
  expect(noteType?.id).not.toBe(unusedNoteTypeId);
  expect(getNoteTypeById(database, bob.collectionId, noteType?.id ?? "")).toMatchObject({
    css: ".card { color: navy; }",
    fields: [{ name: "Unused Field" }],
    cardTemplates: [{ name: "Unused Card" }],
  });
});

test("keeps exactly one of each built-in Note Type across two full Collection replacements", async () => {
  const database = setup();
  const { collectionId, standardNoteTypeIds } = ensureUserCollectionSeeded(database, "alice");
  const basic = getNoteTypeById(database, collectionId, standardNoteTypeIds.basic);
  if (!basic) throw new Error("Expected the Basic Note Type");
  const customCss = ".card { color: navy; }";
  expect(
    executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: crypto.randomUUID(),
        collectionId,
        command: {
          type: "note_type.create",
          payload: {
            id: crypto.randomUUID(),
            name: basic.name,
            kind: "standard",
            css: customCss,
            fields: basic.fields.map((field) => ({ ...field, id: crypto.randomUUID() })),
            cardTemplates: basic.cardTemplates.map((template) => ({
              ...template,
              id: crypto.randomUUID(),
            })),
          },
        },
      },
      { now: NOW },
    ).ok,
  ).toBe(true);
  const loadTypes = () => getNoteTypesOverview(database, collectionId)?.noteTypes ?? [];
  const builtIns = loadTypes().filter(({ builtInKind }) => builtInKind !== null);
  expect(builtIns).toHaveLength(6);
  let priorIds = new Set(loadTypes().map(({ id }) => id));
  for (let round = 0; round < 2; round++) {
    const transfer = success(
      prepareCollectionAnkiExport(
        collectionOf(database, "alice"),
        {
          scope: { format: "colpkg" },
          includeMedia: false,
          includeScheduling: false,
        },
        NOW,
      ),
    );
    const staged = success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          filename: "built-ins.colpkg",
          mode: "replace",
          body: new Blob([new Uint8Array(transfer.bytes)]).stream(),
        },
        NOW,
      ),
    );
    success(
      confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW, true),
    );
    const types = loadTypes();
    expect(types).toHaveLength(7);
    expect(types.some(({ id }) => priorIds.has(id))).toBe(false);
    for (const { name, kind, builtInKind } of builtIns)
      expect(types).toContainEqual(expect.objectContaining({ name, kind, builtInKind }));
    const custom = types.find(({ builtInKind }) => builtInKind === null);
    expect(getNoteTypeById(database, collectionId, custom?.id ?? "")?.css).toBe(customCss);
    priorIds = new Set(types.map(({ id }) => id));
  }
});

test("retains detached lifetime Reviews without duplicating overlapping replacement history", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const original = success(
    await stageCollectionAnkiImport(
      collectionOf(database, "alice"),
      scheduledArchive({ detached: true }),
      NOW,
    ),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), original.sessionId, NOW));
  const originalCard = getNoteDetailById(database, collectionId, createdNoteId(original.report))
    ?.cards[0];
  if (!originalCard) throw new Error("Expected original Card");
  success(
    await rateStudyCard(collectionOf(database, "alice"), {
      cardId: originalCard.id,
      deckId: originalCard.deckId,
      rating: 4,
      durationMs: 1_000,
      attemptId: null,
      now: NOW,
    }),
  );
  const originalReviews = loadCollectionStudySnapshot(database, collectionId, NOW)?.todayReviews;
  if (!originalReviews) throw new Error("Expected original Reviews");
  expect(originalReviews).toHaveLength(3);
  const stageReplacement = async (guid?: string) =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          ...scheduledArchive({ detached: true, later: true, guid }),
          mode: "replace",
        },
        NOW,
      ),
    );
  const checkpoint = (userId: string) => {
    const { collectionId } = ensureUserCollectionSeeded(database, userId);
    const snapshot = readCollectionSnapshot(database, {
      collectionId,
      userId,
      instanceOrigin: "https://openstudy.test",
    });
    if (!snapshot) throw new Error("Expected Collection snapshot");
    return snapshot.cursor;
  };
  const before = checkpoint("alice");
  const other = checkpoint("bob");
  const replacement = await stageReplacement();
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), replacement.sessionId, NOW).ok,
  ).toBe(false);
  expect(checkpoint("alice")).toEqual(before);
  expect(replacement.report.entries).toContainEqual(
    expect.objectContaining({
      entity: "Review",
      reason: "Source Review already retained",
      count: 2,
    }),
  );
  success(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), replacement.sessionId, NOW, true),
  );
  const replaced = checkpoint("alice");
  expect(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), replacement.sessionId, NOW, true)
      .ok,
  ).toBe(false);
  expect(checkpoint("alice")).toEqual(replaced);
  expect(replaced.syncEpoch).toEqual(expect.any(String));
  expect(replaced.syncEpoch).not.toBe(before.syncEpoch);
  expect(
    pullCollectionChanges(database, "alice", { ...before, revision: replaced.revision }),
  ).toEqual({
    kind: "reseed-required",
  });
  expect(checkpoint("bob")).toEqual(other);
  const after = loadCollectionStudySnapshot(database, collectionId, NOW)?.todayReviews ?? [];
  expect(after).toHaveLength(4);
  expect(after).toEqual(
    expect.arrayContaining(originalReviews.map((review) => ({ ...review, cardId: null }))),
  );
  const card = getNoteDetailById(database, collectionId, createdNoteId(replacement.report))
    ?.cards[0];
  if (!card) throw new Error("Expected replacement Card");
  expect(loadCardReviewHistory(database, collectionId, card.id)).toEqual([
    expect.objectContaining({ reviewedAt: NOW - 1_000, rating: 3 }),
  ]);

  const repeat = await stageReplacement("unrelated-note-guid");
  success(
    confirmCollectionAnkiImport(collectionOf(database, "alice"), repeat.sessionId, NOW, true),
  );
  const repeated = loadCollectionStudySnapshot(database, collectionId, NOW)?.todayReviews ?? [];
  expect(repeated).toHaveLength(4);
  expect(repeated).toEqual(
    expect.arrayContaining(after.map((review) => ({ ...review, cardId: null }))),
  );
});

function archiveWithWireReview(noteId: number, event: AnkiSourceReview) {
  return buildAnkiArchiveFixture({
    version: 3,
    media: [],
    configureDatabase(db) {
      db.run("UPDATE notes SET id = ?", [noteId]);
      db.run("UPDATE cards SET id = ?, nid = ?", [event.cardId, noteId]);
      db.run("DELETE FROM revlog");
      db.run("INSERT INTO revlog VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)", [
        event.id,
        event.cardId,
        event.ease,
        event.interval,
        event.lastInterval,
        event.factor,
        event.durationMs,
        event.reviewKind,
      ]);
    },
  });
}

async function stageReviewReplacement(database: OpenStudyDatabase, bytes: Uint8Array) {
  return success(
    await stageCollectionAnkiImport(
      collectionOf(database, "alice"),
      {
        filename: "review-history.colpkg",
        mode: "replace",
        body: new Blob([new Uint8Array(bytes)]).stream(),
      },
      NOW,
    ),
  );
}

test.each(["active", "trashed", "purged"] as const)(
  "retains each Review once when replacing twice with its own scheduling export (%s origin Card)",
  async (origin) => {
    const database = setup();
    const { collectionId } = ensureUserCollectionSeeded(database, "alice");
    const original = success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        scheduledArchive({ detached: true }),
        NOW,
      ),
    );
    success(confirmCollectionAnkiImport(collectionOf(database, "alice"), original.sessionId, NOW));
    const card = getNoteDetailById(database, collectionId, createdNoteId(original.report))
      ?.cards[0];
    if (!card) throw new Error("Expected an original Card");
    success(
      await rateStudyCard(collectionOf(database, "alice"), {
        cardId: card.id,
        deckId: card.deckId,
        rating: 4,
        durationMs: 1000,
        attemptId: null,
        now: NOW,
      }),
    );
    const retained = () =>
      loadCollectionStudySnapshot(database, collectionId, NOW)?.todayReviews ?? [];
    const before = retained();
    expect(before).toHaveLength(3);
    const native = before.find(({ stateBefore }) => stateBefore !== null);
    if (!native) throw new Error("Expected the native Review");
    const changes = database.sqlite.query("SELECT total_changes() AS changes");
    const beforeExport = changes.get();
    const transfer = success(
      prepareCollectionAnkiExport(
        collectionOf(database, "alice"),
        {
          scope: { format: "colpkg" },
          includeMedia: false,
          includeScheduling: true,
        },
        NOW,
      ),
    );
    expect(changes.get()).toEqual(beforeExport);
    using wire = readAnkiArchive(transfer.bytes);
    expect(wire.decoded.revlogs).toHaveLength(2);
    const event = wire.decoded.revlogs.find(({ id }) => id === NOW);
    if (!event) throw new Error("Expected the native Review in the archive");
    const replace = (bytes: Uint8Array) => stageReviewReplacement(database, bytes);

    if (origin !== "active")
      success(trashCollectionCard(collectionOf(database, "alice"), { cardId: card.id }));
    if (origin === "purged")
      success(purgeCollectionTrashItems(collectionOf(database, "alice"), { cardIds: [card.id] }));
    expect(retained()).toEqual(
      before.map((review) => (origin === "purged" ? { ...review, cardId: null } : review)),
    );

    const wireCard = wire.decoded.cards.find(({ id }) => id === event.cardId);
    if (!wireCard) throw new Error("Expected the originating Card in the archive");
    for (const [cardId, noteId, durationMs] of [
      [event.cardId, wireCard.noteId, event.durationMs + 1],
      [event.cardId + 1, wireCard.noteId, event.durationMs],
      [event.cardId, wireCard.noteId + 1, event.durationMs],
    ] as const) {
      const distinct = await replace(
        archiveWithWireReview(noteId, { ...event, cardId, durationMs }),
      );
      expect(distinct.report.entries).toContainEqual(
        expect.objectContaining({ entity: "Review", category: "create", count: 1 }),
      );
    }
    for (let round = 0; round < 2; round++) {
      const staged = await replace(transfer.bytes);
      expect(staged.report.entries).toContainEqual(
        expect.objectContaining({ entity: "Review", category: "preserve", count: 2 }),
      );
      success(
        confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW, true),
      );
      expect(retained()).toHaveLength(before.length);
      expect(retained()).toEqual(
        expect.arrayContaining(before.map((review) => ({ ...review, cardId: null }))),
      );
      const replacementCard = getNoteDetailById(
        database,
        collectionId,
        createdNoteId(staged.report),
      )?.cards[0];
      if (!replacementCard) throw new Error("Expected the replacement Card");
      expect(loadCardReviewHistory(database, collectionId, replacementCard.id)).toEqual([]);
    }
    const undo = executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: crypto.randomUUID(),
        collectionId,
        command: { type: "review.undo", payload: { reviewId: native.id, undoneAt: NOW } },
      },
      { now: NOW },
    );
    expect(undo.ok).toBe(true);
    expect(retained()).toHaveLength(before.length - 1);
  },
);

async function collisionSaltedReviewExport() {
  const database = setup();
  const { collectionId, defaultDeckId, builtInNoteTypeIds } = ensureUserCollectionSeeded(
    database,
    "alice",
  );
  const noteTypeId = builtInNoteTypeIds.basic_reversed;
  const type = getNoteTypeById(database, collectionId, noteTypeId);
  if (type?.cardTemplates.length !== 2) throw new Error("Expected a two-Sibling Note Type");
  // These native IDs share a primary Anki Card timestamp ID and need collision resolution.
  const [primaryId, saltedId] = [
    "00000000-0000-4000-8000-0000001742ea",
    "00000000-0000-4000-8000-0000001a007c",
  ] as const;
  const created = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: crypto.randomUUID(),
      collectionId,
      command: {
        type: "note.create",
        payload: {
          id: crypto.randomUUID(),
          noteTypeId,
          fields: { Front: "Question", Back: "Answer" },
          tags: [],
          cards: type.cardTemplates.map(({ id }, ordinal) => ({
            id: ordinal === 0 ? primaryId : saltedId,
            generationKey: id,
            deckId: defaultDeckId,
          })),
        },
      },
    },
    { now: NOW },
  );
  expect(created.ok).toBe(true);
  success(
    await rateStudyCard(collectionOf(database, "alice"), {
      cardId: saltedId,
      deckId: defaultDeckId,
      rating: 4,
      durationMs: 100,
      attemptId: null,
      now: NOW,
    }),
  );
  const transfer = success(
    prepareCollectionAnkiExport(
      collectionOf(database, "alice"),
      { scope: { format: "colpkg" }, includeMedia: false, includeScheduling: true },
      NOW,
    ),
  );
  return { database, collectionId, primaryId, saltedId, bytes: transfer.bytes };
}

test.each(["active", "purged", "changed roster"] as const)(
  "retains a collision-salted exported Review only with verifiable evidence (%s)",
  async (origin) => {
    const { database, collectionId, primaryId, saltedId, bytes } =
      await collisionSaltedReviewExport();
    using archive = readAnkiArchive(bytes);
    expect(archive.decoded.cards.find(({ ordinal }) => ordinal === 0)?.id).toBe(1_427_857_491_427);
    expect(archive.decoded.revlogs[0]?.cardId).toBe(
      archive.decoded.cards.find(({ ordinal }) => ordinal === 1)?.id,
    );
    expect(archive.decoded.revlogs[0]?.cardId).not.toBe(1_427_857_491_427);
    const replace = (bytes: Uint8Array) => stageReviewReplacement(database, bytes);
    if (origin !== "active") {
      const cardId = origin === "purged" ? saltedId : primaryId;
      success(trashCollectionCard(collectionOf(database, "alice"), { cardId }));
      if (origin === "purged")
        success(purgeCollectionTrashItems(collectionOf(database, "alice"), { cardIds: [cardId] }));
      const staged = await replace(bytes);
      expect(staged.report.entries).toContainEqual(
        expect.objectContaining({
          entity: "Review",
          category: "degradation",
          reason: "Exported Review identity is ambiguous",
        }),
      );
      expect(staged.report.entries).not.toContainEqual(
        expect.objectContaining({ entity: "Review", category: "preserve" }),
      );
      return;
    }

    const before = loadCardReviewHistory(database, collectionId, saltedId);
    expect(before).toHaveLength(1);
    expect(countLifetimeReviews(database, collectionId)).toBe(1);
    const event = archive.decoded.revlogs[0];
    const source = archive.decoded.cards.find(({ id }) => id === event?.cardId);
    if (!event || !source) throw new Error("Expected the collision-salted wire event");
    const nearMatches = [
      archiveWithWireReview(source.noteId + 1, event),
      archiveWithWireReview(source.noteId, { ...event, durationMs: event.durationMs + 1 }),
    ];
    for (let round = 0; round < 2; round++) {
      for (const nearMatch of nearMatches) {
        const distinct = await replace(nearMatch);
        expect(distinct.report.entries).toContainEqual(
          expect.objectContaining({ entity: "Review", category: "create", count: 1 }),
        );
      }
      const staged = await replace(bytes);
      success(
        confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW, true),
      );
      expect(countLifetimeReviews(database, collectionId)).toBe(1);
      expect(staged.report.entries).toContainEqual(
        expect.objectContaining({ entity: "Review", category: "preserve", count: 1 }),
      );
      expect(loadCollectionStudySnapshot(database, collectionId, NOW)?.todayReviews).toEqual(
        before.map((review) => ({ ...review, cardId: null })),
      );
    }
  },
);

test("retains both same-origin Reviews when their export contains one identical wire event", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const original = buildAnkiArchiveFixture({
    version: 3,
    media: [],
    configureDatabase(db) {
      db.run("UPDATE cards SET type = 0, queue = 0, due = 1, ivl = 0, reps = 0, lapses = 0");
      db.run("DELETE FROM revlog");
    },
  });
  const staged = success(
    await stageCollectionAnkiImport(
      collectionOf(database, "alice"),
      {
        filename: "new-card.colpkg",
        mode: "additive",
        body: new Blob([new Uint8Array(original)]).stream(),
      },
      NOW,
    ),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), staged.sessionId, NOW));
  const card = getNoteDetailById(database, collectionId, createdNoteId(staged.report))?.cards[0];
  if (!card) throw new Error("Expected an original New Card");
  for (let round = 0; round < 2; round++) {
    expect(
      executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: crypto.randomUUID(),
          collectionId,
          command: {
            type: "card.reset",
            payload: {
              cardIds: [card.id],
              restoreNewPosition: true,
              resetCounts: true,
            },
          },
        },
        { now: NOW },
      ).ok,
    ).toBe(true);
  }
  const retained = () => loadCollectionStudySnapshot(database, collectionId, NOW)?.todayReviews;
  const before = retained();
  if (!before) throw new Error("Expected the original Collection");
  expect(before).toHaveLength(2);
  expect(countLifetimeReviews(database, collectionId)).toBe(2);
  const transfer = success(
    prepareCollectionAnkiExport(
      collectionOf(database, "alice"),
      { scope: { format: "colpkg" }, includeMedia: false, includeScheduling: true },
      NOW,
    ),
  );
  using archive = readAnkiArchive(transfer.bytes);
  expect(archive.decoded.revlogs).toHaveLength(1);
  const event = archive.decoded.revlogs[0];
  const source = archive.decoded.cards.find(({ id }) => id === event?.cardId);
  if (!event || !source) throw new Error("Expected the single Reset wire event");
  const differentCard = archiveWithWireReview(source.noteId, { ...event, cardId: source.id + 1 });
  for (let round = 0; round < 2; round++) {
    const distinct = await stageReviewReplacement(database, differentCard);
    expect(distinct.report.entries).toContainEqual(
      expect.objectContaining({ entity: "Review", category: "create", count: 1 }),
    );
    const replacement = await stageReviewReplacement(database, transfer.bytes);
    success(
      confirmCollectionAnkiImport(
        collectionOf(database, "alice"),
        replacement.sessionId,
        NOW,
        true,
      ),
    );
    expect(countLifetimeReviews(database, collectionId)).toBe(2);
    expect(replacement.report.entries).toContainEqual(
      expect.objectContaining({ entity: "Review", category: "preserve", count: 1 }),
    );
    expect(retained()).toEqual(before.map((review) => ({ ...review, cardId: null })));
  }
});

test("a failed or stale replacement preserves all live study data and Media Assets", async () => {
  const database = setup();
  const { collectionId } = ensureUserCollectionSeeded(database, "alice");
  const { mediaDir } = database.paths;
  const original = success(
    await stageCollectionAnkiImport(collectionOf(database, "alice"), scheduledArchive(), NOW),
  );
  success(confirmCollectionAnkiImport(collectionOf(database, "alice"), original.sessionId, NOW));
  const originalNoteId = createdNoteId(original.report);
  const image = await storeMediaAsset(database, {
    collectionId,
    originalFilename: "local.png",
    mimeType: "image/png",
    bytes: createTestPngBytes(5, 5),
    maxBytes: 1024 * 1024,
  });
  if (!image.ok) throw new Error(image.message);
  const localAsset = image.mediaAsset;
  success(
    updateCollectionNote(collectionOf(database, "alice"), {
      noteId: originalNoteId,
      fields: { Front: `<img src="openstudy-media://${localAsset.id}">`, Back: "Back" },
    }),
  );
  const stageReplacement = async () =>
    success(
      await stageCollectionAnkiImport(
        collectionOf(database, "alice"),
        {
          ...mediaArchiveInput(3),
          filename: "media.colpkg",
          mode: "replace",
        },
        NOW,
      ),
    );
  const stale = await stageReplacement();
  success(createCollectionDeck(collectionOf(database, "alice"), { name: "Updated after staging" }));
  const before = success(getUserCollectionOverview(collectionOf(database, "alice"), NOW));
  const snapshot = loadCollectionStudySnapshot(database, collectionId, NOW);
  const offlineCheckpoint = () =>
    readCollectionSnapshot(database, {
      collectionId,
      userId: "alice",
      instanceOrigin: "https://openstudy.test",
    })?.cursor;
  const checkpointBefore = offlineCheckpoint();
  const note = getNoteDetailById(database, collectionId, originalNoteId);
  const liveFiles = [localAsset.id];
  const confirm = (sessionId: string) =>
    confirmCollectionAnkiImport(collectionOf(database, "alice"), sessionId, NOW, true);
  function expectNoMutation() {
    expect(success(getUserCollectionOverview(collectionOf(database, "alice"), NOW))).toEqual(
      before,
    );
    expect(loadCollectionStudySnapshot(database, collectionId, NOW)).toEqual(snapshot);
    expect(offlineCheckpoint()).toEqual(checkpointBefore);
    expect(getNoteDetailById(database, collectionId, originalNoteId)).toEqual(note);
    expect(listMediaAssets(database, collectionId)).toEqual([localAsset]);
    expect(mediaFiles(mediaDir)).toEqual(liveFiles);
  }
  expect(confirm(stale.sessionId)).toMatchObject({ ok: false, status: 409 });
  expectNoMutation();

  const failed = await stageReplacement();
  expect(mediaFiles(mediaDir)).toHaveLength(5);
  expect(listMediaAssets(database, collectionId)).toEqual([localAsset]);
  database.sqlite.exec(
    "CREATE TRIGGER reject_import_binding BEFORE INSERT ON anki_card_provenance BEGIN SELECT RAISE(ABORT, 'test storage failure'); END",
  );
  expect(confirm(failed.sessionId)).toMatchObject({ ok: false, status: 500 });
  expectNoMutation();
  database.sqlite.exec("DROP TRIGGER reject_import_binding");

  const retry = await stageReplacement();
  success(confirm(retry.sessionId));
  expect(getNoteDetailById(database, collectionId, originalNoteId)).toBeNull();
  expect(listMediaAssets(database, collectionId)).toHaveLength(5);
  expect(mediaFiles(mediaDir)).toHaveLength(5);
  expect(mediaFiles(mediaDir)).toContain(localAsset.id);
  expect(isMediaAssetReferencedInCollection(database, collectionId, localAsset.id)).toBe(false);
  const incoming = getNoteDetailById(database, collectionId, createdNoteId(retry.report));
  expect(incoming?.note.fields.Front).toContain("openstudy-media://");
});
