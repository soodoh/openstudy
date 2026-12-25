import { cardRuntime } from "@openstudy/card-runtime";
import {
  type CollectionStudySnapshot,
  isRatingAdmitted,
  loadCardStudyDetail,
  loadCollectionStudySnapshot,
  ratingDecksAvailable,
} from "@openstudy/db";
import {
  buildDeckTree,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type FilteredDeck,
  resolveDeckPath,
} from "@openstudy/domain";
import {
  buildFilteredDeckQueue,
  buildStudyQueue,
  computeDeckSubtreeCounts,
  resolveEffectiveDeckConfig,
  summarizeDailyUsageFromReviews,
} from "@openstudy/scheduler";
import type { CollectionContext } from "../collection-context";
import type {
  CollectionQueryResult,
  GetStudySessionOptions,
  StudyActiveCardFront,
  StudyLastActiveTarget,
  StudySessionData,
  StudySessionScope,
} from "../runtime-registry";
import {
  loadMediaMimeTypesForNote,
  type StudyMediaSigningContext,
  signAndRewriteCardFaceMedia,
} from "./shared";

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

type ResolvedStudyTarget =
  | { readonly scope: "deck"; readonly deck: Deck }
  | { readonly scope: "filtered_deck"; readonly filteredDeck: FilteredDeck }
  | { readonly scope: "collection"; readonly fallbackDeck: Deck };

function resolveStudyTarget(
  snapshot: CollectionStudySnapshot,
  requestedDeckId: string | undefined,
  requestedFilteredDeckId: string | undefined,
  lastActiveTarget: StudyLastActiveTarget | null | undefined,
  now: number,
  dailyUsageByDeckId: ReadonlyMap<
    string,
    { readonly newCount: number; readonly reviewCount: number }
  >,
): ResolvedStudyTarget | null {
  if (requestedFilteredDeckId) {
    const foundFd = snapshot.filteredDecks.find((fd) => fd.id === requestedFilteredDeckId) ?? null;
    return foundFd ? { scope: "filtered_deck", filteredDeck: foundFd } : null;
  }

  if (requestedDeckId) {
    const found = snapshot.decks.find((d) => d.id === requestedDeckId) ?? null;
    return found ? { scope: "deck", deck: found } : null;
  }

  const orderedDecks = flattenTreeDecks(snapshot.decks);
  const activeDeckIds = new Set(snapshot.decks.map((d) => d.id));
  const studyDayContext = {
    timezone: snapshot.collection.timezone,
    dayRolloverHour: snapshot.collection.dayRolloverHour,
  };
  const defaultLearnAhead =
    snapshot.presets.find((p) => p.isDefault)?.config.learnAheadMinutes ??
    DEFAULT_DECK_PRESET_CONFIG.learnAheadMinutes;

  const hasFilteredDeckReady = (fd: FilteredDeck): boolean => {
    const q = buildFilteredDeckQueue({
      filteredDeck: fd,
      cards: snapshot.cards,
      activeDeckIds,
      now,
      studyDayContext,
      learnAheadMinutes: defaultLearnAhead,
    });
    return q.counts.totalDue > 0 || q.waitingLearningCardIds.length > 0;
  };

  // 1a. Resume last active Filtered Deck if it still exists and has cards ready/waiting
  if (lastActiveTarget?.kind === "filtered_deck") {
    const lastFd = snapshot.filteredDecks.find((fd) => fd.id === lastActiveTarget.filteredDeckId);
    if (lastFd && hasFilteredDeckReady(lastFd)) {
      return { scope: "filtered_deck", filteredDeck: lastFd };
    }
  }

  if (orderedDecks.length === 0) {
    return null;
  }

  const counts = computeDeckSubtreeCounts({
    decks: snapshot.decks,
    presets: snapshot.presets,
    cards: snapshot.cards,
    now,
    studyDayContext,
    dailyUsageByDeckId,
  });

  // 1b. Resume last active Deck if it exists and has cards due
  if (lastActiveTarget?.kind === "deck") {
    const lastDeck = orderedDecks.find((deck) => deck.id === lastActiveTarget.deckId);
    if (lastDeck && (counts.get(lastDeck.id)?.totalDue ?? 0) > 0) {
      return { scope: "deck", deck: lastDeck };
    }
  }

  // 2. Fall back to first due regular Deck in tree order
  const firstDueDeck = orderedDecks.find((deck) => (counts.get(deck.id)?.totalDue ?? 0) > 0);
  if (firstDueDeck) {
    return { scope: "deck", deck: firstDueDeck };
  }

  // 3. Fall back to first due Filtered Deck if any has cards ready
  const firstDueFd = snapshot.filteredDecks.find(hasFilteredDeckReady);
  if (firstDueFd) {
    return { scope: "filtered_deck", filteredDeck: firstDueFd };
  }

  // 4. No Deck or Filtered Deck has cards due anywhere -> Collection-wide "All caught up"
  const fallbackDeck = orderedDecks.find((deck) => deck.isDefault) ?? orderedDecks[0] ?? null;
  return fallbackDeck ? { scope: "collection", fallbackDeck } : null;
}

