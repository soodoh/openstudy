import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { ApiScope, BuiltInNoteTypeKind } from "@openstudy/domain";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-decks-trash-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const ALL_DELETE_SCOPES: readonly ApiScope[] = ["decks:delete", "cards:delete", "notes:delete"];
const READ_SCOPES: readonly ApiScope[] = ["decks:read", "cards:read", "notes:read"];
const CONFIRMATION_HEADER = "OpenStudy-Confirmation";

interface Fixture {
  readonly harness: PublicApiHarness;
  readonly userId: string;
  readonly defaultDeckId: string;
  createDeck(id: string, parentDeckId?: string | null): void;
  /** Creates a Note in `deckId`; returns its Card IDs (Basic: one, Basic (and reversed): two). */
  createNote(
    id: string,
    deckId: string,
    kind?: Extract<BuiltInNoteTypeKind, "basic" | "basic_reversed">,
  ): Promise<readonly string[]>;
  moveCard(cardId: string, deckId: string): void;
  secret(scopes?: readonly ApiScope[]): string;
  /** HTTP status of `GET /api/v1/<path>`: 200 while active, 404 once in Trash. */
  status(path: string): Promise<number>;
}

async function fixture(): Promise<Fixture> {
  const harness = await harnesses.start();
  const userId = await harness.seedUser();
  const overview = harness.actAs(userId).collection.getCollectionOverview();
  if (!overview.ok) throw new Error(overview.error);
  const { defaultDeckId, noteTypes } = overview.data;
  const noteTypeId = (kind: BuiltInNoteTypeKind): string => {
    const noteType = noteTypes.find((candidate) => candidate.builtInKind === kind);
    if (!noteType) throw new Error(`No ${kind} Note Type`);
    return noteType.id;
  };
  const reader = harness.mintToken(userId, READ_SCOPES).secret;
  return {
    harness,
    userId,
    defaultDeckId,
    createDeck(id, parentDeckId = null) {
      const result = harness.actAs(userId).collection.createDeck({ id, name: id, parentDeckId });
      if (!result.ok) throw new Error(result.error);
    },
    async createNote(id, deckId, kind = "basic") {
      const result = await harness.actAs(userId).collection.createStandardNote({
        id,
        noteTypeId: noteTypeId(kind),
        deckId,
        fields: { Front: `Front of ${id}`, Back: "Back" },
        tags: [],
      });
      if (!result.ok) throw new Error(result.error);
      return result.data.generatedCards.map((card) => card.id);
    },
    moveCard(cardId, deckId) {
      const moved = harness.actAs(userId).collection.executeBrowserBulkAction({
        action: "change_home_deck",
        mode: "cards",
        ids: [cardId],
        targetDeckId: deckId,
      });
      if (!moved.ok) throw new Error(moved.error);
    },
    secret(scopes = ALL_DELETE_SCOPES) {
      return harness.mintToken(userId, scopes).secret;
    },
    async status(path) {
      return (await harness.request(path, { token: reader })).status;
    },
  };
}

interface PreviewBody {
  code: string;
  impact: { decks: string[]; notes: string[]; cards: string[] };
  confirmationToken: string;
  expiresAt: string;
  etag: string;
  requiredScopes?: string[];
}

async function preview(
  { harness }: Fixture,
  deckId: string,
  token: string,
  headers: Record<string, string> = {},
): Promise<{ readonly status: number; readonly body: PreviewBody }> {
  const response = await harness.request(`/decks/${deckId}`, { method: "DELETE", token, headers });
  return { status: response.status, body: (await response.json()) as PreviewBody };
}

function confirm(
  { harness }: Fixture,
  deckId: string,
  token: string,
  headers: { ifMatch?: string | null; confirmation?: string | null },
): Promise<Response> {
  const sent: Record<string, string> = {};
  if (headers.ifMatch) sent["if-match"] = headers.ifMatch;
  if (headers.confirmation) sent[CONFIRMATION_HEADER] = headers.confirmation;
  return harness.request(`/decks/${deckId}`, { method: "DELETE", token, headers: sent });
}

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

/**
 * Biology > Cells, plus Chemistry outside the subtree.
 * - note-cell (Basic) lives in Cells: its only Card moves, so the Note moves.
 * - note-split (Basic and reversed) has one Card in Biology and its sibling in
 *   Chemistry: the Card moves but the Note survives.
 */
async function subtreeFixture() {
  const f = await fixture();
  f.createDeck("deck-biology");
  f.createDeck("deck-cells", "deck-biology");
  f.createDeck("deck-chemistry");
  const [cellCard] = await f.createNote("note-cell", "deck-cells");
  const [splitInBiology, splitSurvivor] = await f.createNote(
    "note-split",
    "deck-biology",
    "basic_reversed",
  );
  f.moveCard(splitSurvivor as string, "deck-chemistry");
  return {
    f,
    cellCard: cellCard as string,
    splitInBiology: splitInBiology as string,
    splitSurvivor: splitSurvivor as string,
  };
}

