import { afterEach, describe, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  loadCardReviewHistory,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import {
  executeUserBrowserBulkAction,
  previewUserBrowserChangeNoteType,
  previewUserBrowserFindReplace,
} from "./browser-bulk-service";
import { queryUserCollectionBrowser } from "./browser-service";
import { createCollectionDeck, createCollectionNote } from "./collection-service";
import { applyStudyCardAction, rateStudyCard, undoStudyAction } from "./study/actions";
import { collectionOf, createTempDirTracker } from "./test-helpers";

const tempTracker = createTempDirTracker("openstudy-web-bulk-");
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
      id: "user-bulk-1",
      name: "Bulk Learner",
      email: "bulk-learner@openstudy.test",
      emailVerified: true,
      role: "user",
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })
    .run();
  const seed = ensureUserCollectionSeeded(db, "user-bulk-1", { timezone: "UTC", now });
  return { db, seed, now };
}

describe("apps/web manual study actions & browser-bulk-service (#55)", () => {
  test("Active Review set_due_date and reset_card log manual Reviews and undo via soft-retraction", async () => {
    const { db, seed, now } = setupDb();
    const noteRes = await createCollectionNote(collectionOf(db, "user-bulk-1"), {
      noteTypeId: seed.builtInNoteTypeIds.basic,
      deckId: seed.defaultDeckId,
      fields: { Front: "Enzyme", Back: "Biological catalyst" },
      tags: ["bio"],
    });
    expect(noteRes.ok).toBe(true);
    if (!noteRes.ok) throw new Error(noteRes.error);
    const cardId = noteRes.data.generatedCards[0]?.id ?? "";
    expect(cardId).not.toBe("");

    // Rate card once so it has historical Review + FSRS state
    const rated = await rateStudyCard(collectionOf(db, "user-bulk-1"), {
      deckId: seed.defaultDeckId,
      cardId,
      rating: 4, // Easy -> graduates to review
      durationMs: 2100,
      now,
    });
    expect(rated.ok).toBe(true);
    if (!rated.ok) throw new Error(rated.error);
    const originalDueDay = rated.data.nextScheduling.dueDay;

    // 1. Apply Active Review Set Due Date (offset 6, updateInterval: true)
    const setDue = await applyStudyCardAction(collectionOf(db, "user-bulk-1"), {
      deckId: seed.defaultDeckId,
      cardId,
      action: "set_due_date",
      setDueDate: { minOffsetDays: 6, maxOffsetDays: 6, updateInterval: true },
      now: now + 5000,
    });
    expect(setDue.ok).toBe(true);
    if (!setDue.ok) throw new Error(setDue.error);
    expect(setDue.data.undoEntry.action.kind).toBe("review");

    // Undo Set Due Date -> soft-retracts manual Review & restores previous dueDay
    const undoneSetDue = await undoStudyAction(collectionOf(db, "user-bulk-1"), {
      deckId: seed.defaultDeckId,
      entry: setDue.data.undoEntry,
      now: now + 6000,
    });
    expect(undoneSetDue.ok).toBe(true);
    const history1 = loadCardReviewHistory(db, seed.collectionId, cardId);
    expect(history1.some((r) => r.kind === "manual" && r.undoneAt === now + 6000)).toBe(true);

    const browserAfterUndoDue = queryUserCollectionBrowser(collectionOf(db, "user-bulk-1"), {
      mode: "cards",
      query: "",
      now: now + 6000,
    });
    expect(browserAfterUndoDue.ok).toBe(true);
    if (browserAfterUndoDue.ok) {
      expect(browserAfterUndoDue.data.cards[0]?.dueDay).toBe(originalDueDay);
    }

    // 2. Apply Active Review Reset Card (resetCounts: true)
    const resetRes = await applyStudyCardAction(collectionOf(db, "user-bulk-1"), {
      deckId: seed.defaultDeckId,
      cardId,
      action: "reset_card",
      resetCard: { restoreNewPosition: true, resetCounts: true },
      now: now + 7000,
    });
    expect(resetRes.ok).toBe(true);
    if (!resetRes.ok) throw new Error(resetRes.error);
    expect(resetRes.data.undoEntry.action.kind).toBe("review");

    const browserAfterReset = queryUserCollectionBrowser(collectionOf(db, "user-bulk-1"), {
      mode: "cards",
      query: "",
      now: now + 7000,
    });
    expect(browserAfterReset.ok).toBe(true);
    if (browserAfterReset.ok) {
      expect(browserAfterReset.data.cards[0]?.state).toBe("new");
      expect(browserAfterReset.data.cards[0]?.reps).toBe(0);
    }

    // Undo Reset Card -> restores review state & reps while preserving all historical Reviews
    const undoneReset = await undoStudyAction(collectionOf(db, "user-bulk-1"), {
      deckId: seed.defaultDeckId,
      entry: resetRes.data.undoEntry,
      now: now + 8000,
    });
    expect(undoneReset.ok).toBe(true);

    const browserAfterUndoReset = queryUserCollectionBrowser(collectionOf(db, "user-bulk-1"), {
      mode: "cards",
      query: "",
      now: now + 8000,
    });
    expect(browserAfterUndoReset.ok).toBe(true);
    if (browserAfterUndoReset.ok) {
      expect(browserAfterUndoReset.data.cards[0]?.state).toBe("review");
      expect(browserAfterUndoReset.data.cards[0]?.reps).toBe(1);
    }
  });

  test("executes Cards-mode and Notes-mode Browser bulk actions end-to-end including previews", async () => {
    const { db, seed, now } = setupDb();

    const targetDeck = createCollectionDeck(collectionOf(db, "user-bulk-1"), {
      name: "Moved Deck",
      parentDeckId: null,
      presetId: seed.defaultPresetId,
    });
    expect(targetDeck.ok).toBe(true);
    if (!targetDeck.ok) throw new Error(targetDeck.error);

    const noteRes = await createCollectionNote(collectionOf(db, "user-bulk-1"), {
      noteTypeId: seed.builtInNoteTypeIds.basic_reversed,
      deckId: seed.defaultDeckId,
      fields: { Front: "Alpha term", Back: "Alpha meaning" },
      tags: ["initial"],
    });
    expect(noteRes.ok).toBe(true);
    if (!noteRes.ok) throw new Error(noteRes.error);
    const noteId = noteRes.data.noteId;
    const cardIds = noteRes.data.generatedCards.map((c) => c.id);
    expect(cardIds.length).toBe(2);

    // Cards-mode: Update tags (resolves cardIds -> unique noteIds)
    const tagRes = executeUserBrowserBulkAction(collectionOf(db, "user-bulk-1"), {
      action: "update_tags",
      mode: "cards",
      ids: cardIds,
      addTags: ["added-tag"],
      removeTags: ["initial"],
      now,
    });
    expect(tagRes.ok).toBe(true);
    if (tagRes.ok) {
      expect(tagRes.data.affectedNoteCount).toBe(1);
    }

    // Notes-mode: Change Home Deck (resolves noteIds -> active cardIds)
    const moveRes = executeUserBrowserBulkAction(collectionOf(db, "user-bulk-1"), {
      action: "change_home_deck",
      mode: "notes",
      ids: [noteId],
      targetDeckId: targetDeck.data.deckId,
      now,
    });
    expect(moveRes.ok).toBe(true);
    if (moveRes.ok) {
      expect(moveRes.data.affectedCardCount).toBe(2);
    }

    // Notes-mode: Find & Replace preview + execute
    const frPreview = previewUserBrowserFindReplace(collectionOf(db, "user-bulk-1"), {
      noteIds: [noteId],
      find: "Alpha",
      replace: "Omega",
      fieldName: null,
      useRegex: false,
      caseSensitive: true,
    });
    expect(frPreview.ok).toBe(true);
    if (frPreview.ok && frPreview.data.ok) {
      expect(frPreview.data.totalMatchCount).toBe(2);
    }

    const frExec = executeUserBrowserBulkAction(collectionOf(db, "user-bulk-1"), {
      action: "find_replace",
      noteIds: [noteId],
      find: "Alpha",
      replace: "Omega",
      fieldName: null,
      useRegex: false,
      caseSensitive: true,
      now,
    });
    expect(frExec.ok).toBe(true);

    // Notes-mode: Change Note Type preview (Basic Reversed -> Basic orphans 1 Card)
    const ntPreview = previewUserBrowserChangeNoteType(collectionOf(db, "user-bulk-1"), {
      noteIds: [noteId],
      targetNoteTypeId: seed.builtInNoteTypeIds.basic,
      fieldMapping: { Front: "Front", Back: "Back" },
      templateMapping: {},
    });
    expect(ntPreview.ok).toBe(true);
    if (ntPreview.ok && ntPreview.data.compatible) {
      expect(ntPreview.data.orphanedCardCount).toBe(2); // unmapped -> both orphan until mapped
    }
  });
});
