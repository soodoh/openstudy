import { afterEach, describe, expect, test } from "bun:test";
import { createAppApiHarnessTracker } from "./test-harness";

const tracker = createAppApiHarnessTracker("openstudy-app-api-notes-test-");

afterEach(() => tracker.cleanup());

async function signedIn() {
  const harness = await tracker.start();
  const { userId, cookie } = await harness.signedInUser();
  const overview = harness.actAs(userId).collection.getCollectionOverview();
  if (!overview.ok) throw new Error(overview.error);
  const basic = overview.data.noteTypes.find((noteType) => noteType.builtInKind === "basic");
  if (!basic) throw new Error("Expected the built-in Basic Note Type.");
  const fields = Object.fromEntries(basic.fields.map((field) => [field.name, `${field.name} x`]));
  return { harness, cookie, deckId: overview.data.defaultDeckId, noteTypeId: basic.id, fields };
}

describe("Note routes", () => {
  test("create, edit, and Trash a Note, each answering its views in order", async () => {
    const { harness, cookie, deckId, noteTypeId, fields } = await signedIn();
    const created = await harness.call("POST", "/api/collection/notes", {
      cookie,
      json: { id: "note-1", noteTypeId, deckId, fields, tags: ["t"] },
    });
    expect(created.status).toBe(201);
    expect(Object.keys((await created.json()) as object)).toEqual(["note", "receipt", "overview"]);

    const edited = await harness.call("PATCH", "/api/collection/notes/note-1", {
      cookie,
      json: { tags: ["u"] },
    });
    expect(edited.status).toBe(200);
    expect(Object.keys((await edited.json()) as object)).toEqual([
      "noteId",
      "receipt",
      "noteDetail",
      "trash",
      "overview",
    ]);

    const read = await harness.call("GET", "/api/collection/notes/note-1", { cookie });
    expect(await read.json()).toMatchObject({
      noteDetail: { note: { id: "note-1", tags: ["u"] } },
    });

    const trashed = await harness.call("DELETE", "/api/collection/notes/note-1", { cookie });
    expect(trashed.status).toBe(200);
    expect(Object.keys((await trashed.json()) as object)).toEqual([
      "noteId",
      "receipt",
      "overview",
    ]);
  });

  test("rejects a field value that is not a string, and tags that are not strings", async () => {
    const { harness, cookie, deckId, noteTypeId } = await signedIn();
    const badField = await harness.call("POST", "/api/collection/notes", {
      cookie,
      json: { noteTypeId, deckId, fields: { Front: 1 } },
    });
    expect(badField.status).toBe(400);
    expect(await badField.json()).toEqual({ error: 'Field "Front" must be a string.' });

    const badTags = await harness.call("POST", "/api/collection/notes", {
      cookie,
      json: { noteTypeId, deckId, fields: {}, tags: [1] },
    });
    expect(badTags.status).toBe(400);
    expect(await badTags.json()).toEqual({ error: "tags must be an array of strings." });
  });

  test("the duplicate check requires a Note Type", async () => {
    const { harness, cookie } = await signedIn();
    const response = await harness.call("GET", "/api/collection/notes/duplicate-check", { cookie });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "noteTypeId query parameter is required." });
  });
});

describe("Note Type routes", () => {
  test("a Note Type write answers the Note Types overview before the Collection overview", async () => {
    const { harness, cookie, noteTypeId } = await signedIn();
    const response = await harness.call("PATCH", `/api/collection/note-types/${noteTypeId}`, {
      cookie,
      json: { css: ".card {}" },
    });
    expect(response.status).toBe(200);
    expect(Object.keys((await response.json()) as object)).toEqual([
      "noteTypeId",
      "receipt",
      "noteTypesOverview",
      "overview",
    ]);
  });
});

describe("Filtered Deck routes", () => {
  test("rebuild accepts an empty body and rejects one that is not JSON", async () => {
    const { harness, cookie } = await signedIn();
    const created = await harness.call("POST", "/api/collection/filtered-decks", {
      cookie,
      json: {
        id: "fd-1",
        name: "Filtered",
        filters: [{ search: "deck:*", limit: 10, order: "random" }],
        reschedule: true,
      },
    });
    expect(created.status).toBe(201);

    const rebuilt = await harness.call("POST", "/api/collection/filtered-decks/fd-1/rebuild", {
      cookie,
    });
    expect(rebuilt.status).toBe(200);
    expect(Object.keys((await rebuilt.json()) as object)).toEqual([
      "filteredDeckId",
      "pulledCount",
      "receipt",
      "overview",
    ]);

    const invalid = await harness.call("POST", "/api/collection/filtered-decks/fd-1/empty", {
      cookie,
      body: "{",
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "Invalid JSON payload." });
  });
});

describe("Deck Preset routes", () => {
  test("the reschedule preview rejects an unknown mode", async () => {
    const { harness, cookie } = await signedIn();
    const response = await harness.call(
      "POST",
      "/api/collection/deck-presets/any/reschedule-preview",
      { cookie, json: { mode: "other" } },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'mode must be "memory_state" or "replay_history".',
    });
  });
});
