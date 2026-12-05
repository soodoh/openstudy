import { expect, test } from "bun:test";
import { DEFAULT_DECK_PRESET_CONFIG } from "@openstudy/domain";
import { buildAnkiArchiveFixture } from "./archive-fixtures";
import { migrateAnkiMemory, readAnkiArchive } from "./index";
import type { AnkiRevlogEntry } from "./types";

const NEXT_DAY_AT = 86400 * 1000 * 1000;
const context = { now: NEXT_DAY_AT - 60_000, receiving: { timezone: "UTC", dayRolloverHour: 0 } };
const row = (
  daysAgo: number,
  reviewKind: AnkiRevlogEntry["reviewKind"],
  fields: Partial<AnkiRevlogEntry> = {},
): AnkiRevlogEntry => ({
  id: NEXT_DAY_AT - daysAgo * 86_400_000,
  cardId: 20,
  reviewKind,
  ease: reviewKind < 4 ? 3 : 0,
  interval: 1,
  lastInterval: 1,
  factor: 2500,
  durationMs: 1000,
  ...fields,
});

function migrate(rows: readonly AnkiRevlogEntry[], factor = 2500, historicalRetention = 0.9) {
  using archive = readAnkiArchive(buildAnkiArchiveFixture({ version: 2 }));
  const {
    cards: [card],
    deckConfigs: [preset],
    collection,
  } = archive.decoded;
  if (!card || !preset) throw new Error("Expected source Card and Deck Preset fixtures");
  return migrateAnkiMemory({
    card: { ...card, cardType: 2, factor, interval: 10 },
    history: rows,
    context: {
      ...context,
      collection: {
        ...collection,
        creationTimestampSecs: 86400,
        creationOffsetMinutes: 0,
        rolloverHour: 0,
        rawConfig: { localOffset: 0 },
      },
    },
    sourcePreset: { ...preset, historicalRetention },
    targetPreset: DEFAULT_DECK_PRESET_CONFIG,
  });
}

test("matches Anki's truncated review fixture and timestamps, independent of logged spacing", () => {
  // Anki f2016e0 fsrs/memory_state.rs: bypassed_learning_is_handled.
  const original = migrate([
    row(0, 1, { id: NEXT_DAY_AT - 61_000 }),
    row(99, 1, { interval: 100 }),
  ]);
  expect(original.outcome).toBe("seeded_history");
  expect(original.stability).toBeCloseTo(248.9251, 3);
  expect(original.difficulty).toBeCloseTo(4.9938006, 5);
  const encoded = migrate([row(30, 1, { interval: 10, factor: 600 })]);
  expect(encoded).toMatchObject({ outcome: "seeded_history", stability: 10, difficulty: 5.5 });
});

test("matches the pinned FSRS-6 interval/ease fallback, without misusing encoded difficulty", () => {
  // fsrs-rs v6.6.2 inference.rs: test_memory_from_sm2.
  const estimated = migrate([], 2500, 0.8);
  expect(estimated.outcome).toBe("estimated");
  expect(estimated.stability).toBeCloseTo(3.01572, 4);
  expect(estimated.difficulty).toBeCloseTo(9.393428, 4);
  expect(migrate([], 600)).toMatchObject({
    outcome: "uninitialized",
    stability: null,
    difficulty: null,
  });
});

test("matches the pinned FSRS-6 complete sequence with two grades on one source Study Day", () => {
  // fsrs-rs v6.6.2 inference.rs: test_memory_state; logged intervals are deliberately unrelated.
  const memory = migrate([
    row(8, 1),
    row(41, 0, { ease: 3, interval: -600, id: NEXT_DAY_AT - 41 * 86_400_000 + 123 }),
    row(40, 1),
    row(29, 1),
    row(41, 0, { ease: 1, id: NEXT_DAY_AT - 41 * 86_400_000 - 1_000, interval: -60 }),
    row(37, 1),
  ]);
  expect(memory.outcome).toBe("replayed_history");
  expect(memory.stability).toBeCloseTo(53.62691, 3);
  expect(memory.difficulty).toBeCloseTo(6.3574867, 5);
});

test("replays the last complete learning run but not earlier grades, resets, or cram", () => {
  const first = row(2, 0, { ease: 4, interval: -600 });
  const memory = migrate([
    first,
    row(10, 0),
    row(4, 4, { factor: 0 }),
    row(1, 3, { factor: 0 }),
    row(0, 4, { id: NEXT_DAY_AT - 61_000 }),
  ]);
  expect(memory).toMatchObject({
    outcome: "replayed_history",
    stability: 8.2956,
    difficulty: 1,
    lastReviewAt: first.id,
  });
});

test("reuses matching FSRS-6 snapshots and performs the V1 button upgrade only once", () => {
  using archive = readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 2,
      sourceSchedulerVersion: 1,
      configureDatabase(db) {
        db.run("UPDATE revlog SET ease = 3, type = 0");
      },
    }),
  );
  const {
    collection,
    cards: [card],
    revlogs,
    deckConfigs: [sourcePreset],
  } = archive.decoded;
  const [grade] = revlogs;
  if (!card || !sourcePreset || !grade)
    throw new Error("Expected source Card, Deck Preset, and Review fixtures");
  const now = Date.UTC(2026, 0, 8);
  const preset = { ...sourcePreset, fsrsParams6: DEFAULT_DECK_PRESET_CONFIG.fsrsWeights };
  const opts = {
    card,
    history: revlogs,
    context: { ...context, now, collection },
    sourcePreset: preset,
    targetPreset: DEFAULT_DECK_PRESET_CONFIG,
  };
  expect(migrateAnkiMemory(opts)).toMatchObject({ outcome: "replayed_history", stability: 8.2956 });
  expect(
    migrateAnkiMemory({
      ...opts,
      card: {
        ...card,
        data: {
          fsrsStability: 15.25,
          fsrsDifficulty: 4.2,
          fsrsDesiredRetention: 0.9,
          decay: 0.154,
          lastReviewTimeSecs: Math.floor(grade.id / 1000),
          originalPosition: null,
          customData: null,
        },
      },
    }),
  ).toMatchObject({ outcome: "snapshot", stability: 15.25, difficulty: 4.2 });
});