describe("DELETE /api/v1/decks/{id}: impact preview", () => {
  test("lists the subtree's Decks and Cards and only the Notes left without an active Card, and writes nothing", async () => {
    const { f, cellCard, splitInBiology } = await subtreeFixture();

    const result = await preview(f, "deck-biology", f.secret());

    expect(result.status).toBe(409);
    expect(result.body.code).toBe("confirmation_required");
    expect(sorted(result.body.impact.decks)).toEqual(["deck-biology", "deck-cells"]);
    expect(sorted(result.body.impact.cards)).toEqual(sorted([cellCard, splitInBiology]));
    expect(result.body.impact.notes).toEqual(["note-cell"]);
    expect(await f.status("/decks/deck-biology")).toBe(200);
    expect(await f.status("/decks/deck-cells")).toBe(200);
    expect(await f.status(`/cards/${cellCard}`)).toBe(200);
    expect(await f.status("/notes/note-cell")).toBe(200);
  });

  test("Decks and Cards already in Trash are not in the impact", async () => {
    const f = await fixture();
    f.createDeck("deck-biology");
    f.createDeck("deck-old", "deck-biology");
    await f.createNote("note-old", "deck-old");
    expect(f.harness.actAs(f.userId).collection.trashDeck({ deckId: "deck-old" }).ok).toBe(true);
    const [kept, trashed] = await f.createNote("note-pair", "deck-biology", "basic_reversed");
    expect(f.harness.actAs(f.userId).collection.trashCard({ cardId: trashed as string }).ok).toBe(
      true,
    );

    const result = await preview(f, "deck-biology", f.secret());

    expect(result.body.impact).toEqual({
      decks: ["deck-biology"],
      notes: ["note-pair"],
      cards: [kept as string],
    });
  });

  test("confirming leaves Decks already in Trash untouched, so the trash applies exactly the previewed impact", async () => {
    const f = await fixture();
    f.createDeck("deck-biology");
    f.createDeck("deck-old", "deck-biology");
    setSystemTime(new Date("2026-03-01T00:00:00.000Z"));
    expect(f.harness.actAs(f.userId).collection.trashDeck({ deckId: "deck-old" }).ok).toBe(true);
    setSystemTime(new Date("2026-03-02T00:00:00.000Z"));
    const token = f.secret();
    const { body } = await preview(f, "deck-biology", token);
    expect(body.impact.decks).toEqual(["deck-biology"]);

    const response = await confirm(f, "deck-biology", token, {
      ifMatch: body.etag,
      confirmation: body.confirmationToken,
    });

    expect(response.status).toBe(204);
    const trash = f.harness.actAs(f.userId).collection.getCollectionTrash();
    if (!trash.ok) throw new Error(trash.error);
    const trashedAt = Object.fromEntries(
      trash.data.items.flatMap((item) => (item.kind === "deck" ? [[item.id, item.trashedAt]] : [])),
    );
    expect(trashedAt).toEqual({
      "deck-old": Date.parse("2026-03-01T00:00:00.000Z"),
      "deck-biology": Date.parse("2026-03-02T00:00:00.000Z"),
    });
  });
});

describe("DELETE /api/v1/decks/{id}: impact-dependent scopes", () => {
  test("without decks:delete the request is 403 before any lookup", async () => {
    const { f } = await subtreeFixture();
    for (const deckId of ["deck-biology", "deck-missing"]) {
      const result = await preview(f, deckId, f.secret(["cards:delete", "notes:delete"]));
      expect(result.status).toBe(403);
      expect(result.body.requiredScopes).toEqual(["decks:delete"]);
    }
  });

  test("the preview is 403 for exactly the scopes its impact needs, and nothing is shown or written", async () => {
    const { f, cellCard } = await subtreeFixture();

    const decksOnly = await preview(f, "deck-biology", f.secret(["decks:delete"]));
    expect(decksOnly.status).toBe(403);
    expect(decksOnly.body.requiredScopes).toEqual(["cards:delete", "notes:delete"]);
    expect(decksOnly.body).not.toHaveProperty("impact");

    const noNotes = await preview(f, "deck-biology", f.secret(["decks:delete", "cards:delete"]));
    expect(noNotes.status).toBe(403);
    expect(noNotes.body.requiredScopes).toEqual(["notes:delete"]);

    expect(await f.status("/decks/deck-biology")).toBe(200);
    expect(await f.status(`/cards/${cellCard}`)).toBe(200);
  });

  test("a subtree whose Cards all keep their Notes needs no notes:delete", async () => {
    const f = await fixture();
    f.createDeck("deck-biology");
    const [inBiology, survivor] = await f.createNote(
      "note-split",
      "deck-biology",
      "basic_reversed",
    );
    f.moveCard(survivor as string, f.defaultDeckId);
    const secret = f.secret(["decks:delete", "cards:delete"]);

    const result = await preview(f, "deck-biology", secret);
    expect(result.status).toBe(409);
    expect(result.body.impact).toEqual({
      decks: ["deck-biology"],
      notes: [],
      cards: [inBiology as string],
    });

    const confirmed = await confirm(f, "deck-biology", secret, {
      ifMatch: result.body.etag,
      confirmation: result.body.confirmationToken,
    });
    expect(confirmed.status).toBe(204);
    expect(await f.status(`/cards/${inBiology}`)).toBe(404);
    expect(await f.status(`/cards/${survivor}`)).toBe(200);
    expect(await f.status("/notes/note-split")).toBe(200);
  });
});

