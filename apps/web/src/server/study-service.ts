import { randomUUID } from "node:crypto";
import { cardRuntime } from "@openstudy/card-runtime";
import {
  type CollectionStudySnapshot,
  executeCollectionCommand,
  getCollectionByUserId,
  loadCardReviewHistory,
  loadCardStudyDetail,
  loadCollectionStudySnapshot,
  loadReviewById,
  type OpenStudyDatabase,
} from "@openstudy/db";
import {
  buildDeckTree,
  type Card,
  type Deck,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  RATING_LABELS,
  type ReviewRating,
  resolveDeckPath,
  type SchedulingState,
  type StudyDay,
} from "@openstudy/domain";
import {
  buildStudyQueue,
  buryCard,
  computeDeckSubtreeCounts,
  computeRetrievability,
  previewRatings,
  type RatingPreview,
  resolveEffectiveDeckConfig,
  type ScheduleContext,
  scheduleReview,
  summarizeDailyUsageFromReviews,
  suspendCard,
} from "@openstudy/scheduler";
import { resolveUserCollectionId } from "./collection-access";
import { mapCommandErrorToHttpStatus } from "./route-helpers";
import type {
  CollectionMutationResult,
  CollectionQueryResult,
  GetStudySessionOptions,
  RateStudyCardData,
  RateStudyCardRequest,
  RevealStudyCardData,
  RevealStudyCardRequest,
  StudyActiveCardFront,
  StudyCardActionData,
  StudyCardActionKind,
  StudyCardActionRequest,
  StudyCardInfoData,
  StudyRatingPreviewOption,
  StudyRatingPreviews,
  StudySessionData,
  StudyUndoEntry,
  UndoStudyActionData,
  UndoStudyActionRequest,
} from "./runtime-registry";

const ACTION_UNDO_LABELS: Readonly<Record<StudyCardActionKind, string>> = {
  bury_card: "Undo Bury Card",
  bury_note: "Undo Bury Note",
  suspend_card: "Undo Suspend Card",
  suspend_note: "Undo Suspend Note",
};

export function formatRatingIntervalLabel(preview: RatingPreview): string {
  if (preview.intervalKind === "intraday" && preview.delayMs !== null) {
    const seconds = Math.max(1, Math.round(preview.delayMs / 1_000));
    if (seconds < 60) {
      return "<1m";
    }
    const minutes = Math.round(preview.delayMs / 60_000);
    if (minutes < 60) {
      return `${minutes}m`;
    }
    const hours = Number((preview.delayMs / 3_600_000).toFixed(1));
    return `${hours}h`;
  }

  const days = Math.max(1, preview.intervalDays ?? 1);
  if (days < 30) {
    return `${days}d`;
  }
  if (days < 365) {
    return `${Number((days / 30).toFixed(1))}mo`;
  }
  return `${Number((days / 365).toFixed(1))}y`;
}

function buildLoadByDay(cards: readonly Card[], currentStudyDay: StudyDay): Map<StudyDay, number> {
  const loadByDay = new Map<StudyDay, number>();
  for (const card of cards) {
    if (card.trashedAt !== null || card.scheduling.suspended) {
      continue;
    }
    const dueDay = card.scheduling.dueDay;
    if (dueDay !== null && dueDay >= currentStudyDay) {
      loadByDay.set(dueDay, (loadByDay.get(dueDay) ?? 0) + 1);
    }
  }
  return loadByDay;
}

function buildScheduleContextForCard(
  snapshot: CollectionStudySnapshot,
  card: Pick<Card, "deckId">,
  now: number,
): ScheduleContext {
  const decksById = new Map(snapshot.decks.map((d) => [d.id, d]));
  const presetsById = new Map(snapshot.presets.map((p) => [p.id, p]));
  const effective = resolveEffectiveDeckConfig(
    card.deckId,
    decksById,
    presetsById,
    snapshot.studyDay,
  );
  return {
    now,
    studyDayContext: {
      timezone: snapshot.collection.timezone,
      dayRolloverHour: snapshot.collection.dayRolloverHour,
    },
    preset: effective.preset,
    examDeadline: effective.examDeadline,
    loadByDay: buildLoadByDay(snapshot.cards, snapshot.studyDay),
  };
}

