import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import {
  ensureUserCollectionSeeded,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  storeMediaAsset,
  user,
} from "@openstudy/db";
import { DEFAULT_DECK_PRESET_CONFIG } from "@openstudy/domain";
import {
  checkCollectionNoteDuplicate,
  createCollectionDeck,
  createCollectionNote,
  getUserCollectionOverview,
  moveCollectionDeck,
  patchCollectionDeck,
  renameCollectionDeck,
} from "./collection-service";
import { createCollectionDeckPreset } from "./deck-preset-service";
import { collectionOf } from "./test-helpers";

const tempDirs: string[] = [];
const openDbs: OpenStudyDatabase[] = [];

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function setupDb() {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-col-svc-"));
  tempDirs.push(dir);
  const db = openDatabase({ dataDir: dir });
  openDbs.push(db);
  migrateDatabase(db);
  return db;
}

function insertUser(db: OpenStudyDatabase, id: string, email: string) {
  const now = new Date();
  db.db
    .insert(user)
    .values({
      id,
      name: `User ${id}`,
      email,
      emailVerified: true,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return ensureUserCollectionSeeded(db, id);
}

describe("collection-service", () => {
  it("supports creating nested Decks, renaming, moving with cycle rejection, and idempotent replay", () => {
    const db = setupDb();
    insertUser(db, "u1", "u1@example.com");

    const parentRes = createCollectionDeck(collectionOf(db, "u1"), {
      id: "deck-languages",
      name: "Languages",
      parentDeckId: null,
      operationId: "op-create-lang",
    });
    expect(parentRes.ok).toBe(true);
    if (!parentRes.ok) throw new Error(parentRes.error);
    expect(parentRes.receipt.replayed).toBe(false);

    // Replaying exact same operationId returns replayed receipt without duplicating
    const replayRes = createCollectionDeck(collectionOf(db, "u1"), {
      id: "deck-languages",
      name: "Languages",
      parentDeckId: null,
      operationId: "op-create-lang",
    });
    expect(replayRes.ok).toBe(true);
    if (!replayRes.ok) throw new Error(replayRes.error);
    expect(replayRes.receipt.replayed).toBe(true);

    // Create child and grandchild decks
    const childRes = createCollectionDeck(collectionOf(db, "u1"), {
      id: "deck-japanese",
      name: "Japanese",
      parentDeckId: "deck-languages",
    });
    expect(childRes.ok).toBe(true);

    const grandRes = createCollectionDeck(collectionOf(db, "u1"), {
      id: "deck-vocab",
      name: "Vocab",
      parentDeckId: "deck-japanese",
    });
    expect(grandRes.ok).toBe(true);

    // Reject moving ancestor under its own descendant (cycle)
    const cycleRes = moveCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-languages",
      parentDeckId: "deck-vocab",
    });
    expect(cycleRes.ok).toBe(false);
    if (cycleRes.ok) throw new Error("expected cycle rejection");
    expect(cycleRes.code).toBe("INVARIANT_VIOLATION");
    expect(cycleRes.status).toBe(422);

    // Rename deck
    const renameRes = renameCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-vocab",
      name: "Core Vocabulary",
    });
    expect(renameRes.ok).toBe(true);

    // Move grandchild to top level
    const moveRes = moveCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-vocab",
      parentDeckId: null,
    });
    expect(moveRes.ok).toBe(true);

    const overview = getUserCollectionOverview(collectionOf(db, "u1"));
    expect(overview.ok).toBe(true);
    if (!overview.ok) throw new Error(overview.error);
    const vocab = overview.data.decks.find((d) => d.id === "deck-vocab");
    expect(vocab?.path).toBe("Core Vocabulary");
    expect(vocab?.parentDeckId).toBeNull();
  });

  it("creates exact expected Cards for all 4 Standard Note Types, sanitizes HTML on write, blocks zero-Card Notes, and surfaces non-blocking duplicate warnings", async () => {
    const db = setupDb();
    const seeded = insertUser(db, "u1", "u1@example.com");

    const deckRes = createCollectionDeck(collectionOf(db, "u1"), {
      id: "deck-study",
      name: "Study Deck",
      parentDeckId: null,
    });
    expect(deckRes.ok).toBe(true);

    // 1. Basic -> 1 card, sanitizes disallowed HTML (<script>, onerror, <iframe>)
    const basicRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic,
      deckId: "deck-study",
      fields: {
        Front:
          '<b>Capital of Japan</b><script>alert("xss")</script><iframe src="https://evil.test"></iframe>',
        Back: '<span onclick="evil()">Tokyo</span>',
      },
      tags: ["geography::asia", "capitals"],
    });
    expect(basicRes.ok).toBe(true);
    if (!basicRes.ok) throw new Error(basicRes.error);
    expect(basicRes.data.generatedCards).toHaveLength(1);
    expect(basicRes.data.generatedCards[0]?.deckId).toBe("deck-study");
    expect(basicRes.data.sanitizedFields.Front).toBe("<b>Capital of Japan</b>");
    expect(basicRes.data.sanitizedFields.Back).toBe("<span>Tokyo</span>");
    expect(basicRes.data.duplicateWarning.isDuplicate).toBe(false);

    // Duplicate check detects normalized sort field match
    const dupCheck = checkCollectionNoteDuplicate(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic,
      sortFieldValue: "  capital of japan ",
    });
    expect(dupCheck.ok).toBe(true);
    if (!dupCheck.ok) throw new Error(dupCheck.error);
    expect(dupCheck.data.isDuplicate).toBe(true);
    expect(dupCheck.data.matchingCount).toBe(1);

    // Advisory duplicate warning MUST NOT block saving a second Note with the same Front
    const duplicateSave = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic,
      deckId: "deck-study",
      fields: { Front: "Capital of Japan", Back: "Tokyo (duplicate note)" },
      tags: [],
    });
    expect(duplicateSave.ok).toBe(true);
    if (!duplicateSave.ok) throw new Error(duplicateSave.error);
    expect(duplicateSave.data.duplicateWarning.isDuplicate).toBe(true);
    expect(duplicateSave.data.generatedCards).toHaveLength(1);

    // 2. Basic (and reversed card) -> 2 cards
    const reversedRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic_reversed,
      deckId: "deck-study",
      fields: { Front: "犬", Back: "dog" },
      tags: ["languages::japanese"],
    });
    expect(reversedRes.ok).toBe(true);
    if (!reversedRes.ok) throw new Error(reversedRes.error);
    expect(reversedRes.data.generatedCards).toHaveLength(2);

    // 3. Basic (optional reversed card) -> 1 card without Add Reverse, 2 cards with Add Reverse
    const optOneRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic_optional_reversed,
      deckId: "deck-study",
      fields: { Front: "猫", Back: "cat", "Add Reverse": "" },
      tags: [],
    });
    expect(optOneRes.ok).toBe(true);
    if (!optOneRes.ok) throw new Error(optOneRes.error);
    expect(optOneRes.data.generatedCards).toHaveLength(1);

    const optTwoRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic_optional_reversed,
      deckId: "deck-study",
      fields: { Front: "鳥", Back: "bird", "Add Reverse": "y" },
      tags: [],
    });
    expect(optTwoRes.ok).toBe(true);
    if (!optTwoRes.ok) throw new Error(optTwoRes.error);
    expect(optTwoRes.data.generatedCards).toHaveLength(2);

    // 4. Basic (type in the answer) -> 1 card
    const typeInRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic_type_in,
      deckId: "deck-study",
      fields: { Front: "Capital of France", Back: "Paris" },
      tags: [],
    });
    expect(typeInRes.ok).toBe(true);
    if (!typeInRes.ok) throw new Error(typeInRes.error);
    expect(typeInRes.data.generatedCards).toHaveLength(1);

    // 5. Zero-Card creation MUST be blocked (empty Front or script-only Front that sanitizes to empty)
    const zeroCardRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic,
      deckId: "deck-study",
      fields: { Front: "<script>alert(1)</script>", Back: "Answer only" },
      tags: [],
    });
    expect(zeroCardRes.ok).toBe(false);
    if (zeroCardRes.ok) throw new Error("expected zero-card rejection");
    expect(zeroCardRes.code).toBe("INVARIANT_VIOLATION");
    expect(zeroCardRes.status).toBe(422);

    // Verify rolled-up counts reflect all 8 created cards (1+1+2+1+2+1 = 8)
    const overview = getUserCollectionOverview(collectionOf(db, "u1"));
    expect(overview.ok).toBe(true);
    if (!overview.ok) throw new Error(overview.error);
    const studyDeck = overview.data.decks.find((d) => d.id === "deck-study");
    expect(studyDeck?.counts.newCount).toBe(8);
    expect(studyDeck?.counts.totalCards).toBe(8);
    expect(overview.data.tags).toEqual(["capitals", "geography::asia", "languages::japanese"]);
  });

  it("enforces strict Collection isolation across Users", async () => {
    const db = setupDb();
    const seedA = insertUser(db, "user-a", "a@example.com");
    insertUser(db, "user-b", "b@example.com");

    // User B cannot create a Note targeting User A's Deck or Note Type
    const crossUserNote = await createCollectionNote(collectionOf(db, "user-b"), {
      noteTypeId: seedA.standardNoteTypeIds.basic,
      deckId: seedA.defaultDeckId,
      fields: { Front: "Sneaky", Back: "Note" },
      tags: [],
    });
    expect(crossUserNote.ok).toBe(false);
    if (crossUserNote.ok) throw new Error("expected not found");
    expect(crossUserNote.status).toBe(404);
  });

  it("backfills Cloze on existing M2 Collections on access and enforces Cloze Note creation invariants", async () => {
    const db = setupDb();
    const seeded = insertUser(db, "u-m2", "m2@example.com");

    // Simulate an existing M2 Collection lacking the Cloze & Image Occlusion built-in Note Types
    db.sqlite.query("DELETE FROM note_types WHERE id = ?").run(seeded.clozeNoteTypeId);
    db.sqlite.query("DELETE FROM note_types WHERE id = ?").run(seeded.imageOcclusionNoteTypeId);

    const overviewBefore = getUserCollectionOverview(collectionOf(db, "u-m2"));
    expect(overviewBefore.ok).toBe(true);
    if (!overviewBefore.ok) throw new Error(overviewBefore.error);
    expect(overviewBefore.data.noteTypes).toHaveLength(6);
    const clozeNt = overviewBefore.data.noteTypes.find((nt) => nt.builtInKind === "cloze");
    expect(clozeNt).toBeDefined();
    if (!clozeNt) throw new Error("Expected backfilled Cloze Note Type");
    const ioNt = overviewBefore.data.noteTypes.find((nt) => nt.builtInKind === "image_occlusion");
    expect(ioNt).toBeDefined();
    if (!ioNt) throw new Error("Expected backfilled Image Occlusion Note Type");
    const baseImage = await storeMediaAsset(db, {
      id: "img-a",
      collectionId: seeded.collectionId,
      actorUserId: "u-m2",
      originalFilename: "diagram.png",
      mimeType: "image/png",
      bytes: createTestPngBytes(8, 8),
      maxBytes: 1024 * 1024,
    });
    expect(baseImage.ok).toBe(true);

    // Zero-cloze Note creation is rejected (422)
    const zeroCloze = await createCollectionNote(collectionOf(db, "u-m2"), {
      noteTypeId: clozeNt.id,
      deckId: seeded.defaultDeckId,
      fields: { Text: "No clozes here", "Back Extra": "" },
      tags: [],
    });
    expect(zeroCloze.ok).toBe(false);
    if (zeroCloze.ok) throw new Error("Expected zero-cloze rejection");
    expect(zeroCloze.status).toBe(422);
    expect(zeroCloze.code).toBe("INVARIANT_VIOLATION");

    // Multi-ordinal nested Cloze Note creates one Card per active ordinal with stable generation keys
    const clozeRes = await createCollectionNote(collectionOf(db, "u-m2"), {
      noteTypeId: clozeNt.id,
      deckId: seeded.defaultDeckId,
      fields: {
        Text: "{{c1::The {{c2::mitochondria::organelle}} produces {{c1,3::ATP}}::cell energy}}<script>xss()</script>",
        "Back Extra": "<b>Biology</b>",
      },
      tags: ["science::bio"],
    });
    expect(clozeRes.ok).toBe(true);
    if (!clozeRes.ok) throw new Error(clozeRes.error);
    expect(clozeRes.data.sanitizedFields.Text).not.toContain("<script");
    expect(clozeRes.data.generatedCards.map((c) => c.generationKey)).toEqual(["c1", "c2", "c3"]);
    expect(clozeRes.data.generatedCards.map((c) => c.templateName)).toEqual([
      "Cloze 1",
      "Cloze 2",
      "Cloze 3",
    ]);

    // Image Occlusion zero-shapes and malformed coordinates are rejected (422)
    const zeroIo = await createCollectionNote(collectionOf(db, "u-m2"), {
      noteTypeId: ioNt.id,
      deckId: seeded.defaultDeckId,
      fields: {
        Occlusion: JSON.stringify({
          imageAssetId: "img-a",
          naturalWidth: 800,
          naturalHeight: 600,
          revealMode: "hide-all-guess-one",
          shapes: [],
        }),
        Header: "Empty diagram",
      },
      tags: [],
    });
    expect(zeroIo.ok).toBe(false);
    if (!zeroIo.ok) {
      expect(zeroIo.status).toBe(422);
      expect(zeroIo.code).toBe("INVARIANT_VIOLATION");
    }

    const badIo = await createCollectionNote(collectionOf(db, "u-m2"), {
      noteTypeId: ioNt.id,
      deckId: seeded.defaultDeckId,
      fields: {
        Occlusion: JSON.stringify({
          imageAssetId: "img-a",
          naturalWidth: 800,
          naturalHeight: 600,
          revealMode: "hide-all-guess-one",
          shapes: [
            { id: "s1", groupId: "g1", kind: "rect", x: 0.9, y: 0.1, width: 0.25, height: 0.2 },
          ],
        }),
      },
      tags: [],
    });
    expect(badIo.ok).toBe(false);
    if (!badIo.ok) {
      expect(badIo.status).toBe(422);
      expect(badIo.code).toBe("INVARIANT_VIOLATION");
    }

    // Valid Image Occlusion Note with 3 shapes across 2 Occlusion Groups creates 2 Cards
    const ioRes = await createCollectionNote(collectionOf(db, "u-m2"), {
      noteTypeId: ioNt.id,
      deckId: seeded.defaultDeckId,
      fields: {
        Occlusion: JSON.stringify({
          imageAssetId: "img-a",
          naturalWidth: 800,
          naturalHeight: 600,
          revealMode: "hide-all-guess-one",
          shapes: [
            {
              id: "s1",
              groupId: "grp-1",
              kind: "rect",
              x: 0.1,
              y: 0.1,
              width: 0.2,
              height: 0.2,
              label: "Aorta",
            },
            { id: "s2", groupId: "grp-1", kind: "ellipse", cx: 0.5, cy: 0.5, rx: 0.1, ry: 0.1 },
            {
              id: "s3",
              groupId: "grp-2",
              kind: "polygon",
              points: [
                { x: 0.7, y: 0.7 },
                { x: 0.9, y: 0.7 },
                { x: 0.8, y: 0.9 },
              ],
            },
          ],
        }),
        Header: "<b>Heart Anatomy</b><script>bad()</script>",
        "Back Extra": "Great vessels",
      },
      tags: ["anatomy"],
    });
    expect(ioRes.ok).toBe(true);
    if (!ioRes.ok) throw new Error(ioRes.error);
    expect(ioRes.data.sanitizedFields.Header).not.toContain("<script");
    expect(ioRes.data.generatedCards.map((c) => c.generationKey)).toEqual(["grp-1", "grp-2"]);
  });
});

