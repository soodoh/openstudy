import type { Card, StudyDay } from "@openstudy/domain";
import type { ScheduleContext } from "./fsrs";
import {
  resolveEffectiveDeckConfig,
  type SchedulerDeckInput,
  type SchedulerPresetInput,
} from "./presets";
import type { StudyDayContext } from "./study-day";

export interface SchedulingInputs {
  readonly cards: readonly Pick<Card, "scheduling" | "trashedAt">[];
  readonly decks: readonly SchedulerDeckInput[];
  readonly presets: readonly SchedulerPresetInput[];
  readonly studyDay: StudyDay;
  readonly collection: StudyDayContext;
}

export function buildScheduleContextForCard(
  { collection, cards, decks, presets, studyDay }: SchedulingInputs,
  card: Pick<Card, "deckId">,
  now: number,
): ScheduleContext & { readonly loadByDay: ReadonlyMap<StudyDay, number> } {
  const effective = resolveEffectiveDeckConfig(
    card.deckId,
    new Map(decks.map((deck) => [deck.id, deck])),
    new Map(presets.map((preset) => [preset.id, preset])),
    studyDay,
  );
  const loadByDay = new Map<StudyDay, number>();
  for (const { scheduling, trashedAt } of cards) {
    const { dueDay, suspended } = scheduling;
    if (trashedAt === null && !suspended && dueDay !== null && dueDay >= studyDay) {
      loadByDay.set(dueDay, (loadByDay.get(dueDay) ?? 0) + 1);
    }
  }
  return {
    now,
    studyDayContext: {
      timezone: collection.timezone,
      dayRolloverHour: collection.dayRolloverHour,
    },
    preset: effective.preset,
    examDeadline: effective.examDeadline,
    loadByDay,
  };
}
