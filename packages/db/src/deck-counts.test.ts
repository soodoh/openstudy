import { describe, expect, it } from "bun:test";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type DeckPresetConfig,
  type SchedulingState,
} from "@openstudy/domain";
import { buildStudyQueue } from "@openstudy/scheduler";
import {
  type ComputeDeckTreeCountsInput,
  computeDeckTreeCounts,
  computeStudyDay,
  type DeckCountCardInput,
  type DeckCountReviewInput,
} from "./deck-counts";

function makeDeck(
  id: string,
  name: string,
  opts?: Partial<Pick<Deck, "parentDeckId" | "presetId" | "overrides" | "isDefault" | "trashedAt">>,
): Deck {
  return {
    id,
    collectionId: "col-1",
    parentDeckId: opts?.parentDeckId ?? null,
    name,
    presetId: opts?.presetId ?? "preset-default",
    isDefault: opts?.isDefault ?? false,
    overrides: opts?.overrides ?? {},
    trashedAt: opts?.trashedAt ?? null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

function makeCard(
  id: string,
  deckId: string,
  schedulingOverrides?: Partial<SchedulingState>,
  trashedAt: number | null = null,
): DeckCountCardInput {
  return {
    id,
    deckId,
    trashedAt,
    scheduling: {
      ...createInitialSchedulingState(0),
      ...schedulingOverrides,
    },
  };
}

function makePresetConfig(overrides?: Partial<DeckPresetConfig>): DeckPresetConfig {
  return {
    ...DEFAULT_DECK_PRESET_CONFIG,
    ...overrides,
  };
}

describe("computeStudyDay", () => {
  it("rolls over at dayRolloverHour in the Collection timezone", () => {
    // 2026-06-15 03:59:59 UTC with rolloverHour=4 -> still 2026-06-14
    const beforeRollover = Date.UTC(2026, 5, 15, 3, 59, 59);
    expect(computeStudyDay(beforeRollover, "UTC", 4)).toBe("2026-06-14");

    // 2026-06-15 04:00:00 UTC with rolloverHour=4 -> 2026-06-15
    const atRollover = Date.UTC(2026, 5, 15, 4, 0, 0);
    expect(computeStudyDay(atRollover, "UTC", 4)).toBe("2026-06-15");
  });

  it("handles month/year boundaries and IANA timezones across DST cleanly", () => {
    // 2026-01-01 02:30 UTC in UTC with rolloverHour=4 -> 2025-12-31
    expect(computeStudyDay(Date.UTC(2026, 0, 1, 2, 30, 0), "UTC", 4)).toBe("2025-12-31");

    // America/New_York spring forward: 2026-03-08 02:00 jumps to 03:00 EDT (UTC-4)
    // 07:30 UTC = 03:30 EDT (< 4am rollover) -> 2026-03-07
    expect(computeStudyDay(Date.UTC(2026, 2, 8, 7, 30, 0), "America/New_York", 4)).toBe(
      "2026-03-07",
    );
    // 08:00 UTC = 04:00 EDT (>= 4am rollover) -> 2026-03-08
    expect(computeStudyDay(Date.UTC(2026, 2, 8, 8, 0, 0), "America/New_York", 4)).toBe(
      "2026-03-08",
    );
  });
});

describe("computeDeckTreeCounts (Limits Start From Top)", () => {
  const studyDay = "2026-06-15";

  it("rolls up subtree New / Learn / Due counts and enforces tighter parent limits on descendants", () => {
    // Parent P has newPerDay=10; Child A & Child B each have newPerDay=20 with 15 new cards each
    const parentPreset = makePresetConfig({ newPerDay: 10, reviewsPerDay: 200 });
    const childPreset = makePresetConfig({ newPerDay: 20, reviewsPerDay: 200 });

    const decks = [
      makeDeck("parent", "Languages", { presetId: "p-parent" }),
      makeDeck("child-a", "Japanese", { parentDeckId: "parent", presetId: "p-child" }),
      makeDeck("child-b", "Spanish", { parentDeckId: "parent", presetId: "p-child" }),
    ];

    const cards: DeckCountCardInput[] = [];
    for (let i = 0; i < 15; i += 1) {
      cards.push(makeCard(`a-new-${i}`, "child-a", { state: "new" }));
      cards.push(makeCard(`b-new-${i}`, "child-b", { state: "new" }));
    }
    // Add 2 intraday learning cards in child-a and 1 interday due review in child-b
    cards.push(
      makeCard("a-learn-1", "child-a", {
        state: "learning",
        dueAt: 1_700_000_000_000,
        dueDay: null,
      }),
      makeCard("a-relearn-1", "child-a", {
        state: "relearning",
        dueAt: 1_700_000_000_000,
        dueDay: null,
      }),
      makeCard("b-due-1", "child-b", { state: "review", dueDay: "2026-06-15" }),
      // Future review should NOT count as due today
      makeCard("b-future-1", "child-b", { state: "review", dueDay: "2026-06-16" }),
    );

    const input: ComputeDeckTreeCountsInput = {
      studyDay,
      decks,
      presetsById: new Map([
        ["p-parent", parentPreset],
        ["p-child", childPreset],
      ]),
      cards,
      reviewsToday: [],
    };

    const counts = computeDeckTreeCounts(input);

    // Parent caps total new at 10; both children also display capped new = 10 ("Limits Start From Top")
    expect(counts.get("parent")).toEqual({
      newCount: 10,
      learnCount: 2,
      dueCount: 1,
      totalCards: 34,
    });
    expect(counts.get("child-a")).toEqual({
      newCount: 10,
      learnCount: 2,
      dueCount: 0,
      totalCards: 17,
    });
    expect(counts.get("child-b")).toEqual({
      newCount: 10,
      learnCount: 0,
      dueCount: 1,
      totalCards: 17,
    });
  });

  it("caps parent rollup by the sum of tighter child limits", () => {
    // Parent has newPerDay=30, Child A & B each have newPerDay=5 with 12 new cards each
    const parentPreset = makePresetConfig({ newPerDay: 30, reviewsPerDay: 200 });
    const childPreset = makePresetConfig({ newPerDay: 5, reviewsPerDay: 200 });

    const decks = [
      makeDeck("parent", "Science", { presetId: "p-parent" }),
      makeDeck("child-a", "Physics", { parentDeckId: "parent", presetId: "p-child" }),
      makeDeck("child-b", "Chemistry", { parentDeckId: "parent", presetId: "p-child" }),
    ];

    const cards: DeckCountCardInput[] = [];
    for (let i = 0; i < 12; i += 1) {
      cards.push(makeCard(`a-${i}`, "child-a", { state: "new" }));
      cards.push(makeCard(`b-${i}`, "child-b", { state: "new" }));
    }

    const counts = computeDeckTreeCounts({
      studyDay,
      decks,
      presetsById: new Map([
        ["p-parent", parentPreset],
        ["p-child", childPreset],
      ]),
      cards,
      reviewsToday: [],
    });

    expect(counts.get("child-a")?.newCount).toBe(5);
    expect(counts.get("child-b")?.newCount).toBe(5);
    // Parent can only pull 5 from child-a + 5 from child-b = 10
    expect(counts.get("parent")?.newCount).toBe(10);
  });

  it("deducts today's non-undone reviews from descendant and ancestor daily limits and ignores undone reviews", () => {
    const preset = makePresetConfig({ newPerDay: 6, reviewsPerDay: 5 });

    const decks = [
      makeDeck("root", "Root", { presetId: "p" }),
      makeDeck("sub", "Sub", { parentDeckId: "root", presetId: "p" }),
      makeDeck("leaf", "Leaf", { parentDeckId: "sub", presetId: "p" }),
    ];

    const cards: DeckCountCardInput[] = [];
    for (let i = 0; i < 10; i += 1) {
      cards.push(makeCard(`new-${i}`, "leaf", { state: "new" }));
      cards.push(makeCard(`rev-${i}`, "leaf", { state: "review", dueDay: "2026-06-14" }));
    }

    const reviewsToday: DeckCountReviewInput[] = [
      // 2 new cards introduced in leaf today
      { deckId: "leaf", kind: "learn", cardStateBefore: "new", undoneAt: null },
      { deckId: "leaf", kind: "learn", cardStateBefore: "new", undoneAt: null },
      // 1 undone new review should NOT consume limit
      { deckId: "leaf", kind: "learn", cardStateBefore: "new", undoneAt: 1_700_000_010_000 },
      // 3 reviews completed in leaf today -> 2 remaining of 5
      { deckId: "leaf", kind: "review", cardStateBefore: "review", undoneAt: null },
      { deckId: "leaf", kind: "review", cardStateBefore: "review", undoneAt: null },
      { deckId: "leaf", kind: "review", cardStateBefore: "review", undoneAt: null },
    ];

    const counts = computeDeckTreeCounts({
      studyDay,
      decks,
      presetsById: new Map([["p", preset]]),
      cards,
      reviewsToday,
    });

    // reviewsPerDay remaining = 5 - 3 = 2. With newCardsIgnoreReviewLimit=false, remaining new
    // (6 - 2 = 4) is capped by remaining review limit (2), matching @openstudy/scheduler buildStudyQueue.
    expect(counts.get("leaf")?.dueCount).toBe(2);
    expect(counts.get("leaf")?.newCount).toBe(2);
    expect(counts.get("root")?.dueCount).toBe(2);
    expect(counts.get("root")?.newCount).toBe(2);

    // With newCardsIgnoreReviewLimit=true, newCount uses remaining new cap (6 - 2 = 4)
    const countsIgnore = computeDeckTreeCounts({
      studyDay,
      decks,
      presetsById: new Map([
        [
          "p",
          makePresetConfig({ newPerDay: 6, reviewsPerDay: 5, newCardsIgnoreReviewLimit: true }),
        ],
      ]),
      cards,
      reviewsToday,
    });
    expect(countsIgnore.get("leaf")?.dueCount).toBe(2);
    expect(countsIgnore.get("leaf")?.newCount).toBe(4);
    expect(countsIgnore.get("root")?.newCount).toBe(4);
  });

  it("excludes suspended, trashed, filtered, and currently-buried cards while auto-expiring past burials", () => {
    const preset = makePresetConfig({ newPerDay: 20, reviewsPerDay: 200 });
    const decks = [makeDeck("d1", "Default", { presetId: "p", isDefault: true })];

    const cards: DeckCountCardInput[] = [
      makeCard("active-new", "d1", { state: "new" }),
      makeCard("suspended-new", "d1", { state: "new", suspended: true }),
      makeCard("trashed-new", "d1", { state: "new" }, 1_700_000_000_000),
      makeCard("filtered-new", "d1", { state: "new", filteredDeckId: "f-1" }),
      makeCard("buried-today", "d1", {
        state: "new",
        buriedUntilDay: "2026-06-15",
        buryKind: "sibling",
      }),
      makeCard("buried-expired", "d1", {
        state: "new",
        buriedUntilDay: "2026-06-14",
        buryKind: "sibling",
      }),
    ];

    const counts = computeDeckTreeCounts({
      studyDay,
      decks,
      presetsById: new Map([["p", preset]]),
      cards,
      reviewsToday: [],
    });

    // Only active-new + buried-expired count as eligible new cards
    expect(counts.get("d1")).toEqual({
      newCount: 2,
      learnCount: 0,
      dueCount: 0,
      totalCards: 5, // non-trashed cards in deck
    });
  });

  it("applies permanent and today-only Deck daily limit overrides while ignoring stale-day overrides", () => {
    const preset = makePresetConfig({ newPerDay: 20, reviewsPerDay: 200 });
    const decks = [
      makeDeck("perm", "Permanent Override", {
        presetId: "p",
        overrides: { dailyLimits: { newPerDay: 3 } },
      }),
      makeDeck("today", "Today Override", {
        presetId: "p",
        overrides: { dailyLimits: { newPerDay: 4, studyDay: "2026-06-15" } },
      }),
      makeDeck("stale", "Stale Override", {
        presetId: "p",
        overrides: { dailyLimits: { newPerDay: 1, studyDay: "2026-06-14" } },
      }),
    ];

    const cards: DeckCountCardInput[] = [];
    for (let i = 0; i < 10; i += 1) {
      cards.push(makeCard(`p-${i}`, "perm", { state: "new" }));
      cards.push(makeCard(`t-${i}`, "today", { state: "new" }));
      cards.push(makeCard(`s-${i}`, "stale", { state: "new" }));
    }

    const counts = computeDeckTreeCounts({
      studyDay,
      decks,
      presetsById: new Map([["p", preset]]),
      cards,
      reviewsToday: [],
    });

    expect(counts.get("perm")?.newCount).toBe(3);
    expect(counts.get("today")?.newCount).toBe(4);
    expect(counts.get("stale")?.newCount).toBe(10); // stale override ignored -> preset 20
  });

  it("counts interday learning cards in Learn and enforces reviewsPerDay across interday learn + review", () => {
    const preset = makePresetConfig({ newPerDay: 10, reviewsPerDay: 5 });
    const decks = [makeDeck("d1", "Default", { presetId: "p" })];

    const cards: DeckCountCardInput[] = [
      // 1 intraday learn (not capped by reviewsPerDay)
      makeCard("intra-1", "d1", { state: "learning", dueAt: 1_700_000_000_000, dueDay: null }),
      // 3 interday learn due today (counts in Learn AND uses reviewsPerDay)
      makeCard("inter-1", "d1", { state: "learning", dueDay: "2026-06-15" }),
      makeCard("inter-2", "d1", { state: "relearning", dueDay: "2026-06-14" }),
      makeCard("inter-3", "d1", { state: "learning", dueDay: "2026-06-15" }),
      // 1 future interday learn (not due yet)
      makeCard("inter-future", "d1", { state: "learning", dueDay: "2026-06-16" }),
      // 4 due review cards
      makeCard("rev-1", "d1", { state: "review", dueDay: "2026-06-15" }),
      makeCard("rev-2", "d1", { state: "review", dueDay: "2026-06-15" }),
      makeCard("rev-3", "d1", { state: "review", dueDay: "2026-06-15" }),
      makeCard("rev-4", "d1", { state: "review", dueDay: "2026-06-15" }),
    ];

    const counts = computeDeckTreeCounts({
      studyDay,
      decks,
      presetsById: new Map([["p", preset]]),
      cards,
      reviewsToday: [],
    });

    // Learn = 1 intraday + 3 interday = 4; Remaining reviewsPerDay = 5 - 3 = 2 -> dueCount = 2
    expect(counts.get("d1")).toEqual({
      newCount: 0,
      learnCount: 4,
      dueCount: 2,
      totalCards: 9,
    });
  });

  it("matches @openstudy/scheduler buildStudyQueue identically across learn-ahead, buried siblings, and DST rollover", () => {
    // America/New_York spring-forward: 2026-03-08 08:15 UTC = 04:15 EDT -> Study Day 2026-03-08
    const now = Date.UTC(2026, 2, 8, 8, 15, 0);
    const studyDayContext = { timezone: "America/New_York", dayRolloverHour: 4 } as const;
    const preset = makePresetConfig({
      newPerDay: 5,
      reviewsPerDay: 10,
      learnAheadMinutes: 15,
    });
    const decks = [
      makeDeck("parent", "Languages", { presetId: "p" }),
      makeDeck("child", "Japanese", { parentDeckId: "parent", presetId: "p" }),
    ];
    const cards: DeckCountCardInput[] = [
      // Due intraday (now - 1m) -> in learnCount
      makeCard("intra-due", "child", { state: "learning", dueAt: now - 60_000, dueDay: null }),
      // Within 15m learn-ahead (now + 10m) -> in learnCount
      makeCard("intra-ahead", "child", {
        state: "learning",
        dueAt: now + 10 * 60_000,
        dueDay: null,
      }),
      // Outside 15m learn-ahead (now + 30m) -> waiting, MUST NOT be in learnCount
      makeCard("intra-waiting", "child", {
        state: "learning",
        dueAt: now + 30 * 60_000,
        dueDay: null,
      }),
      // Buried sibling today -> excluded
      makeCard("buried-sib", "child", {
        state: "new",
        buriedUntilDay: "2026-03-08",
        buryKind: "sibling",
      }),
      // Active new & due review
      makeCard("new-1", "child", { state: "new", newPosition: 1 }),
      makeCard("rev-1", "child", { state: "review", dueDay: "2026-03-08" }),
    ];

    const treeCounts = computeDeckTreeCounts({
      now,
      studyDayContext,
      studyDay: computeStudyDay(now, studyDayContext.timezone, studyDayContext.dayRolloverHour),
      decks,
      presetsById: new Map([["p", preset]]),
      cards,
      reviewsToday: [],
    });

    const parentQueue = buildStudyQueue({
      targetDeckId: "parent",
      decks,
      presets: [{ id: "p", config: preset }],
      cards: cards.map((card) => ({ ...card, noteId: `note-${card.id}` })),
      now,
      studyDayContext,
    });

    const childQueue = buildStudyQueue({
      targetDeckId: "child",
      decks,
      presets: [{ id: "p", config: preset }],
      cards: cards.map((card) => ({ ...card, noteId: `note-${card.id}` })),
      now,
      studyDayContext,
    });

    expect(treeCounts.get("parent")).toEqual({
      newCount: parentQueue.counts.newCount,
      learnCount: parentQueue.counts.learnCount,
      dueCount: parentQueue.counts.dueCount,
      totalCards: 6,
    });
    expect(treeCounts.get("child")).toEqual({
      newCount: childQueue.counts.newCount,
      learnCount: childQueue.counts.learnCount,
      dueCount: childQueue.counts.dueCount,
      totalCards: 6,
    });
    // Explicitly confirm the out-of-window learning card is NOT counted in learnCount
    expect(treeCounts.get("child")?.learnCount).toBe(2);
  });
});
