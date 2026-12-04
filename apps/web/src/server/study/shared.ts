import type { CollectionStudySnapshot } from "@openstudy/db";
import type { Card, StudyDay } from "@openstudy/domain";
import { resolveEffectiveDeckConfig, type ScheduleContext } from "@openstudy/scheduler";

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

export function buildScheduleContextForCard(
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