export async function getStudySession(
  ctx: CollectionContext,
  options?: GetStudySessionOptions,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionQueryResult<StudySessionData>> {
  const { database } = ctx;
  const now = options?.now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(ctx.database, ctx.collectionId, now);
  if (!snapshot) {
    return { ok: false, status: 404, error: "Collection not found." };
  }

  const cardsById = new Map(snapshot.cards.map((c) => [c.id, c]));
  const dailyUsageByDeckId = summarizeDailyUsageFromReviews(
    snapshot.todayReviews,
    cardsById,
    snapshot.studyDay,
  );

  const resolvedTarget = resolveStudyTarget(
    snapshot,
    options?.deckId,
    options?.filteredDeckId,
    options?.lastActiveTarget,
    now,
    dailyUsageByDeckId,
  );
  if (!resolvedTarget) {
    return {
      ok: false,
      status: 404,
      error: options?.filteredDeckId
        ? `Filtered Deck "${options.filteredDeckId}" not found.`
        : options?.deckId
          ? `Deck "${options.deckId}" not found.`
          : "No active Decks found.",
    };
  }

  const decksById = new Map(snapshot.decks.map((d) => [d.id, d]));
  const presetsById = new Map(snapshot.presets.map((p) => [p.id, p]));
  const studyEarly = Boolean(options?.studyEarly);

  // Smart mobile Study entry when zero Decks or Filtered Decks have cards due across the Collection
  if (resolvedTarget.scope === "collection") {
    const totalCardsInCollection = snapshot.cards.filter((c) => c.trashedAt === null).length;
    return {
      ok: true,
      data: {
        scope: "collection",
        deckId: resolvedTarget.fallbackDeck.id,
        filteredDeckId: null,
        filteredDeckMode: null,
        deckName: resolvedTarget.fallbackDeck.name,
        deckPath: resolvedTarget.fallbackDeck.name,
        studyDay: snapshot.studyDay,
        collectionRevision: snapshot.collection.revision,
        status: "caught_up",
        studyEarly: false,
        counts: { newCount: 0, learnCount: 0, dueCount: 0, totalDue: 0 },
        totalCardsInDeck: totalCardsInCollection,
        card: null,
        nextWaitingLearningDueAt: null,
        waitingLearningCount: 0,
        allowedMediaOrigin: mediaSigning?.origin ?? null,
      },
    };
  }

  let scope: StudySessionScope;
  let sessionDeckId: string;
  let sessionFilteredDeckId: string | null = null;
  let sessionFilteredDeckMode: "reschedule" | "cram" | null = null;
  let deckName: string;
  let deckPath: string;
  let counts: StudySessionData["counts"];
  let totalCardsInDeck: number;
  let nextWaitingLearningDueAt: number | null;
  let waitingLearningCount: number;
  let chosenCardId: string | null;

  if (resolvedTarget.scope === "filtered_deck") {
    const fd = resolvedTarget.filteredDeck;
    const defaultLearnAhead =
      snapshot.presets.find((p) => p.isDefault)?.config.learnAheadMinutes ??
      DEFAULT_DECK_PRESET_CONFIG.learnAheadMinutes;
    const activeDeckIds = new Set(snapshot.decks.map((d) => d.id));
    const studyDayContext = {
      timezone: snapshot.collection.timezone,
      dayRolloverHour: snapshot.collection.dayRolloverHour,
    };
    const fdQueue = buildFilteredDeckQueue({
      filteredDeck: fd,
      cards: snapshot.cards,
      activeDeckIds,
      now,
      studyDayContext,
      learnAheadMinutes: defaultLearnAhead,
      includeWaitingLearning: studyEarly,
    });

    scope = "filtered_deck";
    sessionDeckId = fd.id;
    sessionFilteredDeckId = fd.id;
    sessionFilteredDeckMode = fd.reschedule ? "reschedule" : "cram";
    deckName = fd.name;
    deckPath = fd.name;
    counts = fdQueue.counts;
    totalCardsInDeck = fdQueue.totalCardsInFilteredDeck;
    nextWaitingLearningDueAt = fdQueue.nextWaitingLearningDueAt;
    waitingLearningCount = fdQueue.waitingLearningCardIds.length;
    chosenCardId = fdQueue.nextCardId;

    const isEligibleInFilteredDeck = (cardId: string): boolean => {
      const candidate = cardsById.get(cardId);
      return Boolean(
        candidate &&
          candidate.trashedAt === null &&
          activeDeckIds.has(candidate.deckId) &&
          candidate.scheduling.filteredDeckId === fd.id &&
          !candidate.scheduling.suspended &&
          (candidate.scheduling.buriedUntilDay === null ||
            candidate.scheduling.buriedUntilDay < snapshot.studyDay),
      );
    };

    if (options?.preferredCardId) {
      const preferredInQueue = fdQueue.items.some(
        (item) => item.cardId === options.preferredCardId,
      );
      if (preferredInQueue || isEligibleInFilteredDeck(options.preferredCardId)) {
        chosenCardId = options.preferredCardId;
      }
    } else if (
      options?.admittedCardId &&
      fdQueue.items.some((item) => item.cardId === options.admittedCardId)
    ) {
      chosenCardId = options.admittedCardId;
    }
  } else {
    const targetDeck = resolvedTarget.deck;
    const studyDayContext = {
      timezone: snapshot.collection.timezone,
      dayRolloverHour: snapshot.collection.dayRolloverHour,
    };
    const queue = buildStudyQueue({
      targetDeckId: targetDeck.id,
      decks: snapshot.decks,
      presets: snapshot.presets,
      cards: snapshot.cards,
      now,
      studyDayContext,
      dailyUsageByDeckId,
      includeWaitingLearning: studyEarly,
    });

    const subtreeDeckIds = collectSubtreeDeckIds(targetDeck.id, snapshot.decks);
    scope = "deck";
    sessionDeckId = targetDeck.id;
    deckName = targetDeck.name;
    deckPath = resolveDeckPath(targetDeck.id, decksById) ?? targetDeck.name;
    counts = queue.counts;
    totalCardsInDeck = snapshot.cards.filter(
      (c) => c.trashedAt === null && subtreeDeckIds.has(c.deckId),
    ).length;
    nextWaitingLearningDueAt = queue.nextWaitingLearningDueAt;
    waitingLearningCount = queue.waitingLearningCardIds.length;
    chosenCardId = queue.nextCardId;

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
    } else if (options?.admittedCardId) {
      const candidate = cardsById.get(options.admittedCardId);
      if (
        candidate &&
        candidate.trashedAt === null &&
        !candidate.scheduling.suspended &&
        candidate.scheduling.filteredDeckId === null &&
        (candidate.scheduling.buriedUntilDay === null ||
          candidate.scheduling.buriedUntilDay < snapshot.studyDay) &&
        ratingDecksAvailable(snapshot, candidate, targetDeck.id) &&
        isRatingAdmitted({
          snapshot,
          card: candidate,
          targetDeckId: targetDeck.id,
          studyEarly,
          now,
          studyDayContext,
        })
      ) {
        chosenCardId = candidate.id;
      }
    }
  }

  if (!chosenCardId) {
    const isWaiting = nextWaitingLearningDueAt !== null && waitingLearningCount > 0;
    return {
      ok: true,
      data: {
        scope,
        deckId: sessionDeckId,
        filteredDeckId: sessionFilteredDeckId,
        filteredDeckMode: sessionFilteredDeckMode,
        deckName,
        deckPath,
        studyDay: snapshot.studyDay,
        collectionRevision: snapshot.collection.revision,
        status: isWaiting ? "waiting_learning" : "caught_up",
        studyEarly,
        counts,
        totalCardsInDeck,
        card: null,
        nextWaitingLearningDueAt,
        waitingLearningCount,
        allowedMediaOrigin: mediaSigning?.origin ?? null,
      },
    };
  }

  const detail = loadCardStudyDetail(ctx.database, ctx.collectionId, chosenCardId);
  if (!detail) {
    return { ok: false, status: 404, error: `Card "${chosenCardId}" could not be loaded.` };
  }

  const homeDeck = decksById.get(detail.card.deckId) ?? snapshot.decks[0];
  if (!homeDeck) {
    return { ok: false, status: 404, error: "Home Deck for active Card not found." };
  }
  const homeDeckPath = resolveDeckPath(homeDeck.id, decksById) ?? homeDeck.name;
  const effectiveCardConfig = resolveEffectiveDeckConfig(
    homeDeck.id,
    decksById,
    presetsById,
    snapshot.studyDay,
  );

  const seed = `${detail.card.id}:${detail.card.scheduling.reps}`;
  const mediaMimeTypes = loadMediaMimeTypesForNote(
    database,
    ctx.collectionId,
    detail.noteType,
    detail.note,
  );
  const prepared = await cardRuntime.prepare({
    noteType: detail.noteType,
    note: detail.note,
    generationKey: detail.card.generationKey,
    deckContext: {
      deckPath: homeDeckPath,
      subdeckName: homeDeck.name,
    },
    seed,
    mediaMimeTypes,
  });

  const frontMedia = signAndRewriteCardFaceMedia({
    ctx,
    html: prepared.front.html,
    css: prepared.front.css,
    audio: prepared.front.audio,
    mediaAssetIds: prepared.front.mediaAssetIds,
    mediaSigning,
    now,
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
    frontHtml: frontMedia.html,
    css: frontMedia.css,
    frontAudio: frontMedia.audio,
    mediaAssetIds: prepared.front.mediaAssetIds,
    mediaUrls: frontMedia.mediaUrls,
    mediaUrlsExpiresAt: frontMedia.mediaUrlsExpiresAt,
    mediaMimeTypes,
    hasTypeIn: prepared.front.hasTypeIn,
    maxAnswerSeconds: effectiveCardConfig.preset.maxAnswerSeconds,
  };

  return {
    ok: true,
    data: {
      scope,
      deckId: sessionDeckId,
      filteredDeckId: sessionFilteredDeckId,
      filteredDeckMode: sessionFilteredDeckMode,
      deckName,
      deckPath,
      studyDay: snapshot.studyDay,
      collectionRevision: snapshot.collection.revision,
      status: "active",
      studyEarly,
      counts,
      totalCardsInDeck,
      card: frontCard,
      nextWaitingLearningDueAt,
      waitingLearningCount,
      allowedMediaOrigin: mediaSigning?.origin ?? null,
    },
  };
}
