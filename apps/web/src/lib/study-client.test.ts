import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { ApiError } from "./http-error";
import { getStudyCardInfoApi } from "./study-client";

let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null = null;

afterEach(() => {
  fetchSpy?.mockRestore();
  fetchSpy = null;
});

describe("getStudyCardInfoApi", () => {
  test("forwards credentials and AbortSignal and returns cardInfo", async () => {
    const cardInfo = { cardId: "card/1", noteId: "note-1" };
    const controller = new AbortController();
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ cardInfo }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );

    const result = await getStudyCardInfoApi("card/1", { signal: controller.signal });
    expect(result).toEqual(cardInfo as never);

    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe("/api/study/cards/card%2F1/info");
    expect(init?.credentials).toBe("same-origin");
    expect(init?.signal).toBe(controller.signal);
  });

  test("omits signal when not provided and throws ApiError with server or fallback message", async () => {
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ error: "Card not found.", code: "NOT_FOUND" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );

    let serverError: unknown;
    try {
      await getStudyCardInfoApi("missing");
    } catch (error) {
      serverError = error;
    }
    const [, firstInit] = fetchSpy.mock.calls[0] ?? [];
    expect(Object.hasOwn(firstInit ?? {}, "signal")).toBe(false);
    expect(serverError).toBeInstanceOf(ApiError);
    expect((serverError as ApiError).status).toBe(404);
    expect((serverError as ApiError).code).toBe("NOT_FOUND");
    expect((serverError as ApiError).message).toBe("Card not found.");

    fetchSpy.mockImplementation(
      (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch,
    );

    let fallbackError: unknown;
    try {
      await getStudyCardInfoApi("card-1");
    } catch (error) {
      fallbackError = error;
    }
    expect(fallbackError).toBeInstanceOf(ApiError);
    expect((fallbackError as ApiError).status).toBe(500);
    expect((fallbackError as ApiError).code).toBeNull();
    expect((fallbackError as ApiError).message).toBe("Could not load Card Info.");
  });
});