function toStudyRatingPreviews(
  previews: Readonly<Record<ReviewRating, RatingPreview>>,
): StudyRatingPreviews {
  const mapOne = (rating: ReviewRating): StudyRatingPreviewOption => {
    const p = previews[rating];
    return {
      rating,
      label: formatRatingIntervalLabel(p),
      intervalKind: p.intervalKind,
      delayMs: p.delayMs,
      intervalDays: p.intervalDays,
      dueAt: p.nextScheduling.dueAt,
      dueDay: p.nextScheduling.dueDay,
    };
  };
  return {
    1: mapOne(1),
    2: mapOne(2),
    3: mapOne(3),
    4: mapOne(4),
  };
}

function collectSubtreeDeckIds(rootDeckId: string, decks: readonly Deck[]): Set<string> {
  const childrenByParent = new Map<string | null, string[]>();
  const activeIds = new Set(decks.map((d) => d.id));
  for (const deck of decks) {
    const parentId =
      deck.parentDeckId !== null && activeIds.has(deck.parentDeckId) ? deck.parentDeckId : null;
    const list = childrenByParent.get(parentId);
    if (list) {
      list.push(deck.id);
    } else {
      childrenByParent.set(parentId, [deck.id]);
    }
  }

  const visited = new Set<string>([rootDeckId]);
  const stack = [rootDeckId];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        stack.push(childId);
      }
    }
  }
  return visited;
}

