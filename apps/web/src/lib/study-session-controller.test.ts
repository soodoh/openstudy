import { describe, expect, test } from "bun:test";
import type { StudyDay } from "@openstudy/domain";
import { createElement, StrictMode } from "react";
import { renderToString } from "react-dom/server";
import type {
  CollectionOverviewData,
  NoteDetailData,
  RateStudyCardData,
  RevealStudyCardData,
  StudyActiveCardFront,
  StudyCardActionData,
  StudyCardInfoData,
  StudyRatingPreviews,
  StudySessionData,
  UndoStudyActionData,
} from "../server/runtime-registry";
import { ApiError } from "./http-error";
import type { PatchCollectionNoteResult } from "./note-editor-client";
import type { StudyMutationOutcome, StudySessionTransport } from "./study-client";
import {
  createStudySessionController,
  STUDY_UNDO_STACK_LIMIT,
  type StudySessionSnapshot,
  useStudySessionController,
} from "./study-session-controller";

const STUDY_DAY = "2026-12-24" as StudyDay;

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeCardFront(overrides?: Partial<StudyActiveCardFront>): StudyActiveCardFront {
  return {
    cardId: "card-1",
    noteId: "note-1",
    homeDeckId: "deck-1",
    homeDeckName: "Default",
    homeDeckPath: "Default",
    noteTypeName: "Basic",
    templateName: "Card 1",
    seed: "seed-1",
    frontHtml: "<p>Question 1</p>",
    css: "",
    frontAudio: [],
    mediaAssetIds: [],
    mediaUrls: {},
    mediaUrlsExpiresAt: null,
    hasTypeIn: false,
    maxAnswerSeconds: 60,
    ...overrides,
  };
}

function makeSession(overrides?: Partial<StudySessionData>): StudySessionData {
  return {
    scope: "deck",
    deckId: "deck-1",
    filteredDeckId: null,
    filteredDeckMode: null,
    deckName: "Default",
    deckPath: "Default",
    studyDay: STUDY_DAY,
    collectionRevision: 5,
    status: "active",
    studyEarly: false,
    counts: { newCount: 1, learnCount: 0, dueCount: 1, totalDue: 2 },
    totalCardsInDeck: 2,
    card: makeCardFront(),
    nextWaitingLearningDueAt: null,
    waitingLearningCount: 0,
    allowedMediaOrigin: null,
    ...overrides,
  };
}

function makeRatingPreviews(): StudyRatingPreviews {
  return {
    1: {
      rating: 1,
      label: "1m",
      intervalKind: "intraday",
      delayMs: 60_000,
      intervalDays: null,
      dueAt: 1000,
      dueDay: null,
    },
    2: {
      rating: 2,
      label: "6m",
      intervalKind: "intraday",
      delayMs: 360_000,
      intervalDays: null,
      dueAt: 2000,
      dueDay: null,
    },
    3: {
      rating: 3,
      label: "10m",
      intervalKind: "intraday",
      delayMs: 600_000,
      intervalDays: null,
      dueAt: 3000,
      dueDay: null,
    },
    4: {
      rating: 4,
      label: "4d",
      intervalKind: "interday",
      delayMs: null,
      intervalDays: 4,
      dueAt: null,
      dueDay: STUDY_DAY,
    },
  };
}

function makeReveal(overrides?: Partial<RevealStudyCardData>): RevealStudyCardData {
  return {
    cardId: "card-1",
    backHtml: "<p>Answer 1</p>",
    backCss: "",
    backAudio: [],
    mediaAssetIds: [],
    mediaUrls: {},
    mediaUrlsExpiresAt: null,
    collectionRevision: 5,
    attemptId: "attempt-1",
    gradingResult: null,
    ratingPreviews: makeRatingPreviews(),
    ...overrides,
  };
}

function makeNoteDetail(overrides?: Partial<NoteDetailData>): NoteDetailData {
  return {
    revision: 5,
    note: {
      id: "note-1",
      collectionId: "col-1",
      noteTypeId: "nt-basic",
      fields: { Front: "Question 1", Back: "Answer 1" },
      tags: ["bio"],
      sortFieldNormalized: "question 1",
      createdAt: 1000,
      updatedAt: 1000,
      trashedAt: null,
      trashReason: null,
    } as NoteDetailData["note"],
    noteType: {
      id: "nt-basic",
      name: "Basic",
    } as NoteDetailData["noteType"],
    cards: [
      {
        id: "card-1",
        deckId: "deck-1",
        generationKey: "t1",
        trashedAt: null,
        trashReason: null,
        scheduling: { reps: 1 },
      },
    ] as unknown as NoteDetailData["cards"],
    ...overrides,
  };
}

interface FakeTransportHandlers {
  loadSession?: StudySessionTransport["loadSession"];
  revealCard?: StudySessionTransport["revealCard"];
  rateCard?: StudySessionTransport["rateCard"];
  applyCardAction?: StudySessionTransport["applyCardAction"];
  undoAction?: StudySessionTransport["undoAction"];
  getCardInfo?: StudySessionTransport["getCardInfo"];
  getNoteDetail?: StudySessionTransport["getNoteDetail"];
  patchNote?: StudySessionTransport["patchNote"];
}

function createFakeTransport(handlers: FakeTransportHandlers = {}) {
  const calls = {
    loadSession: [] as Parameters<StudySessionTransport["loadSession"]>[0][],
    revealCard: [] as Parameters<StudySessionTransport["revealCard"]>[0][],
    rateCard: [] as Parameters<StudySessionTransport["rateCard"]>[0][],
    applyCardAction: [] as Parameters<StudySessionTransport["applyCardAction"]>[0][],
    undoAction: [] as Parameters<StudySessionTransport["undoAction"]>[0][],
    getCardInfo: [] as Array<{
      readonly cardId: string;
      readonly signal?: AbortSignal;
    }>,
    getNoteDetail: [] as Array<{
      readonly noteId: string;
      readonly signal?: AbortSignal;
    }>,
    patchNote: [] as Parameters<StudySessionTransport["patchNote"]>[0][],
  };

  const transport: StudySessionTransport = {
    async loadSession(input) {
      calls.loadSession.push(input);
      if (handlers.loadSession) return handlers.loadSession(input);
      return makeSession();
    },
    async revealCard(input) {
      calls.revealCard.push(input);
      if (handlers.revealCard) return handlers.revealCard(input);
      return makeReveal({ cardId: input.cardId });
    },
    async rateCard(input) {
      calls.rateCard.push(input);
      if (handlers.rateCard) return handlers.rateCard(input);
      return {
        status: "ok",
        data: {
          reviewId: "rev-1",
          cardId: input.cardId,
          rating: input.rating,
          studyDay: STUDY_DAY,
          durationMs: input.durationMs,
          nextScheduling: {} as RateStudyCardData["nextScheduling"],
          buriedSiblingIds: [],
          leechTriggered: false,
          leechActionApplied: null,
          addedLeechTag: false,
          undoEntry: {
            id: "undo-1",
            label: "Undo rating (Good)",
            cardId: input.cardId,
            action: { kind: "review", reviewId: "rev-1" },
          },
          nextSession: makeSession({
            collectionRevision: (input.baseRevision ?? 5) + 1,
            card: makeCardFront({ cardId: "card-2", noteId: "note-2", seed: "seed-2" }),
          }),
        },
      } satisfies StudyMutationOutcome<RateStudyCardData>;
    },
    async applyCardAction(input) {
      calls.applyCardAction.push(input);
      if (handlers.applyCardAction) return handlers.applyCardAction(input);
      return {
        status: "ok",
        data: {
          action: input.action.kind,
          affectedCardIds: [input.cardId],
          undoEntry: {
            id: `undo-${input.action.kind}`,
            label: `Undo ${input.action.kind}`,
            cardId: input.cardId,
            action: { kind: "unbury", cardIds: [input.cardId] },
          },
          nextSession: makeSession({
            collectionRevision: (input.baseRevision ?? 5) + 1,
            card: makeCardFront({ cardId: "card-2", noteId: "note-2", seed: "seed-2" }),
          }),
        },
      } satisfies StudyMutationOutcome<StudyCardActionData>;
    },
    async undoAction(input) {
      calls.undoAction.push(input);
      if (handlers.undoAction) return handlers.undoAction(input);
      return {
        status: "ok",
        data: {
          undoneLabel: input.entry.label,
          restoredCardId: input.entry.cardId,
          nextSession: makeSession({
            collectionRevision: (input.baseRevision ?? 5) + 1,
          }),
        },
      } satisfies StudyMutationOutcome<UndoStudyActionData>;
    },
    async getCardInfo(cardId, options) {
      calls.getCardInfo.push({ cardId, signal: options?.signal });
      if (handlers.getCardInfo) return handlers.getCardInfo(cardId, options);
      return { cardId, noteId: "note-1" } as StudyCardInfoData;
    },
    async getNoteDetail(noteId, options) {
      calls.getNoteDetail.push({ noteId, signal: options?.signal });
      if (handlers.getNoteDetail) return handlers.getNoteDetail(noteId, options);
      return makeNoteDetail();
    },
    async patchNote(input) {
      calls.patchNote.push(input);
      if (handlers.patchNote) return handlers.patchNote(input);
      return {
        status: "saved",
        noteId: input.noteId,
        noteDetail: makeNoteDetail({ revision: (input.baseRevision ?? 5) + 1 }),
      } satisfies PatchCollectionNoteResult;
    },
  };

  return { transport, calls };
}