describe("DELETE /api/v1/decks/{id}: confirmation", () => {
  test("a valid token with If-Match moves exactly the previewed impact to Trash and returns 204", async () => {
    const { f, cellCard, splitInBiology, splitSurvivor } = await subtreeFixture();
    const secret = f.secret();
    const { body } = await preview(f, "deck-biology", secret);

    const response = await confirm(f, "deck-biology", secret, {
      ifMatch: body.etag,
      confirmation: body.confirmationToken,
    });

    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
    for (const path of [
      "/decks/deck-biology",
      "/decks/deck-cells",
      `/cards/${cellCard}`,
      `/cards/${splitInBiology}`,
      "/notes/note-cell",
    ]) {
      expect({ path, status: await f.status(path) }).toEqual({ path, status: 404 });
    }
    for (const path of ["/decks/deck-chemistry", `/cards/${splitSurvivor}`, "/notes/note-split"]) {
      expect({ path, status: await f.status(path) }).toEqual({ path, status: 200 });
    }
  });

  test("an empty leaf Deck follows the same preview and confirmation with decks:delete alone", async () => {
    const f = await fixture();
    f.createDeck("deck-empty");
    const secret = f.secret(["decks:delete"]);

    const result = await preview(f, "deck-empty", secret);
    expect(result.status).toBe(409);
    expect(result.body.code).toBe("confirmation_required");
    expect(result.body.impact).toEqual({ decks: ["deck-empty"], notes: [], cards: [] });
    expect(await f.status("/decks/deck-empty")).toBe(200);

    const withoutIfMatch = await confirm(f, "deck-empty", secret, {
      confirmation: result.body.confirmationToken,
    });
    expect(withoutIfMatch.status).toBe(428);

    const confirmed = await confirm(f, "deck-empty", secret, {
      ifMatch: result.body.etag,
      confirmation: result.body.confirmationToken,
    });
    expect(confirmed.status).toBe(204);
    expect(await f.status("/decks/deck-empty")).toBe(404);
  });

  test("a Deck that gains a Card after the preview refuses the old token and writes nothing", async () => {
    const { f, cellCard } = await subtreeFixture();
    const secret = f.secret();
    const stale = await preview(f, "deck-biology", secret);
    const [lateCard] = await f.createNote("note-late", "deck-cells");

    const response = await confirm(f, "deck-biology", secret, {
      ifMatch: stale.body.etag,
      confirmation: stale.body.confirmationToken,
    });

    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("confirmation_invalid");
    for (const path of ["/decks/deck-biology", `/cards/${cellCard}`, `/cards/${lateCard}`]) {
      expect({ path, status: await f.status(path) }).toEqual({ path, status: 200 });
    }

    const fresh = await preview(f, "deck-biology", secret);
    expect(fresh.body.impact.cards).toContain(lateCard as string);
    expect(fresh.body.impact.notes).toContain("note-late");
    const confirmed = await confirm(f, "deck-biology", secret, {
      ifMatch: fresh.body.etag,
      confirmation: fresh.body.confirmationToken,
    });
    expect(confirmed.status).toBe(204);
    expect(await f.status(`/cards/${lateCard}`)).toBe(404);
  });

  test("a token is refused when a Card moved into the subtree or a sibling left it since the preview", async () => {
    const { f, splitSurvivor } = await subtreeFixture();
    const secret = f.secret();

    const beforeMoveIn = await preview(f, "deck-biology", secret);
    const [outside] = await f.createNote("note-outside", "deck-chemistry");
    f.moveCard(outside as string, "deck-cells");
    const movedIn = await confirm(f, "deck-biology", secret, {
      ifMatch: beforeMoveIn.body.etag,
      confirmation: beforeMoveIn.body.confirmationToken,
    });
    expect(movedIn.status).toBe(409);

    // The surviving sibling joins the subtree, so note-split would now move too.
    const beforeSiblingJoins = await preview(f, "deck-biology", secret);
    f.moveCard(splitSurvivor, "deck-cells");
    const siblingJoined = await confirm(f, "deck-biology", secret, {
      ifMatch: beforeSiblingJoins.body.etag,
      confirmation: beforeSiblingJoins.body.confirmationToken,
    });
    expect(siblingJoined.status).toBe(409);
    expect(await f.status("/decks/deck-biology")).toBe(200);
    expect(await f.status("/notes/note-split")).toBe(200);
  });

  test("a stale If-Match is 412 on preview and on confirmation", async () => {
    const { f } = await subtreeFixture();
    const secret = f.secret();
    const { body } = await preview(f, "deck-biology", secret);
    const renamed = f.harness.actAs(f.userId).collection.renameDeck({
      deckId: "deck-biology",
      name: "Life",
    });
    expect(renamed.ok).toBe(true);

    expect((await preview(f, "deck-biology", secret, { "if-match": body.etag })).status).toBe(412);
    const response = await confirm(f, "deck-biology", secret, {
      ifMatch: body.etag,
      confirmation: body.confirmationToken,
    });
    expect(response.status).toBe(412);
    expect(await f.status("/decks/deck-biology")).toBe(200);
  });

  test("two concurrent confirmations with one token trash the subtree once", async () => {
    const { f } = await subtreeFixture();
    const secret = f.secret();
    const { body } = await preview(f, "deck-biology", secret);
    const headers = { ifMatch: body.etag, confirmation: body.confirmationToken };

    const statuses = await Promise.all([
      confirm(f, "deck-biology", secret, headers).then((response) => response.status),
      confirm(f, "deck-biology", secret, headers).then((response) => response.status),
    ]);

    expect(statuses.sort()).toEqual([204, 404]);
  });
});