function flattenTreeDecks(decks: readonly Deck[]): Deck[] {
  const result: Deck[] = [];
  const tree = buildDeckTree(decks);
  const walk = (nodes: readonly (typeof tree)[number][]) => {
    for (const node of nodes) {
      result.push(node.deck);
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(tree);
  return result;
}

function resolveTargetDeck(
  snapshot: CollectionStudySnapshot,
  requestedDeckId: string | undefined,
  now: number,
  dailyUsageByDeckId: ReadonlyMap<
    string,
    { readonly newCount: number; readonly reviewCount: number }
  >,
): Deck | null {
  if (requestedDeckId) {
    return snapshot.decks.find((d) => d.id === requestedDeckId) ?? null;
  }

  const orderedDecks = flattenTreeDecks(snapshot.decks);
  if (orderedDecks.length === 0) {
    return null;
  }

  const counts = computeDeckSubtreeCounts({
    decks: snapshot.decks,
    presets: snapshot.presets,
    cards: snapshot.cards,
    now,
    studyDayContext: {
      timezone: snapshot.collection.timezone,
      dayRolloverHour: snapshot.collection.dayRolloverHour,
    },
    dailyUsageByDeckId,
  });

  const firstDueDeck = orderedDecks.find((deck) => (counts.get(deck.id)?.totalDue ?? 0) > 0);
  if (firstDueDeck) {
    return firstDueDeck;
  }

  return orderedDecks.find((deck) => deck.isDefault) ?? orderedDecks[0] ?? null;
}

export async function getStudySession(
  database: OpenStudyDatabase,
  userId: string,
  options?: GetStudySessionOptions,
): Promise<CollectionQueryResult<StudySessionData>> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const now = options?.now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(database, resolved.collectionId, now);
  if (!snapshot) {
    return { ok: false, status: 404, error: "Collection not found." };
  }

  const cardsById = new Map(snapshot.cards.map((c) => [c.id, c]));
  const dailyUsageByDeckId = summarizeDailyUsageFromReviews(
    snapshot.todayReviews,
    cardsById,
    snapshot.studyDay,
  );

  const targetDeck = resolveTargetDeck(snapshot, options?.deckId, now, dailyUsageByDeckId);
  if (!targetDeck) {
    return {
      ok: false,
      status: 404,
      error: options?.deckId ? `Deck "${options.deckId}" not found.` : "No active Decks found.",
    };
  }

  const decksById = new Map(snapshot.decks.map((d) => [d.id, d]));
  const presetsById = new Map(snapshot.presets.map((p) => [p.id, p]));
  const studyEarly = Boolean(options?.studyEarly);

  const queue = buildStudyQueue({
    targetDeckId: targetDeck.id,
    decks: snapshot.decks,
    presets: snapshot.presets,
    cards: snapshot.cards,
    now,
    studyDayContext: {
      timezone: snapshot.collection.timezone,
      dayRolloverHour: snapshot.collection.dayRolloverHour,
    },
    dailyUsageByDeckId,
    includeWaitingLearning: studyEarly,
  });

  const subtreeDeckIds = collectSubtreeDeckIds(targetDeck.id, snapshot.decks);
  const totalCardsInDeck = snapshot.cards.filter(
    (c) => c.trashedAt === null && subtreeDeckIds.has(c.deckId),
  ).length;

  // Choose active Card: honor preferredCardId (e.g. post-Undo) when eligible in the Deck subtree
  let chosenCardId: string | null = queue.nextCardId;
  if (options?.preferredCardId) {
    const preferredInQueue = queue.items.some((item) => item.cardId === options.preferredCardId);
    if (preferredInQueue) {
      chosenCardId = options.preferredCardId;
    } else {
      const preferredCard = cardsById.get(options.preferredCardId);
      if (
        preferredCard &&
        preferredCard.trashedAt === null &&
        subtreeDeckIds.has(preferredCard.deckId) &&
        !preferredCard.scheduling.suspended &&
        preferredCard.scheduling.filteredDeckId === null &&
        (preferredCard.scheduling.buriedUntilDay === null ||
          preferredCard.scheduling.buriedUntilDay < snapshot.studyDay)
      ) {
        chosenCardId = preferredCard.id;
      }
    }
  }

  const deckPath = resolveDeckPath(targetDeck.id, decksById) ?? targetDeck.name;

  if (!chosenCardId) {
    const isWaiting =
      queue.nextWaitingLearningDueAt !== null && queue.waitingLearningCardIds.length > 0;
    return {
      ok: true,
      data: {
        deckId: targetDeck.id,
        deckName: targetDeck.name,
        deckPath,
        studyDay: snapshot.studyDay,
        status: isWaiting ? "waiting_learning" : "caught_up",
        studyEarly,
        counts: queue.counts,
        totalCardsInDeck,
        card: null,
        nextWaitingLearningDueAt: queue.nextWaitingLearningDueAt,
        waitingLearningCount: queue.waitingLearningCardIds.length,
      },
    };
  }

  const detail = loadCardStudyDetail(database, resolved.collectionId, chosenCardId);
  if (!detail) {
    return { ok: false, status: 404, error: `Card "${chosenCardId}" could not be loaded.` };
  }

  const homeDeck = decksById.get(detail.card.deckId) ?? targetDeck;
  const homeDeckPath = resolveDeckPath(homeDeck.id, decksById) ?? homeDeck.name;
  const effectiveCardConfig = resolveEffectiveDeckConfig(
    homeDeck.id,
    decksById,
    presetsById,
    snapshot.studyDay,
  );

  const seed = `${detail.card.id}:${detail.card.scheduling.reps}`;
  const prepared = await cardRuntime.prepare({
    noteType: detail.noteType,
    note: detail.note,
    generationKey: detail.card.generationKey,
    deckContext: {
      deckPath: homeDeckPath,
      subdeckName: homeDeck.name,
    },
    seed,
  });

  // Front payload strictly excludes back HTML and Type-in expected answers (ADR-0010/0011)
  const frontCard: StudyActiveCardFront = {
    cardId: detail.card.id,
    noteId: detail.card.noteId,
    homeDeckId: homeDeck.id,
    homeDeckName: homeDeck.name,
    homeDeckPath,
    noteTypeName: detail.noteType.name,
    templateName: prepared.templateName,
    seed: prepared.seed,
    frontHtml: prepared.front.html,
    css: prepared.front.css,
    hasTypeIn: prepared.front.hasTypeIn,
    maxAnswerSeconds: effectiveCardConfig.preset.maxAnswerSeconds,
  };

  return {
    ok: true,
    data: {
      deckId: targetDeck.id,
      deckName: targetDeck.name,
      deckPath,
      studyDay: snapshot.studyDay,
      status: "active",
      studyEarly,
      counts: queue.counts,
      totalCardsInDeck,
      card: frontCard,
      nextWaitingLearningDueAt: queue.nextWaitingLearningDueAt,
      waitingLearningCount: queue.waitingLearningCardIds.length,
    },
  };
}

export async function revealStudyCard(
  database: OpenStudyDatabase,
  userId: string,
  input: RevealStudyCardRequest,
): Promise<CollectionQueryResult<RevealStudyCardData>> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const now = input.now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(database, resolved.collectionId, now);
  if (!snapshot) {
    return { ok: false, status: 404, error: "Collection not found." };
  }

  const decksById = new Map(snapshot.decks.map((d) => [d.id, d]));
  if (!decksById.has(input.deckId)) {
    return { ok: false, status: 404, error: `Deck "${input.deckId}" not found.` };
  }

  const detail = loadCardStudyDetail(database, resolved.collectionId, input.cardId);
  if (!detail || detail.card.trashedAt !== null) {
    return { ok: false, status: 404, error: `Active Card "${input.cardId}" not found.` };
  }

  const homeDeck = decksById.get(detail.card.deckId);
  const homeDeckPath = homeDeck
    ? (resolveDeckPath(homeDeck.id, decksById) ?? homeDeck.name)
    : "Default";
  const seed = input.seed?.trim() || `${detail.card.id}:${detail.card.scheduling.reps}`;

  const prepared = await cardRuntime.prepare({
    noteType: detail.noteType,
    note: detail.note,
    generationKey: detail.card.generationKey,
    deckContext: {
      deckPath: homeDeckPath,
      subdeckName: homeDeck?.name ?? homeDeckPath,
    },
    seed,
  });

  const scheduleCtx = buildScheduleContextForCard(snapshot, detail.card, now);
  const rawPreviews = previewRatings(detail.card, scheduleCtx);
  const ratingPreviews = toStudyRatingPreviews(rawPreviews);

  if (prepared.typeIn) {
    const submittedAnswer = input.submittedAnswer ?? "";
    const graded = await cardRuntime.grade(prepared, { submittedAnswer });
    const attemptId = randomUUID();
    const operationId = input.operationId?.trim() || randomUUID();

    const attemptCmd = executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId,
        collectionId: resolved.collectionId,
        command: {
          type: "attempt.create",
          payload: {
            id: attemptId,
            cardId: detail.card.id,
            seed: graded.seed,
            submittedAnswer: graded.submittedAnswer,
            gradingResult: graded.gradingResult,
            createdAt: now,
          },
        },
      },
      { actorUserId: userId, now },
    );

    if (!attemptCmd.ok) {
      return {
        ok: false,
        status: mapCommandErrorToHttpStatus(attemptCmd.code),
        error: attemptCmd.message,
      };
    }

    return {
      ok: true,
      data: {
        cardId: detail.card.id,
        backHtml: graded.backHtml,
        backCss: prepared.back.css,
        attemptId: attemptCmd.receipt.entityIds[0] ?? attemptId,
        gradingResult: graded.gradingResult,
        ratingPreviews,
      },
    };
  }

  return {
    ok: true,
    data: {
      cardId: detail.card.id,
      backHtml: prepared.back.html,
      backCss: prepared.back.css,
      attemptId: null,
      gradingResult: null,
      ratingPreviews,
    },
  };
}

