import type { Deck, DeckPreset, DeckPresetConfig, ExamDeadline, StudyDay } from "@openstudy/domain";

export type SchedulerDeckInput = Pick<
  Deck,
  "id" | "parentDeckId" | "presetId" | "overrides" | "trashedAt"
>;

export type SchedulerPresetInput = Pick<DeckPreset, "id" | "config">;

export interface EffectiveDailyLimits {
  readonly newPerDay: number;
  readonly reviewsPerDay: number;
}

export interface EffectiveDeckConfig {
  readonly deckId: string;
  readonly preset: DeckPresetConfig;
  readonly dailyLimits: EffectiveDailyLimits;
  readonly examDeadline: ExamDeadline | null;
}

/**
 * Resolves the effective scheduling configuration for a Deck on `currentStudyDay`:
 * - Starts from the Deck's assigned Deck Preset (`deck.presetId`).
 * - Applies per-Deck `desiredRetention` override when present.
 * - Applies per-Deck daily limit overrides (today-only when `studyDay === currentStudyDay`,
 *   or permanent when `studyDay` is null/undefined).
 * - Cascades `examDeadline` from the nearest ancestor Deck unless overridden on a child Deck.
 */
export function resolveEffectiveDeckConfig(
  deckId: string,
  decksById: ReadonlyMap<string, SchedulerDeckInput>,
  presetsById: ReadonlyMap<string, SchedulerPresetInput>,
  currentStudyDay: StudyDay,
): EffectiveDeckConfig {
  const deck = decksById.get(deckId);
  if (!deck) {
    throw new Error(`Deck "${deckId}" not found.`);
  }
  const presetEntry = presetsById.get(deck.presetId);
  if (!presetEntry) {
    throw new Error(`Deck Preset "${deck.presetId}" not found for Deck "${deckId}".`);
  }

  const baseConfig = presetEntry.config;
  const overrides = deck.overrides ?? {};

  const desiredRetention =
    overrides.desiredRetention !== undefined && overrides.desiredRetention !== null
      ? overrides.desiredRetention
      : baseConfig.desiredRetention;

  let newPerDay = baseConfig.newPerDay;
  let reviewsPerDay = baseConfig.reviewsPerDay;
  const limitOverride = overrides.dailyLimits;
  if (limitOverride) {
    const appliesToday =
      limitOverride.studyDay === undefined ||
      limitOverride.studyDay === null ||
      limitOverride.studyDay === currentStudyDay;
    if (appliesToday) {
      if (limitOverride.newPerDay !== undefined && limitOverride.newPerDay !== null) {
        newPerDay = limitOverride.newPerDay;
      }
      if (limitOverride.reviewsPerDay !== undefined && limitOverride.reviewsPerDay !== null) {
        reviewsPerDay = limitOverride.reviewsPerDay;
      }
    }
  }

  // Cascade Exam Deadline from nearest ancestor unless overridden on a child Deck.
  let examDeadline: ExamDeadline | null = null;
  const visited = new Set<string>();
  let cursor: SchedulerDeckInput | undefined = deck;
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.overrides?.examDeadline) {
      examDeadline = cursor.overrides.examDeadline;
      break;
    }
    cursor = cursor.parentDeckId !== null ? decksById.get(cursor.parentDeckId) : undefined;
  }

  const effectivePreset: DeckPresetConfig =
    desiredRetention === baseConfig.desiredRetention &&
    newPerDay === baseConfig.newPerDay &&
    reviewsPerDay === baseConfig.reviewsPerDay
      ? baseConfig
      : {
          ...baseConfig,
          desiredRetention,
          newPerDay,
          reviewsPerDay,
        };

  return {
    deckId,
    preset: effectivePreset,
    dailyLimits: {
      newPerDay,
      reviewsPerDay,
    },
    examDeadline,
  };
}
