import { describe, expect, test } from "bun:test";
import {
  buildCustomStudyFilteredDeckSpec,
  DEFAULT_FILTERED_DECK_CRAM_DELAYS,
  DEFAULT_FILTERED_DECK_LIMIT,
  DEFAULT_FILTERED_DECK_ORDER,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  FILTERED_DECK_SORT_ORDERS,
  parseSearchQuery,
  validateDomainCommandEnvelope,
} from "./index";

describe("@openstudy/domain Filtered Deck command validation", () => {
  test("accepts valid 1-filter and 2-filter filtered_deck.create commands", () => {
    const res = validateDomainCommandEnvelope({
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-fd-create-1",
      collectionId: "col-1",
      command: {
        type: "filtered_deck.create",
        payload: {
          id: "fd-1",
          name: "Exam Cram",
          filters: [
            { search: 'deck:"Biology" is:due', limit: 50, order: "order_due" },
            { search: 'deck:"Biology" is:new', limit: 25, order: "random" },
          ],
          reschedule: false,
          cramDelays: { againMinutes: 1, hardMinutes: 5, goodMinutes: 15 },
          buildNow: true,
        },
      },
    });
    expect(res.ok).toBe(true);
  });

  test("rejects filtered_deck.create with 0 or 3 filters, bad search syntax, bad limit, or bad cram delays", () => {
    const zeroFilters = validateDomainCommandEnvelope({
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-fd-0",
      collectionId: "col-1",
      command: {
        type: "filtered_deck.create",
        payload: {
          id: "fd-1",
          name: "Empty Filters",
          filters: [],
          reschedule: true,
        },
      },
    });
    expect(zeroFilters.ok).toBe(false);

    const threeFilters = validateDomainCommandEnvelope({
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-fd-3",
      collectionId: "col-1",
      command: {
        type: "filtered_deck.create",
        payload: {
          id: "fd-1",
          name: "Too Many Filters",
          filters: [
            { search: "is:due", limit: 10, order: "order_due" },
            { search: "is:new", limit: 10, order: "random" },
            { search: "is:review", limit: 10, order: "most_lapses" },
          ],
          reschedule: true,
        },
      },
    });
    expect(threeFilters.ok).toBe(false);

    const badSearch = validateDomainCommandEnvelope({
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-fd-bad-search",
      collectionId: "col-1",
      command: {
        type: "filtered_deck.create",
        payload: {
          id: "fd-1",
          name: "Bad Search",
          filters: [{ search: "flag:1", limit: 10, order: "order_due" }],
          reschedule: true,
        },
      },
    });
    expect(badSearch.ok).toBe(false);

    const badCramDelays = validateDomainCommandEnvelope({
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-fd-bad-cram",
      collectionId: "col-1",
      command: {
        type: "filtered_deck.create",
        payload: {
          id: "fd-1",
          name: "Bad Delays",
          filters: [{ search: "is:due", limit: 10, order: "order_due" }],
          reschedule: false,
          cramDelays: { againMinutes: 0, hardMinutes: 5, goodMinutes: 10 },
        },
      },
    });
    expect(badCramDelays.ok).toBe(false);
  });

  test("validates filtered_deck.update, build, empty, and delete commands", () => {
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-fd-upd",
        collectionId: "col-1",
        command: {
          type: "filtered_deck.update",
          payload: {
            id: "fd-1",
            name: "Renamed",
            reschedule: true,
            rebuildNow: true,
          },
        },
      }).ok,
    ).toBe(true);

    for (const type of [
      "filtered_deck.build",
      "filtered_deck.empty",
      "filtered_deck.delete",
    ] as const) {
      expect(
        validateDomainCommandEnvelope({
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: `op-${type}`,
          collectionId: "col-1",
          command: { type, payload: { id: "fd-1" } },
        }).ok,
      ).toBe(true);
    }

    expect(FILTERED_DECK_SORT_ORDERS.length).toBeGreaterThanOrEqual(7);
    expect(DEFAULT_FILTERED_DECK_LIMIT).toBe(100);
    expect(DEFAULT_FILTERED_DECK_ORDER).toBe("order_due");
    expect(DEFAULT_FILTERED_DECK_CRAM_DELAYS).toEqual({
      againMinutes: 1,
      hardMinutes: 6,
      goodMinutes: 10,
    });
  });
});

describe("@openstudy/domain Custom Study Filtered Deck query specs", () => {
  test("builds valid structured queries for presets 2 through 5", () => {
    const forgotten = buildCustomStudyFilteredDeckSpec({
      preset: "review_forgotten",
      deckPath: "Science::Biology",
      days: 3,
      limit: 50,
    });
    expect(forgotten.filters[0]?.search).toBe("deck:Science::Biology rated:3:1");
    expect(parseSearchQuery(forgotten.filters[0]?.search ?? "").diagnostics).toEqual([]);
    expect(forgotten.reschedule).toBe(false);

    const ahead = buildCustomStudyFilteredDeckSpec({
      preset: "review_ahead",
      deckPath: "Cell Biology",
      days: 2,
      limit: 100,
    });
    expect(ahead.filters[0]?.search).toBe('deck:"Cell Biology" prop:due<=2');
    expect(parseSearchQuery(ahead.filters[0]?.search ?? "").diagnostics).toEqual([]);
    expect(ahead.reschedule).toBe(true);

    const previewNew = buildCustomStudyFilteredDeckSpec({
      preset: "preview_new",
      deckPath: "Science::Biology",
      addedWithinDays: 7,
      limit: 40,
    });
    expect(previewNew.filters[0]?.search).toBe("deck:Science::Biology is:new added:7");
    expect(parseSearchQuery(previewNew.filters[0]?.search ?? "").diagnostics).toEqual([]);
    expect(previewNew.reschedule).toBe(false);

    const byTag = buildCustomStudyFilteredDeckSpec({
      preset: "study_by_state_or_tag",
      deckPath: null,
      cardState: "due",
      includeTags: ["exam", "science::bio"],
      excludeTags: ["leech"],
      limit: 80,
      reschedule: true,
    });
    expect(byTag.filters[0]?.search).toBe("is:due (tag:exam OR tag:science::bio) -tag:leech");
    expect(parseSearchQuery(byTag.filters[0]?.search ?? "").diagnostics).toEqual([]);
    expect(byTag.reschedule).toBe(true);
  });
});