export async function rateStudyCard(
  database: OpenStudyDatabase,
  userId: string,
  input: RateStudyCardRequest,
): Promise<CollectionMutationResult<RateStudyCardData>> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      code: resolved.status === 403 ? "FORBIDDEN" : "COLLECTION_NOT_FOUND",
      error: resolved.error,
    };
  }

  const now = input.now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(database, resolved.collectionId, now);
  if (!snapshot) {
    return {
      ok: false,
      status: 404,
      code: "COLLECTION_NOT_FOUND",
      error: "Collection not found.",
    };
  }

  const detail = loadCardStudyDetail(database, resolved.collectionId, input.cardId);
  if (!detail) {
    return {
      ok: false,
      status: 404,
      code: "ENTITY_NOT_FOUND",
      error: `Card "${input.cardId}" not found.`,
    };
  }

  if (detail.card.trashedAt !== null) {
    return {
      ok: false,
      status: 409,
      code: "INVARIANT_VIOLATION",
      error: "Cannot rate a trashed Card.",
      currentRevision: snapshot.collection.revision,
    };
  }

  if (detail.card.scheduling.suspended) {
    return {
      ok: false,
      status: 409,
      code: "INVARIANT_VIOLATION",
      error: "Cannot rate a suspended Card.",
      currentRevision: snapshot.collection.revision,
    };
  }

  if (
    detail.card.scheduling.buriedUntilDay !== null &&
    snapshot.studyDay <= detail.card.scheduling.buriedUntilDay
  ) {
    return {
      ok: false,
      status: 409,
      code: "INVARIANT_VIOLATION",
      error: "Cannot rate a buried Card.",
      currentRevision: snapshot.collection.revision,
    };
  }

  if (detail.card.scheduling.filteredDeckId !== null) {
    return {
      ok: false,
      status: 409,
      code: "INVARIANT_VIOLATION",
      error: "Cannot rate a Card currently in a Filtered Deck.",
      currentRevision: snapshot.collection.revision,
    };
  }

  const scheduleCtx = buildScheduleContextForCard(snapshot, detail.card, now);
  const scheduled = scheduleReview({
    card: detail.card,
    rating: input.rating,
    durationMs: input.durationMs,
    context: scheduleCtx,
    siblings: detail.siblings,
    noteTags: detail.note.tags,
  });

  const reviewId = randomUUID();
  const operationId = input.operationId?.trim() || randomUUID();
  const baseRevision =
    input.baseRevision !== undefined ? input.baseRevision : snapshot.collection.revision;

  const cmdRes = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision,
      command: {
        type: "review.record",
        payload: {
          id: reviewId,
          cardId: detail.card.id,
          attemptId: input.attemptId ?? null,
          reviewedAt: scheduled.reviewedAt,
          studyDay: scheduled.studyDay,
          kind: scheduled.kind,
          rating: scheduled.rating,
          durationMs: scheduled.durationMs,
          cardStateBefore: scheduled.cardStateBefore,
          scheduledDaysBefore: scheduled.scheduledDaysBefore,
          elapsedDays: scheduled.elapsedDays,
          stateBefore: scheduled.stateBefore,
          nextScheduling: scheduled.nextScheduling,
          ...(scheduled.buriedSiblingIds.length > 0 && scheduled.buriedUntilDay
            ? {
                burySiblings: {
                  cardIds: scheduled.buriedSiblingIds,
                  untilDay: scheduled.buriedUntilDay,
                },
              }
            : {}),
          addLeechTagToNote: scheduled.addedLeechTag,
        },
      },
    },
    { actorUserId: userId, now },
  );

  if (!cmdRes.ok) {
    return {
      ok: false,
      status: mapCommandErrorToHttpStatus(cmdRes.code),
      code: cmdRes.code,
      error: cmdRes.message,
      ...(cmdRes.currentRevision !== undefined ? { currentRevision: cmdRes.currentRevision } : {}),
    };
  }

  const persistedReviewId = cmdRes.receipt.entityIds[0] ?? reviewId;
  const undoEntry: StudyUndoEntry = {
    id: randomUUID(),
    label: `Undo rating (${RATING_LABELS[input.rating]})`,
    cardId: detail.card.id,
    action: {
      kind: "review",
      reviewId: persistedReviewId,
    },
  };

  const nextSessionRes = await getStudySession(database, userId, {
    deckId: input.deckId,
    studyEarly: input.studyEarly,
    now,
  });

  if (!nextSessionRes.ok) {
    return {
      ok: false,
      status: nextSessionRes.status,
      code: "ENTITY_NOT_FOUND",
      error: nextSessionRes.error,
    };
  }

  return {
    ok: true,
    status: cmdRes.receipt.replayed ? 200 : 201,
    data: {
      reviewId: persistedReviewId,
      cardId: detail.card.id,
      rating: input.rating,
      studyDay: scheduled.studyDay,
      durationMs: scheduled.durationMs,
      nextScheduling: scheduled.nextScheduling,
      buriedSiblingIds: scheduled.buriedSiblingIds,
      leechTriggered: scheduled.leechTriggered,
      leechActionApplied: scheduled.leechActionApplied,
      addedLeechTag: scheduled.addedLeechTag,
      undoEntry,
      nextSession: nextSessionRes.data,
    },
    receipt: cmdRes.receipt,
  };
}

