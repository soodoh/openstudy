import type { Card } from "@openstudy/domain";
import type { ScheduleContext } from "./fsrs";
import { resolveEffectiveDeckConfig } from "./presets";
import type { SchedulingInputs } from "./regular-study";

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

export function offlineCardPrecondition({
  deckId,
  generationKey,
  noteId,
  scheduling,
}: Card): string {
  return stableJson({ deckId, generationKey, noteId, scheduling });
}

/** Effective rules, excluding the changing aggregate load used by Easy Days. */
export function offlineStudyRules(
  { decks, presets, studyDay }: SchedulingInputs,
  card: Pick<Card, "deckId">,
  targetDeckId: string,
  context: ScheduleContext,
): string {
  const decksById = new Map(decks.map((deck) => [deck.id, deck]));
  const presetsById = new Map(presets.map((preset) => [preset.id, preset]));
  const target = resolveEffectiveDeckConfig(targetDeckId, decksById, presetsById, studyDay);
  const limits = [];
  const visited = new Set<string>();
  let deck = decksById.get(card.deckId);
  while (deck && !visited.has(deck.id)) {
    visited.add(deck.id);
    const { dailyLimits, preset } = resolveEffectiveDeckConfig(
      deck.id,
      decksById,
      presetsById,
      studyDay,
    );
    limits.push({ ...dailyLimits, newCardsIgnoreReviewLimit: preset.newCardsIgnoreReviewLimit });
    deck = deck.parentDeckId === null ? undefined : decksById.get(deck.parentDeckId);
  }
  return stableJson({
    studyDayContext: context.studyDayContext,
    preset: context.preset,
    examDeadline: context.examDeadline,
    selection: {
      learnAheadMinutes: target.preset.learnAheadMinutes,
      newSortOrder: target.preset.newSortOrder,
      reviewSortOrder: target.preset.reviewSortOrder,
      newCardMix: target.preset.newCardMix,
      limits,
    },
  });
}
