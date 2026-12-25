import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { ApiError, isStaleBaseRevisionError } from "./http-error";
import {
  fetchCollectionNoteDetailApi,
  getCollectionNoteDetailApi,
  patchCollectionNoteApi,
} from "./note-editor-client";

const originalFetch = globalThis.fetch;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null = null;

afterEach(() => {
  fetchSpy?.mockRestore();
  fetchSpy = null;
  globalThis.fetch = originalFetch;
});

function stubFetch(handler: (input: string | URL | Request, init?: RequestInit) => Response) {
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) =>
    handler(input, init),
  ) as unknown as typeof fetch;
}

const samplePatchInput = {
  noteId: "note-1",
  fields: { Front: "Question", Back: "Answer" },
  tags: ["tag-a"],
  defaultDeckId: "deck-1",
  confirmOrphanCards: false,
  baseRevision: 3,
} as const;

describe("patchCollectionNoteApi stale revision decoding", () => {
  test("throws ApiError with status and code on 409 STALE_BASE_REVISION", async () => {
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
      await patchCollectionNoteApi(samplePatchInput);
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

  test("returns orphan_confirmation_required on 409 ORPHAN_CONFIRMATION_REQUIRED", async () => {
    const impact = {
      cardsToTrash: 1,
      reviewedCardsToTrash: 0,
      cardsToReactivate: 0,
      cardsToCreate: 0,
    };
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            code: "ORPHAN_CONFIRMATION_REQUIRED",
            error: "Confirm orphan Cards.",
            impact,
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
    );

    expect(await patchCollectionNoteApi(samplePatchInput)).toEqual({
      status: "orphan_confirmation_required",
      impact: impact as never,
    });
  });

  test("falls back to default message on non-JSON failure", async () => {
    stubFetch(() => new Response("server error", { status: 500 }));

    let caught: unknown;
    try {
      await patchCollectionNoteApi(samplePatchInput);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect(isStaleBaseRevisionError(caught)).toBe(false);
    expect((caught as ApiError).status).toBe(500);
    expect((caught as ApiError).code).toBeNull();
    expect((caught as ApiError).message).toBe("Could not save Note changes.");
  });

  test("returns saved result on 200", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ noteId: "note-1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    expect(await patchCollectionNoteApi(samplePatchInput)).toEqual({
      status: "saved",
      noteId: "note-1",
      noteDetail: undefined,
      trash: undefined,
      overview: undefined,
    });
  });
});

describe("fetchCollectionNoteDetailApi", () => {
  test("returns ok with noteDetail, not_found on 404, and error on failures", async () => {
    const noteDetail = { revision: 4, note: { id: "note-1" } };
    stubFetch(
      () =>
        new Response(JSON.stringify({ noteDetail }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    expect(await fetchCollectionNoteDetailApi("note-1")).toEqual({
      status: "ok",
      noteDetail: noteDetail as never,
    });

    stubFetch(() => new Response(JSON.stringify({ error: "Not found" }), { status: 404 }));
    expect(await fetchCollectionNoteDetailApi("note-1")).toEqual({ status: "not_found" });

    stubFetch(() => new Response("server error", { status: 500 }));
    expect(await fetchCollectionNoteDetailApi("note-1")).toEqual({ status: "error" });
  });
});

describe("getCollectionNoteDetailApi", () => {
  test("forwards credentials and AbortSignal and returns noteDetail", async () => {
    const noteDetail = { revision: 6, note: { id: "note/1" } };
    const controller = new AbortController();
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ noteDetail }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );

    const result = await getCollectionNoteDetailApi("note/1", { signal: controller.signal });
    expect(result).toEqual(noteDetail as never);

    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe("/api/collection/notes/note%2F1");
    expect(init?.credentials).toBe("same-origin");
    expect(init?.signal).toBe(controller.signal);
  });

  test("omits signal when not provided and throws ApiError with server or fallback message", async () => {
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ error: "Note not found.", code: "NOT_FOUND" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );

    let serverError: unknown;
    try {
      await getCollectionNoteDetailApi("missing");
    } catch (error) {
      serverError = error;
    }
    const [, firstInit] = fetchSpy.mock.calls[0] ?? [];
    expect(Object.hasOwn(firstInit ?? {}, "signal")).toBe(false);
    expect(serverError).toBeInstanceOf(ApiError);
    expect((serverError as ApiError).status).toBe(404);
    expect((serverError as ApiError).code).toBe("NOT_FOUND");
    expect((serverError as ApiError).message).toBe("Note not found.");

    fetchSpy.mockImplementation(
      (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch,
    );

    let fallbackError: unknown;
    try {
      await getCollectionNoteDetailApi("note-1", {
        fallbackError: "Could not load Note for editing.",
      });
    } catch (error) {
      fallbackError = error;
    }
    expect(fallbackError).toBeInstanceOf(ApiError);
    expect((fallbackError as ApiError).status).toBe(500);
    expect((fallbackError as ApiError).code).toBeNull();
    expect((fallbackError as ApiError).message).toBe("Could not load Note for editing.");

    fetchSpy.mockImplementation(
      (async () => new Response("boom", { status: 502 })) as unknown as typeof fetch,
    );

    let defaultFallbackError: unknown;
    try {
      await getCollectionNoteDetailApi("note-1");
    } catch (error) {
      defaultFallbackError = error;
    }
    expect(defaultFallbackError).toBeInstanceOf(ApiError);
    expect((defaultFallbackError as ApiError).message).toBe("Could not load Note.");
  });
});
