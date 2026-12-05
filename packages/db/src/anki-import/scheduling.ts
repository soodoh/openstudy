import {
  type AnkiCard,
  type AnkiDeckConfig,
  type AnkiMemoryOutcome,
  type AnkiScheduleContext,
  type AnkiSourceReview,
  mapAnkiCardSchedule,
  migrateAnkiMemory,
  type resolveAnkiScheduleClock,
} from "@openstudy/anki-interop";
import {
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPresetConfig,
  type SchedulingState,
} from "@openstudy/domain";
import type { ImportReportBuilder } from "./report";

const MEMORY_OUTCOME: Record<AnkiMemoryOutcome, string> = {
  snapshot: "Compatible FSRS-6 memory snapshot reused",
  replayed_history: "FSRS-6 memory replayed from complete history",
  seeded_history: "FSRS-6 memory seeded and replayed from truncated history",
  estimated: "FSRS-6 memory estimated from interval, ease and historical retention",
  uninitialized: "Memory left uninitialized until the next rating; due timing kept",
};

export function projectAnkiScheduling(
  card: AnkiCard,
  context: AnkiScheduleContext,
  clock: ReturnType<typeof resolveAnkiScheduleClock>,
  history: readonly AnkiSourceReview[],
  sourcePreset: AnkiDeckConfig | undefined,
  targetPreset: DeckPresetConfig = DEFAULT_DECK_PRESET_CONFIG,
) {
  const { scheduling, issues } = mapAnkiCardSchedule(card, context, sourcePreset, clock);
  if (scheduling === null || scheduling.state === "new")
    return { scheduling, issues, outcome: null };
  const { outcome, ...memory } = migrateAnkiMemory(
    { card, context, history, sourcePreset, targetPreset },
    clock,
  );
  return { scheduling: { ...scheduling, ...memory } satisfies SchedulingState, issues, outcome };
}

export function reportAnkiScheduling(
  report: ImportReportBuilder,
  source: AnkiCard,
  { scheduling, issues, outcome }: ReturnType<typeof projectAnkiScheduling>,
) {
  const sourceId = String(source.id);
  for (const issue of issues) report.add("degradation", "Card", issue, sourceId);
  if (scheduling && scheduling.state !== "new" && outcome !== null) {
    report.add(
      outcome === "uninitialized" ? "degradation" : "update",
      "Card",
      MEMORY_OUTCOME[outcome],
      sourceId,
    );
    if (
      outcome !== "snapshot" &&
      source.data?.fsrsStability != null &&
      source.data.fsrsDifficulty !== null
    ) {
      report.add(
        "degradation",
        "Card",
        "Incompatible FSRS memory snapshot was not reused",
        sourceId,
      );
    }
  }
}
