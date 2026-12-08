import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionOverview,
  loadCardReviewHistory,
  loadCardStudyDetail,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import { createInitialSchedulingState, DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { createCollectionDeck, createCollectionNote } from "./collection-service";
import {
  createCollectionFilteredDeck,
  deleteCollectionFilteredDeck,
  emptyCollectionFilteredDeck,
  previewCollectionFilteredDeck,
  rebuildCollectionFilteredDeck,
  updateCollectionFilteredDeck,
} from "./filtered-deck-service";
import { getStudySession, rateStudyCard, revealStudyCard, undoStudyAction } from "./study-service";
import { collectionOf } from "./test-helpers";

const tempDirs: string[] = [];
const BASE_NOW = Date.UTC(2026, 6, 10, 12, 0, 0); // 2026-07-10T12:00:00Z

function setupTestEnv(): {
  readonly db: OpenStudyDatabase;
  readonly userId: string;
  readonly collectionId: string;
  readonly defaultDeckId: string;
  readonly basicNoteTypeId: string;
  readonly basicReversedNoteTypeId: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-web-fd-test-"));
  tempDirs.push(dir);
  const db = openDatabase({ dataDir: dir });
  migrateDatabase(db);

  const userId = "user-web-fd-1";
  const nowDate = new Date(BASE_NOW);
  db.db
    .insert(user)
    .values({
      id: userId,
      name: "Web FD Tester",
      email: "webfd@example.com",
      emailVerified: true,
      role: "user",
      createdAt: nowDate,
      updatedAt: nowDate,
    })
    .run();

  const seeded = ensureUserCollectionSeeded(db, userId, {
    now: BASE_NOW,
    timezone: "UTC",
  });

  const overview = getCollectionOverview(db, seeded.collectionId, { now: BASE_NOW });
  const basic = overview?.noteTypes.find((nt) => nt.builtInKind === "basic");
  const reversed = overview?.noteTypes.find((nt) => nt.builtInKind === "basic_reversed");
  if (!basic || !reversed) {
    throw new Error("Expected built-in Basic and Basic Reversed Note Types");
  }

  return {
    db,
    userId,
    collectionId: seeded.collectionId,
    defaultDeckId: seeded.defaultDeckId,
    basicNoteTypeId: basic.id,
    basicReversedNoteTypeId: reversed.id,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("apps/web Filtered Deck service & Active Review execution", () => {
  test("creates, previews, studies in Reschedule mode with Home Deck preset + Sibling burial + return + Undo, then rebuilds/empties/deletes", async () => {
    const { db, userId, collectionId, basicReversedNoteTypeId } = setupTestEnv();
    try {
      const deckRes = createCollectionDeck(collectionOf(db, userId), { name: "Biology" });
      expect(deckRes.ok).toBe(true);
      if (!deckRes.ok) throw new Error("Expected Deck");
      const bioDeckId = deckRes.data.deckId;

      // Add a 2-card Basic Reversed note in Biology -> Card 1 & Card 2 (Siblings)
      const noteRes = await createCollectionNote(collectionOf(db, userId), {
        noteTypeId: basicReversedNoteTypeId,
        deckId: bioDeckId,
        fields: { Front: "ATP", Back: "Adenosine triphosphate" },
        tags: ["bio"],
      });
      expect(noteRes.ok).toBe(true);
      if (!noteRes.ok) throw new Error("Expected Note");
      const card1Id = noteRes.data.generatedCards[0]?.id;
      const card2Id = noteRes.data.generatedCards[1]?.id;
      if (!card1Id || !card2Id) throw new Error("Expected 2 sibling Cards");

      // Preview matches both cards (limit 1 selects 1)
      const preview = previewCollectionFilteredDeck(collectionOf(db, userId), {
        filters: [{ search: "deck:Biology", limit: 1, order: "order_added" }],
        now: BASE_NOW,
      });
      expect(preview.ok).toBe(true);
      if (!preview.ok) throw new Error("Expected preview");
      expect(preview.data.totalSelectedCount).toBe(1);

      // Create Reschedule Filtered Deck pulling only Card 1 (Card 2 stays in Home Deck as eligible Sibling!)
      const fdRes = createCollectionFilteredDeck(collectionOf(db, userId), {
        name: "Bio Focus",
        filters: [{ search: "deck:Biology", limit: 1, order: "order_added" }],
        reschedule: true,
        now: BASE_NOW,
      });
      expect(fdRes.ok).toBe(true);
      if (!fdRes.ok) throw new Error("Expected Filtered Deck");
      const fdId = fdRes.data.filteredDeckId;

      // Smart Study tab resume prioritizes last active Filtered Deck
      const resumed = await getStudySession(collectionOf(db, userId), {
        lastActiveTarget: { kind: "filtered_deck", filteredDeckId: fdId },
        now: BASE_NOW,
      });
      expect(resumed.ok).toBe(true);
      if (!resumed.ok) throw new Error("Expected resumed session");
      expect(resumed.data.scope).toBe("filtered_deck");
      expect(resumed.data.filteredDeckId).toBe(fdId);
      expect(resumed.data.filteredDeckMode).toBe("reschedule");
      expect(resumed.data.card?.cardId).toBe(card1Id);

      // Reveal & rate Easy (4) -> graduates immediately, returns Card 1 to Home Deck, buries Sibling Card 2!
      const revRes = await revealStudyCard(collectionOf(db, userId), {
        filteredDeckId: fdId,
        cardId: card1Id,
        now: BASE_NOW + 1000,
      });
      expect(revRes.ok).toBe(true);
      if (!revRes.ok) throw new Error("Expected reveal");
      expect(revRes.data.ratingPreviews[4].intervalKind).toBe("interday");

      const rateRes = await rateStudyCard(collectionOf(db, userId), {
        filteredDeckId: fdId,
        cardId: card1Id,
        rating: 4,
        durationMs: 2500,
        now: BASE_NOW + 2000,
      });
      expect(rateRes.ok).toBe(true);
      if (!rateRes.ok) throw new Error("Expected rate");
      expect(rateRes.data.nextScheduling.filteredDeckId).toBeNull();
      expect(rateRes.data.nextScheduling.state).toBe("review");
      expect(rateRes.data.buriedSiblingIds).toEqual([card2Id]);
      expect(rateRes.data.nextSession.status).toBe("caught_up");

      // Undo restores Card 1 back into the Filtered Deck and unburies Sibling Card 2!
      const undoRes = await undoStudyAction(collectionOf(db, userId), {
        filteredDeckId: fdId,
        entry: rateRes.data.undoEntry,
        now: BASE_NOW + 3000,
      });
      expect(undoRes.ok).toBe(true);
      if (!undoRes.ok) throw new Error("Expected undo");
      expect(undoRes.data.nextSession.status).toBe("active");
      expect(undoRes.data.nextSession.card?.cardId).toBe(card1Id);

      const sibAfterUndo = loadCardStudyDetail(db, collectionId, card2Id)?.card;
      expect(sibAfterUndo?.scheduling.buriedUntilDay).toBeNull();

      // Update, Rebuild, Empty, Delete lifecycle
      const updRes = updateCollectionFilteredDeck(collectionOf(db, userId), {
        filteredDeckId: fdId,
        name: "Bio Focus Renamed",
        rebuildNow: true,
        now: BASE_NOW + 4000,
      });
      expect(updRes.ok).toBe(true);

      const emptyRes = emptyCollectionFilteredDeck(collectionOf(db, userId), {
        filteredDeckId: fdId,
        now: BASE_NOW + 5000,
      });
      expect(emptyRes.ok).toBe(true);
      if (emptyRes.ok) {
        expect(emptyRes.data.returnedCount).toBe(1);
      }

      const rebRes = rebuildCollectionFilteredDeck(collectionOf(db, userId), {
        filteredDeckId: fdId,
        now: BASE_NOW + 6000,
      });
      expect(rebRes.ok).toBe(true);
      if (rebRes.ok) {
        expect(rebRes.data.pulledCount).toBe(1);
      }

      const delRes = deleteCollectionFilteredDeck(collectionOf(db, userId), {
        filteredDeckId: fdId,
        now: BASE_NOW + 7000,
      });
      expect(delRes.ok).toBe(true);
      const card1Row = loadCardStudyDetail(db, collectionId, card1Id)?.card;
      expect(card1Row?.scheduling.filteredDeckId).toBeNull();
      expect(card1Row?.deckId).toBe(bioDeckId);
    } finally {
      db.close();
    }
  });

  test("studies in Cram mode with configured delays, Easy Exit, kind='cram' Review, zero FSRS/Sibling mutation, and Undo", async () => {
    const { db, userId, collectionId, defaultDeckId, basicNoteTypeId } = setupTestEnv();
    try {
      const noteRes = await createCollectionNote(collectionOf(db, userId), {
        noteTypeId: basicNoteTypeId,
        deckId: defaultDeckId,
        fields: { Front: "Mitochondria", Back: "Powerhouse" },
        tags: ["cram-tag"],
      });
      expect(noteRes.ok).toBe(true);
      if (!noteRes.ok) throw new Error("Expected Note");
      const cardId = noteRes.data.generatedCards[0]?.id;
      if (!cardId) throw new Error("Expected Card");

      // Give Card initialized FSRS review state
      expect(
        executeCollectionCommand(
          db,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-seed-review-state",
            collectionId,
            command: {
              type: "card.update_scheduling",
              payload: {
                id: cardId,
                scheduling: {
                  ...createInitialSchedulingState(0),
                  state: "review",
                  dueDay: "2026-07-25",
                  scheduledDays: 20,
                  stability: 22.5,
                  difficulty: 4.2,
                  reps: 8,
                  lapses: 1,
                  lastReviewAt: BASE_NOW - 5 * 86_400_000,
                  lastReviewStudyDay: "2026-07-05",
                },
              },
            },
          },
          { now: BASE_NOW },
        ).ok,
      ).toBe(true);

      const fdRes = createCollectionFilteredDeck(collectionOf(db, userId), {
        name: "Quick Cram",
        filters: [{ search: "tag:cram-tag", limit: 20, order: "order_due" }],
        reschedule: false,
        cramDelays: { againMinutes: 3, hardMinutes: 8, goodMinutes: 15 },
        now: BASE_NOW,
      });
      expect(fdRes.ok).toBe(true);
      if (!fdRes.ok) throw new Error("Expected Cram Filtered Deck");
      const fdId = fdRes.data.filteredDeckId;

      const revRes = await revealStudyCard(collectionOf(db, userId), {
        filteredDeckId: fdId,
        cardId,
        now: BASE_NOW + 1000,
      });
      expect(revRes.ok).toBe(true);
      if (!revRes.ok) throw new Error("Expected reveal");
      expect(revRes.data.ratingPreviews[1].label).toBe("3m");
      expect(revRes.data.ratingPreviews[2].label).toBe("8m");
      expect(revRes.data.ratingPreviews[3].label).toBe("15m");
      expect(revRes.data.ratingPreviews[4].label).toBe("Exit");
      expect(revRes.data.ratingPreviews[4].intervalKind).toBe("exit");

      // Rate Again (1) -> repeats in 3m, logs kind='cram', leaves FSRS/lapses/dueDay untouched
      const againRes = await rateStudyCard(collectionOf(db, userId), {
        filteredDeckId: fdId,
        cardId,
        rating: 1,
        durationMs: 2000,
        now: BASE_NOW + 2000,
      });
      expect(againRes.ok).toBe(true);
      if (!againRes.ok) throw new Error("Expected cram Again");
      expect(againRes.data.nextScheduling.filteredCramDueAt).toBe(BASE_NOW + 2000 + 3 * 60_000);
      expect(againRes.data.nextScheduling.stability).toBe(22.5);
      expect(againRes.data.nextScheduling.lapses).toBe(1);
      expect(againRes.data.nextScheduling.reps).toBe(8);
      expect(againRes.data.nextScheduling.dueDay).toBe("2026-07-25");
      expect(againRes.data.nextSession.status).toBe("waiting_learning");

      // Rate Easy (4) after 3m -> exits back to Home Deck
      const easyRes = await rateStudyCard(collectionOf(db, userId), {
        filteredDeckId: fdId,
        cardId,
        rating: 4,
        durationMs: 1200,
        now: BASE_NOW + 2000 + 3 * 60_000,
      });
      expect(easyRes.ok).toBe(true);
      if (!easyRes.ok) throw new Error("Expected cram Easy");
      expect(easyRes.data.nextScheduling.filteredDeckId).toBeNull();
      expect(easyRes.data.nextScheduling.filteredCramDueAt).toBeNull();
      expect(easyRes.data.nextScheduling.dueDay).toBe("2026-07-25");

      const history = loadCardReviewHistory(db, collectionId, cardId);
      expect(history).toHaveLength(2);
      expect(history.every((r) => r.kind === "cram")).toBe(true);

      // Undo Easy Exit puts Card back in Cram Filtered Deck
      const undoEasy = await undoStudyAction(collectionOf(db, userId), {
        filteredDeckId: fdId,
        entry: easyRes.data.undoEntry,
        now: BASE_NOW + 2000 + 3 * 60_000 + 1000,
      });
      expect(undoEasy.ok).toBe(true);
      if (!undoEasy.ok) throw new Error("Expected undo");
      expect(undoEasy.data.nextSession.status).toBe("active");
      expect(undoEasy.data.nextSession.card?.cardId).toBe(cardId);
    } finally {
      db.close();
    }
  });
});