export async function applyStudyCardAction(
  database: OpenStudyDatabase,
  userId: string,
  input: StudyCardActionRequest,
): Promise<CollectionMutationResult<StudyCardActionData>> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      code: resolved.status === 403 ? "FORBIDDEN" : "COLLECTION_NOT_FOUND",
      error: resolved.error,
    };
  }

  const now = input.now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(database, resolved.collectionId, now);
  if (!snapshot) {
    return {
      ok: false,
      status: 404,
      code: "COLLECTION_NOT_FOUND",
      error: "Collection not found.",
    };
  }

  const detail = loadCardStudyDetail(database, resolved.collectionId, input.cardId);
  if (!detail || detail.card.trashedAt !== null) {
    return {
      ok: false,
      status: 404,
      code: "ENTITY_NOT_FOUND",
      error: `Active Card "${input.cardId}" not found.`,
    };
  }

  let targets: readonly Card[];
  if (input.action === "bury_card" || input.action === "suspend_card") {
    targets = [detail.card];
  } else if (input.action === "bury_note") {
    targets = detail.siblings.filter((c) => c.trashedAt === null && !c.scheduling.suspended);
    if (targets.length === 0) {
      targets = [detail.card];
    }
  } else {
    targets = detail.siblings.filter((c) => c.trashedAt === null);
  }

  const isBury = input.action === "bury_card" || input.action === "bury_note";
  const snapshots: { readonly cardId: string; readonly previousScheduling: SchedulingState }[] = [];
  const updates: { readonly id: string; readonly scheduling: SchedulingState }[] = [];

  for (const target of targets) {
    snapshots.push({
      cardId: target.id,
      previousScheduling: { ...target.scheduling },
    });
    updates.push({
      id: target.id,
      scheduling: isBury
        ? buryCard(target.scheduling, snapshot.studyDay, "manual")
        : suspendCard(target.scheduling),
    });
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const baseRevision =
    input.baseRevision !== undefined ? input.baseRevision : snapshot.collection.revision;
  const cmdRes = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision,
      command: {
        type: "card.batch_update_scheduling",
        payload: { updates },
      },
    },
    { actorUserId: userId, now },
  );

  if (!cmdRes.ok) {
    return {
      ok: false,
      status: mapCommandErrorToHttpStatus(cmdRes.code),
      code: cmdRes.code,
      error: cmdRes.message,
      ...(cmdRes.currentRevision !== undefined ? { currentRevision: cmdRes.currentRevision } : {}),
    };
  }

  const undoEntry: StudyUndoEntry = {
    id: randomUUID(),
    label: ACTION_UNDO_LABELS[input.action],
    cardId: detail.card.id,
    action: {
      kind: "scheduling_restore",
      actionKind: input.action,
      snapshots,
    },
  };

  const nextSessionRes = await getStudySession(database, userId, {
    deckId: input.deckId,
    studyEarly: input.studyEarly,
    now,
  });

  if (!nextSessionRes.ok) {
    return {
      ok: false,
      status: nextSessionRes.status,
      code: "ENTITY_NOT_FOUND",
      error: nextSessionRes.error,
    };
  }

  return {
    ok: true,
    status: 200,
    data: {
      action: input.action,
      affectedCardIds: updates.map((u) => u.id),
      undoEntry,
      nextSession: nextSessionRes.data,
    },
    receipt: cmdRes.receipt,
  };
}

