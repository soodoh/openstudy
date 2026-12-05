import {
  createInitialSchedulingState,
  type SchedulingState,
  validateSchedulingState,
} from "@openstudy/domain";
import { addStudyDays, getStudyDay } from "@openstudy/scheduler";
import { type AnkiScheduleContext, resolveAnkiScheduleClock } from "./source-study-day";
import type { AnkiCard, AnkiDeckConfig } from "./types";

function recoverDue(card: AnkiCard, context: AnkiScheduleContext) {
  const { sourceSchedulerVersion } = context.collection;
  const filtered = card.originalDeckId > 0;
  if (!filtered && card.queue === 4) return null;

  let due = card.due;
  if (filtered) {
    if (card.originalDue !== 0) due = card.originalDue;
    else if (card.cardType === 0 && card.data?.originalPosition === 0) due = 0;
    // V2 only replaces positive due values with positions. An exact zero was left alone;
    // a negative position or a preview timer cannot prove the original due value.
    else if (sourceSchedulerVersion !== 2 || card.due !== 0 || card.queue === 4) return null;
  }

  // V1 did not admit learning cards to a Filtered Deck. Learning and relearning
  // entered there from New and Review, so the saved due retains that home meaning.
  const v1Filtered = filtered && sourceSchedulerVersion === 1;
  if (card.cardType === 0 || (v1Filtered && card.cardType === 1))
    return filtered || card.queue <= 0 ? ({ kind: "position", due } as const) : null;
  if (card.cardType === 2 || (v1Filtered && card.cardType === 3))
    return filtered || card.queue === 2 || card.queue < 0
      ? ({ kind: "day", due, state: "review" } as const)
      : null;

  const state = card.cardType === 1 ? "learning" : "relearning";
  if (!filtered && card.queue === 1) return { kind: "instant", due, state } as const;
  if (!filtered && card.queue === 3) return { kind: "day", due, state } as const;
  // V1 removed learning from the queue before suspending/burying. Do not interpret a
  // V1 suspended Review's day offset as a relearning timestamp.
  if (sourceSchedulerVersion !== 2 || (!filtered && card.queue >= 0)) return null;
  return { kind: due > 1_000_000_000 ? "instant" : "day", due, state } as const;
}

export function mapAnkiCardSchedule(
  card: AnkiCard,
  context: AnkiScheduleContext,
  sourcePreset?: AnkiDeckConfig,
  clock = resolveAnkiScheduleClock(context),
): { readonly scheduling: SchedulingState | null; readonly issues: readonly string[] } {
  const issues: string[] = [];
  const unrecoverable = (reason: string) => ({ scheduling: null, issues: [...issues, reason] });
  const restored = recoverDue(card, context);
  if (!restored || !Number.isSafeInteger(restored.due))
    return unrecoverable("Source queue or original filtered due could not be recovered");

  const receivingDay = getStudyDay(context.now, context.receiving);
  const buried = card.queue === -2 || card.queue === -3;
  const activeBurial =
    buried &&
    clock?.fallback === false &&
    context.collection.rawConfig.lastUnburied === clock.index;
  if (buried && !activeBurial)
    issues.push("Expired or unverifiable source burial was not imported");

  let scheduling: SchedulingState = {
    ...createInitialSchedulingState(card.data?.originalPosition ?? 0),
    reps: card.reps,
    lapses: card.lapses,
    suspended: card.queue === -1,
    buriedUntilDay: activeBurial ? receivingDay : null,
    buryKind: activeBurial ? (card.queue === -2 ? "sibling" : "manual") : null,
  };
  if (restored.kind === "position") {
    scheduling = { ...scheduling, newPosition: restored.due };
  } else {
    let dueDay: string | null = null;
    let dueAt: number | null = null;
    if (restored.kind === "day") {
      if (!clock) return unrecoverable("Source Study Day index could not be recovered");
      if (clock.fallback)
        issues.push("Source clock incomplete; used receiving User's clock for interday due timing");
      dueDay = addStudyDays(receivingDay, restored.due - clock.index);
    } else {
      dueAt = restored.due * 1000;
      if (!Number.isSafeInteger(dueAt) || dueAt <= 0 || dueAt >= 253_402_300_800_000)
        return unrecoverable("Source intraday due timestamp is invalid");
    }
    const steps =
      restored.state === "learning" ? sourcePreset?.learnSteps : sourcePreset?.relearnSteps;
    const remaining = card.left % 1000; // low digits are total remaining; high digits were today's steps
    const stepIndex =
      restored.state !== "review" && remaining > 0 && steps && remaining <= steps.length
        ? steps.length - remaining
        : null;
    if (restored.state !== "review" && card.left !== 0 && stepIndex === null)
      issues.push("Source learning step progress could not be recovered");
    scheduling = {
      ...scheduling,
      state: restored.state,
      dueDay,
      dueAt,
      stepIndex,
      scheduledDays: card.interval,
    };
  }
  return validateSchedulingState(scheduling).ok
    ? { scheduling, issues }
    : unrecoverable("Source Scheduling State is invalid");
}
