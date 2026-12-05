import { expect, test } from "bun:test";
import { buildAnkiArchiveFixture } from "./archive-fixtures";
import { mapAnkiCardSchedule, readAnkiArchive } from "./index";
import type { AnkiCard } from "./types";

const receiving = { timezone: "America/Los_Angeles", dayRolloverHour: 4 };
const now = Date.UTC(2024, 2, 11, 9, 30); // Mar 11 02:30 PDT; target Study Day is Mar 10.
const intra = Date.UTC(2024, 2, 11, 12) / 1000;

function fixture(version: 1 | 2 = 2) {
  return readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 2,
      sourceSchedulerVersion: version,
      configureDatabase(db) {
        db.run(
          "UPDATE col SET crt = ?, conf = json_set(conf, '$.localOffset', 240, '$.lastUnburied', 10)",
          [Date.UTC(2024, 2, 1, version === 1 ? 9 : 5) / 1000],
        );
      },
    }),
  );
}

test("preserves overdue and learning due timing across DST, plus availability and new positions", () => {
  using staged = fixture();
  const {
    cards: [card],
    collection,
    deckConfigs,
  } = staged.decoded;
  if (!card) throw new Error("Expected source Card fixture");
  const map = (changes: Partial<AnkiCard>) =>
    mapAnkiCardSchedule({ ...card, ...changes }, { collection, now, receiving }, deckConfigs[0]);
  expect(map({ cardType: 2, queue: 2, due: 8 }).scheduling).toMatchObject({
    state: "review",
    dueDay: "2024-03-08",
    dueAt: null,
    reps: 2,
    lapses: 1,
    scheduledDays: 3,
  });
  expect(map({ cardType: 3, queue: -1, due: intra }).scheduling).toMatchObject({
    state: "relearning",
    dueDay: null,
    dueAt: intra * 1000,
    suspended: true,
  });
  expect(map({ cardType: 1, queue: -2, due: 11 }).scheduling).toMatchObject({
    state: "learning",
    dueDay: "2024-03-11",
    dueAt: null,
    stepIndex: 0,
    buriedUntilDay: "2024-03-10",
    buryKind: "sibling",
  });
  expect(map({ cardType: 0, queue: 0, due: 47 }).scheduling).toMatchObject({
    state: "new",
    newPosition: 47,
    dueDay: null,
    dueAt: null,
  });
  const expired = mapAnkiCardSchedule(
    { ...card, cardType: 2, queue: -3, due: 10 },
    {
      collection,
      now: Date.UTC(2024, 2, 12, 9, 30),
      receiving,
    },
    deckConfigs[0],
  );
  expect(expired.scheduling).toMatchObject({
    state: "review",
    dueDay: "2024-03-10",
    buryKind: null,
  });
});

test("restores filtered due evidence rather than position or preview time; flags ambiguous zero", () => {
  using staged = fixture();
  const {
    cards: [card],
    collection,
  } = staged.decoded;
  if (!card) throw new Error("Expected source Card fixture");
  const map = (changes: Partial<AnkiCard>) =>
    mapAnkiCardSchedule(
      {
        ...card,
        originalDeckId: 1,
        deckId: 9,
        ...changes,
      },
      { collection, now, receiving },
    );
  expect(map({ cardType: 2, queue: 4, due: intra, originalDue: 12 }).scheduling).toMatchObject({
    state: "review",
    dueDay: "2024-03-12",
    filteredDeckId: null,
  });
  expect(map({ cardType: 2, queue: 4, due: intra, originalDue: 0 }).scheduling).toBeNull();
  expect(map({ cardType: 0, queue: 2, due: 0, originalDue: 0 }).scheduling).toMatchObject({
    state: "new",
    newPosition: 0,
  });
});

test("keeps a V1 suspended Review on its interday queue and reports receiving-clock fallback", () => {
  using staged = fixture(1);
  const {
    cards: [card],
    collection,
  } = staged.decoded;
  if (!card) throw new Error("Expected source Card fixture");
  expect(
    mapAnkiCardSchedule(
      { ...card, cardType: 2, queue: -1, due: 9 },
      {
        collection,
        now,
        receiving,
      },
    ).scheduling,
  ).toMatchObject({ state: "review", suspended: true, dueDay: "2024-03-09" });
  expect(
    mapAnkiCardSchedule(
      { ...card, cardType: 1, queue: 1, deckId: 9, originalDeckId: 1, due: intra, originalDue: 42 },
      {
        collection,
        now,
        receiving,
      },
    ).scheduling,
  ).toMatchObject({ state: "new", newPosition: 42, dueAt: null });
  expect(
    mapAnkiCardSchedule(
      { ...card, cardType: 3, queue: 1, deckId: 9, originalDeckId: 1, due: intra, originalDue: 8 },
      {
        collection,
        now,
        receiving,
      },
    ).scheduling,
  ).toMatchObject({ state: "review", dueDay: "2024-03-08", dueAt: null });
  const withoutOffset = { ...collection, sourceSchedulerVersion: 2 as const, rawConfig: {} };
  const mapped = mapAnkiCardSchedule(
    { ...card, cardType: 2, queue: 2, due: 8 },
    {
      collection: withoutOffset,
      now,
      receiving,
    },
  );
  expect(mapped.scheduling).toMatchObject({ dueDay: "2024-03-09" });
  expect(mapped.issues).toContain(
    "Source clock incomplete; used receiving User's clock for interday due timing",
  );
  expect(
    mapAnkiCardSchedule(
      { ...card, cardType: 2, queue: 2, due: 9 },
      {
        collection: { ...withoutOffset, creationTimestampSecs: 0 },
        now,
        receiving,
      },
    ).scheduling,
  ).toBeNull();
});
