import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  loadCardReviewHistory,
  loadCardStudyDetail,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  storeMediaAsset,
} from "@openstudy/db";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  DOMAIN_COMMAND_SCHEMA_VERSION,
} from "@openstudy/domain";
import type { CollectionContext } from "./collection-context";
import {
  createCollectionDeck,
  createCollectionNote,
  getUserCollectionOverview,
} from "./collection-service";
import { emptyCollectionFilteredDeck } from "./filtered-deck-service";
import {
  applyStudyCardAction,
  getStudyCardInfo,
  getStudySession,
  rateStudyCard,
  revealStudyCard,
  undoStudyAction,
} from "./study-service";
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
  const dir = mkdtempSync(join(tmpdir(), "openstudy-study-svc-"));
  tempDirs.push(dir);
  const db = openDatabase({ dataDir: dir });
  openDbs.push(db);
  migrateDatabase(db);
  return db;
}

function insertUser(db: OpenStudyDatabase, id: string, email: string) {
  const now = Date.now();
  db.sqlite
    .query(
      `INSERT INTO user (id, name, email, email_verified, role, disabled_at, created_at, updated_at)
       VALUES (?, ?, ?, 1, 'user', NULL, ?, ?)`,
    )
    .run(id, `User ${id}`, email, now, now);
  return ensureUserCollectionSeeded(db, id, { timezone: "UTC" });
}

const BASE_NOW = Date.UTC(2026, 5, 15, 10, 0, 0); // 2026-06-15 10:00 UTC -> studyDay "2026-06-15"

