import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  createFilteredDeckApi,
  deleteFilteredDeckApi,
  emptyFilteredDeckApi,
  rebuildFilteredDeckApi,
  updateFilteredDeckApi,
} from "./filtered-deck-client";
import { ApiError, isStaleBaseRevisionError } from "./http-error";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function stubFetch(handler: (input: string | URL | Request, init?: RequestInit) => Response) {
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) =>
    handler(input, init),
  ) as unknown as typeof fetch;
}

describe("filtered-deck-client stale revision decoding", () => {
  test("rebuildFilteredDeckApi throws ApiError with status and code on 409 STALE_BASE_REVISION", async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "STALE_BASE_REVISION",
            error: "Expected Collection revision 2, but current revision is 3.",
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
    );

    let caught: unknown;
    try {
      await rebuildFilteredDeckApi("fd-1", 2);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect(isStaleBaseRevisionError(caught)).toBe(true);
    expect((caught as ApiError).status).toBe(409);
    expect((caught as ApiError).code).toBe("STALE_BASE_REVISION");
    expect((caught as ApiError).message).toBe(
      "Expected Collection revision 2, but current revision is 3.",
    );
  });

  test("rebuildFilteredDeckApi falls back to default message on non-JSON failure", async () => {
    stubFetch(() => new Response("gateway error", { status: 502 }));

    let caught: unknown;
    try {
      await rebuildFilteredDeckApi("fd-1", 2);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect(isStaleBaseRevisionError(caught)).toBe(false);
    expect((caught as ApiError).status).toBe(502);
    expect((caught as ApiError).code).toBeNull();
    expect((caught as ApiError).message).toBe("Could not rebuild Filtered Deck.");
  });

  test("emptyFilteredDeckApi throws ApiError with status and code on 409 STALE_BASE_REVISION", async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "STALE_BASE_REVISION",
            error: "Expected Collection revision 4, but current revision is 5.",
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
    );

    let caught: unknown;
    try {
      await emptyFilteredDeckApi("fd-1", 4);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect(isStaleBaseRevisionError(caught)).toBe(true);
    expect((caught as ApiError).status).toBe(409);
    expect((caught as ApiError).code).toBe("STALE_BASE_REVISION");
  });

  test("emptyFilteredDeckApi returns returnedCount and overview on success", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ returnedCount: 3 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    expect(await emptyFilteredDeckApi("fd-1", 5)).toEqual({
      returnedCount: 3,
      overview: undefined,
    });
  });

  test("rebuildFilteredDeckApi returns pulledCount and overview on success", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ pulledCount: 7 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    expect(await rebuildFilteredDeckApi("fd-1", 5)).toEqual({
      pulledCount: 7,
      overview: undefined,
    });
  });

  test("createFilteredDeckApi throws ApiError with status and code on 409 STALE_BASE_REVISION and fallback on non-JSON failure", async () => {
    const sampleInput = {
      name: "Exam Cram",
      filters: [{ search: "is:due", limit: 20, order: "order_added" as const }],
      reschedule: true,
      cramDelays: { againMinutes: 1, hardMinutes: 10, goodMinutes: 15 },
      baseRevision: 3,
    };

    stubFetch(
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
      await createFilteredDeckApi(sampleInput);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect(isStaleBaseRevisionError(caught)).toBe(true);
    expect((caught as ApiError).status).toBe(409);
    expect((caught as ApiError).code).toBe("STALE_BASE_REVISION");

    stubFetch(() => new Response("gateway error", { status: 502 }));
    let fallback: unknown;
    try {
      await createFilteredDeckApi(sampleInput);
    } catch (error) {
      fallback = error;
    }
    expect(fallback).toBeInstanceOf(ApiError);
    expect((fallback as ApiError).status).toBe(502);
    expect((fallback as ApiError).code).toBeNull();
    expect((fallback as ApiError).message).toBe("Could not create Filtered Deck.");
  });

  test("updateFilteredDeckApi throws ApiError with status and code on 409 STALE_BASE_REVISION and fallback on non-JSON failure", async () => {
    const sampleInput = {
      filteredDeckId: "fd-1",
      name: "Updated Cram",
      baseRevision: 4,
    };

    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "STALE_BASE_REVISION",
            error: "Expected Collection revision 4, but current revision is 5.",
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
    );

    let caught: unknown;
    try {
      await updateFilteredDeckApi(sampleInput);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect(isStaleBaseRevisionError(caught)).toBe(true);
    expect((caught as ApiError).status).toBe(409);
    expect((caught as ApiError).code).toBe("STALE_BASE_REVISION");

    stubFetch(() => new Response("server error", { status: 500 }));
    let fallback: unknown;
    try {
      await updateFilteredDeckApi(sampleInput);
    } catch (error) {
      fallback = error;
    }
    expect(fallback).toBeInstanceOf(ApiError);
    expect((fallback as ApiError).status).toBe(500);
    expect((fallback as ApiError).code).toBeNull();
    expect((fallback as ApiError).message).toBe("Could not update Filtered Deck.");
  });

  test("deleteFilteredDeckApi throws ApiError with status and code on 409 STALE_BASE_REVISION and returns returnedCount on success", async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "STALE_BASE_REVISION",
            error: "Expected Collection revision 6, but current revision is 7.",
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
    );

    let caught: unknown;
    try {
      await deleteFilteredDeckApi("fd-1", 6);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect(isStaleBaseRevisionError(caught)).toBe(true);
    expect((caught as ApiError).status).toBe(409);
    expect((caught as ApiError).code).toBe("STALE_BASE_REVISION");

    stubFetch(() => new Response("server error", { status: 503 }));
    let fallback: unknown;
    try {
      await deleteFilteredDeckApi("fd-1", 6);
    } catch (error) {
      fallback = error;
    }
    expect(fallback).toBeInstanceOf(ApiError);
    expect((fallback as ApiError).status).toBe(503);
    expect((fallback as ApiError).message).toBe("Could not delete Filtered Deck.");

    stubFetch(
      () =>
        new Response(JSON.stringify({ returnedCount: 2 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    expect(await deleteFilteredDeckApi("fd-1", 7)).toEqual({
      returnedCount: 2,
      overview: undefined,
    });
  });
});
