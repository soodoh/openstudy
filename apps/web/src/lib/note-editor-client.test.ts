import { afterEach, describe, expect, mock, test } from "bun:test";
import { ApiError, isStaleBaseRevisionError } from "./http-error";
import { fetchCollectionNoteDetailApi, patchCollectionNoteApi } from "./note-editor-client";

const originalFetch = globalThis.fetch;

afterEach(() => {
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
