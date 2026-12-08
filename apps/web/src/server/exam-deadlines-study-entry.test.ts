import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureUserCollectionSeeded,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import {
  LAST_ACTIVE_STUDY_COOKIE,
  readLastActiveStudyTargetFromCookieHeader,
  serializeLastActiveStudyCookieValue,
} from "../lib/last-active-study";
import {
  createCollectionDeck,
  createCollectionNote,
  getUserCollectionOverview,
  unburyCollectionDeck,
} from "./collection-service";
import { updateCollectionDeckSettings } from "./deck-preset-service";
import { applyStudyCardAction, getStudySession, rateStudyCard } from "./study-service";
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
  const dir = mkdtempSync(join(tmpdir(), "openstudy-exam-study-svc-"));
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
}

describe("Exam Deadlines service, subtree Unbury & smart mobile Study tab entry (#53)", () => {
  it("unburies buried Cards across a Deck subtree and preserves existing overrides when updating Exam Deadline", async () => {
    const db = setupDb();
    insertUser(db, "u1", "u1@example.com");
    const seeded = ensureUserCollectionSeeded(db, "u1");
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);

    // Create Biology -> Genetics
    expect(
      createCollectionDeck(collectionOf(db, "u1"), {
        id: "d-bio",
        name: "Biology",
        operationId: "op-d-bio",
      }).ok,
    ).toBe(true);
    expect(
      createCollectionDeck(collectionOf(db, "u1"), {
        id: "d-gen",
        name: "Genetics",
        parentDeckId: "d-bio",
        operationId: "op-d-gen",
      }).ok,
    ).toBe(true);

    // Add 1 Basic Note in Genetics
    const noteRes = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic,
      deckId: "d-gen",
      fields: { Front: "DNA monomer", Back: "Nucleotide" },
      tags: [],
      operationId: "op-note-dna",
    });
    expect(noteRes.ok).toBe(true);
    if (!noteRes.ok) return;
    const cardId = noteRes.data.generatedCards[0]?.id;
    if (!cardId) throw new Error("Expected generated card");

    // Set today-only limits + desiredRetention on Biology, then set Exam Deadline on Biology -> both MUST coexist!
    expect(
      updateCollectionDeckSettings(collectionOf(db, "u1"), {
        deckId: "d-bio",
        overrides: {
          dailyLimits: { newPerDay: 25, studyDay: "2026-06-01" },
          desiredRetention: 0.92,
        },
        operationId: "op-bio-limits",
      }).ok,
    ).toBe(true);

    expect(
      updateCollectionDeckSettings(collectionOf(db, "u1"), {
        deckId: "d-bio",
        overrides: {
          examDeadline: { targetDate: "2026-06-15", leadTimeDays: 2 },
        },
        operationId: "op-bio-exam",
      }).ok,
    ).toBe(true);

    const overviewWithExam = getUserCollectionOverview(collectionOf(db, "u1"), now);
    expect(overviewWithExam.ok).toBe(true);
    if (!overviewWithExam.ok) return;
    const bioDeck = overviewWithExam.data.decks.find((d) => d.id === "d-bio");
    expect(bioDeck?.overrides).toEqual({
      dailyLimits: { newPerDay: 25, studyDay: "2026-06-01" },
      desiredRetention: 0.92,
      examDeadline: { targetDate: "2026-06-15", leadTimeDays: 2 },
    });

    // Bury the card via active review action
    const buryRes = await applyStudyCardAction(collectionOf(db, "u1"), {
      deckId: "d-bio",
      cardId,
      action: "bury_card",
      operationId: "op-bury-dna",
      now,
    });
    expect(buryRes.ok).toBe(true);
    if (!buryRes.ok) return;
    expect(buryRes.data.nextSession.status).toBe("caught_up");

    // Verify buriedCount = 1 on both Biology and Genetics
    const beforeUnbury = getUserCollectionOverview(collectionOf(db, "u1"), now);
    expect(beforeUnbury.ok).toBe(true);
    if (!beforeUnbury.ok) return;
    expect(beforeUnbury.data.decks.find((d) => d.id === "d-bio")?.buriedCount).toBe(1);
    expect(beforeUnbury.data.decks.find((d) => d.id === "d-gen")?.buriedCount).toBe(1);

    // Unbury Biology subtree -> restores Genetics card immediately
    const unburyRes = unburyCollectionDeck(collectionOf(db, "u1"), {
      deckId: "d-bio",
      operationId: "op-unbury-bio",
      now,
    });
    expect(unburyRes.ok).toBe(true);
    if (!unburyRes.ok) return;
    expect(unburyRes.data.unburiedCardIds).toEqual([cardId]);

    const afterSession = await getStudySession(collectionOf(db, "u1"), { deckId: "d-bio", now });
    expect(afterSession.ok).toBe(true);
    if (!afterSession.ok) return;
    expect(afterSession.data.status).toBe("active");
    expect(afterSession.data.card?.cardId).toBe(cardId);
  });

  it("smart Study tab entry resumes last active due Deck, falls back to first due Deck, or returns Collection-wide caught_up", async () => {
    const db = setupDb();
    insertUser(db, "u1", "u1@example.com");
    const seeded = ensureUserCollectionSeeded(db, "u1");
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);

    // Create two Decks: Alpha and Beta
    expect(
      createCollectionDeck(collectionOf(db, "u1"), {
        id: "d-alpha",
        name: "Alpha",
        operationId: "op-alpha",
      }).ok,
    ).toBe(true);
    expect(
      createCollectionDeck(collectionOf(db, "u1"), {
        id: "d-beta",
        name: "Beta",
        operationId: "op-beta",
      }).ok,
    ).toBe(true);

    // 1. With zero cards due anywhere -> smart entry returns scope="collection", status="caught_up"
    const emptySmart = await getStudySession(collectionOf(db, "u1"), { now });
    expect(emptySmart.ok).toBe(true);
    if (!emptySmart.ok) return;
    expect(emptySmart.data.scope).toBe("collection");
    expect(emptySmart.data.status).toBe("caught_up");

    // Explicit deckId ALWAYS returns scope="deck"
    const explicitEmpty = await getStudySession(collectionOf(db, "u1"), { deckId: "d-alpha", now });
    expect(explicitEmpty.ok).toBe(true);
    if (!explicitEmpty.ok) return;
    expect(explicitEmpty.data.scope).toBe("deck");
    expect(explicitEmpty.data.status).toBe("caught_up");

    // 2. Add 1 card to Alpha and 1 card to Beta
    const noteAlpha = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic,
      deckId: "d-alpha",
      fields: { Front: "Alpha Q", Back: "Alpha A" },
      tags: [],
      operationId: "op-note-alpha",
    });
    const noteBeta = await createCollectionNote(collectionOf(db, "u1"), {
      noteTypeId: seeded.standardNoteTypeIds.basic,
      deckId: "d-beta",
      fields: { Front: "Beta Q", Back: "Beta A" },
      tags: [],
      operationId: "op-note-beta",
    });
    expect(noteAlpha.ok && noteBeta.ok).toBe(true);
    if (!noteBeta.ok) return;
    const betaCardId = noteBeta.data.generatedCards[0]?.id;
    if (!betaCardId) throw new Error("Expected Beta card");

    // 3. Smart entry with lastActiveTarget = Beta -> resumes Beta even though Alpha is earlier alphabetically!
    const resumeBeta = await getStudySession(collectionOf(db, "u1"), {
      lastActiveTarget: { kind: "deck", deckId: "d-beta" },
      now,
    });
    expect(resumeBeta.ok).toBe(true);
    if (!resumeBeta.ok) return;
    expect(resumeBeta.data.scope).toBe("deck");
    expect(resumeBeta.data.status).toBe("active");
    expect(resumeBeta.data.deckId).toBe("d-beta");

    // 4. Graduate Beta's only card via Easy so Beta has 0 due -> smart entry with lastActiveTarget = Beta falls back to first due Deck (Alpha)!
    const rateBeta = await rateStudyCard(collectionOf(db, "u1"), {
      deckId: "d-beta",
      cardId: betaCardId,
      rating: 4,
      durationMs: 2500,
      operationId: "op-rate-beta",
      now,
    });
    expect(rateBeta.ok).toBe(true);

    const fallbackAlpha = await getStudySession(collectionOf(db, "u1"), {
      lastActiveTarget: { kind: "deck", deckId: "d-beta" },
      now,
    });
    expect(fallbackAlpha.ok).toBe(true);
    if (!fallbackAlpha.ok) return;
    expect(fallbackAlpha.data.scope).toBe("deck");
    expect(fallbackAlpha.data.status).toBe("active");
    expect(fallbackAlpha.data.deckId).toBe("d-alpha");
  });

  it("serializes and parses user-scoped lastActiveStudyTarget cookies safely", () => {
    const cookieVal = serializeLastActiveStudyCookieValue("user-1", {
      kind: "deck",
      deckId: "deck-42",
    });
    const header = `other=1; ${LAST_ACTIVE_STUDY_COOKIE}=${cookieVal}; theme=dark`;

    expect(readLastActiveStudyTargetFromCookieHeader(header, "user-1")).toEqual({
      kind: "deck",
      deckId: "deck-42",
    });
    // Different user must NEVER inherit another user's last-active study target!
    expect(readLastActiveStudyTargetFromCookieHeader(header, "user-2")).toBeNull();
    expect(readLastActiveStudyTargetFromCookieHeader(null, "user-1")).toBeNull();
  });
});
