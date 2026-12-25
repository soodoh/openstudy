import { afterEach, describe, expect, mock, test } from "bun:test";
import { emptyFilteredDeckApi, rebuildFilteredDeckApi } from "./filtered-deck-client";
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
});
