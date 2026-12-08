import { afterEach, describe, expect, test } from "bun:test";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { API_SCOPES } from "@openstudy/domain";
import { PUBLIC_API_OPERATIONS } from "../public-api/operations";
import {
  type CollectionIds,
  createIsolationWorlds,
  expectIndistinguishableFromMissing,
  type IsolationWorld,
  labelled,
} from "./fixture";

const worlds = createIsolationWorlds();

afterEach(() => worlds.cleanup());

interface ApiCall {
  readonly method?: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: string;
  readonly body?: Readonly<Record<string, unknown>>;
  /** Sends the strongest `If-Match` Alice could hold: the target's real ETag when it exists. */
  readonly conditional?: boolean;
}

type ApiAttack = (target: CollectionIds, alice: CollectionIds) => ApiCall;

const NO_ETAG = `"${"A".repeat(43)}"`;

/**
 * Every `/api/v1` operation, with each way it can name another User's data, keyed by
 * `operationId`. A string explains why an operation has no attack here; the coverage test
 * fails when an operation is added without being classified.
 */
const API_ATTACKS: Readonly<Record<string, readonly ApiAttack[] | string>> = {
  listDecks: [(t) => ({ path: `/decks?parent=${t.deckId}` })],
  getDeck: [
    (t) => ({ path: `/decks/${t.deckId}` }),
    (t) => ({ path: `/decks/${t.defaultDeckId}` }),
  ],
  createDeck: [
    (t) => ({ method: "POST", path: "/decks", body: { name: "x", parentDeckId: t.deckId } }),
    (t) => ({ method: "POST", path: "/decks", body: { name: "x", deckPresetId: t.presetId } }),
  ],
  patchDeck: [
    (t) => ({
      method: "PATCH",
      path: `/decks/${t.deckId}`,
      body: { name: "x" },
      conditional: true,
    }),
    (t, a) => ({
      method: "PATCH",
      path: `/decks/${a.deckId}`,
      body: { parentDeckId: t.deckId },
      conditional: true,
    }),
    (t, a) => ({
      method: "PATCH",
      path: `/decks/${a.deckId}`,
      body: { deckPresetId: t.presetId },
      conditional: true,
    }),
  ],
  trashDeck: [(t) => ({ method: "DELETE", path: `/decks/${t.deckId}`, conditional: true })],
  listDeckPresets: "names no item; see the whole-list test",
  getDeckPreset: [
    (t) => ({ path: `/deck-presets/${t.presetId}` }),
    (t) => ({ path: `/deck-presets/${t.defaultPresetId}` }),
  ],
  listNoteTypes: "names no item; see the whole-list test",
  getNoteType: [
    (t) => ({ path: `/note-types/${t.customNoteTypeId}` }),
    (t) => ({ path: `/note-types/${t.basicNoteTypeId}` }),
  ],
  listNotes: [
    (t) => ({ path: `/notes?noteType=${t.basicNoteTypeId}` }),
    (t) => ({ path: `/notes?text=${t.searchText}` }),
    (t) => ({ path: `/notes?tag=${t.searchText}-tag` }),
  ],
  getNote: [(t) => ({ path: `/notes/${t.noteId}` })],
  createNote: [
    (t, a) => ({
      method: "POST",
      path: "/notes",
      body: { noteTypeId: t.basicNoteTypeId, homeDeckId: a.deckId, fields: { Front: "x" } },
    }),
    (t, a) => ({
      method: "POST",
      path: "/notes",
      body: { noteTypeId: a.basicNoteTypeId, homeDeckId: t.deckId, fields: { Front: "x" } },
    }),
    (t, a) => ({
      method: "POST",
      path: "/notes",
      body: {
        noteTypeId: a.basicNoteTypeId,
        homeDeckId: a.deckId,
        fields: { Front: `<img src="openstudy-media://${t.mediaAssetId}">` },
      },
    }),
  ],
  patchNote: [
    (t) => ({
      method: "PATCH",
      path: `/notes/${t.noteId}`,
      body: { tags: ["x"] },
      conditional: true,
    }),
    (t, a) => ({
      method: "PATCH",
      path: `/notes/${a.noteId}`,
      body: { fields: { Front: `<img src="openstudy-media://${t.mediaAssetId}">` } },
      conditional: true,
    }),
  ],
  trashNote: [(t) => ({ method: "DELETE", path: `/notes/${t.noteId}`, conditional: true })],
  listCards: [
    (t) => ({ path: `/cards?note=${t.noteId}` }),
    (t) => ({ path: `/cards?homeDeck=${t.deckId}` }),
  ],
  getCard: [(t) => ({ path: `/cards/${t.cardId}` })],
  patchCard: [
    (t, a) => ({
      method: "PATCH",
      path: `/cards/${t.cardId}`,
      body: { homeDeckId: a.deckId },
      conditional: true,
    }),
    (t, a) => ({
      method: "PATCH",
      path: `/cards/${a.cardId}`,
      body: { homeDeckId: t.deckId },
      conditional: true,
    }),
  ],
  trashCard: [(t) => ({ method: "DELETE", path: `/cards/${t.cardId}`, conditional: true })],
  listMediaAssets: "names no item; see the whole-list test",
  getMediaAsset: [(t) => ({ path: `/media/${t.mediaAssetId}` })],
  getMediaAssetContent: [(t) => ({ path: `/media/${t.mediaAssetId}/content` })],
  uploadMediaAsset: "the Instance chooses the new ID; names no item",
  deleteMediaAsset: [
    (t) => ({ method: "DELETE", path: `/media/${t.mediaAssetId}`, conditional: true }),
  ],
};

