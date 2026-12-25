import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureUserCollectionSeeded,
  loadCardReviewHistory,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import { DEFAULT_DECK_PRESET_CONFIG } from "@openstudy/domain";
import {
  createCollectionDeck,
  createCollectionNote,
  getUserCollectionOverview,
  patchCollectionDeck,
  updateCollectionPreferences,
} from "./collection-service";
import {
  applyPresetToCollectionSubdecks,
  createCollectionDeckPreset,
  deleteCollectionDeckPreset,
  previewCollectionDeckPresetReschedule,
  rescheduleCollectionDeckPresetCards,
  updateCollectionDeckPreset,
} from "./deck-preset-service";
import { rateStudyCard } from "./study-service";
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
  const dir = mkdtempSync(join(tmpdir(), "openstudy-preset-svc-"));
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
  return ensureUserCollectionSeeded(db, id, { timezone: "UTC" });
}

describe("deck-preset-service", () => {
  it("supports Deck Preset CRUD, default-preset delete guard, subdeck preset inheritance, apply-to-subdecks, and per-Deck overrides", () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");

    // 1. Create custom Deck Preset with Easy Days and ascending_intervals
    const created = createCollectionDeckPreset(collectionOf(db, "u1"), {
      name: "Exam Intensive",
      config: {
        ...DEFAULT_DECK_PRESET_CONFIG,
        desiredRetention: 0.94,
        reviewSortOrder: "ascending_intervals",
        easyDays: { sun: 0.5, mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 0 },
      },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.error);
    const customPresetId = created.data.presetId;

    // 2. Create parent Deck on custom preset, then create child Deck WITHOUT presetId -> inherits parent's presetId!
    const parentDeck = createCollectionDeck(collectionOf(db, "u1"), {
      id: "d-parent",
      name: "Medicine",
      parentDeckId: null,
      presetId: customPresetId,
    });
    expect(parentDeck.ok).toBe(true);

    const childDeck = createCollectionDeck(collectionOf(db, "u1"), {
      id: "d-child",
      name: "Cardiology",
      parentDeckId: "d-parent",
    });
    expect(childDeck.ok).toBe(true);

    const overviewAfterCreate = getUserCollectionOverview(collectionOf(db, "u1"));
    expect(overviewAfterCreate.ok).toBe(true);
    if (!overviewAfterCreate.ok) throw new Error(overviewAfterCreate.error);
    const childRow = overviewAfterCreate.data.decks.find((d) => d.id === "d-child");
    expect(childRow?.presetId).toBe(customPresetId);

    // 3. Update per-Deck overrides (today-only limits + desiredRetention)
    const updateDeckRes = patchCollectionDeck(collectionOf(db, "u1"), {
      deckId: "d-child",
      presetId: seed.defaultPresetId,
      overrides: {
        desiredRetention: 0.95,
        dailyLimits: { newPerDay: 40, reviewsPerDay: 250, studyDay: "2026-06-15" },
      },
    });
    expect(updateDeckRes.ok).toBe(true);

    // 4. Apply customPresetId to d-parent subtree -> d-child switches back to customPresetId
    const applySubtree = applyPresetToCollectionSubdecks(collectionOf(db, "u1"), {
      deckId: "d-parent",
      presetId: customPresetId,
    });
    expect(applySubtree.ok).toBe(true);
    if (!applySubtree.ok) throw new Error(applySubtree.error);
    expect(new Set(applySubtree.data.updatedDeckIds)).toEqual(new Set(["d-parent", "d-child"]));

    // 5. Block deleting Default preset
    const delDefault = deleteCollectionDeckPreset(collectionOf(db, "u1"), {
      presetId: seed.defaultPresetId,
    });
    expect(delDefault.ok).toBe(false);
    if (!delDefault.ok) {
      expect(delDefault.code).toBe("INVARIANT_VIOLATION");
    }

    // 6. Delete non-default preset -> reassigns d-parent & d-child to Default preset
    const delCustom = deleteCollectionDeckPreset(collectionOf(db, "u1"), {
      presetId: customPresetId,
    });
    expect(delCustom.ok).toBe(true);

    const finalOverview = getUserCollectionOverview(collectionOf(db, "u1"));
    expect(finalOverview.ok).toBe(true);
    if (!finalOverview.ok) throw new Error(finalOverview.error);
    expect(finalOverview.data.decks.find((d) => d.id === "d-parent")?.presetId).toBe(
      seed.defaultPresetId,
    );
    expect(finalOverview.data.decks.find((d) => d.id === "d-child")?.presetId).toBe(
      seed.defaultPresetId,
    );
    expect(finalOverview.data.decks.find((d) => d.id === "d-child")?.overrides).toEqual({
      desiredRetention: 0.95,
      dailyLimits: { newPerDay: 40, reviewsPerDay: 250, studyDay: "2026-06-15" },
    });
  });

  it("previews and applies opt-in bulk reschedule without auto-rescheduling on preset save, and reflects Study Day rollover changes", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");
    const reviewTime = Date.UTC(2026, 5, 10, 12, 0, 0); // 2026-06-10 12:00 UTC

    // Create a note and graduate its card to review via Easy rating
    const noteRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.builtInNoteTypeIds.basic,
      deckId: seed.defaultDeckId,
      fields: { Front: "Capital of Japan", Back: "Tokyo" },
      tags: ["geo"],
    });
    expect(noteRes.ok).toBe(true);
    if (!noteRes.ok) throw new Error(noteRes.error);
    const cardId = noteRes.data.generatedCards[0]?.id;
    if (!cardId) throw new Error("Card missing");

    const rated = await rateStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      rating: 4, // Easy -> graduates to review with multi-day interval
      durationMs: 2500,
      now: reviewTime,
    });
    expect(rated.ok).toBe(true);
    if (!rated.ok) throw new Error(rated.error);
    const originalDueDay = rated.data.nextScheduling.dueDay;
    expect(originalDueDay).not.toBeNull();

    // Update Default preset to max interval 1 & retention 0.99 (extreme so card MUST move)
    const updatedPreset = updateCollectionDeckPreset(collectionOf(db, "u1"), {
      presetId: seed.defaultPresetId,
      config: {
        ...DEFAULT_DECK_PRESET_CONFIG,
        desiredRetention: 0.99,
        maximumInterval: 1,
      },
    });
    expect(updatedPreset.ok).toBe(true);

    // No rescheduled review logged yet!
    const historyBefore = loadCardReviewHistory(db, seed.collectionId, cardId);
    expect(historyBefore.filter((r) => r.kind === "rescheduled")).toHaveLength(0);

    // Preview reschedule
    const previewRes = previewCollectionDeckPresetReschedule(collectionOf(db, "u1"), {
      presetId: seed.defaultPresetId,
      mode: "memory_state",
      now: reviewTime,
    });
    expect(previewRes.ok).toBe(true);
    if (!previewRes.ok) throw new Error(previewRes.error);
    expect(previewRes.data.affectedCount).toBe(1);

    // Apply reschedule
    const applyRes = rescheduleCollectionDeckPresetCards(collectionOf(db, "u1"), {
      presetId: seed.defaultPresetId,
      mode: "memory_state",
      now: reviewTime,
    });
    expect(applyRes.ok).toBe(true);
    if (!applyRes.ok) throw new Error(applyRes.error);
    expect(applyRes.data.affectedCardIds).toEqual([cardId]);

    const historyAfter = loadCardReviewHistory(db, seed.collectionId, cardId);
    expect(historyAfter.filter((r) => r.kind === "rescheduled")).toHaveLength(1);

    // Updating Study Day timezone & dayRolloverHour immediately changes overview.studyDay
    const prefRes = updateCollectionPreferences(collectionOf(db, "u1"), {
      timezone: "America/Los_Angeles",
      dayRolloverHour: 6,
    });
    expect(prefRes.ok).toBe(true);
    // 2026-06-15 12:00 UTC = 2026-06-15 05:00 PDT -> BEFORE 06:00 rollover => Study Day 2026-06-14!
    const overviewBeforeRollover = getUserCollectionOverview(
      collectionOf(db, "u1"),
      Date.UTC(2026, 5, 15, 12, 0, 0),
    );
    expect(overviewBeforeRollover.ok).toBe(true);
    if (overviewBeforeRollover.ok) {
      expect(overviewBeforeRollover.data.studyDay).toBe("2026-06-14");
    }
    // 2026-06-15 14:00 UTC = 2026-06-15 07:00 PDT -> AFTER 06:00 rollover => Study Day 2026-06-15!
    const overviewAfterRollover = getUserCollectionOverview(
      collectionOf(db, "u1"),
      Date.UTC(2026, 5, 15, 14, 0, 0),
    );
    expect(overviewAfterRollover.ok).toBe(true);
    if (overviewAfterRollover.ok) {
      expect(overviewAfterRollover.data.studyDay).toBe("2026-06-15");
    }
  });
});