describe("DELETE /api/v1/decks/{id}: protected and missing Decks", () => {
  test("the Default Deck, and a Deck whose subtree contains it, is 409 default_deck_protected without a token", async () => {
    const f = await fixture();
    await f.createNote("note-default", f.defaultDeckId);
    f.createDeck("deck-parent");
    const secret = f.secret();

    const direct = await preview(f, f.defaultDeckId, secret);
    expect(direct.status).toBe(409);
    expect(direct.body.code).toBe("default_deck_protected");
    expect(direct.body).not.toHaveProperty("confirmationToken");

    const moved = f.harness.actAs(f.userId).collection.moveDeck({
      deckId: f.defaultDeckId,
      parentDeckId: "deck-parent",
    });
    expect(moved.ok).toBe(true);
    const ancestor = await preview(f, "deck-parent", secret);
    expect(ancestor.status).toBe(409);
    expect(ancestor.body.code).toBe("default_deck_protected");
    expect(await f.status("/decks/deck-parent")).toBe(200);
    expect(await f.status("/notes/note-default")).toBe(200);
  });

  test("a missing, trashed, Filtered, or other User's Deck is the shared 404, for preview and confirmation alike", async () => {
    const { f } = await subtreeFixture();
    f.createDeck("deck-trashed");
    expect(f.harness.actAs(f.userId).collection.trashDeck({ deckId: "deck-trashed" }).ok).toBe(
      true,
    );
    const filtered = f.harness.actAs(f.userId).collection.createFilteredDeck({
      id: "filtered-cram",
      name: "Cram",
      filters: [{ search: "deck:deck-biology", limit: 10, order: "order_added" }],
      reschedule: false,
    });
    expect(filtered.ok).toBe(true);
    const bob = await f.harness.seedUser();
    expect(f.harness.actAs(bob).collection.createDeck({ id: "deck-bob", name: "Bob" }).ok).toBe(
      true,
    );
    const secret = f.secret();
    const { body } = await preview(f, "deck-biology", secret);
    const notFound = await (
      await f.harness.request("/decks/deck-missing", { token: secret })
    ).text();

    for (const deckId of ["deck-missing", "deck-trashed", "filtered-cram", "deck-bob"]) {
      const previewResponse = await f.harness.request(`/decks/${deckId}`, {
        method: "DELETE",
        token: secret,
      });
      expect({ deckId, status: previewResponse.status }).toEqual({ deckId, status: 404 });
      expect(await previewResponse.text()).toBe(notFound);
      const confirmResponse = await confirm(f, deckId, secret, {
        ifMatch: body.etag,
        confirmation: body.confirmationToken,
      });
      expect({ deckId, status: confirmResponse.status }).toEqual({ deckId, status: 404 });
    }
    expect(await f.status("/decks/deck-biology")).toBe(200);
  });
});