describe("patchCollectionDeck", () => {
  function setupDecks() {
    const db = setupDb();
    const seeded = insertUser(db, "u1", "u1@example.com");
    for (const [id, name, parentDeckId] of [
      ["deck-a", "A", null],
      ["deck-b", "B", null],
      ["deck-a-child", "Child", "deck-a"],
    ] as const) {
      const created = createCollectionDeck(collectionOf(db, "u1"), { id, name, parentDeckId });
      if (!created.ok) throw new Error(created.error);
    }
    const preset = createCollectionDeckPreset(collectionOf(db, "u1"), {
      id: "preset-2",
      name: "Second",
      config: DEFAULT_DECK_PRESET_CONFIG,
    });
    if (!preset.ok) throw new Error(preset.error);
    return { db, seeded };
  }

  function deckRow(db: OpenStudyDatabase, id: string) {
    return db.sqlite
      .query<{ name: string; parent_deck_id: string | null; preset_id: string }, [string]>(
        "SELECT name, parent_deck_id, preset_id FROM decks WHERE id = ?",
      )
      .get(id);
  }

  function receiptTypes(db: OpenStudyDatabase, operationIdPrefix: string) {
    return db.sqlite
      .query<{ operation_id: string; command_type: string }, [string]>(
        "SELECT operation_id, command_type FROM command_receipts WHERE operation_id LIKE ? ORDER BY applied_at, rowid",
      )
      .all(`${operationIdPrefix}%`);
  }

  it("renames, moves, then updates settings, suffixing each step's operation ID", () => {
    const { db } = setupDecks();
    const outcome = patchCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-b",
      name: "Biology",
      parentDeckId: "deck-a",
      presetId: "preset-2",
      operationId: "op-patch",
    });
    if (!outcome.ok) throw new Error(outcome.failure.message);
    expect(outcome.receipt).toMatchObject({
      operationId: "op-patch:update",
      commandType: "deck.update",
    });
    expect(receiptTypes(db, "op-patch")).toEqual([
      { operation_id: "op-patch:rename", command_type: "deck.rename" },
      { operation_id: "op-patch:move", command_type: "deck.move" },
      { operation_id: "op-patch:update", command_type: "deck.update" },
    ]);
    expect(deckRow(db, "deck-b")).toEqual({
      name: "Biology",
      parent_deck_id: "deck-a",
      preset_id: "preset-2",
    });

    // A full retry replays every step.
    const retry = patchCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-b",
      name: "Biology",
      parentDeckId: "deck-a",
      presetId: "preset-2",
      operationId: "op-patch",
    });
    expect(retry).toMatchObject({
      ok: true,
      receipt: { operationId: "op-patch:update", replayed: true },
    });
    expect(receiptTypes(db, "op-patch")).toHaveLength(3);
  });

  it("uses a single step's operation ID unchanged, and a fresh one per step without it", () => {
    const { db } = setupDecks();
    const single = patchCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-b",
      name: "Botany",
      operationId: "op-single",
    });
    expect(single).toMatchObject({ ok: true, receipt: { operationId: "op-single" } });

    const unnamed = patchCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-b",
      name: "Zoology",
      parentDeckId: null,
    });
    if (!unnamed.ok) throw new Error(unnamed.failure.message);
    expect(unnamed.receipt.operationId).not.toContain(":");
  });

  it("chains a base revision through the steps", () => {
    const { db } = setupDecks();
    const revision = collectionOf(db, "u1");
    const current = db.sqlite
      .query<{ revision: number }, [string]>("SELECT revision FROM collections WHERE id = ?")
      .get(revision.collectionId)?.revision;
    if (current === undefined) throw new Error("no Collection");
    const outcome = patchCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-b",
      name: "Biology",
      parentDeckId: "deck-a",
      baseRevision: current,
    });
    expect(outcome).toMatchObject({
      ok: true,
      receipt: { baseRevision: current + 1, resultingRevision: current + 2 },
    });

    const stale = patchCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-b",
      name: "Again",
      baseRevision: current,
    });
    expect(stale).toMatchObject({
      ok: false,
      step: "rename",
      failure: { code: "STALE_BASE_REVISION" },
    });
  });

  it("names the failing step: a cycle fails at move, an unknown Deck Preset at settings", () => {
    const { db } = setupDecks();
    expect(
      patchCollectionDeck(collectionOf(db, "u1"), {
        deckId: "deck-a",
        parentDeckId: "deck-a-child",
      }),
    ).toMatchObject({ ok: false, step: "move", failure: { code: "INVARIANT_VIOLATION" } });
    expect(
      patchCollectionDeck(collectionOf(db, "u1"), { deckId: "deck-a", presetId: "no-such-preset" }),
    ).toMatchObject({ ok: false, step: "settings" });
    expect(
      patchCollectionDeck(collectionOf(db, "u1"), { deckId: "deck-a", name: "" }),
    ).toMatchObject({ ok: false, step: "rename", failure: { code: "INVALID_COMMAND" } });
  });

  it("writes nothing when a later step fails, so the same operation ID can be retried", () => {
    const { db } = setupDecks();
    const failed = patchCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-a",
      name: "Renamed",
      parentDeckId: "deck-a-child",
      operationId: "op-cycle",
    });
    expect(failed).toMatchObject({ ok: false, step: "move" });
    expect(deckRow(db, "deck-a")).toMatchObject({ name: "A", parent_deck_id: null });
    expect(receiptTypes(db, "op-cycle")).toEqual([]);

    const retried = patchCollectionDeck(collectionOf(db, "u1"), {
      deckId: "deck-a",
      name: "Renamed",
      parentDeckId: "deck-b",
      operationId: "op-cycle",
    });
    expect(retried).toMatchObject({ ok: true, receipt: { operationId: "op-cycle:move" } });
    expect(deckRow(db, "deck-a")).toMatchObject({ name: "Renamed", parent_deck_id: "deck-b" });
  });

  it("refuses an empty patch", () => {
    const { db } = setupDecks();
    expect(() => patchCollectionDeck(collectionOf(db, "u1"), { deckId: "deck-a" })).toThrow();
  });
});