export async function undoStudyAction(
  database: OpenStudyDatabase,
  userId: string,
  input: UndoStudyActionRequest,
): Promise<CollectionMutationResult<UndoStudyActionData>> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      code: resolved.status === 403 ? "FORBIDDEN" : "COLLECTION_NOT_FOUND",
      error: resolved.error,
    };
  }

  const now = input.now ?? Date.now();
  const collection = getCollectionByUserId(database, userId);
  if (!collection) {
    return {
      ok: false,
      status: 404,
      code: "COLLECTION_NOT_FOUND",
      error: "Collection not found.",
    };
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const baseRevision = input.baseRevision !== undefined ? input.baseRevision : collection.revision;
  let restoredCardId: string | null = input.entry.cardId || null;
  let cmdRes: ReturnType<typeof executeCollectionCommand>;

  if (input.entry.action.kind === "review") {
    const reviewRow = loadReviewById(database, resolved.collectionId, input.entry.action.reviewId);
    if (!reviewRow) {
      return {
        ok: false,
        status: 404,
        code: "ENTITY_NOT_FOUND",
        error: `Review "${input.entry.action.reviewId}" not found.`,
      };
    }
    restoredCardId = reviewRow.cardId ?? restoredCardId;
    cmdRes = executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId,
        collectionId: resolved.collectionId,
        baseRevision,
        command: {
          type: "review.undo",
          payload: {
            reviewId: input.entry.action.reviewId,
            undoneAt: now,
          },
        },
      },
      { actorUserId: userId, now },
    );
  } else {
    if (input.entry.action.snapshots.length === 0) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_COMMAND",
        error: "Undo entry contains no Card snapshots to restore.",
      };
    }
    cmdRes = executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId,
        collectionId: resolved.collectionId,
        baseRevision,
        command: {
          type: "card.batch_update_scheduling",
          payload: {
            updates: input.entry.action.snapshots.map((snapshot) => ({
              id: snapshot.cardId,
              scheduling: snapshot.previousScheduling,
            })),
          },
        },
      },
      { actorUserId: userId, now },
    );
  }

  if (!cmdRes.ok) {
    return {
      ok: false,
      status: mapCommandErrorToHttpStatus(cmdRes.code),
      code: cmdRes.code,
      error: cmdRes.message,
      ...(cmdRes.currentRevision !== undefined ? { currentRevision: cmdRes.currentRevision } : {}),
    };
  }

  const nextSessionRes = await getStudySession(database, userId, {
    deckId: input.deckId,
    studyEarly: input.studyEarly,
    preferredCardId: restoredCardId ?? undefined,
    now,
  });

  if (!nextSessionRes.ok) {
    return {
      ok: false,
      status: nextSessionRes.status,
      code: "ENTITY_NOT_FOUND",
      error: nextSessionRes.error,
    };
  }

  return {
    ok: true,
    status: 200,
    data: {
      undoneLabel: input.entry.label,
      restoredCardId,
      nextSession: nextSessionRes.data,
    },
    receipt: cmdRes.receipt,
  };
}

