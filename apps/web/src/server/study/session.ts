import { cardRuntime } from "@openstudy/card-runtime";
import {
  type CollectionStudySnapshot,
  loadCardStudyDetail,
  loadCollectionStudySnapshot,
  type OpenStudyDatabase,
} from "@openstudy/db";
import { buildDeckTree, type Deck, resolveDeckPath } from "@openstudy/domain";
import {
  buildStudyQueue,
  computeDeckSubtreeCounts,
  resolveEffectiveDeckConfig,
  summarizeDailyUsageFromReviews,
} from "@openstudy/scheduler";
import { resolveUserCollectionId } from "../collection-access";
import type {
  CollectionQueryResult,
  GetStudySessionOptions,
  StudyActiveCardFront,
  StudySessionData,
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
  mediaSigning?: StudyMediaSigningContext,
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
        allowedMediaOrigin: mediaSigning?.origin ?? null,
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
  const mediaMimeTypes = loadMediaMimeTypesForNote(
    database,
    resolved.collectionId,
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
    database,
    collectionId: resolved.collectionId,
    userId,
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
      allowedMediaOrigin: mediaSigning?.origin ?? null,
    },
  };
}
