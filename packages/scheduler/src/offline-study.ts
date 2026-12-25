import type {
  Card,
  DomainCommandReceipt,
  OfflineSchedulingAdjustment,
  SchedulingState,
  StudyDay,
} from "@openstudy/domain";
import { type ScheduleContext, type ScheduleReviewInput, scheduleReview } from "./fsrs";
import { resolveEffectiveDeckConfig } from "./presets";
import type { SchedulingInputs } from "./regular-study";

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

export function offlineCardPrecondition(card: Card): string {
  return cardPrecondition(card, true);
}

function cardPrecondition(
  { id, deckId, generationKey, noteId, scheduling }: Card,
  includeId: boolean,
): string {
  return stableJson({ ...(includeId ? { id } : {}), deckId, generationKey, noteId, scheduling });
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

/** Reads the time zone recorded by `offlineStudyRules`, or undefined if missing or unreadable. */
export function offlineStudyRulesTimezone(rules: string): string | undefined {
  try {
    const parsed = JSON.parse(rules) as { studyDayContext?: { timezone?: unknown } } | null;
    return typeof parsed?.studyDayContext?.timezone === "string"
      ? parsed.studyDayContext.timezone
      : undefined;
  } catch {
    return undefined;
  }
}

class ObservedDayLoad extends Map<StudyDay, number> {
  readonly used = new Map<StudyDay, number>();

  constructor(private readonly source: ReadonlyMap<StudyDay, number>) {
    super();
  }

  override get(day: StudyDay) {
    const load = this.source.get(day);
    if (load) this.used.set(day, load);
    return load;
  }
}

/** Save only nonzero loads consulted by the shared scheduler's fuzz windows. */
export function planOfflineRating(
  input: ScheduleReviewInput & {
    readonly context: ScheduleContext & { readonly loadByDay: ReadonlyMap<StudyDay, number> };
  },
) {
  const loadByDay = new ObservedDayLoad(input.context.loadByDay);
  const scheduled = scheduleReview({ ...input, context: { ...input.context, loadByDay } });
  return { scheduled, dayLoad: Object.fromEntries(loadByDay.used) };
}

/** Accept only the exact saved device state of a verified predecessor, with any verified sibling burial. */
export function matchOfflineCardState(
  card: Card,
  deviceState: string,
  predecessors: readonly DomainCommandReceipt[],
  legacy = false,
): Card | null {
  const current = offlineCardPrecondition(card);
  if (current === deviceState || (legacy && cardPrecondition(card, false) === deviceState))
    return card;
  const { buriedUntilDay, buryKind } = card.scheduling;
  for (const receipt of predecessors) {
    const adjustment = receipt.reviewAdjustment;
    if (!adjustment) continue;
    const scheduleOnDevice = (source: Card): Card => ({
      ...source,
      scheduling: {
        ...source.scheduling,
        dueDay: adjustment.deviceDueDay,
        scheduledDays: adjustment.deviceScheduledDays,
      },
    });
    if (adjustment.instanceState === current && adjustment.deviceState === deviceState) {
      return scheduleOnDevice(card);
    }
    // A later verified rating can have buried this Card with no other Scheduling State changes.
    const verifiedBurial =
      buryKind === "sibling" &&
      predecessors.some(
        (later) =>
          later.resultingRevision > receipt.resultingRevision &&
          later.reviewBurial?.untilDay === buriedUntilDay &&
          later.reviewBurial?.cardIds.includes(card.id),
      );
    if (!verifiedBurial) continue;
    const beforeBurial = {
      ...card,
      scheduling: { ...card.scheduling, buriedUntilDay: null, buryKind: null },
    };
    if (
      adjustment.instanceState === offlineCardPrecondition(beforeBurial) &&
      adjustment.deviceState === offlineCardPrecondition(scheduleOnDevice(beforeBurial))
    ) {
      const buriedOnDevice = scheduleOnDevice(card);
      if (deviceState === offlineCardPrecondition(buriedOnDevice)) return buriedOnDevice;
    }
  }
  return null;
}

export function explainOfflineSchedulingAdjustment(
  card: Card,
  instance: SchedulingState,
  device: SchedulingState,
): OfflineSchedulingAdjustment | undefined {
  const { dueDay, scheduledDays } = device;
  if (
    device.state !== "review" ||
    dueDay === null ||
    scheduledDays === null ||
    dueDay === instance.dueDay
  )
    return;
  const deviceState = offlineCardPrecondition({ ...card, scheduling: device });
  // Under the same inputs, Easy Days can change only the graduated due day and interval.
  if (
    deviceState !==
    offlineCardPrecondition({ ...card, scheduling: { ...instance, dueDay, scheduledDays } })
  )
    return;
  return {
    instanceState: offlineCardPrecondition({ ...card, scheduling: instance }),
    deviceState,
    deviceDueDay: dueDay,
    deviceScheduledDays: scheduledDays,
  };
}
