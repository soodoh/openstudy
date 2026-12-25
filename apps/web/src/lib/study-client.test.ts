import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { ApiError } from "./http-error";
import { getStudyCardInfoApi, httpStudySessionTransport } from "./study-client";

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

describe("httpStudySessionTransport", () => {
  test("loadSession encodes deck vs filteredDeckId, studyEarly, preferredCardId (cardId), admittedCardId, and signal", async () => {
    const session = {
      scope: "deck",
      deckId: "deck-1",
      status: "active",
    };
    const abortController = new AbortController();
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ session }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );

    const deckResult = await httpStudySessionTransport.loadSession({
      target: { scope: "deck", deckId: "deck/1" },
      studyEarly: true,
      preferredCardId: "card-pref",
      signal: abortController.signal,
    });
    expect(deckResult).toEqual(session as never);

    const [deckUrl, deckInit] = fetchSpy.mock.calls[0] ?? [];
    const parsedDeckUrl = new URL(String(deckUrl), "https://example.test");
    expect(parsedDeckUrl.pathname).toBe("/api/study/session");
    expect(parsedDeckUrl.searchParams.get("deckId")).toBe("deck/1");
    expect(parsedDeckUrl.searchParams.get("filteredDeckId")).toBeNull();
    expect(parsedDeckUrl.searchParams.get("studyEarly")).toBe("1");
    expect(parsedDeckUrl.searchParams.get("cardId")).toBe("card-pref");
    expect(parsedDeckUrl.searchParams.get("admittedCardId")).toBeNull();
    expect(deckInit?.credentials).toBe("same-origin");
    expect(deckInit?.signal).toBe(abortController.signal);

    await httpStudySessionTransport.loadSession({
      target: { scope: "filtered_deck", deckId: "deck-1", filteredDeckId: "fd-9" },
      studyEarly: false,
      admittedCardId: "card-admitted",
    });

    const [fdUrl, fdInit] = fetchSpy.mock.calls[1] ?? [];
    const parsedFdUrl = new URL(String(fdUrl), "https://example.test");
    expect(parsedFdUrl.searchParams.get("filteredDeckId")).toBe("fd-9");
    expect(parsedFdUrl.searchParams.get("deckId")).toBeNull();
    expect(parsedFdUrl.searchParams.get("studyEarly")).toBeNull();
    expect(parsedFdUrl.searchParams.get("admittedCardId")).toBe("card-admitted");
    expect(parsedFdUrl.searchParams.get("cardId")).toBeNull();
    expect(Object.hasOwn(fdInit ?? {}, "signal")).toBe(false);
  });

  test("loadSession throws server or fallback Error on non-OK responses", async () => {
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ error: "Session unavailable." }), {
          status: 503,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );
    await expect(
      httpStudySessionTransport.loadSession({
        target: { scope: "deck", deckId: "deck-1" },
        studyEarly: false,
      }),
    ).rejects.toThrow("Session unavailable.");

    fetchSpy.mockImplementation(
      (async () => new Response("oops", { status: 500 })) as unknown as typeof fetch,
    );
    await expect(
      httpStudySessionTransport.loadSession({
        target: { scope: "deck", deckId: "deck-1" },
        studyEarly: false,
      }),
    ).rejects.toThrow("Could not load study session.");
  });

  test("revealCard sends standard reveal and refreshOnly payloads and throws on non-OK", async () => {
    const reveal = { cardId: "card-1", backHtml: "<p>Answer</p>", attemptId: "att-1" };
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ reveal }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );

    const standard = await httpStudySessionTransport.revealCard({
      target: { scope: "deck", deckId: "deck-1" },
      cardId: "card-1",
      seed: "seed-1",
      submittedAnswer: "Paris",
      operationId: "op-reveal-1",
    });
    expect(standard).toEqual(reveal as never);

    const [url1, init1] = fetchSpy.mock.calls[0] ?? [];
    expect(url1).toBe("/api/study/reveal");
    expect(init1?.method).toBe("POST");
    expect(init1?.credentials).toBe("same-origin");
    const body1 = JSON.parse(String(init1?.body)) as Record<string, unknown>;
    expect(body1).toEqual({
      deckId: "deck-1",
      cardId: "card-1",
      seed: "seed-1",
      submittedAnswer: "Paris",
      operationId: "op-reveal-1",
    });

    await httpStudySessionTransport.revealCard({
      target: { scope: "filtered_deck", deckId: "deck-1", filteredDeckId: "fd-1" },
      cardId: "card-1",
      seed: "seed-1",
      submittedAnswer: "Paris",
      refreshOnly: true,
      existingAttemptId: "att-1",
    });
    const [, init2] = fetchSpy.mock.calls[1] ?? [];
    const body2 = JSON.parse(String(init2?.body)) as Record<string, unknown>;
    expect(body2).toEqual({
      filteredDeckId: "fd-1",
      cardId: "card-1",
      seed: "seed-1",
      submittedAnswer: "Paris",
      refreshOnly: true,
      existingAttemptId: "att-1",
    });

    fetchSpy.mockImplementation(
      (async () => new Response("bad", { status: 500 })) as unknown as typeof fetch,
    );
    await expect(
      httpStudySessionTransport.revealCard({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
      }),
    ).rejects.toThrow("Could not reveal Card answer.");
  });

  test("rateCard decodes ok, 409 CARD_NOT_ELIGIBLE, 409 STALE_BASE_REVISION, and throws on other failures", async () => {
    const rateData = { reviewId: "rev-1", cardId: "card-1" };
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ rate: rateData }), {
          status: 201,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );

    const okResult = await httpStudySessionTransport.rateCard({
      target: { scope: "deck", deckId: "deck-1" },
      cardId: "card-1",
      rating: 3,
      durationMs: 1200,
      attemptId: "att-1",
      studyEarly: false,
      baseRevision: 4,
      operationId: "op-rate-1",
    });
    expect(okResult).toEqual({ status: "ok", data: rateData as never });
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe("/api/study/rate");
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("same-origin");
    expect(JSON.parse(String(init?.body))).toEqual({
      deckId: "deck-1",
      cardId: "card-1",
      rating: 3,
      durationMs: 1200,
      attemptId: "att-1",
      studyEarly: false,
      baseRevision: 4,
      operationId: "op-rate-1",
    });

    fetchSpy.mockImplementation(
      (async () =>
        new Response(JSON.stringify({ code: "CARD_NOT_ELIGIBLE", error: "Not due." }), {
          status: 409,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );
    expect(
      await httpStudySessionTransport.rateCard({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
        rating: 3,
        durationMs: 900,
        attemptId: null,
        studyEarly: false,
        operationId: "op-rate-2",
      }),
    ).toEqual({ status: "card_not_eligible" });

    fetchSpy.mockImplementation(
      (async () =>
        new Response(JSON.stringify({ code: "STALE_BASE_REVISION", error: "Stale." }), {
          status: 409,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );
    expect(
      await httpStudySessionTransport.rateCard({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
        rating: 3,
        durationMs: 900,
        attemptId: null,
        studyEarly: false,
        baseRevision: 4,
        operationId: "op-rate-3",
      }),
    ).toEqual({ status: "stale_base_revision" });

    fetchSpy.mockImplementation(
      (async () =>
        new Response(JSON.stringify({ error: "Rating failed on server." }), {
          status: 500,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );
    await expect(
      httpStudySessionTransport.rateCard({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
        rating: 3,
        durationMs: 900,
        attemptId: null,
        studyEarly: false,
        operationId: "op-rate-4",
      }),
    ).rejects.toThrow("Rating failed on server.");

    fetchSpy.mockImplementation(
      (async () => new Response("err", { status: 502 })) as unknown as typeof fetch,
    );
    await expect(
      httpStudySessionTransport.rateCard({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
        rating: 3,
        durationMs: 900,
        attemptId: null,
        studyEarly: false,
        operationId: "op-rate-5",
      }),
    ).rejects.toThrow("Could not record Review.");
  });

  test("applyCardAction encodes all 7 action kinds, decodes 409 outcomes, and propagates errors", async () => {
    const actionResult = { action: "bury_card", affectedCardIds: ["card-1"] };
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ result: actionResult }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );

    const standardKinds = [
      "bury_card",
      "bury_note",
      "suspend_card",
      "suspend_note",
      "trash_note",
    ] as const;

    for (const kind of standardKinds) {
      const outcome = await httpStudySessionTransport.applyCardAction({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
        action: { kind },
        studyEarly: false,
        baseRevision: 5,
        operationId: `op-${kind}`,
      });
      expect(outcome).toEqual({ status: "ok", data: actionResult as never });
      const [url, init] = fetchSpy.mock.calls.at(-1) ?? [];
      expect(url).toBe("/api/study/action");
      expect(JSON.parse(String(init?.body))).toEqual({
        deckId: "deck-1",
        cardId: "card-1",
        action: kind,
        studyEarly: false,
        baseRevision: 5,
        operationId: `op-${kind}`,
      });
    }

    await httpStudySessionTransport.applyCardAction({
      target: { scope: "filtered_deck", deckId: "deck-1", filteredDeckId: "fd-2" },
      cardId: "card-2",
      action: {
        kind: "set_due_date",
        payload: { minOffsetDays: 2, maxOffsetDays: 5, updateInterval: true },
      },
      studyEarly: true,
      baseRevision: 6,
      operationId: "op-due",
    });
    expect(JSON.parse(String(fetchSpy.mock.calls.at(-1)?.[1]?.body))).toEqual({
      filteredDeckId: "fd-2",
      cardId: "card-2",
      action: "set_due_date",
      setDueDate: { minOffsetDays: 2, maxOffsetDays: 5, updateInterval: true },
      studyEarly: true,
      baseRevision: 6,
      operationId: "op-due",
    });

    await httpStudySessionTransport.applyCardAction({
      target: { scope: "deck", deckId: "deck-1" },
      cardId: "card-3",
      action: {
        kind: "reset_card",
        payload: { restoreNewPosition: true, resetCounts: false },
      },
      studyEarly: false,
      operationId: "op-reset",
    });
    expect(JSON.parse(String(fetchSpy.mock.calls.at(-1)?.[1]?.body))).toEqual({
      deckId: "deck-1",
      cardId: "card-3",
      action: "reset_card",
      resetCard: { restoreNewPosition: true, resetCounts: false },
      studyEarly: false,
      operationId: "op-reset",
    });

    fetchSpy.mockImplementation(
      (async () =>
        new Response(JSON.stringify({ code: "STALE_BASE_REVISION", error: "Stale." }), {
          status: 409,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );
    expect(
      await httpStudySessionTransport.applyCardAction({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
        action: { kind: "bury_card" },
        studyEarly: false,
        baseRevision: 5,
        operationId: "op-stale",
      }),
    ).toEqual({ status: "stale_base_revision" });

    fetchSpy.mockImplementation(
      (async () =>
        new Response(JSON.stringify({ code: "CARD_NOT_ELIGIBLE", error: "Gone." }), {
          status: 409,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );
    expect(
      await httpStudySessionTransport.applyCardAction({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
        action: { kind: "suspend_card" },
        studyEarly: false,
        operationId: "op-ineligible",
      }),
    ).toEqual({ status: "card_not_eligible" });

    fetchSpy.mockImplementation(
      (async () => new Response("err", { status: 500 })) as unknown as typeof fetch,
    );
    await expect(
      httpStudySessionTransport.applyCardAction({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
        action: {
          kind: "set_due_date",
          payload: { minOffsetDays: 0, maxOffsetDays: 0, updateInterval: false },
        },
        studyEarly: false,
        operationId: "op-fail-due",
      }),
    ).rejects.toThrow("Could not set Card due date.");

    await expect(
      httpStudySessionTransport.applyCardAction({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
        action: {
          kind: "reset_card",
          payload: { restoreNewPosition: true, resetCounts: false },
        },
        studyEarly: false,
        operationId: "op-fail-reset",
      }),
    ).rejects.toThrow("Could not reset Card.");

    await expect(
      httpStudySessionTransport.applyCardAction({
        target: { scope: "deck", deckId: "deck-1" },
        cardId: "card-1",
        action: { kind: "trash_note" },
        studyEarly: false,
        operationId: "op-fail-trash",
      }),
    ).rejects.toThrow("Could not apply Card action.");
  });

  test("undoAction decodes ok, 409 outcomes, and throws on failures", async () => {
    const undoData = { undoneLabel: "Undo Bury Card", restoredCardId: "card-1" };
    const entry = {
      id: "undo-1",
      label: "Undo Bury Card",
      cardId: "card-1",
      action: { kind: "unbury" as const, cardIds: ["card-1"] },
    };
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ undo: undoData }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );

    const okResult = await httpStudySessionTransport.undoAction({
      target: { scope: "deck", deckId: "deck-1" },
      entry,
      studyEarly: false,
      baseRevision: 8,
      operationId: "op-undo-1",
    });
    expect(okResult).toEqual({ status: "ok", data: undoData as never });
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe("/api/study/undo");
    expect(JSON.parse(String(init?.body))).toEqual({
      deckId: "deck-1",
      entry,
      studyEarly: false,
      baseRevision: 8,
      operationId: "op-undo-1",
    });

    fetchSpy.mockImplementation(
      (async () =>
        new Response(JSON.stringify({ code: "STALE_BASE_REVISION" }), {
          status: 409,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );
    expect(
      await httpStudySessionTransport.undoAction({
        target: { scope: "deck", deckId: "deck-1" },
        entry,
        studyEarly: false,
        baseRevision: 8,
        operationId: "op-undo-2",
      }),
    ).toEqual({ status: "stale_base_revision" });

    fetchSpy.mockImplementation(
      (async () => new Response("err", { status: 500 })) as unknown as typeof fetch,
    );
    await expect(
      httpStudySessionTransport.undoAction({
        target: { scope: "deck", deckId: "deck-1" },
        entry,
        studyEarly: false,
        operationId: "op-undo-3",
      }),
    ).rejects.toThrow("Could not undo last action.");
  });

  test("reuses getStudyCardInfoApi, getCollectionNoteDetailApi, and patchCollectionNoteApi", async () => {
    const controller = new AbortController();
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      url: string | URL | Request,
    ) => {
      const target = String(url);
      if (target.endsWith("/info")) {
        return new Response(JSON.stringify({ cardInfo: { cardId: "card-1" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (target.endsWith("/notes/note-1")) {
        return new Response(
          JSON.stringify({ noteDetail: { revision: 3, note: { id: "note-1" } } }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response("err", { status: 500 });
    }) as unknown as typeof fetch);

    const cardInfo = await httpStudySessionTransport.getCardInfo("card-1", {
      signal: controller.signal,
    });
    expect(cardInfo).toEqual({ cardId: "card-1" } as never);
    expect(fetchSpy.mock.calls[0]?.[1]?.signal).toBe(controller.signal);

    const noteDetail = await httpStudySessionTransport.getNoteDetail("note-1", {
      signal: controller.signal,
    });
    expect(noteDetail).toEqual({ revision: 3, note: { id: "note-1" } } as never);
    expect(fetchSpy.mock.calls[1]?.[1]?.signal).toBe(controller.signal);

    const patchResult = await httpStudySessionTransport.patchNote({
      noteId: "note-1",
      fields: { Front: "Q" },
      tags: [],
      confirmOrphanCards: false,
      baseRevision: 3,
    });
    expect(patchResult.status).toBe("saved");

    fetchSpy.mockImplementation(
      (async () => new Response("err", { status: 500 })) as unknown as typeof fetch,
    );
    await expect(httpStudySessionTransport.getNoteDetail("note-1")).rejects.toThrow(
      "Could not load Note for editing.",
    );
  });
});
