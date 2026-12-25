import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { StudyDay } from "@openstudy/domain";
import {
  applyPresetToSubdecksApi,
  createDeckApi,
  type DeckMutationOverviewResult,
  patchDeckApi,
  setDeckTodayLimitsApi,
  trashDeckApi,
  unburyDeckApi,
} from "./deck-client";
import { ApiError, isStaleBaseRevisionError } from "./http-error";

const STUDY_DAY = "2026-12-24" as StudyDay;

let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null = null;

afterEach(() => {
  fetchSpy?.mockRestore();
  fetchSpy = null;
});

function mockFetch(handler: (input: string | URL | Request, init?: RequestInit) => Response) {
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => handler(input, init)) as unknown as typeof fetch);
  return fetchSpy;
}

function getCapturedRequest(callIndex = 0) {
  const [url, init] = fetchSpy?.mock.calls[callIndex] ?? [];
  const body =
    typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
  return { url, init, body };
}

describe("deck-client", () => {
  test("createDeckApi sends POST with credentials, operationId, parentDeckId, and returns overview", async () => {
    const overview = { studyDay: STUDY_DAY };
    mockFetch(
      () =>
        new Response(JSON.stringify({ deckId: "deck-1", overview }), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
    );

    const result: DeckMutationOverviewResult = await createDeckApi({
      name: "Biology",
      parentDeckId: null,
    });

    expect(result).toEqual({ overview: overview as never });
    const { url, init, body } = getCapturedRequest();
    expect(url).toBe("/api/collection/decks");
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("same-origin");
    expect(body?.name).toBe("Biology");
    expect(Object.hasOwn(body ?? {}, "parentDeckId")).toBe(true);
    expect(body?.parentDeckId).toBeNull();
    expect(typeof body?.operationId).toBe("string");
    expect(String(body?.operationId).length).toBeGreaterThan(0);
    expect(Object.hasOwn(body ?? {}, "baseRevision")).toBe(false);
  });

  test("patchDeckApi preserves explicit parentDeckId: null when moving Deck to root", async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ deckId: "deck/1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    await patchDeckApi({
      deckId: "deck/1",
      parentDeckId: null,
    });

    const { url, init, body } = getCapturedRequest();
    expect(url).toBe("/api/collection/decks/deck%2F1");
    expect(init?.method).toBe("PATCH");
    expect(init?.credentials).toBe("same-origin");
    expect(Object.hasOwn(body ?? {}, "parentDeckId")).toBe(true);
    expect(body?.parentDeckId).toBeNull();
    expect(Object.hasOwn(body ?? {}, "name")).toBe(false);
    expect(Object.hasOwn(body ?? {}, "presetId")).toBe(false);
    expect(Object.hasOwn(body ?? {}, "overrides")).toBe(false);
    expect(Object.hasOwn(body ?? {}, "baseRevision")).toBe(false);
    expect(typeof body?.operationId).toBe("string");
  });

  test("patchDeckApi omits parentDeckId and other undefined keys", async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ deckId: "deck-1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    await patchDeckApi({
      deckId: "deck-1",
      name: "Chemistry",
      parentDeckId: undefined,
      presetId: undefined,
      overrides: undefined,
      baseRevision: 4,
    });

    const { body } = getCapturedRequest();
    expect(body?.name).toBe("Chemistry");
    expect(body?.baseRevision).toBe(4);
    expect(Object.hasOwn(body ?? {}, "parentDeckId")).toBe(false);
    expect(Object.hasOwn(body ?? {}, "presetId")).toBe(false);
    expect(Object.hasOwn(body ?? {}, "overrides")).toBe(false);
    expect(typeof body?.operationId).toBe("string");
  });

  test("setDeckTodayLimitsApi handles full, partial, zero, and clear (null) payloads", async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ deckId: "deck-1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    await setDeckTodayLimitsApi({
      deckId: "deck-1",
      limits: { studyDay: STUDY_DAY, newPerDay: 25, reviewsPerDay: 120 },
      baseRevision: 2,
    });
    expect(getCapturedRequest(0).body?.overrides).toEqual({
      todayDailyLimits: {
        newPerDay: 25,
        reviewsPerDay: 120,
        studyDay: STUDY_DAY,
      },
    });
    expect(getCapturedRequest(0).body?.baseRevision).toBe(2);
    expect(typeof getCapturedRequest(0).body?.operationId).toBe("string");

    await setDeckTodayLimitsApi({
      deckId: "deck-1",
      limits: { studyDay: STUDY_DAY, newPerDay: 0, reviewsPerDay: null },
    });
    const partialNewOnly = getCapturedRequest(1).body?.overrides as {
      todayDailyLimits: Record<string, unknown>;
    };
    expect(partialNewOnly.todayDailyLimits).toEqual({
      newPerDay: 0,
      studyDay: STUDY_DAY,
    });
    expect(Object.hasOwn(partialNewOnly.todayDailyLimits, "reviewsPerDay")).toBe(false);

    await setDeckTodayLimitsApi({
      deckId: "deck-1",
      limits: { studyDay: STUDY_DAY, newPerDay: null, reviewsPerDay: 80 },
    });
    const partialReviewsOnly = getCapturedRequest(2).body?.overrides as {
      todayDailyLimits: Record<string, unknown>;
    };
    expect(partialReviewsOnly.todayDailyLimits).toEqual({
      reviewsPerDay: 80,
      studyDay: STUDY_DAY,
    });
    expect(Object.hasOwn(partialReviewsOnly.todayDailyLimits, "newPerDay")).toBe(false);

    await setDeckTodayLimitsApi({
      deckId: "deck-1",
      limits: null,
      baseRevision: 5,
    });
    expect(getCapturedRequest(3).body?.overrides).toEqual({
      todayDailyLimits: null,
    });
    expect(getCapturedRequest(3).body?.baseRevision).toBe(5);
    expect(getCapturedRequest(3).init?.credentials).toBe("same-origin");
  });

  test("unburyDeckApi, applyPresetToSubdecksApi, and trashDeckApi send expected requests and decode responses", async () => {
    const overview = { studyDay: STUDY_DAY };
    mockFetch((url) => {
      if (String(url).endsWith("/unbury")) {
        return new Response(
          JSON.stringify({ deckId: "deck-1", unburiedCardIds: ["c1", "c2"], overview }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (String(url).endsWith("/apply-preset")) {
        return new Response(
          JSON.stringify({ deckId: "deck-1", updatedDeckIds: ["deck-1", "deck-2"], overview }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ deckId: "deck-1", overview }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const unburyResult = await unburyDeckApi({ deckId: "deck-1", baseRevision: 7 });
    expect(unburyResult).toEqual({
      unburiedCardIds: ["c1", "c2"],
      overview: overview as never,
    });
    expect(getCapturedRequest(0).url).toBe("/api/collection/decks/deck-1/unbury");
    expect(getCapturedRequest(0).init?.method).toBe("POST");
    expect(getCapturedRequest(0).init?.credentials).toBe("same-origin");
    expect(getCapturedRequest(0).body?.baseRevision).toBe(7);
    expect(typeof getCapturedRequest(0).body?.operationId).toBe("string");

    const applyResult = await applyPresetToSubdecksApi({
      deckId: "deck-1",
      presetId: "preset-2",
      baseRevision: 8,
    });
    expect(applyResult).toEqual({
      updatedDeckIds: ["deck-1", "deck-2"],
      overview: overview as never,
    });
    expect(getCapturedRequest(1).url).toBe("/api/collection/decks/deck-1/apply-preset");
    expect(getCapturedRequest(1).init?.method).toBe("POST");
    expect(getCapturedRequest(1).init?.credentials).toBe("same-origin");
    expect(getCapturedRequest(1).body?.presetId).toBe("preset-2");
    expect(getCapturedRequest(1).body?.baseRevision).toBe(8);
    expect(typeof getCapturedRequest(1).body?.operationId).toBe("string");

    const trashResult = await trashDeckApi({ deckId: "deck-1" });
    expect(trashResult).toEqual({ overview: overview as never });
    expect(getCapturedRequest(2).url).toBe("/api/collection/decks/deck-1");
    expect(getCapturedRequest(2).init?.method).toBe("DELETE");
    expect(getCapturedRequest(2).init?.credentials).toBe("same-origin");
    expect(Object.hasOwn(getCapturedRequest(2).body ?? {}, "baseRevision")).toBe(false);
    expect(typeof getCapturedRequest(2).body?.operationId).toBe("string");
  });

  test("throws ApiError with server message, status, and code on 409 STALE_BASE_REVISION", async () => {
    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "STALE_BASE_REVISION",
            error: "Expected Collection revision 3, but current revision is 4.",
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
    );

    let caught: unknown;
    try {
      await patchDeckApi({
        deckId: "deck-1",
        name: "Updated",
        baseRevision: 3,
        fallbackError: "Could not rename Deck.",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect(isStaleBaseRevisionError(caught)).toBe(true);
    expect((caught as ApiError).status).toBe(409);
    expect((caught as ApiError).code).toBe("STALE_BASE_REVISION");
    expect((caught as ApiError).message).toBe(
      "Expected Collection revision 3, but current revision is 4.",
    );
  });

  test("throws ApiError with custom or default fallback message on non-JSON failure", async () => {
    mockFetch(() => new Response("server error", { status: 500 }));

    let customError: unknown;
    try {
      await unburyDeckApi({
        deckId: "deck-1",
        fallbackError: "Could not unbury Deck subtree.",
      });
    } catch (error) {
      customError = error;
    }
    expect(customError).toBeInstanceOf(ApiError);
    expect((customError as ApiError).status).toBe(500);
    expect((customError as ApiError).code).toBeNull();
    expect((customError as ApiError).message).toBe("Could not unbury Deck subtree.");

    let defaultClearError: unknown;
    try {
      await setDeckTodayLimitsApi({ deckId: "deck-1", limits: null });
    } catch (error) {
      defaultClearError = error;
    }
    expect(defaultClearError).toBeInstanceOf(ApiError);
    expect((defaultClearError as ApiError).message).toBe("Could not reset today's daily limits.");
  });
});
