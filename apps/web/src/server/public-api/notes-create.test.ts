import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { openDatabase } from "@openstudy/db";
import type { BuiltInNoteTypeKind } from "@openstudy/domain";
import type { OpenApiDocument } from "./openapi-types";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-create-note-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";

function overview(harness: PublicApiHarness, userId: string) {
  const result = harness.actAs(userId).collection.getCollectionOverview();
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

function noteTypeId(harness: PublicApiHarness, userId: string, kind: BuiltInNoteTypeKind): string {
  const noteType = overview(harness, userId).noteTypes.find(
    (candidate) => candidate.builtInKind === kind,
  );
  if (!noteType) throw new Error(`No ${kind} Note Type`);
  return noteType.id;
}

function createDeck(harness: PublicApiHarness, userId: string, id: string, name: string): void {
  const result = harness.actAs(userId).collection.createDeck({ id, name, parentDeckId: null });
  if (!result.ok) throw new Error(result.error);
}

async function uploadImage(harness: PublicApiHarness, userId: string, id: string): Promise<void> {
  const result = await harness.actAs(userId).collection.uploadMediaAsset({
    id,
    originalFilename: `${id}.png`,
    mimeType: "image/png",
    bytes: createTestPngBytes(8, 8),
  });
  if (!result.ok) throw new Error(result.error);
}

/** Active Notes in the User's Collection, as the web app's overview counts them. */
function noteCount(harness: PublicApiHarness, userId: string): number {
  const result = harness
    .actAs(userId)
    .collection.queryCollectionBrowser({ mode: "notes", query: "" });
  if (!result.ok) throw new Error(result.error);
  return result.data.totalActiveNotes;
}

function postNote(
  harness: PublicApiHarness,
  token: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return harness.request("/notes", {
    method: "POST",
    token,
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

interface NoteBody {
  readonly id: string;
  readonly noteTypeId: string;
  readonly fields: Record<string, string>;
  readonly tags: string[];
  readonly cardIds: string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

describe("POST /api/v1/notes", () => {
  test("creates a Note and returns 201 with its projection, generated Card IDs, Location, and ETag", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-geo", "Geography");
    const basicReversed = noteTypeId(harness, alice, "basic_reversed");
    const { secret } = harness.mintToken(alice, ["notes:write"]);
    setSystemTime(new Date(CREATED_AT));

    const response = await postNote(harness, secret, {
      noteTypeId: basicReversed,
      homeDeckId: "deck-geo",
      fields: { Front: "Capital of <b>Japan</b>", Back: "Tokyo" },
      tags: ["geo::asia", "Capitals"],
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as NoteBody;
    expect(body).toEqual({
      id: expect.any(String),
      noteTypeId: basicReversed,
      fields: { Front: "Capital of <b>Japan</b>", Back: "Tokyo" },
      tags: ["Capitals", "geo::asia"],
      cardIds: [expect.any(String), expect.any(String)],
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    expect(response.headers.get("location")).toBe(`/api/v1/notes/${body.id}`);
    const etag = response.headers.get("etag");
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);

    setSystemTime();
    const read = await harness.request(`/notes/${body.id}`, { token: secret });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(body);
    expect(read.headers.get("etag")).toBe(etag);
    const detail = harness.actAs(alice).collection.getNoteDetail(body.id);
    if (!detail.ok) throw new Error(detail.error);
    expect(detail.data.cards.map((card) => card.deckId)).toEqual(["deck-geo", "deck-geo"]);
  });

  test("sanitizes Rich Text fields exactly as the web app does", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const basic = noteTypeId(harness, alice, "basic");
    const { defaultDeckId } = overview(harness, alice);
    const fields = {
      Front: '<b>Hello</b><script>alert("x")</script><a href="javascript:evil()">link</a>',
      Back: '<div onclick="steal()">World</div><img src="x.png" onerror="boom()">',
    };
    const web = await harness.actAs(alice).collection.createStandardNote({
      noteTypeId: basic,
      deckId: defaultDeckId,
      fields,
      tags: [],
    });
    if (!web.ok) throw new Error(web.error);
    const { secret } = harness.mintToken(alice, ["notes:write"]);

    const response = await postNote(harness, secret, {
      noteTypeId: basic,
      homeDeckId: defaultDeckId,
      fields,
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as NoteBody;
    expect(body.fields).toEqual(web.data.sanitizedFields);
    expect(body.fields.Front).not.toContain("<script");
    expect(body.fields.Back).not.toContain("onclick");
    expect(body.tags).toEqual([]);
  });

  test("a Cloze Note generates one Card per cloze number", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["notes:write"]);

    const response = await postNote(harness, secret, {
      noteTypeId: noteTypeId(harness, alice, "cloze"),
      homeDeckId: overview(harness, alice).defaultDeckId,
      fields: { Text: "{{c1::Tokyo}} is the capital of {{c2::Japan}}" },
    });

    expect(response.status).toBe(201);
    expect(((await response.json()) as NoteBody).cardIds).toHaveLength(2);
  });

  test("accepts references to the Collection's Media Assets", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    await uploadImage(harness, alice, "asset-map");
    const { secret } = harness.mintToken(alice, ["notes:write"]);

    const response = await postNote(harness, secret, {
      noteTypeId: noteTypeId(harness, alice, "basic"),
      homeDeckId: overview(harness, alice).defaultDeckId,
      fields: { Front: 'Where? <img src="openstudy-media://asset-map">', Back: "Here" },
    });

    expect(response.status).toBe(201);
    expect(((await response.json()) as NoteBody).fields.Front).toContain(
      "openstudy-media://asset-map",
    );
  });

  test("a reference to a missing or another User's Media Asset is an identical 422 that creates nothing", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    await uploadImage(harness, alice, "asset-alice");
    await uploadImage(harness, bob, "asset-bob");
    const basic = noteTypeId(harness, alice, "basic");
    const { defaultDeckId } = overview(harness, alice);
    const { secret } = harness.mintToken(alice, ["notes:write"]);

    const results = await Promise.all(
      ["asset-missing", "asset-bob"].map(async (assetId) => {
        const response = await postNote(harness, secret, {
          noteTypeId: basic,
          homeDeckId: defaultDeckId,
          fields: {
            Front: "Map",
            Back: `<img src="openstudy-media://asset-alice"><img src="openstudy-media://${assetId}">`,
          },
        });
        const text = await response.text();
        return { status: response.status, text: text.replaceAll(assetId, "<id>") };
      }),
    );

    const [missing, foreign] = results;
    expect(missing?.status).toBe(422);
    expect(foreign).toEqual(missing as NonNullable<typeof foreign>);
    expect(JSON.parse(missing?.text ?? "{}")).toMatchObject({
      code: "validation_failed",
      errors: [{ pointer: "/fields/Back" }],
    });
    expect(noteCount(harness, alice)).toBe(0);
  });

  const TAG_RULE = "Must be a Tag name; levels are separated by `::` and contain no spaces.";
  test.each([
    ["an unknown member", { deckId: "x" }, "/deckId", expect.any(String)],
    ["a read-only member", { id: "note-chosen" }, "/id", expect.any(String)],
    ["read-only cardIds", { cardIds: [] }, "/cardIds", expect.any(String)],
    [
      "an unknown field name",
      { fields: { Front: "Q", Back: "A", Extra: "?" } },
      "/fields/Extra",
      "Not a field of this Note's Note Type.",
    ],
    ["a non-string field value", { fields: { Front: 1 } }, "/fields/Front", "Must be a string."],
    [
      "fields that are not an object",
      { fields: ["Q"] },
      "/fields",
      "Must be an object of field values keyed by field name.",
    ],
    ["a missing noteTypeId", { noteTypeId: undefined }, "/noteTypeId", "Must be a Note Type ID."],
    ["a missing homeDeckId", { homeDeckId: undefined }, "/homeDeckId", "Must be a Deck ID."],
    ["tags that are not an array", { tags: "geo" }, "/tags", "Must be an array of Tag names."],
    ["a non-string Tag", { tags: ["geo", 7] }, "/tags/1", TAG_RULE],
    ["an invalid Tag", { tags: ["geo", "two words"] }, "/tags/1", TAG_RULE],
    [
      "input that generates no Cards",
      { fields: { Front: "<script>x</script>", Back: "A" } },
      "/fields",
      expect.any(String),
    ],
  ])("%s is a 422 that creates nothing", async (_label, overrides, pointer, detail) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["notes:write"]);

    const response = await postNote(harness, secret, {
      noteTypeId: noteTypeId(harness, alice, "basic"),
      homeDeckId: overview(harness, alice).defaultDeckId,
      fields: { Front: "Q", Back: "A" },
      ...overrides,
    });

    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    const problem = (await response.json()) as {
      code: string;
      errors: { pointer: string; detail: string }[];
    };
    expect(problem.code).toBe("validation_failed");
    expect(problem.errors).toContainEqual({ pointer, detail });
    expect(noteCount(harness, alice)).toBe(0);
  });

  test("a Cloze Note without cloze deletions is a 422", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["notes:write"]);

    const response = await postNote(harness, secret, {
      noteTypeId: noteTypeId(harness, alice, "cloze"),
      homeDeckId: overview(harness, alice).defaultDeckId,
      fields: { Text: "No deletions here" },
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "validation_failed",
      errors: [{ pointer: "/fields" }],
    });
    expect(noteCount(harness, alice)).toBe(0);
  });

  test("a missing or other User's Note Type and a missing, other User's, trashed, or Filtered Home Deck are identical 422s", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createDeck(harness, alice, "deck-old", "Old");
    expect(harness.actAs(alice).collection.trashDeck({ deckId: "deck-old" }).ok).toBe(true);
    createDeck(harness, alice, "deck-bio", "Biology");
    const filtered = harness.actAs(alice).collection.createFilteredDeck({
      id: "filtered-alice",
      name: "Cram",
      filters: [{ search: "deck:Biology", limit: 10, order: "order_added" }],
      reschedule: false,
    });
    expect(filtered.ok).toBe(true);
    createDeck(harness, bob, "deck-bob", "Chemistry");
    const basic = noteTypeId(harness, alice, "basic");
    const bobBasic = noteTypeId(harness, bob, "basic");
    const { defaultDeckId } = overview(harness, alice);
    const { secret } = harness.mintToken(alice, ["notes:write"]);
    const fields = { Front: "Q", Back: "A" };

    const send = (bodies: unknown[]) =>
      Promise.all(
        bodies.map(async (body) => {
          const response = await postNote(harness, secret, body);
          return { status: response.status, body: await response.text() };
        }),
      );
    const noteTypes = await send(
      ["note-type-missing", bobBasic].map((id) => ({
        noteTypeId: id,
        homeDeckId: defaultDeckId,
        fields,
      })),
    );
    const decks = await send(
      ["deck-missing", "deck-bob", "deck-old", "filtered-alice"].map((homeDeckId) => ({
        noteTypeId: basic,
        homeDeckId,
        fields,
      })),
    );

    for (const group of [noteTypes, decks]) {
      const [first, ...rest] = group;
      expect(first?.status).toBe(422);
      for (const other of rest) expect(other).toEqual(first as typeof other);
    }
    expect(JSON.parse(noteTypes[0]?.body ?? "{}")).toMatchObject({
      code: "validation_failed",
      errors: [{ pointer: "/noteTypeId" }],
    });
    expect(JSON.parse(decks[0]?.body ?? "{}")).toMatchObject({
      code: "validation_failed",
      errors: [
        {
          pointer: "/homeDeckId",
          detail: "No active regular Deck with this ID exists in this Collection.",
        },
      ],
    });
    for (const result of [...noteTypes, ...decks]) {
      expect(result.body).not.toContain("Chemistry");
      expect(result.body).not.toContain(bobBasic);
    }
    expect(noteCount(harness, alice)).toBe(0);
  });

  test("notes:write is enough; cards:write is not needed and does not substitute", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const body = {
      noteTypeId: noteTypeId(harness, alice, "basic"),
      homeDeckId: overview(harness, alice).defaultDeckId,
      fields: { Front: "Q", Back: "A" },
    };
    const cardWriter = harness.mintToken(alice, ["cards:write", "notes:read", "decks:write"]);

    const denied = await postNote(harness, cardWriter.secret, body);

    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({
      code: "insufficient_scope",
      requiredScopes: ["notes:write"],
    });
    expect(noteCount(harness, alice)).toBe(0);

    const noteWriter = harness.mintToken(alice, ["notes:write"]);
    expect((await postNote(harness, noteWriter.secret, body)).status).toBe(201);
  });

  test("a body over the configured limit is a 413", async () => {
    const harness = await harnesses.start({ OPENSTUDY_MAX_API_BODY_BYTES: "1024" });
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["notes:write"]);

    const response = await postNote(harness, secret, {
      noteTypeId: noteTypeId(harness, alice, "basic"),
      homeDeckId: overview(harness, alice).defaultDeckId,
      fields: { Front: "x".repeat(1100), Back: "A" },
    });

    expect(response.status).toBe(413);
    expect(noteCount(harness, alice)).toBe(0);
  });

  describe("with an Idempotency-Key", () => {
    async function snapshot(response: Response) {
      return {
        status: response.status,
        location: response.headers.get("location"),
        etag: response.headers.get("etag"),
        body: await response.json(),
      };
    }

    async function setup() {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const token = harness.mintToken(alice, ["notes:write"]);
      const body = {
        noteTypeId: noteTypeId(harness, alice, "basic_reversed"),
        homeDeckId: overview(harness, alice).defaultDeckId,
        fields: { Front: "Capital of Japan", Back: "Tokyo" },
        tags: ["geo"],
      };
      return { harness, alice, token, body };
    }

    test("a retry of the same request replays the original 201 and creates one Note", async () => {
      const { harness, alice, token, body } = await setup();
      const key = { "idempotency-key": "create-japan" };

      const first = await snapshot(await postNote(harness, token.secret, body, key));
      const retry = await postNote(
        harness,
        token.secret,
        {
          tags: body.tags,
          fields: body.fields,
          homeDeckId: body.homeDeckId,
          noteTypeId: body.noteTypeId,
        },
        key,
      );

      expect(first.status).toBe(201);
      expect(retry.headers.get("idempotent-replayed")).toBe("true");
      expect(await snapshot(retry)).toEqual(first);
      expect(noteCount(harness, alice)).toBe(1);
    });

    test("reusing a key with a different request is a 409 that creates nothing", async () => {
      const { harness, alice, token, body } = await setup();
      const key = { "idempotency-key": "create-1" };
      expect((await postNote(harness, token.secret, body, key)).status).toBe(201);

      const response = await postNote(
        harness,
        token.secret,
        { ...body, fields: { Front: "Capital of France", Back: "Paris" } },
        key,
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "idempotency_key_reused" });
      expect(noteCount(harness, alice)).toBe(1);
    });

    test("concurrent requests with one key create at most one Note", async () => {
      const { harness, alice, token, body } = await setup();
      const key = { "idempotency-key": "race" };

      const results = await Promise.all(
        Array.from({ length: 6 }, async () => {
          const response = await postNote(harness, token.secret, body, key);
          return {
            status: response.status,
            body: (await response.json()) as { id?: string; code?: string },
          };
        }),
      );

      const created = results.filter((result) => result.status === 201);
      expect(created.length).toBeGreaterThanOrEqual(1);
      expect(new Set(created.map((result) => result.body.id)).size).toBe(1);
      for (const result of results.filter((candidate) => candidate.status !== 201)) {
        expect(result).toMatchObject({
          status: 409,
          body: { code: "idempotency_key_in_progress" },
        });
      }
      expect(noteCount(harness, alice)).toBe(1);
    });

    test("a request that fails validation does not use up its key", async () => {
      const { harness, token, body } = await setup();
      const key = { "idempotency-key": "fix-and-retry" };

      const failed = await postNote(harness, token.secret, { ...body, homeDeckId: "nope" }, key);
      const fixed = await postNote(harness, token.secret, body, key);

      expect(failed.status).toBe(422);
      expect(fixed.status).toBe(201);
    });

    test("a retry after a crash that followed the write returns the same Note and Cards", async () => {
      const { harness, alice, token, body } = await setup();
      const key = "crash-after-commit";
      const first = await snapshot(
        await postNote(harness, token.secret, body, { "idempotency-key": key }),
      );
      expect(first.status).toBe(201);
      // Simulate a crash after the Note was written but before the outcome was recorded:
      // the key is left reserved, its lease lapsed, with nothing to replay.
      const database = openDatabase({ dataDir: harness.dataDir });
      try {
        const changed = database.sqlite
          .query(
            `UPDATE api_idempotency_keys
             SET state = 'pending', lease_expires_at = 0, response_status = NULL,
                 response_headers_json = NULL, response_body = NULL
             WHERE token_id = ? AND key_hash = ?`,
          )
          .run(token.id, createHash("sha256").update(key, "utf8").digest("base64url"));
        expect(changed.changes).toBe(1);
      } finally {
        database.close();
      }

      const retry = await snapshot(
        await postNote(harness, token.secret, body, { "idempotency-key": key }),
      );

      expect(retry.status).toBe(201);
      expect(retry.body).toEqual(first.body);
      expect(retry.location).toBe(first.location);
      expect(noteCount(harness, alice)).toBe(1);
    });
  });
});

describe("POST /api/v1/notes in the OpenAPI document", () => {
  test("documents the body, scope, 201 headers, errors, and Idempotency-Key", async () => {
    const harness = await harnesses.start();
    const response = await harness.request("/openapi.json");
    const document = (await response.json()) as OpenApiDocument;
    const operation = document.paths["/notes"]?.post;
    const responseFor = (status: string) => {
      const documented = operation?.responses[status];
      return documented && !("$ref" in documented) ? documented : undefined;
    };

    expect(operation?.operationId).toBe("createNote");
    expect(operation?.["x-required-scopes"]).toEqual(["notes:write"]);
    expect(operation?.requestBody?.content["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/NoteCreate",
    });
    expect(
      Object.keys(operation?.requestBody?.content["application/json"]?.examples ?? {}).length,
    ).toBeGreaterThan(0);
    expect(Object.keys(responseFor("201")?.headers ?? {})).toEqual(
      expect.arrayContaining(["ETag", "Location", "Idempotent-Replayed"]),
    );
    expect(responseFor("422")).toBeDefined();
    expect(responseFor("409")).toBeDefined();
    expect(operation?.parameters?.some((parameter) => parameter.name === "Idempotency-Key")).toBe(
      true,
    );
  });
});