export function getStudyCardInfo(
  database: OpenStudyDatabase,
  userId: string,
  cardId: string,
  now?: number,
): CollectionQueryResult<StudyCardInfoData> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const effectiveNow = now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(database, resolved.collectionId, effectiveNow);
  if (!snapshot) {
    return { ok: false, status: 404, error: "Collection not found." };
  }

  const detail = loadCardStudyDetail(database, resolved.collectionId, cardId);
  if (!detail) {
    return { ok: false, status: 404, error: `Card "${cardId}" not found.` };
  }

  const decksById = new Map(snapshot.decks.map((d) => [d.id, d]));
  const presetsById = new Map(snapshot.presets.map((p) => [p.id, p]));
  const homeDeck = decksById.get(detail.card.deckId);
  const homeDeckPath = homeDeck
    ? (resolveDeckPath(homeDeck.id, decksById) ?? homeDeck.name)
    : "Default";
  const effectiveConfig = homeDeck
    ? resolveEffectiveDeckConfig(homeDeck.id, decksById, presetsById, snapshot.studyDay)
    : null;

  const retrievability = effectiveConfig
    ? computeRetrievability(detail.card.scheduling, effectiveConfig.preset, snapshot.studyDay)
    : null;

  const template = detail.noteType.cardTemplates.find(
    (tpl) => tpl.id === detail.card.generationKey,
  );

  const history = loadCardReviewHistory(database, resolved.collectionId, cardId);

  return {
    ok: true,
    data: {
      cardId: detail.card.id,
      noteId: detail.card.noteId,
      homeDeckId: detail.card.deckId,
      homeDeckName: homeDeck?.name ?? homeDeckPath,
      homeDeckPath,
      noteTypeName: detail.noteType.name,
      templateName: template?.name ?? detail.card.generationKey,
      tags: detail.note.tags,
      scheduling: detail.card.scheduling,
      retrievability,
      createdAt: detail.card.createdAt,
      reviews: history.map((rev) => ({
        id: rev.id,
        reviewedAt: rev.reviewedAt,
        studyDay: rev.studyDay,
        kind: rev.kind,
        rating: rev.rating,
        durationMs: rev.durationMs,
        cardStateBefore: rev.cardStateBefore,
        scheduledDaysBefore: rev.scheduledDaysBefore,
        elapsedDays: rev.elapsedDays,
        undoneAt: rev.undoneAt,
        attemptId: rev.attemptId,
      })),
    },
  };
}