interface Tokens {
  readonly alice: string;
  readonly bob: string;
}

function mintTokens(world: IsolationWorld): Tokens {
  const mint = (userId: string) => {
    const result = world.harness.runtime.createPersonalAccessToken(userId, {
      label: "Every scope",
      scopes: API_SCOPES,
    });
    if (!result.ok) throw new Error(result.error);
    return result.secret;
  };
  return { alice: mint(world.alice.userId), bob: mint(world.bob.userId) };
}

/** The ETag of the resource at `path` as its owner would see it, or a well-formed stand-in. */
async function currentEtag(world: IsolationWorld, tokens: Tokens, path: string): Promise<string> {
  for (const token of [tokens.alice, tokens.bob]) {
    const response = await world.harness.request(path, { token });
    const etag = response.headers.get("etag");
    if (response.status === 200 && etag) return etag;
  }
  return NO_ETAG;
}

async function send(world: IsolationWorld, tokens: Tokens, call: ApiCall) {
  const headers: Record<string, string> = {};
  if (call.body) headers["content-type"] = "application/json";
  if (call.conditional) headers["if-match"] = await currentEtag(world, tokens, call.path);
  const response = await world.harness.request(call.path, {
    method: call.method ?? "GET",
    token: tokens.alice,
    headers,
    ...(call.body ? { body: JSON.stringify(call.body) } : {}),
  });
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    etag: response.headers.get("etag"),
    body: await response.text(),
  };
}

describe("/api/v1 with a PAT", () => {
  test("every operation is classified", () => {
    const operationIds = PUBLIC_API_OPERATIONS.map((operation) => operation.operationId).sort();
    expect(Object.keys(API_ATTACKS).sort()).toEqual(operationIds);
  });

  test("naming another User's item answers exactly as a missing one and changes nothing", async () => {
    const world = await worlds.start();
    const tokens = mintTokens(world);
    const attacks = Object.entries(API_ATTACKS).flatMap(([operationId, entry]) =>
      typeof entry === "string"
        ? []
        : entry.map((attack, index) => ({ label: `${operationId}#${index}`, attack })),
    );

    for (const { label, attack } of attacks) {
      const outcome = (await expectIndistinguishableFromMissing(
        world,
        (target) => send(world, tokens, attack(target, world.alice.ids)),
        label,
      )) as { status: number; body: string };
      // Item reads and writes are refused; list filters return an empty page.
      labelled(label, () => {
        if (outcome.status === 200) {
          expect(JSON.parse(outcome.body)).toMatchObject({ items: [] });
        } else {
          expect([404, 422]).toContain(outcome.status);
        }
      });
    }
  });

  test("whole lists contain only the caller's items", async () => {
    const world = await worlds.start();
    const tokens = mintTokens(world);

    for (const path of ["/decks", "/deck-presets", "/note-types", "/notes", "/cards", "/media"]) {
      const response = await world.harness.request(`${path}?limit=100`, { token: tokens.alice });
      const text = await response.text();
      labelled(path, () => {
        expect(response.status).toBe(200);
        const leaked = Object.entries(world.bob.ids).filter(([, id]) => text.includes(id));
        expect(leaked).toEqual([]);
        expect(Object.values(world.alice.ids).some((id) => text.includes(id))).toBe(true);
      });
    }
  });

  test("another User's list cursor is refused exactly as a forged one", async () => {
    const world = await worlds.start();
    const tokens = mintTokens(world);
    const upload = await world.harness.runtime.uploadMediaAsset(world.bob.userId, {
      originalFilename: "second.png",
      mimeType: "image/png",
      bytes: createTestPngBytes(),
    });
    if (!upload.ok) throw new Error(upload.error);

    for (const path of ["/decks", "/deck-presets", "/note-types", "/notes", "/cards", "/media"]) {
      const page = await world.harness.request(`${path}?limit=1`, { token: tokens.bob });
      const { nextCursor } = (await page.json()) as { nextCursor: string | null };
      if (!nextCursor) throw new Error(`${path} has a single item; seed more to page it`);
      const forged = `${nextCursor.slice(0, -2)}${nextCursor.endsWith("AA") ? "BB" : "AA"}`;
      const outcomes = await Promise.all(
        [nextCursor, forged].map(async (cursor) => {
          const response = await world.harness.request(
            `${path}?limit=1&cursor=${encodeURIComponent(cursor)}`,
            { token: tokens.alice },
          );
          return { status: response.status, body: await response.text() };
        }),
      );
      labelled(path, () => {
        expect(outcomes[0]).toEqual(outcomes[1] as (typeof outcomes)[number]);
        expect(outcomes[0]?.status).toBe(422);
      });
    }
  });
});
