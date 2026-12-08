import { afterEach, describe, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import { queryUserCollectionBrowser } from "./browser-service";
import {
  createCollectionDeck,
  createCollectionNote,
  updateCollectionPreferences,
} from "./collection-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";

const tempTracker = createTempDirTracker("openstudy-web-browser-");
const openDbs: OpenStudyDatabase[] = [];

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  tempTracker.cleanup();
});

function setupDb() {
  const dataDir = tempTracker.create();
  const db = openDatabase({ dataDir });
  openDbs.push(db);
  migrateDatabase(db);
  const now = Date.UTC(2026, 6, 10, 12, 0, 0);
  db.db
    .insert(user)
    .values({
      id: "user-browser-1",
      name: "Browser User",
      email: "browser@openstudy.test",
      emailVerified: true,
      role: "user",
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })
    .run();
  const seed = ensureUserCollectionSeeded(db, "user-browser-1", { timezone: "UTC", now });
  return { db, seed, now };
}

describe("apps/web browser-service", () => {
  test("queries Cards & Notes through structured search, rejects invalid queries with diagnostics, and persists Browser column & sort preferences", async () => {
    const { db, seed, now } = setupDb();

    const deckRes = createCollectionDeck(collectionOf(db, "user-browser-1"), {
      name: "Biology",
      parentDeckId: null,
      presetId: seed.defaultPresetId,
    });
    expect(deckRes.ok).toBe(true);
    if (!deckRes.ok) throw new Error(deckRes.error);

    const noteRes = await createCollectionNote(collectionOf(db, "user-browser-1"), {
      noteTypeId: seed.standardNoteTypeIds.basic_reversed,
      deckId: deckRes.data.deckId,
      fields: {
        Front: "<b>Mitochondria</b>",
        Back: "ATP production",
      },
      tags: ["science::cells"],
    });
    expect(noteRes.ok).toBe(true);

    // Query Cards mode with structured query
    const cardsResult = queryUserCollectionBrowser(collectionOf(db, "user-browser-1"), {
      mode: "cards",
      query: "deck:Biology tag:science mito",
      now,
    });
    expect(cardsResult.ok).toBe(true);
    if (!cardsResult.ok) throw new Error(cardsResult.error);
    expect(cardsResult.data.valid).toBe(true);
    expect(cardsResult.data.cards).toHaveLength(2);
    expect(cardsResult.data.chips).toHaveLength(3);

    // Switch to Notes mode preserving query -> 1 Note with 2 Cards
    const notesResult = queryUserCollectionBrowser(collectionOf(db, "user-browser-1"), {
      mode: "notes",
      query: "deck:Biology tag:science mito",
      now,
    });
    expect(notesResult.ok).toBe(true);
    if (!notesResult.ok) throw new Error(notesResult.error);
    expect(notesResult.data.notes).toHaveLength(1);
    expect(notesResult.data.notes[0]?.cardCount).toBe(2);

    // Reject flag: with inline diagnostic
    const badResult = queryUserCollectionBrowser(collectionOf(db, "user-browser-1"), {
      mode: "cards",
      query: "flag:1",
      now,
    });
    expect(badResult.ok).toBe(true);
    if (!badResult.ok) throw new Error(badResult.error);
    expect(badResult.data.valid).toBe(false);
    expect(badResult.data.diagnostics[0]?.code).toBe("UNSUPPORTED_FLAG_TOKEN");

    // Persist Browser column visibility and sort order via updateCollectionPreferences
    const prefUpdate = updateCollectionPreferences(collectionOf(db, "user-browser-1"), {
      uiPreferences: {
        browser: {
          cardsVisibleColumns: ["sortField", "homeDeck", "difficulty", "retrievability"],
          cardsSortBy: "homeDeck",
          cardsSortDirection: "desc",
          inspectorPosition: "bottom",
        },
      },
    });
    expect(prefUpdate.ok).toBe(true);
    if (!prefUpdate.ok) throw new Error(prefUpdate.error);
    expect(prefUpdate.data.collection.uiPreferences.browser.cardsVisibleColumns).toEqual([
      "sortField",
      "homeDeck",
      "difficulty",
      "retrievability",
    ]);
    expect(prefUpdate.data.collection.uiPreferences.browser.cardsSortBy).toBe("homeDeck");
    expect(prefUpdate.data.collection.uiPreferences.browser.cardsSortDirection).toBe("desc");

    // Subsequent browser query uses persisted sort defaults automatically
    const afterPref = queryUserCollectionBrowser(collectionOf(db, "user-browser-1"), {
      mode: "cards",
      query: "",
      now,
    });
    expect(afterPref.ok).toBe(true);
    if (!afterPref.ok) throw new Error(afterPref.error);
    expect(afterPref.data.sortBy).toBe("homeDeck");
    expect(afterPref.data.sortDirection).toBe("desc");
    expect(afterPref.data.preferences.inspectorPosition).toBe("bottom");
  });
});
