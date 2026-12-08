import { afterEach, describe, expect, test } from "bun:test";
import {
  createTestPngBytes,
  createTestTrueTypeFontBytes,
} from "@openstudy/config/test-media-fixtures";
import {
  ensureUserCollectionSeeded,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  session,
  user,
} from "@openstudy/db";
import {
  createCollectionDeck,
  createCollectionNote,
  getUserCollectionOverview,
} from "./collection-service";
import { loadInstanceConfig } from "./config";
import { type MediaViewer, mediaSigning, uploadCollectionMediaAsset } from "./media-service";
import {
  createCollectionNoteType,
  deleteCollectionNoteType,
  getUserNoteTypesOverview,
  updateCollectionNoteType,
} from "./note-type-service";
import { getStudySession } from "./study-service";
import { collectionOf, createTempDirTracker, createValidLocalEnv } from "./test-helpers";
import { trashCollectionNote } from "./trash-service";

const tempTracker = createTempDirTracker("openstudy-web-note-types-");
const openDbs: OpenStudyDatabase[] = [];

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  tempTracker.cleanup();
});

function setupDb() {
  const baseDir = tempTracker.create();
  const env = createValidLocalEnv(baseDir);
  const config = loadInstanceConfig(env);
  const database = openDatabase({ dataDir: config.dataDir });
  openDbs.push(database);
  migrateDatabase(database);
  const now = new Date();
  database.db
    .insert(user)
    .values({
      id: "user-1",
      name: "Alice",
      email: "alice@example.com",
      emailVerified: true,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const seed = ensureUserCollectionSeeded(database, "user-1");
  const sessionId = crypto.randomUUID();
  database.db
    .insert(session)
    .values({
      id: sessionId,
      token: crypto.randomUUID(),
      userId: "user-1",
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1_000),
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const viewer: MediaViewer = { userId: "user-1", sessionId };
  return { config, database, seed, viewer };
}

describe("apps/web note-type-service", () => {
  test("creates, updates with orphan confirmation & deck override, deletes unreferenced built-ins without re-seeding, and blocks deleting referenced Note Types", async () => {
    const { config, database, seed, viewer } = setupDb();

    // 1. Delete an unreferenced built-in Note Type -> must stay deleted on subsequent overview loads!
    const delBuiltIn = deleteCollectionNoteType(collectionOf(database, "user-1"), {
      noteTypeId: seed.standardNoteTypeIds.basic_type_in,
    });
    expect(delBuiltIn.ok).toBe(true);

    const overviewAfterDel = getUserCollectionOverview(collectionOf(database, "user-1"));
    expect(overviewAfterDel.ok).toBe(true);
    if (!overviewAfterDel.ok) return;
    expect(
      overviewAfterDel.data.noteTypes.some(
        (nt) =>
          nt.id === seed.standardNoteTypeIds.basic_type_in || nt.builtInKind === "basic_type_in",
      ),
    ).toBe(false);

    // 2. Create a custom Note Type
    const createdNt = createCollectionNoteType(collectionOf(database, "user-1"), {
      name: "Vocabulary",
      kind: "standard",
      css: ".card { font-size: 22px; }",
      fields: [
        {
          id: "f-term",
          name: "Term",
          kind: "rich_text",
          ordinal: 0,
          sticky: false,
          rtl: false,
          isSortField: true,
        },
        {
          id: "f-def",
          name: "Definition",
          kind: "rich_text",
          ordinal: 1,
          sticky: false,
          rtl: false,
        },
      ],
      cardTemplates: [
        {
          id: "tpl-recog",
          name: "Recognition",
          ordinal: 0,
          frontTemplate: "{{Term}}",
          backTemplate: "{{FrontSide}}<hr id=answer>{{Definition}}",
          deckOverrideId: null,
        },
      ],
    });
    expect(createdNt.ok).toBe(true);
    if (!createdNt.ok) return;
    const vocabNtId = createdNt.data.noteTypeId;

    // 3. Create a Note of this custom Note Type
    const createdNote = await createCollectionNote(collectionOf(database, "user-1"), {
      noteTypeId: vocabNtId,
      deckId: seed.defaultDeckId,
      fields: { Term: "ubiquitous", Definition: "present everywhere" },
      tags: ["gre"],
    });
    expect(createdNote.ok).toBe(true);
    if (!createdNote.ok) return;

    // 4. Attempting to delete while referenced by an active Note -> blocked (422)
    const delActive = deleteCollectionNoteType(collectionOf(database, "user-1"), {
      noteTypeId: vocabNtId,
    });
    expect(delActive.ok).toBe(false);
    if (!delActive.ok) {
      expect(delActive.status).toBe(422);
    }

    // 5. Add a 2nd template with a Home Deck override
    const deckRes = createCollectionDeck(collectionOf(database, "user-1"), { name: "Production" });
    expect(deckRes.ok).toBe(true);
    if (!deckRes.ok) return;

    const addTplRes = updateCollectionNoteType(collectionOf(database, "user-1"), {
      noteTypeId: vocabNtId,
      cardTemplates: [
        {
          id: "tpl-recog",
          name: "Recognition",
          ordinal: 0,
          frontTemplate: "{{Term}}",
          backTemplate: "{{FrontSide}}<hr id=answer>{{Definition}}",
          deckOverrideId: null,
        },
        {
          id: "tpl-prod",
          name: "Production",
          ordinal: 1,
          frontTemplate: "{{Definition}}",
          backTemplate: "{{FrontSide}}<hr id=answer>{{Term}}",
          deckOverrideId: deckRes.data.deckId,
        },
      ],
    });
    expect(addTplRes.ok).toBe(true);

    // 6. Overview reflects activeNoteCount=1, activeCardCount=2, and sampleNotes
    const overviewRes = getUserNoteTypesOverview(
      collectionOf(database, viewer.userId),
      mediaSigning(config, viewer),
    );
    expect(overviewRes.ok).toBe(true);
    if (!overviewRes.ok) return;
    expect(overviewRes.data.usageByNoteTypeId[vocabNtId]?.activeNoteCount).toBe(1);
    expect(overviewRes.data.usageByNoteTypeId[vocabNtId]?.activeCardCount).toBe(2);
    expect(overviewRes.data.usageByNoteTypeId[vocabNtId]?.sampleNotes).toHaveLength(1);

    // 7. Unconfirmed removal of 2nd template returns 409 ORPHAN_CONFIRMATION_REQUIRED
    const unconfirmed = updateCollectionNoteType(collectionOf(database, "user-1"), {
      noteTypeId: vocabNtId,
      cardTemplates: [
        {
          id: "tpl-recog",
          name: "Recognition",
          ordinal: 0,
          frontTemplate: "{{Term}}",
          backTemplate: "{{FrontSide}}<hr id=answer>{{Definition}}",
          deckOverrideId: null,
        },
      ],
    });
    expect(unconfirmed.ok).toBe(false);
    if (!unconfirmed.ok) {
      expect(unconfirmed.status).toBe(409);
      expect(unconfirmed.code).toBe("ORPHAN_CONFIRMATION_REQUIRED");
      expect(unconfirmed.impact?.affectedCount).toBe(1);
    }

    // Confirm removal succeeds
    const confirmed = updateCollectionNoteType(collectionOf(database, "user-1"), {
      noteTypeId: vocabNtId,
      cardTemplates: [
        {
          id: "tpl-recog",
          name: "Recognition",
          ordinal: 0,
          frontTemplate: "{{Term}}",
          backTemplate: "{{FrontSide}}<hr id=answer>{{Definition}}",
          deckOverrideId: null,
        },
      ],
      confirmOrphanCards: true,
    });
    expect(confirmed.ok).toBe(true);

    // 8. Even after trashing the Note, deleting the Note Type is STILL blocked (422)
    expect(
      trashCollectionNote(collectionOf(database, "user-1"), { noteId: createdNote.data.noteId }).ok,
    ).toBe(true);
    const delTrashed = deleteCollectionNoteType(collectionOf(database, "user-1"), {
      noteTypeId: vocabNtId,
    });
    expect(delTrashed.ok).toBe(false);
    if (!delTrashed.ok) {
      expect(delTrashed.status).toBe(422);
    }
  });

  test("signs static template Media Assets in both Note Types overview and Active Review", async () => {
    const { config, database, seed, viewer } = setupDb();

    const pngUpload = await uploadCollectionMediaAsset(
      collectionOf(database, viewer.userId),
      config.limits,
      mediaSigning(config, viewer),
      {
        originalFilename: "crest.png",
        mimeType: "image/png",
        bytes: createTestPngBytes(8, 8),
        isStaticTemplateAsset: true,
      },
    );
    expect(pngUpload.ok).toBe(true);
    if (!pngUpload.ok) return;

    const fontUpload = await uploadCollectionMediaAsset(
      collectionOf(database, viewer.userId),
      config.limits,
      mediaSigning(config, viewer),
      {
        originalFilename: "custom-card-font.ttf",
        mimeType: "font/ttf",
        bytes: createTestTrueTypeFontBytes("OpenStudyCustom"),
        isStaticTemplateAsset: true,
      },
    );
    expect(fontUpload.ok).toBe(true);
    if (!fontUpload.ok) return;

    const basicId = seed.standardNoteTypeIds.basic;
    const updateRes = updateCollectionNoteType(collectionOf(database, "user-1"), {
      noteTypeId: basicId,
      css: [
        `@font-face { font-family: "OpenStudyCustom"; src: url("${fontUpload.data.uri}"); }`,
        `.card { font-family: "OpenStudyCustom", sans-serif; background-image: url("${pngUpload.data.uri}"); }`,
      ].join("\n"),
    });
    expect(updateRes.ok).toBe(true);

    // Overview lists static template assets with signed capability URLs and MIME types
    const overviewRes = getUserNoteTypesOverview(
      collectionOf(database, viewer.userId),
      mediaSigning(config, viewer),
    );
    expect(overviewRes.ok).toBe(true);
    if (!overviewRes.ok) return;
    expect(overviewRes.data.staticMediaAssets.map((a) => a.id)).toContain(
      pngUpload.data.mediaAsset.id,
    );
    expect(overviewRes.data.staticMediaAssets.map((a) => a.id)).toContain(
      fontUpload.data.mediaAsset.id,
    );
    expect(overviewRes.data.mediaUrls[pngUpload.data.mediaAsset.id]).toContain("/api/media/");
    expect(overviewRes.data.mediaUrls[fontUpload.data.mediaAsset.id]).toContain("/api/media/");
    expect(overviewRes.data.mediaMimeTypes[pngUpload.data.mediaAsset.id]).toBe("image/png");
    expect(overviewRes.data.mediaMimeTypes[fontUpload.data.mediaAsset.id]).toBe("font/ttf");

    // Active Review ALSO signs static template Media Assets referenced in Note Type CSS!
    const noteRes = await createCollectionNote(collectionOf(database, "user-1"), {
      noteTypeId: basicId,
      deckId: seed.defaultDeckId,
      fields: { Front: "Styled Question", Back: "Styled Answer" },
      tags: [],
    });
    expect(noteRes.ok).toBe(true);

    const studyRes = await getStudySession(
      collectionOf(database, "user-1"),
      { deckId: seed.defaultDeckId },
      mediaSigning(config, viewer),
    );
    expect(studyRes.ok).toBe(true);
    if (!studyRes.ok) return;
    expect(studyRes.data.card?.mediaUrls[pngUpload.data.mediaAsset.id]).toContain("/api/media/");
    expect(studyRes.data.card?.mediaUrls[fontUpload.data.mediaAsset.id]).toContain("/api/media/");
  });
});