describe("study-service", () => {
  it("enforces strict Front/Back separation, matches Deck tree counts, and handles 0-due caught-up Decks", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");

    // Empty Default Deck -> caught_up
    const emptySession = await getStudySession(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      now: BASE_NOW,
    });
    expect(emptySession.ok).toBe(true);
    if (!emptySession.ok) throw new Error(emptySession.error);
    expect(emptySession.data.status).toBe("caught_up");
    expect(emptySession.data.card).toBeNull();
    expect(emptySession.data.counts).toEqual({
      newCount: 0,
      learnCount: 0,
      dueCount: 0,
      totalDue: 0,
    });

    // Add a Type-in Note whose expected answer MUST NOT leak in front payload
    const typeNote = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.standardNoteTypeIds.basic_type_in,
      deckId: seed.defaultDeckId,
      fields: { Front: "Capital of France", Back: "SECRET_PARIS_ANSWER" },
      tags: ["geo::europe"],
    });
    expect(typeNote.ok).toBe(true);

    const overview = getUserCollectionOverview(collectionOf(db, "u1"), BASE_NOW);
    expect(overview.ok).toBe(true);
    if (!overview.ok) throw new Error(overview.error);
    const defaultDeckOverview = overview.data.decks.find((d) => d.id === seed.defaultDeckId);

    const activeSession = await getStudySession(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      now: BASE_NOW,
    });
    expect(activeSession.ok).toBe(true);
    if (!activeSession.ok) throw new Error(activeSession.error);

    expect(activeSession.data.status).toBe("active");
    expect(defaultDeckOverview).toBeDefined();
    expect(activeSession.data.counts.newCount).toBe(defaultDeckOverview?.counts.newCount ?? -1);
    expect(activeSession.data.counts.learnCount).toBe(defaultDeckOverview?.counts.learnCount ?? -1);
    expect(activeSession.data.counts.dueCount).toBe(defaultDeckOverview?.counts.dueCount ?? -1);
    expect(activeSession.data.card).not.toBeNull();
    expect(activeSession.data.card?.hasTypeIn).toBe(true);
    expect(activeSession.data.card?.frontHtml).toContain("Capital of France");
    // Security invariant (ADR-0010/0011): expected answer must NOT appear anywhere in session JSON
    expect(JSON.stringify(activeSession.data)).not.toContain("SECRET_PARIS_ANSWER");
  });

  it("grades Type-in Attempts, links attemptId on Review, caps durationMs, and commits schedules matching ratingPreviews deterministically", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");

    const typeNote = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.standardNoteTypeIds.basic_type_in,
      deckId: seed.defaultDeckId,
      fields: { Front: "Capital of France", Back: "Paris" },
      tags: ["geography"],
    });
    expect(typeNote.ok).toBe(true);
    if (!typeNote.ok) throw new Error(typeNote.error);
    const cardId = typeNote.data.generatedCards[0]?.id ?? "";

    const session = await getStudySession(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      now: BASE_NOW,
    });
    expect(session.ok).toBe(true);
    if (!session.ok || !session.data.card) throw new Error("Expected active card");

    // Submit a slightly misspelled Type-in answer ("Parix")
    const revealRes = await revealStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      seed: session.data.card.seed,
      submittedAnswer: "Parix",
      now: BASE_NOW + 5_000,
    });
    expect(revealRes.ok).toBe(true);
    if (!revealRes.ok) throw new Error(revealRes.error);

    expect(revealRes.data.attemptId).not.toBeNull();
    expect(revealRes.data.gradingResult?.passed).toBe(false);
    expect(revealRes.data.gradingResult?.expected).toBe("Paris");
    expect(revealRes.data.gradingResult?.submitted).toBe("Parix");
    expect(revealRes.data.backHtml).toContain("typeGood");
    expect(revealRes.data.backHtml).toContain("typeBad");
    expect(revealRes.data.backHtml).toContain("typeMissed");

    // Verify Attempt persisted in DB
    const attemptRow = db.sqlite
      .query<{ submitted_answer: string }, [string]>(
        "SELECT submitted_answer FROM attempts WHERE id = ?",
      )
      .get(revealRes.data.attemptId ?? "");
    expect(attemptRow?.submitted_answer).toBe("Parix");

    // Rate Easy (4) with excessive duration (999_000 ms) -> silently capped at maxAnswerSeconds (60_000 ms)
    const easyPreview = revealRes.data.ratingPreviews[4];
    expect(easyPreview.intervalKind).toBe("interday");
    expect(easyPreview.intervalDays).toBeGreaterThanOrEqual(1);

    const rateRes = await rateStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      rating: 4,
      durationMs: 999_000,
      attemptId: revealRes.data.attemptId,
      now: BASE_NOW + 6_000,
    });
    expect(rateRes.ok).toBe(true);
    if (!rateRes.ok) throw new Error(rateRes.error);

    // Committed schedule MUST match the Easy preview deterministically
    expect(rateRes.data.nextScheduling.dueDay).toBe(easyPreview.dueDay);
    expect(rateRes.data.nextScheduling.scheduledDays).toBe(easyPreview.intervalDays);
    expect(rateRes.data.durationMs).toBe(DEFAULT_DECK_PRESET_CONFIG.maxAnswerSeconds * 1_000);
    expect(rateRes.data.studyDay).toBe("2026-06-15");

    // Verify ADR-0014 scalar columns and linked attemptId on persisted Review row
    const reviewRow = loadCardReviewHistory(db, seed.collectionId, cardId).find(
      (r) => r.id === rateRes.data.reviewId,
    );
    expect(reviewRow).toBeDefined();
    expect(reviewRow?.attemptId).toBe(revealRes.data.attemptId);
    expect(reviewRow?.studyDay).toBe("2026-06-15");
    expect(reviewRow?.cardStateBefore).toBe("new");
    expect(reviewRow?.scheduledDaysBefore).toBeNull();
    expect(reviewRow?.elapsedDays).toBeNull();
    expect(reviewRow?.durationMs).toBe(60_000);
    expect(reviewRow?.undoneAt).toBeNull();

    // Next session is caught up
    expect(rateRes.data.nextSession.status).toBe("caught_up");
  });

  it("applies cross-deck Sibling burying, soft-retracted Undo, and re-rating cleanly", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");

    const secondDeck = createCollectionDeck(collectionOf(db, "u1"), {
      id: "deck-second",
      name: "Second Deck",
      parentDeckId: null,
    });
    expect(secondDeck.ok).toBe(true);

    // Create Basic (and reversed card) Note -> 2 sibling cards
    const noteRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.standardNoteTypeIds.basic_reversed,
      deckId: seed.defaultDeckId,
      fields: { Front: "犬", Back: "dog" },
      tags: ["jp::vocab"],
    });
    expect(noteRes.ok).toBe(true);
    if (!noteRes.ok) throw new Error(noteRes.error);
    const [card1, card2] = noteRes.data.generatedCards;
    if (!card1 || !card2) throw new Error("Expected 2 sibling cards");

    // Move sibling card2 to deck-second to prove CROSS-DECK sibling burying
    const moveCardRes = executeCollectionCommand(db, {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-move-sib",
      collectionId: seed.collectionId,
      command: {
        type: "card.update_scheduling",
        payload: {
          id: card2.id,
          deckId: "deck-second",
          scheduling: createInitialSchedulingState(1),
        },
      },
    });
    expect(moveCardRes.ok).toBe(true);

    // Rate card1 Easy (4) -> should bury sibling card2 across decks
    const rate1 = await rateStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId: card1.id,
      rating: 4,
      durationMs: 3200,
      now: BASE_NOW,
    });
    expect(rate1.ok).toBe(true);
    if (!rate1.ok) throw new Error(rate1.error);
    expect(rate1.data.buriedSiblingIds).toEqual([card2.id]);

    const sibAfterRate = loadCardStudyDetail(db, seed.collectionId, card2.id)?.card;
    expect(sibAfterRate?.scheduling.buriedUntilDay).toBe("2026-06-15");
    expect(sibAfterRate?.scheduling.buryKind).toBe("sibling");

    // Second deck now reports 0 due because its sibling is buried today
    const secondSessionWhileBuried = await getStudySession(collectionOf(db, "u1"), {
      deckId: "deck-second",
      now: BASE_NOW + 1_000,
    });
    expect(secondSessionWhileBuried.ok).toBe(true);
    if (!secondSessionWhileBuried.ok) throw new Error(secondSessionWhileBuried.error);
    expect(secondSessionWhileBuried.data.status).toBe("caught_up");

    // Undo the rating -> soft-retracts review.undoneAt, restores card1, unburies card2!
    const undoRes = await undoStudyAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      entry: rate1.data.undoEntry,
      now: BASE_NOW + 2_000,
    });
    expect(undoRes.ok).toBe(true);
    if (!undoRes.ok) throw new Error(undoRes.error);
    expect(undoRes.data.restoredCardId).toBe(card1.id);
    expect(undoRes.data.nextSession.status).toBe("active");
    expect(undoRes.data.nextSession.card?.cardId).toBe(card1.id);

    const undoneReview = loadCardReviewHistory(db, seed.collectionId, card1.id).find(
      (r) => r.id === rate1.data.reviewId,
    );
    expect(undoneReview?.undoneAt).toBe(BASE_NOW + 2_000);

    const restoredCard1 = loadCardStudyDetail(db, seed.collectionId, card1.id)?.card;
    expect(restoredCard1?.scheduling.state).toBe("new");
    expect(restoredCard1?.scheduling.reps).toBe(0);

    const unburiedSib = loadCardStudyDetail(db, seed.collectionId, card2.id)?.card;
    expect(unburiedSib?.scheduling.buriedUntilDay).toBeNull();
    expect(unburiedSib?.scheduling.buryKind).toBeNull();

    // Re-rate card1 cleanly and inspect Card Info -> includes both active and undone review rows
    const rate2 = await rateStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId: card1.id,
      rating: 3,
      durationMs: 2500,
      now: BASE_NOW + 3_000,
    });
    expect(rate2.ok).toBe(true);

    const infoRes = getStudyCardInfo(collectionOf(db, "u1"), card1.id, BASE_NOW + 3_000);
    expect(infoRes.ok).toBe(true);
    if (!infoRes.ok) throw new Error(infoRes.error);
    expect(infoRes.data.homeDeckPath).toBe("Default");
    expect(infoRes.data.noteTypeName).toBe("Basic (and reversed card)");
    expect(infoRes.data.templateName).toBe("Card 1");
    expect(infoRes.data.tags).toEqual(["jp::vocab"]);
    expect(infoRes.data.reviews).toHaveLength(2);
    expect(infoRes.data.reviews[0]?.undoneAt).toBeNull();
    expect(infoRes.data.reviews[1]?.undoneAt).toBe(BASE_NOW + 2_000);
  });

  it("triggers Leech tagging and auto-suspension on threshold crossing, and Undo removes the added leech tag and unsuspends", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");

    const noteRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.standardNoteTypeIds.basic,
      deckId: seed.defaultDeckId,
      fields: { Front: "Hard vocab", Back: "Meaning" },
      tags: ["study"],
    });
    expect(noteRes.ok).toBe(true);
    if (!noteRes.ok) throw new Error(noteRes.error);
    const cardId = noteRes.data.generatedCards[0]?.id ?? "";

    // Put card into review state with lapses = 7 (default leechThreshold = 8)
    const prep = executeCollectionCommand(db, {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-prep-leech",
      collectionId: seed.collectionId,
      command: {
        type: "card.update_scheduling",
        payload: {
          id: cardId,
          scheduling: {
            ...createInitialSchedulingState(0),
            state: "review",
            dueDay: "2026-06-15",
            stability: 5,
            difficulty: 7,
            reps: 10,
            lapses: 7,
            scheduledDays: 5,
            lastReviewAt: BASE_NOW - 5 * 86_400_000,
            lastReviewStudyDay: "2026-06-10",
          },
        },
      },
    });
    expect(prep.ok).toBe(true);

    // Rate Again (1) -> lapses hits 8 -> Leech triggered, leech tag added, Card auto-suspended!
    const lapseRes = await rateStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      rating: 1,
      durationMs: 4000,
      now: BASE_NOW,
    });
    expect(lapseRes.ok).toBe(true);
    if (!lapseRes.ok) throw new Error(lapseRes.error);

    expect(lapseRes.data.leechTriggered).toBe(true);
    expect(lapseRes.data.leechActionApplied).toBe("suspend");
    expect(lapseRes.data.addedLeechTag).toBe(true);
    expect(lapseRes.data.nextScheduling.suspended).toBe(true);

    const infoAfterLeech = getStudyCardInfo(collectionOf(db, "u1"), cardId, BASE_NOW);
    expect(infoAfterLeech.ok).toBe(true);
    if (!infoAfterLeech.ok) throw new Error(infoAfterLeech.error);
    expect(infoAfterLeech.data.tags).toContain("leech");
    expect(infoAfterLeech.data.scheduling.suspended).toBe(true);

    // Undo restores Card (unsuspended, lapses = 7) and removes newly-added leech tag
    const undoLeech = await undoStudyAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      entry: lapseRes.data.undoEntry,
      now: BASE_NOW + 1_000,
    });
    expect(undoLeech.ok).toBe(true);
    if (!undoLeech.ok) throw new Error(undoLeech.error);
    expect(undoLeech.data.nextSession.status).toBe("active");
    expect(undoLeech.data.nextSession.card?.cardId).toBe(cardId);

    const infoAfterUndo = getStudyCardInfo(collectionOf(db, "u1"), cardId, BASE_NOW + 1_000);
    expect(infoAfterUndo.ok).toBe(true);
    if (!infoAfterUndo.ok) throw new Error(infoAfterUndo.error);
    expect(infoAfterUndo.data.tags).not.toContain("leech");
    expect(infoAfterUndo.data.scheduling.suspended).toBe(false);
    expect(infoAfterUndo.data.scheduling.lapses).toBe(7);
  });

  it("supports Bury Card/Note, Suspend Card/Note, their Undo, learn-ahead waiting screen, and studyEarly", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");

    const reversed = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.standardNoteTypeIds.basic_reversed,
      deckId: seed.defaultDeckId,
      fields: { Front: "水", Back: "water" },
      tags: [],
    });
    expect(reversed.ok).toBe(true);
    if (!reversed.ok) throw new Error(reversed.error);
    const [c1, c2] = reversed.data.generatedCards;
    if (!c1 || !c2) throw new Error("Expected 2 cards");

    // Bury Note -> buries BOTH c1 and c2 atomically
    const buryNoteRes = await applyStudyCardAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId: c1.id,
      action: "bury_note",
      now: BASE_NOW,
    });
    expect(buryNoteRes.ok).toBe(true);
    if (!buryNoteRes.ok) throw new Error(buryNoteRes.error);
    expect([...buryNoteRes.data.affectedCardIds].sort()).toEqual([c1.id, c2.id].sort());
    expect(buryNoteRes.data.nextSession.status).toBe("caught_up");

    // Undo Bury Note -> restores both cards cleanly
    const undoBury = await undoStudyAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      entry: buryNoteRes.data.undoEntry,
      now: BASE_NOW + 1_000,
    });
    expect(undoBury.ok).toBe(true);
    if (!undoBury.ok) throw new Error(undoBury.error);
    expect(undoBury.data.nextSession.status).toBe("active");
    expect(undoBury.data.nextSession.counts.newCount).toBe(2);

    // Suspend Card -> suspends only c1
    const suspendCardRes = await applyStudyCardAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId: c1.id,
      action: "suspend_card",
      now: BASE_NOW + 2_000,
    });
    expect(suspendCardRes.ok).toBe(true);
    if (!suspendCardRes.ok) throw new Error(suspendCardRes.error);
    expect(suspendCardRes.data.affectedCardIds).toEqual([c1.id]);
    expect(suspendCardRes.data.nextSession.card?.cardId).toBe(c2.id);

    // Put c2 into an out-of-window intraday learning state (due in 45m, default learnAhead = 20m)
    const makeWaiting = executeCollectionCommand(db, {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-waiting-c2",
      collectionId: seed.collectionId,
      command: {
        type: "card.update_scheduling",
        payload: {
          id: c2.id,
          scheduling: {
            ...createInitialSchedulingState(1),
            state: "learning",
            dueAt: BASE_NOW + 45 * 60_000,
            dueDay: null,
            stepIndex: 1,
          },
        },
      },
    });
    expect(makeWaiting.ok).toBe(true);

    // Normal session shows waiting_learning screen with exact dueAt
    const waitingSession = await getStudySession(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      now: BASE_NOW + 3_000,
    });
    expect(waitingSession.ok).toBe(true);
    if (!waitingSession.ok) throw new Error(waitingSession.error);
    expect(waitingSession.data.status).toBe("waiting_learning");
    expect(waitingSession.data.nextWaitingLearningDueAt).toBe(BASE_NOW + 45 * 60_000);
    expect(waitingSession.data.waitingLearningCount).toBe(1);
    expect(waitingSession.data.card).toBeNull();

    // Study early admits c2 immediately
    const earlySession = await getStudySession(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      studyEarly: true,
      now: BASE_NOW + 3_000,
    });
    expect(earlySession.ok).toBe(true);
    if (!earlySession.ok) throw new Error(earlySession.error);
    expect(earlySession.data.status).toBe("active");
    expect(earlySession.data.studyEarly).toBe(true);
    expect(earlySession.data.card?.cardId).toBe(c2.id);

    // Cross-User isolation: u2 cannot access u1's deck or card info
    insertUser(db, "u2", "u2@example.com");
    const u2DeckRes = await getStudySession(collectionOf(db, "u2"), {
      deckId: seed.defaultDeckId,
      now: BASE_NOW,
    });
    expect(u2DeckRes.ok).toBe(false);
    if (!u2DeckRes.ok) {
      expect(u2DeckRes.status).toBe(404);
    }

    const u2InfoRes = getStudyCardInfo(collectionOf(db, "u2"), c1.id, BASE_NOW);
    expect(u2InfoRes.ok).toBe(false);
    if (!u2InfoRes.ok) {
      expect(u2InfoRes.status).toBe(404);
    }
  });

  it("plans a Card action and its Undo against the Card as written, so a concurrent change survives", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");
    const reversed = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.standardNoteTypeIds.basic_reversed,
      deckId: seed.defaultDeckId,
      fields: { Front: "火", Back: "fire" },
      tags: [],
    });
    if (!reversed.ok) throw new Error(reversed.error);
    const [c1, c2] = reversed.data.generatedCards;
    if (!c1 || !c2) throw new Error("Expected 2 cards");
    const dueDay = (cardId: string) =>
      loadCardStudyDetail(db, seed.collectionId, cardId)?.card.scheduling.dueDay;

    // Another writer moves c1's due date while the request is in flight, after anything the
    // service could have read and before its command runs.
    const base = collectionOf(db, "u1");
    let interleaved = false;
    const racing: CollectionContext = {
      ...base,
      run(command, options) {
        if (!interleaved) {
          interleaved = true;
          const moved = base.run(
            {
              type: "card.set_due_date",
              payload: {
                cardIds: [c1.id],
                minOffsetDays: 9,
                maxOffsetDays: 9,
                updateInterval: false,
              },
            },
            { now: BASE_NOW },
          );
          expect(moved.ok).toBe(true);
        }
        return base.run(command, options);
      },
    };

    const suspended = await applyStudyCardAction(racing, {
      deckId: seed.defaultDeckId,
      cardId: c1.id,
      action: "suspend_note",
      now: BASE_NOW,
    });
    if (!suspended.ok) throw new Error(suspended.error);
    expect(interleaved).toBe(true);
    expect([...suspended.data.affectedCardIds].sort()).toEqual([c1.id, c2.id].sort());
    expect(suspended.data.undoEntry.action).toEqual({
      kind: "unsuspend",
      cardIds: suspended.data.affectedCardIds,
    });
    expect(dueDay(c1.id)).toBe("2026-06-24");

    // A later change to c1 is kept by the Undo too: it lifts only the suspension.
    const moved = executeCollectionCommand(
      db,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-move-again",
        collectionId: seed.collectionId,
        command: {
          type: "card.set_due_date",
          payload: { cardIds: [c1.id], minOffsetDays: 3, maxOffsetDays: 3, updateInterval: false },
        },
      },
      { now: BASE_NOW },
    );
    expect(moved.ok).toBe(true);
    const undone = await undoStudyAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      entry: suspended.data.undoEntry,
      now: BASE_NOW + 1_000,
    });
    if (!undone.ok) throw new Error(undone.error);
    const c1After = loadCardStudyDetail(db, seed.collectionId, c1.id)?.card.scheduling;
    expect(c1After?.suspended).toBe(false);
    expect(c1After?.dueDay).toBe("2026-06-18");
    expect(loadCardStudyDetail(db, seed.collectionId, c2.id)?.card.scheduling.suspended).toBe(
      false,
    );
  });

  it("rejects stale baseRevision with 409 STALE_BASE_REVISION and answers a refused rating with 409", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");

    const noteRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.standardNoteTypeIds.basic,
      deckId: seed.defaultDeckId,
      fields: { Front: "Question 1", Back: "Answer 1" },
      tags: [],
    });
    expect(noteRes.ok).toBe(true);
    if (!noteRes.ok) throw new Error(noteRes.error);
    const cardId = noteRes.data.generatedCards[0]?.id ?? "";

    // 1. Stale baseRevision on rateStudyCard -> 409 STALE_BASE_REVISION with currentRevision
    const staleRate = await rateStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      rating: 3,
      durationMs: 2000,
      baseRevision: 0,
      now: BASE_NOW,
    });
    expect(staleRate.ok).toBe(false);
    if (staleRate.ok) throw new Error("Expected stale baseRevision rejection");
    expect(staleRate.status).toBe(409);
    expect(staleRate.code).toBe("STALE_BASE_REVISION");
    expect(staleRate.currentRevision).toBe(1);

    // 2. Stale baseRevision on applyStudyCardAction -> 409 STALE_BASE_REVISION with currentRevision
    const staleAction = await applyStudyCardAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      action: "bury_card",
      baseRevision: 0,
      now: BASE_NOW,
    });
    expect(staleAction.ok).toBe(false);
    if (staleAction.ok) throw new Error("Expected stale baseRevision rejection on action");
    expect(staleAction.status).toBe(409);
    expect(staleAction.code).toBe("STALE_BASE_REVISION");
    expect(staleAction.currentRevision).toBe(1);

    // 3. Bury the Card, so there is an action to undo
    const buryRes = await applyStudyCardAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      action: "bury_card",
      now: BASE_NOW,
    });
    expect(buryRes.ok).toBe(true);
    if (!buryRes.ok) throw new Error(buryRes.error);

    // 4. Stale baseRevision on undoStudyAction -> 409 STALE_BASE_REVISION with currentRevision
    const staleUndo = await undoStudyAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      entry: buryRes.data.undoEntry,
      baseRevision: 0,
      now: BASE_NOW + 1_000,
    });
    expect(staleUndo.ok).toBe(false);
    if (staleUndo.ok) throw new Error("Expected stale baseRevision rejection on undo");
    expect(staleUndo.status).toBe(409);
    expect(staleUndo.code).toBe("STALE_BASE_REVISION");
    expect(staleUndo.currentRevision).toBe(2);

    // Restore from bury via valid undo
    const validUndo = await undoStudyAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      entry: buryRes.data.undoEntry,
      now: BASE_NOW + 1_000,
    });
    expect(validUndo.ok).toBe(true);

    // 5. A rating the Card's state refuses is a 409 conflict with the current revision. The
    //    rateable-Card rules themselves are covered by the review.rate command tests.
    const suspendRes = await applyStudyCardAction(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      action: "suspend_card",
      now: BASE_NOW + 2_000,
    });
    expect(suspendRes.ok).toBe(true);
    if (!suspendRes.ok) throw new Error(suspendRes.error);

    const rateSuspended = await rateStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      rating: 3,
      durationMs: 2000,
      now: BASE_NOW + 2_000,
    });
    expect(rateSuspended.ok).toBe(false);
    if (rateSuspended.ok) throw new Error("Expected suspended Card rating rejection");
    expect(rateSuspended).toMatchObject({
      status: 409,
      code: "INVARIANT_VIOLATION",
      error: "Cannot rate a suspended Card.",
      currentRevision: 4,
    });
  });

  it("rewrites openstudy-media:// references in front/back HTML, CSS, and audio cues into signed capability URLs and excludes unowned assets", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");
    const otherSeed = insertUser(db, "u2", "u2@example.com");

    const imgUpload = await storeMediaAsset(db, {
      id: "img-front-1",
      collectionId: seed.collectionId,
      actorUserId: "u1",
      originalFilename: "cell.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2, 3, 4]),
      maxBytes: 1024,
    });
    const fontUpload = await storeMediaAsset(db, {
      id: "font-tpl-1",
      collectionId: seed.collectionId,
      actorUserId: "u1",
      originalFilename: "custom.woff2",
      mimeType: "font/woff2",
      bytes: new Uint8Array([5, 6, 7, 8]),
      maxBytes: 1024,
      isStaticTemplateAsset: true,
    });
    const audioUpload = await storeMediaAsset(db, {
      id: "aud-back-1",
      collectionId: seed.collectionId,
      actorUserId: "u1",
      originalFilename: "pronounce.mp3",
      mimeType: "audio/mpeg",
      bytes: new Uint8Array([9, 10, 11, 12]),
      maxBytes: 1024,
    });
    const foreignUpload = await storeMediaAsset(db, {
      id: "foreign-img-1",
      collectionId: otherSeed.collectionId,
      actorUserId: "u2",
      originalFilename: "secret.png",
      mimeType: "image/png",
      bytes: new Uint8Array([13, 14]),
      maxBytes: 1024,
    });
    expect(imgUpload.ok && fontUpload.ok && audioUpload.ok && foreignUpload.ok).toBe(true);

    // Attach template font in Basic Note Type CSS
    const updateNt = executeCollectionCommand(
      db,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-nt-font-css",
        collectionId: seed.collectionId,
        command: {
          type: "note_type.update",
          payload: {
            id: seed.standardNoteTypeIds.basic,
            css: `@font-face { font-family: StudyFont; src: url("openstudy-media://font-tpl-1") format("woff2"); } .card { font-family: StudyFont, sans-serif; }`,
          },
        },
      },
      { actorUserId: "u1" },
    );
    expect(updateNt.ok).toBe(true);

    const noteRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.standardNoteTypeIds.basic,
      deckId: seed.defaultDeckId,
      fields: {
        Front: `<img src="openstudy-media://img-front-1">`,
        Back: `Answer [sound:openstudy-media://aud-back-1]`,
      },
      tags: [],
    });
    expect(noteRes.ok).toBe(true);
    if (!noteRes.ok) return;
    // Commands reject references to another Collection's Media Asset, so plant one
    // directly to check that rendering never signs a URL for it.
    db.sqlite.query("UPDATE notes SET fields_json = ? WHERE id = ?").run(
      JSON.stringify({
        Front: `<img src="openstudy-media://img-front-1"><img src="openstudy-media://foreign-img-1">`,
        Back: `Answer [sound:openstudy-media://aud-back-1]`,
      }),
      noteRes.data.noteId,
    );

    const mediaSigning = {
      origin: "https://study.example.com",
      signingKey: "study-test-signing-key-at-least-32-chars-0001",
      sessionId: "study-test-session",
    };

    const sessionRes = await getStudySession(
      collectionOf(db, "u1"),
      { deckId: seed.defaultDeckId, now: BASE_NOW },
      mediaSigning,
    );
    expect(sessionRes.ok).toBe(true);
    if (!sessionRes.ok || !sessionRes.data.card) return;

    expect(sessionRes.data.allowedMediaOrigin).toBe("https://study.example.com");
    expect(sessionRes.data.card.mediaUrls["img-front-1"]).toContain(
      "https://study.example.com/api/media/img-front-1?",
    );
    expect(sessionRes.data.card.mediaUrls["font-tpl-1"]).toContain(
      "https://study.example.com/api/media/font-tpl-1?",
    );
    // Foreign asset from u2 MUST NOT be signed
    expect(sessionRes.data.card.mediaUrls["foreign-img-1"]).toBeUndefined();
    expect(sessionRes.data.card.frontHtml).toContain(
      sessionRes.data.card.mediaUrls["img-front-1"] ?? "",
    );
    expect(sessionRes.data.card.frontHtml).not.toContain("openstudy-media://img-front-1");
    expect(sessionRes.data.card.css).toContain(sessionRes.data.card.mediaUrls["font-tpl-1"] ?? "");
    expect(sessionRes.data.card.mediaUrlsExpiresAt).toBe(BASE_NOW + 15 * 60 * 1_000);

    const revealRes = await revealStudyCard(
      collectionOf(db, "u1"),
      {
        deckId: seed.defaultDeckId,
        cardId: sessionRes.data.card.cardId,
        seed: sessionRes.data.card.seed,
        now: BASE_NOW + 5_000,
      },
      mediaSigning,
    );
    expect(revealRes.ok).toBe(true);
    if (!revealRes.ok) return;

    expect(revealRes.data.mediaUrls["aud-back-1"]).toContain(
      "https://study.example.com/api/media/aud-back-1?",
    );
    expect(revealRes.data.backAudio).toHaveLength(1);
    expect(revealRes.data.backAudio[0]?.kind).toBe("sound");
    if (revealRes.data.backAudio[0]?.kind === "sound") {
      expect(revealRes.data.backAudio[0].src).toBe(revealRes.data.mediaUrls["aud-back-1"] ?? "");
    }
    expect(revealRes.data.backCss).toContain(revealRes.data.mediaUrls["font-tpl-1"] ?? "");
  });

  it("studies Cloze Cards (including type:cloze: Attempt grading and Card Info template display names)", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");

    // 1. Standard built-in Cloze Note with 2 ordinals
    const clozeNoteRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.clozeNoteTypeId,
      deckId: seed.defaultDeckId,
      fields: {
        Text: "{{c1::Tokyo::capital}} is in {{c2::Japan}}",
        "Back Extra": "East Asia",
      },
      tags: ["geo::asia"],
    });
    expect(clozeNoteRes.ok).toBe(true);
    if (!clozeNoteRes.ok) return;

    const session1 = await getStudySession(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      now: BASE_NOW,
    });
    expect(session1.ok).toBe(true);
    if (!session1.ok || !session1.data.card) return;

    expect(session1.data.card.noteTypeName).toBe("Cloze");
    expect(session1.data.card.templateName).toBe("Cloze 1");
    expect(session1.data.card.frontHtml).toContain("[capital]");
    expect(session1.data.card.frontHtml).not.toContain("Tokyo");
    expect(session1.data.card.frontHtml).toContain("Japan");

    const info1 = getStudyCardInfo(collectionOf(db, "u1"), session1.data.card.cardId, BASE_NOW);
    expect(info1.ok).toBe(true);
    if (!info1.ok) return;
    expect(info1.data.noteTypeName).toBe("Cloze");
    expect(info1.data.templateName).toBe("Cloze 1");

    const reveal1 = await revealStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId: session1.data.card.cardId,
      seed: session1.data.card.seed,
      now: BASE_NOW + 3_000,
    });
    expect(reveal1.ok).toBe(true);
    if (!reveal1.ok) return;
    expect(reveal1.data.backHtml).toContain("Tokyo");
    expect(reveal1.data.backHtml).toContain("East Asia");

    const rate1 = await rateStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId: session1.data.card.cardId,
      rating: 4,
      durationMs: 3_000,
      now: BASE_NOW + 4_000,
    });
    expect(rate1.ok).toBe(true);

    // 2. Custom type:cloze: Note Type with ci:/nc: modifiers
    const typedClozeNtId = "nt-typed-cloze";
    const createTypedNt = executeCollectionCommand(
      db,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-create-typed-cloze-nt",
        collectionId: seed.collectionId,
        command: {
          type: "note_type.create",
          payload: {
            id: typedClozeNtId,
            name: "Cloze (type in)",
            kind: "cloze",
            builtInKind: null,
            css: ".card { font-size: 18px; }",
            fields: [
              {
                id: "f-tc-1",
                name: "Text",
                kind: "cloze_text",
                ordinal: 0,
                sticky: false,
                rtl: false,
                isSortField: true,
              },
            ],
            cardTemplates: [
              {
                id: "tpl-tc-1",
                name: "Typed Cloze",
                ordinal: 0,
                frontTemplate: "{{cloze:Text}}\n{{type:ci:nc:cloze:Text}}",
                backTemplate: "{{cloze:Text}}<br>\n{{type:ci:nc:cloze:Text}}",
                deckOverrideId: null,
              },
            ],
          },
        },
      },
      { actorUserId: "u1" },
    );
    expect(createTypedNt.ok).toBe(true);

    const typedNote = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: typedClozeNtId,
      deckId: seed.defaultDeckId,
      fields: { Text: "Drink {{c1::Café::beverage}}" },
      tags: [],
    });
    expect(typedNote.ok).toBe(true);
    if (!typedNote.ok) return;

    const session2 = await getStudySession(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      now: BASE_NOW + 10_000,
    });
    expect(session2.ok).toBe(true);
    if (!session2.ok || !session2.data.card) return;
    expect(session2.data.card.hasTypeIn).toBe(true);
    expect(session2.data.card.frontHtml).toContain("data-openstudy-type-input");
    expect(session2.data.card.frontHtml).not.toContain("Café");

    const revealTyped = await revealStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId: session2.data.card.cardId,
      seed: session2.data.card.seed,
      submittedAnswer: "cafe",
      now: BASE_NOW + 12_000,
    });
    expect(revealTyped.ok).toBe(true);
    if (!revealTyped.ok) return;
    expect(revealTyped.data.attemptId).not.toBeNull();
    expect(revealTyped.data.gradingResult?.passed).toBe(true);
    expect(revealTyped.data.backHtml).toContain("typeGood");
  });

  it("resolves video/* [sound:] Media Assets as inline signed <video> while keeping audio/* and TTS cues host-owned", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");

    const vidFront = await storeMediaAsset(db, {
      id: "vid-front-1",
      collectionId: seed.collectionId,
      actorUserId: "u1",
      originalFilename: "intro.webm",
      mimeType: "video/webm",
      bytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
      maxBytes: 1024,
    });
    const audFront = await storeMediaAsset(db, {
      id: "aud-front-1",
      collectionId: seed.collectionId,
      actorUserId: "u1",
      originalFilename: "hello.wav",
      mimeType: "audio/wav",
      bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
      maxBytes: 1024,
    });
    const vidBack = await storeMediaAsset(db, {
      id: "vid-back-1",
      collectionId: seed.collectionId,
      actorUserId: "u1",
      originalFilename: "answer.mp4",
      mimeType: "video/mp4",
      bytes: new Uint8Array([0x00, 0x00, 0x00, 0x18]),
      maxBytes: 1024,
    });
    expect(vidFront.ok && audFront.ok && vidBack.ok).toBe(true);

    const noteRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.standardNoteTypeIds.basic,
      deckId: seed.defaultDeckId,
      fields: {
        Front:
          "Watch [sound:openstudy-media://vid-front-1] Listen [sound:openstudy-media://aud-front-1] [anki:tts lang=ja_JP speed=0.9]こんにちは[/anki:tts]",
        Back: "Answer video [sound:openstudy-media://vid-back-1]",
      },
      tags: [],
    });
    expect(noteRes.ok).toBe(true);

    const mediaSigning = {
      origin: "https://study.example.com",
      signingKey: "study-test-signing-key-at-least-32-chars-0001",
      sessionId: "study-test-session",
    };

    const sessionRes = await getStudySession(
      collectionOf(db, "u1"),
      { deckId: seed.defaultDeckId, now: BASE_NOW },
      mediaSigning,
    );
    expect(sessionRes.ok).toBe(true);
    if (!sessionRes.ok || !sessionRes.data.card) return;

    const frontCard = sessionRes.data.card;
    expect(frontCard.mediaUrls["vid-front-1"]).toContain(
      "https://study.example.com/api/media/vid-front-1?",
    );
    expect(frontCard.frontHtml).toContain("<video ");
    expect(frontCard.frontHtml).toContain(frontCard.mediaUrls["vid-front-1"] ?? "");
    expect(frontCard.frontAudio).toEqual([
      {
        kind: "sound",
        index: 0,
        src: frontCard.mediaUrls["aud-front-1"] ?? "",
        mediaAssetId: "aud-front-1",
      },
      {
        kind: "tts",
        index: 1,
        text: "こんにちは",
        lang: "ja-JP",
        voices: [],
        speed: 0.9,
      },
    ]);

    const revealRes = await revealStudyCard(
      collectionOf(db, "u1"),
      {
        deckId: seed.defaultDeckId,
        cardId: frontCard.cardId,
        seed: frontCard.seed,
        now: BASE_NOW + 1_000,
      },
      mediaSigning,
    );
    expect(revealRes.ok).toBe(true);
    if (!revealRes.ok) return;

    expect(revealRes.data.backAudio).toEqual([]);
    expect(revealRes.data.mediaUrls["vid-back-1"]).toContain(
      "https://study.example.com/api/media/vid-back-1?",
    );
    expect(revealRes.data.backHtml).toContain("<video ");
    expect(revealRes.data.backHtml).toContain(revealRes.data.mediaUrls["vid-back-1"] ?? "");
  });

  it("refreshes an already-revealed Type-in Card face without recording a duplicate Attempt", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");

    const created = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seed.standardNoteTypeIds.basic_type_in,
      deckId: seed.defaultDeckId,
      fields: { Front: "Capital of France", Back: "Paris" },
      tags: [],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.error);
    const cardId = created.data.generatedCards[0]?.id ?? "";

    const firstReveal = await revealStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      submittedAnswer: "Paris",
      now: BASE_NOW,
    });
    expect(firstReveal.ok).toBe(true);
    if (!firstReveal.ok) throw new Error(firstReveal.error);
    expect(firstReveal.data.attemptId).not.toBeNull();
    expect(firstReveal.data.gradingResult?.passed).toBe(true);

    // Edit Note while revealed, then refresh the revealed Back face with refreshOnly: true
    const editRes = executeCollectionCommand(db, {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-edit-type-in-back",
      collectionId: seed.collectionId,
      command: {
        type: "note.update",
        payload: {
          id: created.data.noteId,
          fields: { Front: "Capital of France (updated)", Back: "Paris!" },
        },
      },
    });
    expect(editRes.ok).toBe(true);

    const refreshed = await revealStudyCard(collectionOf(db, "u1"), {
      deckId: seed.defaultDeckId,
      cardId,
      submittedAnswer: "Paris",
      refreshOnly: true,
      existingAttemptId: firstReveal.data.attemptId,
      now: BASE_NOW + 2_000,
    });
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) throw new Error(refreshed.error);
    expect(refreshed.data.attemptId).toBe(firstReveal.data.attemptId);
    expect(refreshed.data.backHtml).toContain("Capital of France (updated)");
    expect(refreshed.data.backHtml).toContain('<span class="typeMissed">!</span>');
    expect(refreshed.data.gradingResult?.passed).toBe(false);

    const attemptCount = db.sqlite
      .query<{ count: number }, []>("SELECT COUNT(*) as count FROM attempts")
      .get();
    expect(attemptCount?.count).toBe(1);
  });

  it("admittedCardId keeps eligible Cards across queue preemption and daily limits, and falls back otherwise", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");
    const ctx = collectionOf(db, "u1");
    const createBasic = async (front: string, back: string, deckId = seed.defaultDeckId) => {
      const created = await createCollectionNote(ctx, {
        noteTypeId: seed.standardNoteTypeIds.basic,
        deckId,
        fields: { Front: front, Back: back },
        tags: [],
      });
      if (!created.ok) throw new Error(created.error);
      const cardId = created.data.generatedCards[0]?.id;
      if (!cardId) throw new Error("Expected generated card");
      return { noteId: created.data.noteId, cardId };
    };

    // Member 1: default preset — sole New Card rated Good enters learn_ahead; adding a new Note
    // places interdayStream ahead of learnAheadItems, yet admittedCardId keeps the learn_ahead Card.
    const first = await createBasic("Learn-ahead card", "Answer");
    const ratedFirst = await rateStudyCard(ctx, {
      deckId: seed.defaultDeckId,
      cardId: first.cardId,
      rating: 3,
      durationMs: 1000,
      now: BASE_NOW,
    });
    expect(ratedFirst.ok).toBe(true);
    const second = await createBasic("Interday new card", "Answer");

    const unpinnedLearnAhead = await getStudySession(ctx, {
      deckId: seed.defaultDeckId,
      now: BASE_NOW + 5_000,
    });
    expect(unpinnedLearnAhead.ok && unpinnedLearnAhead.data.card?.cardId).toBe(second.cardId);

    const pinnedLearnAhead = await getStudySession(ctx, {
      deckId: seed.defaultDeckId,
      admittedCardId: first.cardId,
      now: BASE_NOW + 5_000,
    });
    expect(pinnedLearnAhead.ok).toBe(true);
    if (!pinnedLearnAhead.ok) throw new Error(pinnedLearnAhead.error);
    expect(pinnedLearnAhead.data.status).toBe("active");
    expect(pinnedLearnAhead.data.card?.cardId).toBe(first.cardId);

    // Member 2: Card A rated Again (1m step) crosses now into intraday_due while Card B is held.
    const ratedAgain = await rateStudyCard(ctx, {
      deckId: seed.defaultDeckId,
      cardId: first.cardId,
      rating: 1,
      durationMs: 1000,
      now: BASE_NOW + 6_000,
    });
    expect(ratedAgain.ok).toBe(true);
    const unpinnedIntraday = await getStudySession(ctx, {
      deckId: seed.defaultDeckId,
      now: BASE_NOW + 90_000,
    });
    expect(unpinnedIntraday.ok && unpinnedIntraday.data.card?.cardId).toBe(first.cardId);
    const pinnedInterday = await getStudySession(ctx, {
      deckId: seed.defaultDeckId,
      admittedCardId: second.cardId,
      now: BASE_NOW + 90_000,
    });
    expect(pinnedInterday.ok && pinnedInterday.data.card?.cardId).toBe(second.cardId);

    // Member 3: newSortOrder: "random" — find a newly added Note that sorts ahead of targetCard.
    const randomDeck = createCollectionDeck(ctx, {
      id: "deck-random",
      name: "Random Deck",
      parentDeckId: null,
    });
    if (!randomDeck.ok) throw new Error(randomDeck.error);
    const randomPreset = executeCollectionCommand(db, {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-random-preset",
      collectionId: seed.collectionId,
      command: {
        type: "deck_preset.create",
        payload: {
          id: "preset-random",
          name: "Random New",
          config: { ...DEFAULT_DECK_PRESET_CONFIG, newSortOrder: "random" },
        },
      },
    });
    expect(randomPreset.ok).toBe(true);
    const assignRandom = executeCollectionCommand(db, {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-assign-random",
      collectionId: seed.collectionId,
      command: {
        type: "deck.update",
        payload: { id: "deck-random", presetId: "preset-random" },
      },
    });
    expect(assignRandom.ok).toBe(true);

    const r1 = await createBasic("Random 1", "Answer", "deck-random");
    const r2 = await createBasic("Random 2", "Answer", "deck-random");
    const unpinnedRandom = await getStudySession(ctx, { deckId: "deck-random", now: BASE_NOW });
    expect(unpinnedRandom.ok).toBe(true);
    if (!unpinnedRandom.ok) throw new Error(unpinnedRandom.error);
    const randomTargetId = unpinnedRandom.data.card?.cardId === r1.cardId ? r2.cardId : r1.cardId;
    expect(unpinnedRandom.data.card?.cardId).not.toBe(randomTargetId);
    const pinnedRandom = await getStudySession(ctx, {
      deckId: "deck-random",
      admittedCardId: randomTargetId,
      now: BASE_NOW,
    });
    expect(pinnedRandom.ok && pinnedRandom.data.card?.cardId).toBe(randomTargetId);

    // Member 4: Filtered Deck (Cram & Reschedule) — repeat Card A crosses now into intraday_due
    // while mainPool Card B is held; admittedCardId keeps Card B, while a removed Card falls back.
    for (const mode of ["cram", "reschedule"] as const) {
      const fdId = `fd-${mode}`;
      const deckId = `deck-${mode}`;
      const fdDeck = createCollectionDeck(ctx, { id: deckId, name: deckId, parentDeckId: null });
      if (!fdDeck.ok) throw new Error(fdDeck.error);
      const fdCardA = await createBasic(`${mode} A`, "Answer", deckId);
      const fdCardB = await createBasic(`${mode} B`, "Answer", deckId);
      const createdFd = executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: `op-fd-create-${mode}`,
        collectionId: seed.collectionId,
        command: {
          type: "filtered_deck.create",
          payload: {
            id: fdId,
            name: `FD ${mode}`,
            filters: [{ search: `deck:${deckId}`, limit: 10, order: "order_due" }],
            reschedule: mode === "reschedule",
            buildNow: false,
          },
        },
      });
      expect(createdFd.ok).toBe(true);
      const putInFd = (
        cardId: string,
        opId: string,
        filteredOrder: number,
        scheduling = createInitialSchedulingState(0),
      ) =>
        executeCollectionCommand(db, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: opId,
          collectionId: seed.collectionId,
          command: {
            type: "card.update_scheduling",
            payload: {
              id: cardId,
              scheduling: { ...scheduling, filteredDeckId: fdId, filteredOrder },
            },
          },
        });
      expect(
        putInFd(
          fdCardA.cardId,
          `op-fd-a-${mode}`,
          1,
          mode === "cram"
            ? { ...createInitialSchedulingState(0), filteredCramDueAt: BASE_NOW + 30_000 }
            : {
                ...createInitialSchedulingState(0),
                state: "learning",
                dueAt: BASE_NOW + 30_000,
                dueDay: null,
                stepIndex: 0,
              },
        ).ok,
      ).toBe(true);
      expect(putInFd(fdCardB.cardId, `op-fd-b-${mode}`, 0).ok).toBe(true);

      // Before fdCardA crosses now, mainPool fdCardB (filteredOrder 0) is first.
      const beforeFd = await getStudySession(ctx, {
        filteredDeckId: fdId,
        now: BASE_NOW,
      });
      expect(beforeFd.ok && beforeFd.data.card?.cardId).toBe(fdCardB.cardId);

      // Once fdCardA crosses now into intraday_due, unpinned session returns fdCardA,
      // while admittedCardId keeps fdCardB.
      const unpinnedFd = await getStudySession(ctx, {
        filteredDeckId: fdId,
        now: BASE_NOW + 60_000,
      });
      expect(unpinnedFd.ok && unpinnedFd.data.card?.cardId).toBe(fdCardA.cardId);

      const pinnedFd = await getStudySession(ctx, {
        filteredDeckId: fdId,
        admittedCardId: fdCardB.cardId,
        now: BASE_NOW + 60_000,
      });
      expect(pinnedFd.ok && pinnedFd.data.card?.cardId).toBe(fdCardB.cardId);

      // A Card removed from the Filtered Deck falls back to fdQueue.nextCardId.
      expect(
        executeCollectionCommand(db, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: `op-fd-remove-b-${mode}`,
          collectionId: seed.collectionId,
          command: {
            type: "card.update_scheduling",
            payload: { id: fdCardB.cardId, scheduling: createInitialSchedulingState(1) },
          },
        }).ok,
      ).toBe(true);
      const removedFromFd = await getStudySession(ctx, {
        filteredDeckId: fdId,
        admittedCardId: fdCardB.cardId,
        now: BASE_NOW + 60_000,
      });
      expect(removedFromFd.ok && removedFromFd.data.card?.cardId).toBe(fdCardA.cardId);
    }

    // Member 4b: Filtered Deck waiting-Card fallbacks (Cram and Reschedule).
    // 1) Cram Filtered Deck: another tab rates Card C Good, moving it into waiting
    //    (filteredCramDueAt > now, reps unchanged). Without studyEarly, admittedCardId must
    //    fall back to the next due Card or waiting_learning instead of keeping C active.
    const cramWaitDeck = createCollectionDeck(ctx, {
      id: "deck-cram-wait",
      name: "Cram Wait Deck",
      parentDeckId: null,
    });
    if (!cramWaitDeck.ok) throw new Error(cramWaitDeck.error);
    const cramWaitC = await createBasic("Cram Wait C", "Answer", "deck-cram-wait");
    const cramWaitD = await createBasic("Cram Wait D", "Answer", "deck-cram-wait");
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-fd-cram-wait-create",
        collectionId: seed.collectionId,
        command: {
          type: "filtered_deck.create",
          payload: {
            id: "fd-cram-wait",
            name: "FD Cram Wait",
            filters: [{ search: "deck:deck-cram-wait", limit: 10, order: "order_due" }],
            reschedule: false,
            buildNow: false,
          },
        },
      }).ok,
    ).toBe(true);
    for (const [cardId, order, opId] of [
      [cramWaitC.cardId, 0, "op-fd-cram-wait-c"],
      [cramWaitD.cardId, 1, "op-fd-cram-wait-d"],
    ] as const) {
      expect(
        executeCollectionCommand(db, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: opId,
          collectionId: seed.collectionId,
          command: {
            type: "card.update_scheduling",
            payload: {
              id: cardId,
              scheduling: {
                ...createInitialSchedulingState(order),
                filteredDeckId: "fd-cram-wait",
                filteredOrder: order,
              },
            },
          },
        }).ok,
      ).toBe(true);
    }
    expect(
      (
        await rateStudyCard(ctx, {
          filteredDeckId: "fd-cram-wait",
          cardId: cramWaitC.cardId,
          rating: 3,
          durationMs: 1_000,
          now: BASE_NOW,
        })
      ).ok,
    ).toBe(true);
    const cramWaitCAfter = loadCardStudyDetail(db, seed.collectionId, cramWaitC.cardId)?.card
      .scheduling;
    expect(cramWaitCAfter?.filteredDeckId).toBe("fd-cram-wait");
    expect(cramWaitCAfter?.reps).toBe(0);
    expect(cramWaitCAfter?.filteredCramDueAt).toBeGreaterThan(BASE_NOW + 1_000);
    const cramWaitingFallback = await getStudySession(ctx, {
      filteredDeckId: "fd-cram-wait",
      admittedCardId: cramWaitC.cardId,
      now: BASE_NOW + 1_000,
    });
    expect(cramWaitingFallback.ok).toBe(true);
    if (!cramWaitingFallback.ok) throw new Error(cramWaitingFallback.error);
    expect(cramWaitingFallback.data.status).toBe("active");
    expect(cramWaitingFallback.data.card?.cardId).toBe(cramWaitD.cardId);

    const cramWaitingEarly = await getStudySession(ctx, {
      filteredDeckId: "fd-cram-wait",
      admittedCardId: cramWaitC.cardId,
      studyEarly: true,
      now: BASE_NOW + 1_000,
    });
    expect(cramWaitingEarly.ok).toBe(true);
    if (!cramWaitingEarly.ok) throw new Error(cramWaitingEarly.error);
    expect(cramWaitingEarly.data.status).toBe("active");
    expect(cramWaitingEarly.data.card?.cardId).toBe(cramWaitC.cardId);

    expect(
      (
        await rateStudyCard(ctx, {
          filteredDeckId: "fd-cram-wait",
          cardId: cramWaitD.cardId,
          rating: 3,
          durationMs: 1_000,
          now: BASE_NOW + 2_000,
        })
      ).ok,
    ).toBe(true);
    const cramAllWaiting = await getStudySession(ctx, {
      filteredDeckId: "fd-cram-wait",
      admittedCardId: cramWaitC.cardId,
      now: BASE_NOW + 3_000,
    });
    expect(cramAllWaiting.ok).toBe(true);
    if (!cramAllWaiting.ok) throw new Error(cramAllWaiting.error);
    expect(cramAllWaiting.data.status).toBe("waiting_learning");
    expect(cramAllWaiting.data.card).toBeNull();

    // 2) Reschedule Filtered Deck: another tab rates Card C into an intraday learning step
    //    longer than learnAheadMinutes (30m > default 20m), moving it into waiting while
    //    keeping it in filteredDeckId. Without studyEarly, admittedCardId falls back; with
    //    studyEarly or once C enters learn_ahead, admittedCardId keeps C even when preempted.
    const reschedWaitDeck = createCollectionDeck(ctx, {
      id: "deck-resched-wait",
      name: "Reschedule Wait Deck",
      parentDeckId: null,
    });
    if (!reschedWaitDeck.ok) throw new Error(reschedWaitDeck.error);
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-resched-wait-preset",
        collectionId: seed.collectionId,
        command: {
          type: "deck_preset.create",
          payload: {
            id: "preset-long-step",
            name: "Long Step",
            config: { ...DEFAULT_DECK_PRESET_CONFIG, learningStepsMinutes: [30] },
          },
        },
      }).ok,
    ).toBe(true);
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-resched-wait-assign",
        collectionId: seed.collectionId,
        command: {
          type: "deck.update",
          payload: { id: "deck-resched-wait", presetId: "preset-long-step" },
        },
      }).ok,
    ).toBe(true);
    const reschedWaitC = await createBasic("Resched Wait C", "Answer", "deck-resched-wait");
    const reschedWaitD = await createBasic("Resched Wait D", "Answer", "deck-resched-wait");
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-fd-resched-wait-create",
        collectionId: seed.collectionId,
        command: {
          type: "filtered_deck.create",
          payload: {
            id: "fd-resched-wait",
            name: "FD Resched Wait",
            filters: [{ search: "deck:deck-resched-wait", limit: 10, order: "order_due" }],
            reschedule: true,
            buildNow: false,
          },
        },
      }).ok,
    ).toBe(true);
    for (const [cardId, order, opId] of [
      [reschedWaitC.cardId, 0, "op-fd-resched-wait-c"],
      [reschedWaitD.cardId, 1, "op-fd-resched-wait-d"],
    ] as const) {
      expect(
        executeCollectionCommand(db, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: opId,
          collectionId: seed.collectionId,
          command: {
            type: "card.update_scheduling",
            payload: {
              id: cardId,
              scheduling: {
                ...createInitialSchedulingState(order),
                filteredDeckId: "fd-resched-wait",
                filteredOrder: order,
              },
            },
          },
        }).ok,
      ).toBe(true);
    }
    expect(
      (
        await rateStudyCard(ctx, {
          filteredDeckId: "fd-resched-wait",
          cardId: reschedWaitC.cardId,
          rating: 1,
          durationMs: 1_000,
          now: BASE_NOW,
        })
      ).ok,
    ).toBe(true);
    const reschedWaitCAfter = loadCardStudyDetail(db, seed.collectionId, reschedWaitC.cardId)?.card
      .scheduling;
    expect(reschedWaitCAfter?.filteredDeckId).toBe("fd-resched-wait");
    expect(reschedWaitCAfter?.state).toBe("learning");
    expect(reschedWaitCAfter?.dueAt).toBe(BASE_NOW + 30 * 60_000);
    const reschedWaitingFallback = await getStudySession(ctx, {
      filteredDeckId: "fd-resched-wait",
      admittedCardId: reschedWaitC.cardId,
      now: BASE_NOW + 1_000,
    });
    expect(reschedWaitingFallback.ok).toBe(true);
    if (!reschedWaitingFallback.ok) throw new Error(reschedWaitingFallback.error);
    expect(reschedWaitingFallback.data.status).toBe("active");
    expect(reschedWaitingFallback.data.card?.cardId).toBe(reschedWaitD.cardId);

    const reschedWaitingEarly = await getStudySession(ctx, {
      filteredDeckId: "fd-resched-wait",
      admittedCardId: reschedWaitC.cardId,
      studyEarly: true,
      now: BASE_NOW + 1_000,
    });
    expect(reschedWaitingEarly.ok).toBe(true);
    if (!reschedWaitingEarly.ok) throw new Error(reschedWaitingEarly.error);
    expect(reschedWaitingEarly.data.status).toBe("active");
    expect(reschedWaitingEarly.data.card?.cardId).toBe(reschedWaitC.cardId);

    // Once C enters the 20m learn-ahead window (15m left), mainPool D precedes learn_ahead C,
    // yet admittedCardId preserves learn_ahead C.
    const reschedLearnAheadUnpinned = await getStudySession(ctx, {
      filteredDeckId: "fd-resched-wait",
      now: BASE_NOW + 15 * 60_000,
    });
    expect(reschedLearnAheadUnpinned.ok && reschedLearnAheadUnpinned.data.card?.cardId).toBe(
      reschedWaitD.cardId,
    );
    const reschedLearnAheadPinned = await getStudySession(ctx, {
      filteredDeckId: "fd-resched-wait",
      admittedCardId: reschedWaitC.cardId,
      now: BASE_NOW + 15 * 60_000,
    });
    expect(reschedLearnAheadPinned.ok && reschedLearnAheadPinned.data.card?.cardId).toBe(
      reschedWaitC.cardId,
    );

    // When all Cards in the Reschedule Filtered Deck are waiting, admittedCardId falls back to
    // waiting_learning instead of forcing C active.
    expect(
      (
        await rateStudyCard(ctx, {
          filteredDeckId: "fd-resched-wait",
          cardId: reschedWaitD.cardId,
          rating: 1,
          durationMs: 1_000,
          now: BASE_NOW + 2_000,
        })
      ).ok,
    ).toBe(true);
    const reschedAllWaiting = await getStudySession(ctx, {
      filteredDeckId: "fd-resched-wait",
      admittedCardId: reschedWaitC.cardId,
      now: BASE_NOW + 3_000,
    });
    expect(reschedAllWaiting.ok).toBe(true);
    if (!reschedAllWaiting.ok) throw new Error(reschedAllWaiting.error);
    expect(reschedAllWaiting.data.status).toBe("waiting_learning");
    expect(reschedAllWaiting.data.card).toBeNull();

    // Member 5: Daily limit hit by another tab — unpinned session is caught_up, while
    // admittedCardId still selects the eligible Card (matching Rating Admission).
    const capDeck = createCollectionDeck(ctx, {
      id: "deck-cap",
      name: "Capped Deck",
      parentDeckId: null,
    });
    if (!capDeck.ok) throw new Error(capDeck.error);
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-cap-preset",
        collectionId: seed.collectionId,
        command: {
          type: "deck_preset.create",
          payload: {
            id: "preset-cap",
            name: "Cap 1",
            config: { ...DEFAULT_DECK_PRESET_CONFIG, newPerDay: 1 },
          },
        },
      }).ok,
    ).toBe(true);
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-assign-cap",
        collectionId: seed.collectionId,
        command: { type: "deck.update", payload: { id: "deck-cap", presetId: "preset-cap" } },
      }).ok,
    ).toBe(true);
    const capA = await createBasic("Cap A", "Answer", "deck-cap");
    const capB = await createBasic("Cap B", "Answer", "deck-cap");
    expect(
      (
        await rateStudyCard(ctx, {
          deckId: "deck-cap",
          cardId: capA.cardId,
          rating: 4,
          durationMs: 1000,
          now: BASE_NOW,
        })
      ).ok,
    ).toBe(true);
    const unpinnedCap = await getStudySession(ctx, { deckId: "deck-cap", now: BASE_NOW + 1_000 });
    expect(unpinnedCap.ok && unpinnedCap.data.status).toBe("caught_up");
    const pinnedCap = await getStudySession(ctx, {
      deckId: "deck-cap",
      admittedCardId: capB.cardId,
      now: BASE_NOW + 1_000,
    });
    expect(pinnedCap.ok).toBe(true);
    if (!pinnedCap.ok) throw new Error(pinnedCap.error);
    expect(pinnedCap.data.status).toBe("active");
    expect(pinnedCap.data.card?.cardId).toBe(capB.cardId);

    // Negative cases: not-yet-due, suspended, buried, trashed, and wrong-Deck Cards all fall back
    // to queue.nextCardId instead of being forced onto screen like preferredCardId.
    const negDeck = createCollectionDeck(ctx, {
      id: "deck-neg",
      name: "Neg Deck",
      parentDeckId: null,
    });
    if (!negDeck.ok) throw new Error(negDeck.error);
    const negDue = await createBasic("Neg due", "Answer", "deck-neg");
    const negFuture = await createBasic("Neg future", "Answer", "deck-neg");
    const negWaiting = await createBasic("Neg waiting", "Answer", "deck-neg");
    const negSuspended = await createBasic("Neg suspended", "Answer", "deck-neg");
    const negBuried = await createBasic("Neg buried", "Answer", "deck-neg");
    const negTrashed = await createBasic("Neg trashed", "Answer", "deck-neg");
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-neg-future",
        collectionId: seed.collectionId,
        command: {
          type: "card.update_scheduling",
          payload: {
            id: negFuture.cardId,
            scheduling: {
              ...createInitialSchedulingState(0),
              state: "review",
              dueDay: "2026-06-20",
            },
          },
        },
      }).ok,
    ).toBe(true);
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-neg-waiting",
        collectionId: seed.collectionId,
        command: {
          type: "card.update_scheduling",
          payload: {
            id: negWaiting.cardId,
            scheduling: {
              ...createInitialSchedulingState(0),
              state: "learning",
              dueAt: BASE_NOW + 45 * 60_000,
              dueDay: null,
              stepIndex: 1,
            },
          },
        },
      }).ok,
    ).toBe(true);
    expect(
      (
        await applyStudyCardAction(ctx, {
          deckId: "deck-neg",
          cardId: negSuspended.cardId,
          action: "suspend_card",
          now: BASE_NOW,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await applyStudyCardAction(ctx, {
          deckId: "deck-neg",
          cardId: negBuried.cardId,
          action: "bury_card",
          now: BASE_NOW,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await applyStudyCardAction(ctx, {
          deckId: "deck-neg",
          cardId: negTrashed.cardId,
          action: "trash_note",
          now: BASE_NOW,
        })
      ).ok,
    ).toBe(true);

    for (const ineligibleCardId of [
      negFuture.cardId,
      negWaiting.cardId,
      negSuspended.cardId,
      negBuried.cardId,
      negTrashed.cardId,
      capB.cardId, // different Deck
    ]) {
      const res = await getStudySession(ctx, {
        deckId: "deck-neg",
        admittedCardId: ineligibleCardId,
        now: BASE_NOW,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error(res.error);
      expect(res.data.card?.cardId).toBe(negDue.cardId);
    }

    const negWaitingEarly = await getStudySession(ctx, {
      deckId: "deck-neg",
      admittedCardId: negWaiting.cardId,
      studyEarly: true,
      now: BASE_NOW,
    });
    expect(negWaitingEarly.ok && negWaitingEarly.data.card?.cardId).toBe(negWaiting.cardId);
  });

  it("counts buried and suspended Cards in totalCardsInDeck for a caught-up Filtered Deck so Empty stays reachable (#310)", async () => {
    const db = setupDb();
    const seed = insertUser(db, "u1", "u1@example.com");
    const ctx = collectionOf(db, "u1");

    const createTaggedNote = async (front: string, deckId = seed.defaultDeckId) => {
      const created = await createCollectionNote(ctx, {
        noteTypeId: seed.standardNoteTypeIds.basic,
        deckId,
        fields: { Front: front, Back: "Answer" },
        tags: ["fd-hold"],
      });
      if (!created.ok) throw new Error(created.error);
      const cardId = created.data.generatedCards[0]?.id;
      if (!cardId) throw new Error("Expected generated card");
      return { noteId: created.data.noteId, cardId };
    };

    const buriedCard = await createTaggedNote("Buried in FD");
    const suspendedCard = await createTaggedNote("Suspended in FD");
    const trashedCard = await createTaggedNote("Trashed in FD");

    const createdFd = executeCollectionCommand(db, {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-fd-hold-create",
      collectionId: seed.collectionId,
      command: {
        type: "filtered_deck.create",
        payload: {
          id: "fd-hold",
          name: "Held FD",
          filters: [{ search: "tag:fd-hold", limit: 10, order: "order_added" }],
          reschedule: true,
          buildNow: true,
        },
      },
    });
    expect(createdFd.ok).toBe(true);

    expect(
      (
        await applyStudyCardAction(ctx, {
          filteredDeckId: "fd-hold",
          cardId: buriedCard.cardId,
          action: "bury_card",
          now: BASE_NOW,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await applyStudyCardAction(ctx, {
          filteredDeckId: "fd-hold",
          cardId: suspendedCard.cardId,
          action: "suspend_card",
          now: BASE_NOW,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await applyStudyCardAction(ctx, {
          filteredDeckId: "fd-hold",
          cardId: trashedCard.cardId,
          action: "trash_note",
          now: BASE_NOW,
        })
      ).ok,
    ).toBe(true);

    // Both remaining pulled Cards are buried/suspended -> caught_up with totalCardsInDeck === 2
    const caughtUpWithHeld = await getStudySession(ctx, {
      filteredDeckId: "fd-hold",
      now: BASE_NOW,
    });
    expect(caughtUpWithHeld.ok).toBe(true);
    if (!caughtUpWithHeld.ok) throw new Error(caughtUpWithHeld.error);
    expect(caughtUpWithHeld.data.status).toBe("caught_up");
    expect(caughtUpWithHeld.data.card).toBeNull();
    expect(caughtUpWithHeld.data.counts.totalDue).toBe(0);
    expect(caughtUpWithHeld.data.totalCardsInDeck).toBe(2);

    // Emptying returns both buried and suspended Cards to their Home Decks; count drops to 0
    const emptied = emptyCollectionFilteredDeck(ctx, {
      filteredDeckId: "fd-hold",
      now: BASE_NOW + 1_000,
    });
    expect(emptied.ok).toBe(true);
    if (!emptied.ok) throw new Error(emptied.error);
    expect(emptied.data.returnedCount).toBe(3);

    expect(
      loadCardStudyDetail(db, seed.collectionId, buriedCard.cardId)?.card.scheduling.filteredDeckId,
    ).toBeNull();
    expect(
      loadCardStudyDetail(db, seed.collectionId, suspendedCard.cardId)?.card.scheduling
        .filteredDeckId,
    ).toBeNull();

    const trulyEmpty = await getStudySession(ctx, {
      filteredDeckId: "fd-hold",
      now: BASE_NOW + 1_000,
    });
    expect(trulyEmpty.ok).toBe(true);
    if (!trulyEmpty.ok) throw new Error(trulyEmpty.error);
    expect(trulyEmpty.data.status).toBe("caught_up");
    expect(trulyEmpty.data.totalCardsInDeck).toBe(0);
  });
});