describe("study-session-controller", () => {
  test("initializes referentially stable SSR-safe snapshots and advances observedRevision monotonically", () => {
    const { transport } = createFakeTransport();
    const controller = createStudySessionController({
      initialSession: makeSession({ collectionRevision: 5 }),
      initialOverviewRevision: 7,
      transport,
    });

    const first = controller.getSnapshot();
    expect(controller.getSnapshot()).toBe(first);
    expect(STUDY_UNDO_STACK_LIMIT).toBe(30);
    expect(first.announcement).toBeNull();
    expect(first.toast).toBeNull();
    expect(first.observedRevision).toBe(7);

    let notifications = 0;
    const unsubscribe = controller.subscribe(() => {
      notifications += 1;
    });

    // Lower or equal overview revisions do not regress or emit
    controller.syncOverviewRevision(4);
    controller.syncOverviewRevision(7);
    expect(controller.getSnapshot()).toBe(first);
    expect(notifications).toBe(0);

    // Higher overview revision advances observedRevision and emits a new snapshot
    controller.syncOverviewRevision(10);
    expect(notifications).toBe(1);
    expect(controller.getSnapshot().observedRevision).toBe(10);
    unsubscribe();
  });

  test("reveal emits single-announcement standard & Type-in messages without empty-string clears and preserves monotonic revision", async () => {
    let revealResponse = makeReveal({ collectionRevision: 8 });
    const { transport, calls } = createFakeTransport({
      revealCard: async () => revealResponse,
    });
    const controller = createStudySessionController({
      initialSession: makeSession({ collectionRevision: 6 }),
      transport,
      createOperationId: () => "op-fixed",
      now: () => 1234,
    });

    const observedSnapshots: StudySessionSnapshot[] = [];
    controller.subscribe(() => {
      observedSnapshots.push(controller.getSnapshot());
    });

    // 1. Standard reveal advances revision monotonically
    await controller.reveal({ cardId: "card-1" });
    expect(calls.revealCard[0]?.operationId).toBe("op-fixed");
    expect(controller.getSnapshot().announcement).toEqual({
      id: 1,
      message: "Answer revealed.",
    });
    expect(controller.getSnapshot().observedRevision).toBe(8);
    expect(controller.getSnapshot().session?.collectionRevision).toBe(8);
    // Never emitted a pre-request empty-string announcement clear
    expect(observedSnapshots.some((s) => s.announcement?.message === "")).toBe(false);

    // 2. Reveal with a LOWER collectionRevision never regresses session or observedRevision
    revealResponse = makeReveal({
      collectionRevision: 3,
      gradingResult: {
        kind: "type_in",
        passed: true,
        submitted: "Paris",
        expected: "Paris",
      } as NonNullable<RevealStudyCardData["gradingResult"]>,
    });
    await controller.reveal({ cardId: "card-1", submittedAnswer: "Paris" });
    expect(controller.getSnapshot().announcement).toEqual({
      id: 2,
      message: "Answer revealed. Type-in exact match.",
    });
    expect(controller.getSnapshot().observedRevision).toBe(8);
    expect(controller.getSnapshot().session?.collectionRevision).toBe(8);

    // 3. Type-in mismatch with non-empty input
    revealResponse = makeReveal({
      gradingResult: {
        kind: "type_in",
        passed: false,
        submitted: "  Lyon  ",
        expected: "  Paris  ",
      } as NonNullable<RevealStudyCardData["gradingResult"]>,
    });
    await controller.reveal({ cardId: "card-1", submittedAnswer: "  Lyon  " });
    expect(controller.getSnapshot().announcement).toEqual({
      id: 3,
      message: 'Answer revealed. Type-in mismatch: typed "Lyon", expected "Paris".',
    });

    // 4. Type-in mismatch with empty/whitespace input
    revealResponse = makeReveal({
      gradingResult: {
        kind: "type_in",
        passed: false,
        submitted: "   ",
        expected: "Paris",
      } as NonNullable<RevealStudyCardData["gradingResult"]>,
    });
    await controller.reveal({ cardId: "card-1", submittedAnswer: "   " });
    expect(controller.getSnapshot().announcement).toEqual({
      id: 4,
      message: 'Answer revealed. Type-in mismatch: typed "(empty)", expected "Paris".',
    });
  });

  test("reveal error sets error toast without updating announcement", async () => {
    const { transport } = createFakeTransport({
      revealCard: async () => {
        throw new Error("Server unreachable");
      },
    });
    const controller = createStudySessionController({
      initialSession: makeSession(),
      transport,
      now: () => 5000,
    });

    await controller.reveal({ cardId: "card-1" });
    expect(controller.getSnapshot().busy).toBe(false);
    expect(controller.getSnapshot().announcement).toBeNull();
    expect(controller.getSnapshot().toast).toEqual({
      id: "err-5000",
      message: "Server unreachable",
      tone: "error",
    });
  });

  test("rate formats intervals, Leech tag-only & auto-suspend warnings, singular/plural Sibling burials, and clears prior toast", async () => {
    let nextRateData: Partial<RateStudyCardData> = {};
    const { transport, calls } = createFakeTransport({
      rateCard: async (input) => ({
        status: "ok",
        data: {
          reviewId: "rev-1",
          cardId: input.cardId,
          rating: input.rating,
          studyDay: STUDY_DAY,
          durationMs: input.durationMs,
          nextScheduling: {} as RateStudyCardData["nextScheduling"],
          buriedSiblingIds: [],
          leechTriggered: false,
          leechActionApplied: null,
          addedLeechTag: false,
          undoEntry: {
            id: `undo-${calls.rateCard.length}`,
            label: "Undo rating (Good)",
            cardId: input.cardId,
            action: { kind: "review", reviewId: `rev-${calls.rateCard.length}` },
          },
          nextSession: makeSession({
            collectionRevision: (input.baseRevision ?? 5) + 1,
            card: makeCardFront({ cardId: "card-1", seed: `seed-${calls.rateCard.length + 1}` }),
          }),
          ...nextRateData,
        },
      }),
    });

    const controller = createStudySessionController({
      initialSession: makeSession({ collectionRevision: 5 }),
      initialOverviewRevision: 9,
      transport,
      createOperationId: () => "op-rate",
      now: () => 2000,
    });

    // 1. Leech tag-only warning after reveal (interval label + canUndo: true)
    await controller.reveal({ cardId: "card-1" });
    nextRateData = { leechTriggered: true, leechActionApplied: "tag_only" };
    await controller.rate({ cardId: "card-1", rating: 1, durationMs: 800, attemptId: "attempt-1" });
    expect(calls.rateCard[0]?.baseRevision).toBe(9);
    expect(controller.getSnapshot().observedRevision).toBe(10);
    expect(controller.getSnapshot().reveal).toBeNull();
    expect(controller.getSnapshot().announcement?.message).toBe("Rated Again. Next interval: 1m.");
    expect(controller.getSnapshot().toast).toEqual({
      id: "leech-2000",
      message: 'Card reached Leech threshold and tagged "leech".',
      tone: "warning",
      canUndo: true,
    });

    // 2. Leech auto-suspend warning (no reveal -> no interval suffix)
    nextRateData = { leechTriggered: true, leechActionApplied: "suspend" };
    await controller.rate({ cardId: "card-1", rating: 2, durationMs: 500, attemptId: null });
    expect(controller.getSnapshot().announcement?.message).toBe("Rated Hard.");
    expect(controller.getSnapshot().toast).toEqual({
      id: "leech-2000",
      message: 'Card reached Leech threshold: tagged "leech" and auto-suspended.',
      tone: "warning",
      canUndo: true,
    });

    // 3. Singular Sibling burial -> combined announcement + info toast (canUndo: false)
    await controller.reveal({ cardId: "card-1" });
    nextRateData = {
      leechTriggered: false,
      leechActionApplied: null,
      buriedSiblingIds: ["sib-1"],
    };
    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 600, attemptId: "attempt-1" });
    expect(controller.getSnapshot().announcement?.message).toBe(
      "Rated Good. Next interval: 10m. Buried 1 sibling Card until tomorrow.",
    );
    expect(controller.getSnapshot().toast).toEqual({
      id: "sib-2000",
      message: "Buried 1 sibling Card until tomorrow.",
      tone: "info",
      canUndo: false,
    });

    // 4. Plural Sibling burial
    await controller.reveal({ cardId: "card-1" });
    nextRateData = { buriedSiblingIds: ["sib-1", "sib-2"] };
    await controller.rate({ cardId: "card-1", rating: 4, durationMs: 400, attemptId: "attempt-1" });
    expect(controller.getSnapshot().announcement?.message).toBe(
      "Rated Easy. Next interval: 4d. Buried 2 sibling Cards until tomorrow.",
    );
    expect(controller.getSnapshot().toast).toEqual({
      id: "sib-2000",
      message: "Buried 2 sibling Cards until tomorrow.",
      tone: "info",
      canUndo: false,
    });

    // 5. Normal rating clears prior toast
    await controller.reveal({ cardId: "card-1" });
    nextRateData = { buriedSiblingIds: [] };
    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 400, attemptId: "attempt-1" });
    expect(controller.getSnapshot().announcement?.message).toBe("Rated Good. Next interval: 10m.");
    expect(controller.getSnapshot().toast).toBeNull();
    expect(controller.getSnapshot().undoStack).toHaveLength(5);
  });

  test("applyCardAction handles all 7 variants with exact copy, canUndo: true, undo push, and error fallback", async () => {
    let shouldFail = false;
    const { transport, calls } = createFakeTransport({
      applyCardAction: async (input) => {
        if (shouldFail) {
          throw "non-error-value";
        }
        return {
          status: "ok",
          data: {
            action: input.action.kind,
            affectedCardIds: [input.cardId],
            undoEntry: {
              id: `undo-${calls.applyCardAction.length}`,
              label: `Undo ${input.action.kind}`,
              cardId: input.cardId,
              action: { kind: "unbury", cardIds: [input.cardId] },
            },
            nextSession: makeSession({
              collectionRevision: (input.baseRevision ?? 5) + 1,
            }),
          },
        };
      },
    });

    const controller = createStudySessionController({
      initialSession: makeSession({ collectionRevision: 5 }),
      transport,
      now: () => 3000,
    });

    const cases = [
      {
        input: { kind: "bury_card" as const },
        toastId: "act-3000",
        message: "Buried Card until tomorrow.",
      },
      {
        input: { kind: "bury_note" as const },
        toastId: "act-3000",
        message: "Buried Note's Cards until tomorrow.",
      },
      {
        input: { kind: "suspend_card" as const },
        toastId: "act-3000",
        message: "Suspended Card.",
      },
      {
        input: { kind: "suspend_note" as const },
        toastId: "act-3000",
        message: "Suspended all Cards for this Note.",
      },
      {
        input: { kind: "trash_note" as const },
        toastId: "act-3000",
        message: "Moved Note to Trash.",
      },
      {
        input: {
          kind: "set_due_date" as const,
          payload: { minOffsetDays: 1, maxOffsetDays: 3, updateInterval: true },
        },
        toastId: "due-3000",
        message: "Updated Card due date.",
      },
      {
        input: {
          kind: "reset_card" as const,
          payload: { restoreNewPosition: true, resetCounts: false },
        },
        toastId: "reset-3000",
        message: "Reset Card to New.",
      },
    ] as const;

    for (const item of cases) {
      await controller.applyCardAction(item.input);
      expect(controller.getSnapshot().toast).toEqual({
        id: item.toastId,
        message: item.message,
        tone: "info",
        canUndo: true,
      });
      expect(controller.getSnapshot().announcement?.message).toBe(item.message);
    }
    expect(controller.getSnapshot().undoStack).toHaveLength(7);
    expect(controller.getSnapshot().observedRevision).toBe(12);

    // Non-Error rejection falls back to per-action copy without modifying announcement
    const prevAnnouncement = controller.getSnapshot().announcement;
    shouldFail = true;
    await controller.applyCardAction({
      kind: "set_due_date",
      payload: { minOffsetDays: 0, maxOffsetDays: 0, updateInterval: false },
    });
    expect(controller.getSnapshot().toast).toEqual({
      id: "err-3000",
      message: "Could not set Card due date.",
      tone: "error",
    });
    expect(controller.getSnapshot().announcement).toBe(prevAnnouncement);

    await controller.applyCardAction({
      kind: "reset_card",
      payload: { restoreNewPosition: false, resetCounts: true },
    });
    expect(controller.getSnapshot().toast?.message).toBe("Could not reset Card.");

    await controller.applyCardAction({ kind: "bury_card" });
    expect(controller.getSnapshot().toast?.message).toBe("Could not apply Card action.");
  });

  test("undo enforces 30-item cap, pops only on success, and formats every undo label cleanly", async () => {
    const labelsToTest: ReadonlyArray<readonly [string, string]> = [
      ["Undo rating (Again)", "Again rating undone."],
      ["Undo rating (Hard)", "Hard rating undone."],
      ["Undo rating (Good)", "Good rating undone."],
      ["Undo rating (Easy)", "Easy rating undone."],
      ["Undo Set Due Date", "Set Due Date undone."],
      ["Undo Reset Card", "Reset Card undone."],
      ["Undo Bury Card", "Bury Card undone."],
      ["Undo Bury Note", "Bury Note undone."],
      ["Undo Suspend Card", "Suspend Card undone."],
      ["Undo Suspend Note", "Suspend Note undone."],
      ["Undo Delete to Trash", "Delete to Trash undone."],
      ["Undo custom action.", "custom action undone."],
      ["rating (Hard)", "Hard rating undone."],
      ["Undo", "Action undone."],
      ["   ", "Action undone."],
    ];

    let labelQueue = labelsToTest.map(([label]) => label);
    let failUndo = false;
    let pushCount = 0;

    const { transport, calls } = createFakeTransport({
      rateCard: async (input) => {
        pushCount += 1;
        const label = labelQueue.shift() ?? `Undo item ${pushCount}`;
        return {
          status: "ok",
          data: {
            reviewId: `rev-${pushCount}`,
            cardId: input.cardId,
            rating: input.rating,
            studyDay: STUDY_DAY,
            durationMs: input.durationMs,
            nextScheduling: {} as RateStudyCardData["nextScheduling"],
            buriedSiblingIds: [],
            leechTriggered: false,
            leechActionApplied: null,
            addedLeechTag: false,
            undoEntry: {
              id: `undo-${pushCount}`,
              label,
              cardId: input.cardId,
              action: { kind: "review", reviewId: `rev-${pushCount}` },
            },
            nextSession: makeSession({ collectionRevision: (input.baseRevision ?? 5) + 1 }),
          },
        };
      },
      undoAction: async (input) => {
        if (failUndo) {
          throw new Error("Undo failed on server.");
        }
        return {
          status: "ok",
          data: {
            undoneLabel: input.entry.label,
            restoredCardId: input.entry.cardId,
            nextSession: makeSession({ collectionRevision: (input.baseRevision ?? 5) + 1 }),
          },
        };
      },
    });

    const controller = createStudySessionController({
      initialSession: makeSession({ collectionRevision: 1 }),
      transport,
      now: () => 4000,
    });

    // Push 35 entries: oldest 5 drop off, keeping last 30
    labelQueue = Array.from({ length: 35 }, (_, i) => `Undo item ${i + 1}`);
    for (let i = 0; i < 35; i += 1) {
      await controller.rate({ cardId: "card-1", rating: 3, durationMs: 100, attemptId: null });
    }
    expect(controller.getSnapshot().undoStack).toHaveLength(STUDY_UNDO_STACK_LIMIT);
    expect(controller.getSnapshot().undoStack[0]?.label).toBe("Undo item 6");
    expect(controller.getSnapshot().undoStack[29]?.label).toBe("Undo item 35");

    // Failed undo does NOT pop the entry and does NOT update announcement
    const announcementBeforeFail = controller.getSnapshot().announcement;
    failUndo = true;
    await controller.undo();
    expect(controller.getSnapshot().undoStack).toHaveLength(30);
    expect(controller.getSnapshot().toast).toEqual({
      id: "err-4000",
      message: "Undo failed on server.",
      tone: "error",
    });
    expect(controller.getSnapshot().announcement).toBe(announcementBeforeFail);

    // Succeeding undo pops top entry and emits canUndo: false
    failUndo = false;
    await controller.undo();
    expect(controller.getSnapshot().undoStack).toHaveLength(29);
    expect(controller.getSnapshot().toast).toEqual({
      id: "undo-4000",
      message: "item 35 undone.",
      tone: "info",
      canUndo: false,
    });
    expect(controller.getSnapshot().announcement?.message).toBe("item 35 undone.");
    expect(calls.undoAction.at(-1)?.baseRevision).toBe(36);

    // Exercise every migrated formatUndoneMessage case via controller.undo()
    labelQueue = labelsToTest.map(([label]) => label);
    for (const [, expected] of labelsToTest) {
      await controller.rate({ cardId: "card-1", rating: 3, durationMs: 100, attemptId: null });
      await controller.undo();
      expect(controller.getSnapshot().toast?.message).toBe(expected);
      expect(controller.getSnapshot().toast?.canUndo).toBe(false);
      expect(controller.getSnapshot().announcement?.message).toBe(expected);
    }
  });

  test("syncRouteSession, reloadSession, showFeedback, dismissToast, and refreshCaughtUpSession enforce target-reset, toast, and caught-up invariants", async () => {
    let loadedSession = makeSession({ collectionRevision: 12 });
    const { transport, calls } = createFakeTransport({
      loadSession: async () => loadedSession,
    });

    const controller = createStudySessionController({
      initialSession: makeSession({ scope: "deck", deckId: "deck-1", collectionRevision: 5 }),
      transport,
      now: () => 6000,
    });

    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 100, attemptId: null });
    expect(controller.getSnapshot().undoStack).toHaveLength(1);
    const savedAnnouncement = controller.getSnapshot().announcement;

    // 1. Same-target syncRouteSession preserves undoStack & announcement, clears reveal & toast, keeps revision monotonic
    await controller.reveal({ cardId: "card-2" });
    controller.showFeedback({
      idPrefix: "info",
      message: "Notice",
      tone: "info",
      announce: false,
    });
    const announcementBeforeSync = controller.getSnapshot().announcement;
    controller.syncRouteSession(
      makeSession({ scope: "deck", deckId: "deck-1", collectionRevision: 2 }),
    );
    expect(controller.getSnapshot().undoStack).toHaveLength(1);
    expect(controller.getSnapshot().announcement).toBe(announcementBeforeSync);
    expect(controller.getSnapshot().reveal).toBeNull();
    expect(controller.getSnapshot().toast).toBeNull();
    expect(controller.getSnapshot().observedRevision).toBe(6);

    // 2. reloadSession clears stale-* toast but preserves non-stale (rebuild-*) toasts
    controller.showFeedback({
      idPrefix: "stale",
      message: "Your Collection changed elsewhere. Please try again.",
      tone: "info",
      canUndo: false,
      announce: true,
    });
    expect(controller.getSnapshot().announcement?.id).toBeGreaterThan(savedAnnouncement?.id ?? 0);
    loadedSession = makeSession({ scope: "deck", deckId: "deck-1", collectionRevision: 12 });
    await controller.reloadSession({ studyEarly: true });
    expect(calls.loadSession.at(-1)?.studyEarly).toBe(true);
    expect(controller.getSnapshot().toast).toBeNull();
    expect(controller.getSnapshot().undoStack).toHaveLength(1);

    controller.showFeedback({
      idPrefix: "rebuild",
      message: "Rebuilt Filtered Deck (2 Cards).",
      tone: "info",
      canUndo: false,
      announce: true,
    });
    await controller.reloadSession({ studyEarly: false });
    expect(controller.getSnapshot().toast?.id).toBe("rebuild-6000");

    controller.dismissToast();
    expect(controller.getSnapshot().toast).toBeNull();

    // 3. reloadSession({ overrideDeckId }) resets undoStack & announcement when target changes
    loadedSession = makeSession({ scope: "deck", deckId: "deck-2", collectionRevision: 13 });
    await controller.reloadSession({ studyEarly: false, overrideDeckId: "deck-2" });
    expect(calls.loadSession.at(-1)?.target).toEqual({
      scope: "deck",
      deckId: "deck-2",
      filteredDeckId: null,
    });
    expect(controller.getSnapshot().undoStack).toEqual([]);
    expect(controller.getSnapshot().announcement).toBeNull();

    // 4. Different-target syncRouteSession resets undoStack & announcement
    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 100, attemptId: null });
    expect(controller.getSnapshot().undoStack).toHaveLength(1);
    controller.syncRouteSession(
      makeSession({
        scope: "filtered_deck",
        deckId: "deck-2",
        filteredDeckId: "fd-1",
        status: "caught_up",
        card: null,
        totalCardsInDeck: 1,
        collectionRevision: 15,
      }),
    );
    expect(controller.getSnapshot().undoStack).toEqual([]);
    expect(controller.getSnapshot().announcement).toBeNull();

    // 5. refreshCaughtUpSession updates session when still caught_up, and keeps caught_up mounted while advancing revision when active
    loadedSession = makeSession({
      scope: "filtered_deck",
      deckId: "deck-2",
      filteredDeckId: "fd-1",
      status: "caught_up",
      card: null,
      totalCardsInDeck: 0,
      collectionRevision: 16,
    });
    await controller.refreshCaughtUpSession();
    expect(controller.getSnapshot().session?.status).toBe("caught_up");
    expect(controller.getSnapshot().session?.totalCardsInDeck).toBe(0);
    expect(controller.getSnapshot().observedRevision).toBe(16);

    loadedSession = makeSession({
      scope: "filtered_deck",
      deckId: "deck-2",
      filteredDeckId: "fd-1",
      status: "active",
      card: makeCardFront(),
      collectionRevision: 19,
    });
    await controller.refreshCaughtUpSession();
    expect(controller.getSnapshot().session?.status).toBe("caught_up");
    expect(controller.getSnapshot().observedRevision).toBe(19);
    expect(controller.getSnapshot().session?.collectionRevision).toBe(19);
  });

  test("409 card_not_eligible and stale_base_revision recover via shared recoverStaleSession across rate, action, and undo", async () => {
    let rateOutcome: StudyMutationOutcome<RateStudyCardData> = { status: "card_not_eligible" };
    let actionOutcome: StudyMutationOutcome<StudyCardActionData> = {
      status: "stale_base_revision",
    };
    let undoOutcome: StudyMutationOutcome<UndoStudyActionData> = {
      status: "stale_base_revision",
    };
    let nextLoadedSession = makeSession({
      status: "caught_up",
      card: null,
      collectionRevision: 8,
    });
    let revealHandler: StudySessionTransport["revealCard"] = async (input) =>
      makeReveal({
        cardId: input.cardId,
        backHtml: "<p>Refreshed back</p>",
        collectionRevision: 11,
        attemptId: input.existingAttemptId ?? "attempt-1",
      });

    const { transport, calls } = createFakeTransport({
      loadSession: async () => nextLoadedSession,
      revealCard: (input) => revealHandler(input),
      rateCard: async () => rateOutcome,
      applyCardAction: async () => actionOutcome,
      undoAction: async () => undoOutcome,
    });

    const controller = createStudySessionController({
      initialSession: makeSession({
        collectionRevision: 5,
        card: makeCardFront({ cardId: "card-1", seed: "seed-1" }),
      }),
      transport,
      now: () => 7000,
    });

    // Seed an undo entry first so we verify every 409 recovery preserves undoStack
    rateOutcome = {
      status: "ok",
      data: {
        reviewId: "rev-seed",
        cardId: "card-1",
        rating: 3,
        studyDay: STUDY_DAY,
        durationMs: 100,
        nextScheduling: {} as RateStudyCardData["nextScheduling"],
        buriedSiblingIds: [],
        leechTriggered: false,
        leechActionApplied: null,
        addedLeechTag: false,
        undoEntry: {
          id: "undo-keep",
          label: "Undo rating (Good)",
          cardId: "card-0",
          action: { kind: "review", reviewId: "rev-seed" },
        },
        nextSession: makeSession({
          collectionRevision: 6,
          card: makeCardFront({ cardId: "card-1", seed: "seed-1" }),
        }),
      },
    };
    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 100, attemptId: null });
    expect(controller.getSnapshot().undoStack).toHaveLength(1);

    // 1. rate -> card_not_eligible: omits admittedCardId & preferredCardId, clears reveal, preserves undoStack
    await controller.reveal({ cardId: "card-1", submittedAnswer: "typed" });
    rateOutcome = { status: "card_not_eligible" };
    nextLoadedSession = makeSession({
      status: "caught_up",
      card: null,
      collectionRevision: 8,
    });
    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 500, attemptId: "attempt-1" });
    expect(calls.loadSession.at(-1)?.admittedCardId).toBeUndefined();
    expect(calls.loadSession.at(-1)?.preferredCardId).toBeUndefined();
    expect(controller.getSnapshot().reveal).toBeNull();
    expect(controller.getSnapshot().undoStack).toHaveLength(1);
    expect(controller.getSnapshot().toast).toEqual({
      id: "stale-7000",
      message: "This card is no longer due.",
      tone: "info",
      canUndo: false,
    });
    expect(controller.getSnapshot().announcement?.message).toBe("This card is no longer due.");

    // Reset back to active card-1 (same target -> preserves undoStack)
    controller.syncRouteSession(
      makeSession({
        collectionRevision: 9,
        card: makeCardFront({ cardId: "card-1", seed: "seed-1" }),
      }),
    );

    // 2. rate -> stale_base_revision on same cardId + same seed while revealed -> passes admittedCardId, calls refreshOnly reveal, advances revision monotonically
    await controller.reveal({ cardId: "card-1", submittedAnswer: "my answer" });
    rateOutcome = { status: "stale_base_revision" };
    nextLoadedSession = makeSession({
      collectionRevision: 10,
      card: makeCardFront({ cardId: "card-1", seed: "seed-1" }),
    });
    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 500, attemptId: "attempt-1" });
    expect(calls.loadSession.at(-1)?.admittedCardId).toBe("card-1");
    expect(calls.loadSession.at(-1)?.preferredCardId).toBeUndefined();
    expect(calls.revealCard.at(-1)).toMatchObject({
      cardId: "card-1",
      seed: "seed-1",
      submittedAnswer: "my answer",
      refreshOnly: true,
      existingAttemptId: "attempt-1",
    });
    expect(controller.getSnapshot().reveal?.backHtml).toBe("<p>Refreshed back</p>");
    expect(controller.getSnapshot().observedRevision).toBe(11);
    expect(controller.getSnapshot().session?.collectionRevision).toBe(11);
    expect(controller.getSnapshot().undoStack).toHaveLength(1);
    expect(controller.getSnapshot().toast).toEqual({
      id: "stale-7000",
      message: "Your Collection changed elsewhere. Please try again.",
      tone: "info",
      canUndo: false,
    });

    // 3. rate -> stale_base_revision when refreshOnly reveal fails -> clears reveal so stale previews cannot be rated
    revealHandler = async () => {
      throw new Error("Refresh failed");
    };
    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 500, attemptId: "attempt-1" });
    expect(controller.getSnapshot().reveal).toBeNull();
    expect(controller.getSnapshot().toast?.message).toBe(
      "Your Collection changed elsewhere. Please try again.",
    );

    // 4. rate -> stale_base_revision with same cardId but DIFFERENT seed -> clears reveal, emits refreshed message
    revealHandler = async (input) => makeReveal({ cardId: input.cardId, collectionRevision: 12 });
    await controller.reveal({ cardId: "card-1" });
    const revealCallsBeforeSeedMismatch = calls.revealCard.length;
    nextLoadedSession = makeSession({
      collectionRevision: 13,
      card: makeCardFront({ cardId: "card-1", seed: "seed-2" }),
    });
    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 500, attemptId: "attempt-1" });
    expect(calls.revealCard).toHaveLength(revealCallsBeforeSeedMismatch);
    expect(controller.getSnapshot().reveal).toBeNull();
    expect(controller.getSnapshot().toast).toEqual({
      id: "stale-7000",
      message: "Your Collection changed elsewhere. Your session has been refreshed.",
      tone: "info",
      canUndo: false,
    });

    // 5. rate -> stale_base_revision when card is no longer active/matching -> emits no longer due
    nextLoadedSession = makeSession({
      collectionRevision: 14,
      card: makeCardFront({ cardId: "card-other", seed: "seed-9" }),
    });
    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 500, attemptId: null });
    expect(controller.getSnapshot().toast?.message).toBe("This card is no longer due.");

    // 6. applyCardAction -> stale_base_revision passes active cardId as admittedCardId and handles same vs changed card
    actionOutcome = { status: "stale_base_revision" };
    nextLoadedSession = makeSession({
      collectionRevision: 15,
      card: makeCardFront({ cardId: "card-other", seed: "seed-9" }),
    });
    await controller.applyCardAction({ kind: "bury_card" });
    expect(calls.loadSession.at(-1)?.admittedCardId).toBe("card-other");
    expect(calls.loadSession.at(-1)?.preferredCardId).toBeUndefined();
    expect(controller.getSnapshot().toast?.message).toBe(
      "Your Collection changed elsewhere. Please try again.",
    );

    nextLoadedSession = makeSession({
      collectionRevision: 16,
      card: makeCardFront({ cardId: "card-next", seed: "seed-10" }),
    });
    await controller.applyCardAction({ kind: "suspend_card" });
    expect(controller.getSnapshot().toast?.message).toBe(
      "Your Collection changed elsewhere. Your session has been refreshed.",
    );

    // 7. undo -> stale_base_revision omits admittedCardId & preferredCardId, preserves undoStack, emits try-again copy
    undoOutcome = { status: "stale_base_revision" };
    nextLoadedSession = makeSession({
      collectionRevision: 17,
      card: makeCardFront({ cardId: "card-next", seed: "seed-10" }),
    });
    await controller.undo();
    expect(calls.loadSession.at(-1)?.admittedCardId).toBeUndefined();
    expect(calls.loadSession.at(-1)?.preferredCardId).toBeUndefined();
    expect(controller.getSnapshot().undoStack).toHaveLength(1);
    expect(controller.getSnapshot().toast).toEqual({
      id: "stale-7000",
      message: "Your Collection changed elsewhere. Please try again.",
      tone: "info",
      canUndo: false,
    });
  });

  test("openCardInfo and openEditNote abort prior/stale reads on reopen, close, card advance, target switch, and dispose", async () => {
    const cardInfoDeferreds: Array<Deferred<StudyCardInfoData>> = [];
    const noteDetailDeferreds: Array<Deferred<NoteDetailData>> = [];

    const { transport, calls } = createFakeTransport({
      getCardInfo: async () => {
        const d = createDeferred<StudyCardInfoData>();
        cardInfoDeferreds.push(d);
        return d.promise;
      },
      getNoteDetail: async () => {
        const d = createDeferred<NoteDetailData>();
        noteDetailDeferreds.push(d);
        return d.promise;
      },
    });

    const controller = createStudySessionController({
      initialSession: makeSession({
        collectionRevision: 5,
        card: makeCardFront({ cardId: "card-a", noteId: "note-a", seed: "seed-a" }),
      }),
      transport,
    });

    // 1. Reopening openCardInfo aborts first signal and discards first resolution
    const infoP1 = controller.openCardInfo();
    const signal1 = calls.getCardInfo[0]?.signal;
    expect(signal1?.aborted).toBe(false);
    expect(controller.getSnapshot().cardInfo).toEqual({
      open: true,
      data: null,
      loading: true,
      error: null,
    });

    const infoP2 = controller.openCardInfo();
    expect(signal1?.aborted).toBe(true);
    const signal2 = calls.getCardInfo[1]?.signal;
    expect(signal2?.aborted).toBe(false);

    cardInfoDeferreds[1]?.resolve({ cardId: "card-a", noteId: "note-a" } as StudyCardInfoData);
    await infoP2;
    expect(controller.getSnapshot().cardInfo.data?.cardId).toBe("card-a");
    expect(controller.getSnapshot().cardInfo.loading).toBe(false);

    // Late resolution or error from aborted request 1 is ignored
    cardInfoDeferreds[0]?.resolve({ cardId: "stale-card", noteId: "stale" } as StudyCardInfoData);
    await infoP1;
    expect(controller.getSnapshot().cardInfo.data?.cardId).toBe("card-a");

    // 2. closeCardInfo aborts in-flight request and ignores late error
    const infoP3 = controller.openCardInfo();
    const signal3 = calls.getCardInfo[2]?.signal;
    controller.closeCardInfo();
    expect(signal3?.aborted).toBe(true);
    expect(controller.getSnapshot().cardInfo.open).toBe(false);
    cardInfoDeferreds[2]?.reject(new Error("late failure"));
    await infoP3;
    expect(controller.getSnapshot().cardInfo.error).toBeNull();

    // 3. Advancing to Card B via rate aborts in-flight Card A openCardInfo and openEditNote
    const infoP4 = controller.openCardInfo();
    const editP1 = controller.openEditNote();
    const infoSignal4 = calls.getCardInfo[3]?.signal;
    const editSignal1 = calls.getNoteDetail[0]?.signal;
    expect(infoSignal4?.aborted).toBe(false);
    expect(editSignal1?.aborted).toBe(false);

    await controller.rate({ cardId: "card-a", rating: 3, durationMs: 300, attemptId: null });
    expect(infoSignal4?.aborted).toBe(true);
    expect(editSignal1?.aborted).toBe(true);

    cardInfoDeferreds[3]?.resolve({ cardId: "card-a", noteId: "note-a" } as StudyCardInfoData);
    noteDetailDeferreds[0]?.resolve(makeNoteDetail({ revision: 99 }));
    await Promise.all([infoP4, editP1]);
    expect(controller.getSnapshot().editNote.detail).toBeNull();
    expect(controller.getSnapshot().observedRevision).toBe(6);

    // 4. openEditNote succeeds on active Card B and advances observedRevision monotonically
    const editP2 = controller.openEditNote();
    noteDetailDeferreds[1]?.resolve(
      makeNoteDetail({
        revision: 12,
        note: { ...makeNoteDetail().note, id: "note-2" },
      }),
    );
    await editP2;
    expect(controller.getSnapshot().editNote.open).toBe(true);
    expect(controller.getSnapshot().editNote.detail?.note.id).toBe("note-2");
    expect(controller.getSnapshot().observedRevision).toBe(12);

    // 5. closeEditNote aborts in-flight edit read
    const editP3 = controller.openEditNote();
    const editSignal3 = calls.getNoteDetail[2]?.signal;
    controller.closeEditNote();
    expect(editSignal3?.aborted).toBe(true);
    noteDetailDeferreds[2]?.reject(new Error("late edit error"));
    await editP3;
    expect(controller.getSnapshot().editNote.error).toBeNull();

    // 6. syncRouteSession aborts in-flight reads
    const infoP5 = controller.openCardInfo();
    const editP4 = controller.openEditNote();
    const infoSignal5 = calls.getCardInfo[4]?.signal;
    const editSignal4 = calls.getNoteDetail[3]?.signal;
    controller.syncRouteSession(
      makeSession({ scope: "deck", deckId: "deck-2", collectionRevision: 15 }),
    );
    expect(infoSignal5?.aborted).toBe(true);
    expect(editSignal4?.aborted).toBe(true);
    cardInfoDeferreds[4]?.resolve({ cardId: "card-2", noteId: "note-2" } as StudyCardInfoData);
    noteDetailDeferreds[3]?.resolve(makeNoteDetail({ revision: 50 }));
    await Promise.all([infoP5, editP4]);
    expect(controller.getSnapshot().cardInfo.open).toBe(false);
    expect(controller.getSnapshot().editNote.open).toBe(false);

    // 7. dispose() aborts in-flight reads and discards late completions
    const infoP6 = controller.openCardInfo();
    const editP5 = controller.openEditNote();
    const infoSignal6 = calls.getCardInfo[5]?.signal;
    const editSignal5 = calls.getNoteDetail[4]?.signal;
    controller.dispose();
    expect(infoSignal6?.aborted).toBe(true);
    expect(editSignal5?.aborted).toBe(true);
    cardInfoDeferreds[5]?.resolve({ cardId: "card-1", noteId: "note-1" } as StudyCardInfoData);
    noteDetailDeferreds[4]?.resolve(makeNoteDetail({ revision: 77 }));
    await Promise.all([infoP6, editP5]);
    expect(controller.getSnapshot().observedRevision).toBe(15);
  });

  test("rejects re-entrant calls while busy and discards stale completions after syncRouteSession or dispose", async () => {
    const revealDeferred = createDeferred<RevealStudyCardData>();
    const rateDeferred = createDeferred<StudyMutationOutcome<RateStudyCardData>>();

    const { transport, calls } = createFakeTransport({
      revealCard: () => revealDeferred.promise,
      rateCard: () => rateDeferred.promise,
    });

    const controller = createStudySessionController({
      initialSession: makeSession({ collectionRevision: 5 }),
      transport,
    });

    // 1. Re-entrancy while reveal is in flight
    const firstReveal = controller.reveal({ cardId: "card-1" });
    expect(controller.getSnapshot().busy).toBe(true);

    await controller.reveal({ cardId: "card-1" });
    await controller.rate({ cardId: "card-1", rating: 3, durationMs: 100, attemptId: null });
    await controller.applyCardAction({ kind: "bury_card" });
    await controller.undo();
    await controller.reloadSession({ studyEarly: true });

    expect(calls.revealCard).toHaveLength(1);
    expect(calls.rateCard).toHaveLength(0);
    expect(calls.applyCardAction).toHaveLength(0);
    expect(calls.undoAction).toHaveLength(0);
    expect(calls.loadSession).toHaveLength(0);

    revealDeferred.resolve(makeReveal({ collectionRevision: 6 }));
    await firstReveal;
    expect(controller.getSnapshot().busy).toBe(false);

    // 2. syncRouteSession bumps sessionEpoch -> in-flight rate resolution is discarded
    const pendingRate = controller.rate({
      cardId: "card-1",
      rating: 3,
      durationMs: 200,
      attemptId: "attempt-1",
    });
    expect(controller.getSnapshot().busy).toBe(true);

    controller.syncRouteSession(
      makeSession({
        scope: "deck",
        deckId: "deck-other",
        collectionRevision: 7,
        card: makeCardFront({ cardId: "card-fresh", seed: "seed-fresh" }),
      }),
    );
    expect(controller.getSnapshot().busy).toBe(false);
    expect(controller.getSnapshot().session?.card?.cardId).toBe("card-fresh");

    rateDeferred.resolve({
      status: "ok",
      data: {
        reviewId: "rev-stale",
        cardId: "card-1",
        rating: 3,
        studyDay: STUDY_DAY,
        durationMs: 200,
        nextScheduling: {} as RateStudyCardData["nextScheduling"],
        buriedSiblingIds: [],
        leechTriggered: false,
        leechActionApplied: null,
        addedLeechTag: false,
        undoEntry: {
          id: "undo-stale",
          label: "Undo rating (Good)",
          cardId: "card-1",
          action: { kind: "review", reviewId: "rev-stale" },
        },
        nextSession: makeSession({
          deckId: "deck-1",
          collectionRevision: 99,
          card: makeCardFront({ cardId: "card-stale" }),
        }),
      },
    });
    await pendingRate;
    expect(controller.getSnapshot().session?.card?.cardId).toBe("card-fresh");
    expect(controller.getSnapshot().undoStack).toEqual([]);
    expect(controller.getSnapshot().observedRevision).toBe(7);

    // 3. dispose() discards in-flight mutation without notifying listeners
    const lateLoad = createDeferred<StudySessionData>();
    const { transport: disposeTransport } = createFakeTransport({
      loadSession: () => lateLoad.promise,
    });
    const disposable = createStudySessionController({
      initialSession: makeSession({ collectionRevision: 5 }),
      transport: disposeTransport,
    });
    let notifyCount = 0;
    disposable.subscribe(() => {
      notifyCount += 1;
    });
    const pendingReload = disposable.reloadSession({ studyEarly: true });
    expect(notifyCount).toBe(1);
    disposable.dispose();
    lateLoad.resolve(makeSession({ collectionRevision: 20 }));
    await pendingReload;
    expect(notifyCount).toBe(1);
    expect(disposable.getSnapshot().observedRevision).toBe(5);
  });

  test("Edit-in-Review handles orphan_confirmation_required, updateEditNoteRevision, refreshOnly reveal, clear-on-failure, and Orphaned Card eviction", async () => {
    let patchHandler: StudySessionTransport["patchNote"] = async () => ({
      status: "orphan_confirmation_required",
      impact: {
        cardsToTrash: 1,
        reviewedCardsToTrash: 1,
        cardsToReactivate: 0,
        cardsToCreate: 0,
      } as never,
    });
    let nextLoadedSession = makeSession({
      collectionRevision: 14,
      card: makeCardFront({ cardId: "card-1", noteId: "note-1", seed: "seed-1" }),
    });
    let revealHandler: StudySessionTransport["revealCard"] = async (input) =>
      makeReveal({
        cardId: input.cardId,
        backHtml: input.refreshOnly ? "<p>Refreshed after edit</p>" : "<p>Initial back</p>",
        collectionRevision: input.refreshOnly ? 15 : 7,
        attemptId: input.existingAttemptId ?? "attempt-1",
      });
    let noteDetailToReturn = makeNoteDetail({ revision: 6 });

    const overviewUpdates: CollectionOverviewData[] = [];
    let overviewRefreshCount = 0;

    const { transport, calls } = createFakeTransport({
      loadSession: async () => nextLoadedSession,
      revealCard: (input) => revealHandler(input),
      getNoteDetail: async () => noteDetailToReturn,
      patchNote: (input) => patchHandler(input),
    });

    const controller = createStudySessionController({
      initialSession: makeSession({
        collectionRevision: 6,
        card: makeCardFront({ cardId: "card-1", noteId: "note-1", seed: "seed-1" }),
      }),
      transport,
      now: () => 8000,
      onOverviewUpdated: (ov) => overviewUpdates.push(ov),
      onOverviewRefreshNeeded: () => {
        overviewRefreshCount += 1;
      },
    });

    // Seed undoStack to prove Edit-in-Review never resets undoStack
    await controller.applyCardAction({ kind: "bury_card" });
    controller.syncRouteSession(
      makeSession({
        collectionRevision: 7,
        card: makeCardFront({ cardId: "card-1", noteId: "note-1", seed: "seed-1" }),
      }),
    );
    expect(controller.getSnapshot().undoStack).toHaveLength(1);

    // Reveal with a submitted answer and open Edit Note
    await controller.reveal({ cardId: "card-1", submittedAnswer: "Paris" });
    await controller.openEditNote();

    // 1. updateEditNoteRevision advances both editNote.detail.revision and observedRevision monotonically
    controller.updateEditNoteRevision(9);
    expect(controller.getSnapshot().editNote.detail?.revision).toBe(9);
    expect(controller.getSnapshot().observedRevision).toBe(9);
    controller.updateEditNoteRevision(4); // lower must not regress
    expect(controller.getSnapshot().editNote.detail?.revision).toBe(9);
    expect(controller.getSnapshot().observedRevision).toBe(9);

    // Advance observedRevision higher via overview sync, verifying saveEditNote still uses editNote.detail.revision (9)
    controller.syncOverviewRevision(11);
    expect(controller.getSnapshot().observedRevision).toBe(11);

    // 2. orphan_confirmation_required returns untouched and keeps drawer open
    const orphanRes = await controller.saveEditNote({
      mode: "edit",
      noteTypeId: "nt-basic",
      deckId: "deck-1",
      fields: { Front: "Updated", Back: "Answer" },
      tags: ["bio"],
      confirmOrphanCards: false,
    });
    expect(orphanRes.status).toBe("orphan_confirmation_required");
    expect(calls.patchNote.at(-1)?.baseRevision).toBe(9);
    expect(controller.getSnapshot().editNote.open).toBe(true);
    expect(controller.getSnapshot().undoStack).toHaveLength(1);

    // 3. Successful save staying on same revealed Card calls overview callback, reloads with preferredCardId, and refreshes reveal via refreshOnly
    const returnedOverview = { collection: { revision: 13 } } as CollectionOverviewData;
    patchHandler = async (input) => ({
      status: "saved",
      noteId: input.noteId,
      noteDetail: makeNoteDetail({ revision: 13 }),
      overview: returnedOverview,
    });
    const saveRes1 = await controller.saveEditNote({
      mode: "edit",
      noteTypeId: "nt-basic",
      deckId: "deck-1",
      fields: { Front: "Updated", Back: "Answer" },
      tags: ["bio"],
      confirmOrphanCards: true,
    });
    expect(saveRes1).toEqual({ status: "saved", noteId: "note-1", cardCount: 1 });
    expect(overviewUpdates).toEqual([returnedOverview]);
    expect(calls.loadSession.at(-1)?.preferredCardId).toBe("card-1");
    expect(calls.revealCard.at(-1)).toMatchObject({
      cardId: "card-1",
      seed: "seed-1",
      submittedAnswer: "Paris",
      refreshOnly: true,
      existingAttemptId: "attempt-1",
    });
    expect(controller.getSnapshot().reveal?.backHtml).toBe("<p>Refreshed after edit</p>");
    expect(controller.getSnapshot().editNote.open).toBe(false);
    expect(controller.getSnapshot().undoStack).toHaveLength(1);
    expect(controller.getSnapshot().toast).toEqual({
      id: "edit-8000",
      message: "Saved Note changes.",
      tone: "info",
      canUndo: false,
    });

    // 4. Same-Card save when refreshOnly reveal fails clears reveal so stale previews cannot be rated
    noteDetailToReturn = makeNoteDetail({ revision: 15 });
    await controller.openEditNote();
    patchHandler = async (input) => ({
      status: "saved",
      noteId: input.noteId,
      noteDetail: makeNoteDetail({ revision: 16 }),
    });
    revealHandler = async () => {
      throw new Error("Refresh boom");
    };
    await controller.saveEditNote({
      mode: "edit",
      noteTypeId: "nt-basic",
      deckId: "deck-1",
      fields: { Front: "Updated 2", Back: "Answer" },
      tags: ["bio"],
      confirmOrphanCards: false,
    });
    expect(overviewRefreshCount).toBe(1);
    expect(controller.getSnapshot().reveal).toBeNull();
    expect(controller.getSnapshot().undoStack).toHaveLength(1);
    expect(controller.getSnapshot().toast?.message).toBe("Saved Note changes.");

    // 5. Orphaned Card eviction -> active next due Card message
    revealHandler = async (input) => makeReveal({ cardId: input.cardId });
    await controller.reveal({ cardId: "card-1" });
    await controller.openEditNote();
    patchHandler = async (input) => ({
      status: "saved",
      noteId: input.noteId,
      noteDetail: makeNoteDetail({
        revision: 17,
        cards: [
          {
            id: "card-1",
            deckId: "deck-1",
            generationKey: "c1",
            trashedAt: 9999,
            trashReason: "orphan",
            scheduling: { reps: 1 },
          },
          {
            id: "card-2",
            deckId: "deck-1",
            generationKey: "c2",
            trashedAt: null,
            trashReason: null,
            scheduling: { reps: 0 },
          },
        ] as unknown as NoteDetailData["cards"],
      }),
    });
    nextLoadedSession = makeSession({
      status: "active",
      collectionRevision: 17,
      card: makeCardFront({ cardId: "card-2", noteId: "note-1", seed: "seed-2" }),
    });
    await controller.saveEditNote({
      mode: "edit",
      noteTypeId: "nt-basic",
      deckId: "deck-1",
      fields: { Front: "Only c2", Back: "Answer" },
      tags: [],
      confirmOrphanCards: true,
    });
    expect(controller.getSnapshot().reveal).toBeNull();
    expect(controller.getSnapshot().undoStack).toHaveLength(1);
    expect(controller.getSnapshot().toast?.message).toBe(
      "Saved Note. Orphaned Card moved to Trash; advanced to next due Card.",
    );

    // 6. Orphaned Card eviction -> caught_up message
    await controller.openEditNote();
    patchHandler = async (input) => ({
      status: "saved",
      noteId: input.noteId,
      noteDetail: makeNoteDetail({
        revision: 18,
        cards: [
          {
            id: "card-2",
            deckId: "deck-1",
            generationKey: "c2",
            trashedAt: 9999,
            trashReason: "orphan",
            scheduling: { reps: 0 },
          },
        ] as unknown as NoteDetailData["cards"],
      }),
    });
    nextLoadedSession = makeSession({
      status: "caught_up",
      card: null,
      collectionRevision: 18,
    });
    await controller.saveEditNote({
      mode: "edit",
      noteTypeId: "nt-basic",
      deckId: "deck-1",
      fields: { Front: "No clozes", Back: "Answer" },
      tags: [],
      confirmOrphanCards: true,
    });
    expect(controller.getSnapshot().toast?.message).toBe(
      "Saved Note. Orphaned Card moved to Trash.",
    );
    expect(controller.getSnapshot().undoStack).toHaveLength(1);
  });

  test("Edit-in-Review 409 STALE_BASE_REVISION refreshes unrelated changes, refuses conflicting/missing Notes, and allows save when session.card becomes null", async () => {
    let patchHandler: StudySessionTransport["patchNote"] = async () => {
      throw new ApiError("Stale revision", { status: 409, code: "STALE_BASE_REVISION" });
    };
    let getNoteDetailHandler: StudySessionTransport["getNoteDetail"] = async () =>
      makeNoteDetail({ revision: 5 });
    let nextLoadedSession = makeSession({
      collectionRevision: 6,
      card: makeCardFront({ cardId: "card-1", noteId: "note-1", seed: "seed-1" }),
    });
    let overviewRefreshCount = 0;

    const { transport, calls } = createFakeTransport({
      loadSession: async () => nextLoadedSession,
      getNoteDetail: (id, opts) => getNoteDetailHandler(id, opts),
      patchNote: (input) => patchHandler(input),
    });

    const controller = createStudySessionController({
      initialSession: makeSession({
        collectionRevision: 5,
        card: makeCardFront({ cardId: "card-1", noteId: "note-1", seed: "seed-1" }),
      }),
      transport,
      onOverviewRefreshNeeded: () => {
        overviewRefreshCount += 1;
      },
    });

    await controller.openEditNote();
    expect(controller.getSnapshot().editNote.detail?.revision).toBe(5);

    // 1. Unrelated Collection change (same Note content, higher revision) + session turned caught_up (card: null)
    getNoteDetailHandler = async () => makeNoteDetail({ revision: 8 });
    nextLoadedSession = makeSession({
      status: "caught_up",
      card: null,
      collectionRevision: 8,
    });
    await expect(
      controller.saveEditNote({
        mode: "edit",
        noteTypeId: "nt-basic",
        deckId: "deck-1",
        fields: { Front: "Local draft", Back: "Answer 1" },
        tags: ["bio"],
        confirmOrphanCards: false,
      }),
    ).rejects.toThrow("Your Collection changed elsewhere. Please try again.");
    expect(overviewRefreshCount).toBe(1);
    expect(calls.loadSession.at(-1)?.admittedCardId).toBe("card-1");
    expect(controller.getSnapshot().editNote.open).toBe(true);
    expect(controller.getSnapshot().editNote.detail?.revision).toBe(8);
    expect(controller.getSnapshot().session?.card).toBeNull();

    // 2. Concurrent Note edit (fields changed) refuses overwrite and keeps revision at 8
    getNoteDetailHandler = async () =>
      makeNoteDetail({
        revision: 9,
        note: {
          ...makeNoteDetail().note,
          fields: { Front: "Other tab edit", Back: "Answer 1" },
        },
      });
    await expect(
      controller.saveEditNote({
        mode: "edit",
        noteTypeId: "nt-basic",
        deckId: "deck-1",
        fields: { Front: "Local draft", Back: "Answer 1" },
        tags: ["bio"],
        confirmOrphanCards: false,
      }),
    ).rejects.toThrow(
      "This Note changed elsewhere. Close and reopen the editor to load the latest version.",
    );
    expect(controller.getSnapshot().editNote.detail?.revision).toBe(8);

    // 3. Note trashed or 404 refuses save with missing-Note message
    getNoteDetailHandler = async () =>
      makeNoteDetail({
        revision: 10,
        note: { ...makeNoteDetail().note, trashedAt: 12345 },
      });
    await expect(
      controller.saveEditNote({
        mode: "edit",
        noteTypeId: "nt-basic",
        deckId: "deck-1",
        fields: { Front: "Local draft", Back: "Answer 1" },
        tags: ["bio"],
        confirmOrphanCards: false,
      }),
    ).rejects.toThrow(
      "This Note was moved to Trash or removed elsewhere. Close the editor to continue.",
    );

    getNoteDetailHandler = async () => {
      throw new ApiError("Not found", { status: 404 });
    };
    await expect(
      controller.saveEditNote({
        mode: "edit",
        noteTypeId: "nt-basic",
        deckId: "deck-1",
        fields: { Front: "Local draft", Back: "Answer 1" },
        tags: ["bio"],
        confirmOrphanCards: false,
      }),
    ).rejects.toThrow(
      "This Note was moved to Trash or removed elsewhere. Close the editor to continue.",
    );

    // 4. Retry succeeds even when session.card is null (using refreshed revision 8) and emits generic saved copy
    patchHandler = async (input) => ({
      status: "saved",
      noteId: input.noteId,
      noteDetail: makeNoteDetail({ revision: 11 }),
    });
    const finalRes = await controller.saveEditNote({
      mode: "edit",
      noteTypeId: "nt-basic",
      deckId: "deck-1",
      fields: { Front: "Local draft", Back: "Answer 1" },
      tags: ["bio"],
      confirmOrphanCards: false,
    });
    expect(calls.patchNote.at(-1)?.baseRevision).toBe(8);
    expect(finalRes).toEqual({ status: "saved", noteId: "note-1", cardCount: 1 });
    expect(controller.getSnapshot().editNote.open).toBe(false);
    expect(controller.getSnapshot().toast?.message).toBe("Saved Note changes.");
  });

  test("saveEditNote 409 catch skips recovery fetches when sessionEpoch changed or controller was disposed", async () => {
    const patchDeferred = createDeferred<PatchCollectionNoteResult>();
    let overviewRefreshCount = 0;
    const { transport, calls } = createFakeTransport({
      patchNote: () => patchDeferred.promise,
    });

    const controller = createStudySessionController({
      initialSession: makeSession({ collectionRevision: 5 }),
      transport,
      onOverviewRefreshNeeded: () => {
        overviewRefreshCount += 1;
      },
    });

    await controller.openEditNote();
    const noteDetailCallsBeforeSave = calls.getNoteDetail.length;
    const savePromise = controller.saveEditNote({
      mode: "edit",
      noteTypeId: "nt-basic",
      deckId: "deck-1",
      fields: { Front: "Draft", Back: "Answer 1" },
      tags: ["bio"],
      confirmOrphanCards: false,
    });

    // Navigate away while patchNote is in flight
    controller.syncRouteSession(
      makeSession({
        scope: "deck",
        deckId: "deck-2",
        collectionRevision: 9,
      }),
    );

    patchDeferred.reject(
      new ApiError("Stale revision", { status: 409, code: "STALE_BASE_REVISION" }),
    );
    await expect(savePromise).rejects.toThrow(
      "Your Collection changed elsewhere. Please try again.",
    );
    expect(calls.getNoteDetail).toHaveLength(noteDetailCallsBeforeSave);
    expect(calls.loadSession).toHaveLength(0);
    expect(overviewRefreshCount).toBe(0);
  });

  test("saveEditNote emits updated observedRevision and editNote.detail before loadSession so transient reload failures keep snapshots and retries in sync", async () => {
    const savedDetail = makeNoteDetail({
      revision: 6,
      note: {
        ...makeNoteDetail().note,
        fields: { Front: "Saved draft", Back: "Answer 1" },
      },
    });
    const savedOverview = { collection: { revision: 6 } } as CollectionOverviewData;
    let loadShouldFail = true;

    const { transport, calls } = createFakeTransport({
      getNoteDetail: async () => makeNoteDetail({ revision: 5 }),
      patchNote: async (input) => ({
        status: "saved",
        noteId: input.noteId,
        noteDetail:
          input.baseRevision === 5
            ? savedDetail
            : makeNoteDetail({ revision: (input.baseRevision ?? 6) + 1 }),
        overview:
          input.baseRevision === 5
            ? savedOverview
            : ({
                collection: { revision: (input.baseRevision ?? 6) + 1 },
              } as CollectionOverviewData),
      }),
      loadSession: async () => {
        if (loadShouldFail) {
          throw new Error("Transient 503");
        }
        return makeSession({
          collectionRevision: 7,
          card: makeCardFront({ cardId: "card-1", noteId: "note-1", seed: "seed-1" }),
        });
      },
    });

    const controller = createStudySessionController({
      initialSession: makeSession({
        collectionRevision: 5,
        card: makeCardFront({ cardId: "card-1", noteId: "note-1", seed: "seed-1" }),
      }),
      transport,
      onOverviewUpdated: (ov) => {
        controller.syncOverviewRevision(ov.collection.revision);
      },
    });

    await controller.openEditNote();
    expect(controller.getSnapshot().observedRevision).toBe(5);
    expect(controller.getSnapshot().editNote.detail?.revision).toBe(5);

    await expect(
      controller.saveEditNote({
        mode: "edit",
        noteTypeId: "nt-basic",
        deckId: "deck-1",
        fields: { Front: "Saved draft", Back: "Answer 1" },
        tags: ["bio"],
        confirmOrphanCards: false,
      }),
    ).rejects.toThrow("Transient 503");

    // Snapshot observedRevision and editNote.detail must already reflect revision 6
    controller.syncOverviewRevision(6);
    expect(controller.getSnapshot().observedRevision).toBe(6);
    expect(controller.getSnapshot().editNote.open).toBe(true);
    expect(controller.getSnapshot().editNote.detail).toEqual(savedDetail);

    // Retrying Save sends baseRevision: 6 (not stale 5) and succeeds cleanly once reload recovers
    loadShouldFail = false;
    const retryRes = await controller.saveEditNote({
      mode: "edit",
      noteTypeId: "nt-basic",
      deckId: "deck-1",
      fields: { Front: "Saved draft", Back: "Answer 1" },
      tags: ["bio"],
      confirmOrphanCards: false,
    });
    expect(calls.patchNote.at(-1)?.baseRevision).toBe(6);
    expect(retryRes).toEqual({ status: "saved", noteId: "note-1", cardCount: 1 });
    expect(controller.getSnapshot().editNote.open).toBe(false);
    expect(controller.getSnapshot().observedRevision).toBe(7);
  });

  test("useStudySessionController renders deterministically under SSR StrictMode via useSyncExternalStore", () => {
    const { transport } = createFakeTransport();
    const initialSession = makeSession({ collectionRevision: 7 });

    const html1 = renderToString(
      createElement(
        StrictMode,
        null,
        createElement(StudyControllerProbe, {
          initialSession,
          overviewRevision: 9,
          transport,
        }),
      ),
    );
    const html2 = renderToString(
      createElement(
        StrictMode,
        null,
        createElement(StudyControllerProbe, {
          initialSession,
          overviewRevision: 9,
          transport,
        }),
      ),
    );
    expect(html1).toBe("<div>deck-1:9:0</div>");
    expect(html2).toBe(html1);
  });
});

function StudyControllerProbe(props: {
  readonly initialSession: StudySessionData | null;
  readonly overviewRevision?: number;
  readonly transport: StudySessionTransport;
}) {
  const { state } = useStudySessionController(props);
  return createElement(
    "div",
    null,
    `${state.session?.deckId}:${state.observedRevision}:${state.undoStack.length}`,
  );
}
