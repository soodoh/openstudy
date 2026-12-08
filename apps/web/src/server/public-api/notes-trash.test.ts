import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { ApiScope, BuiltInNoteTypeKind } from "@openstudy/domain";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-notes-trash-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const TRASH_SCOPES: readonly ApiScope[] = ["notes:delete", "cards:delete"];
const CONFIRMATION_HEADER = "OpenStudy-Confirmation";

interface Fixture {
  readonly harness: PublicApiHarness;
  readonly userId: string;
  readonly defaultDeckId: string;
  noteTypeId(kind: BuiltInNoteTypeKind): string;
  /** Creates a Basic (and reversed) Note; returns its Card IDs. */
  createNote(id: string, front?: string): Promise<readonly string[]>;
  secret(scopes?: readonly ApiScope[]): string;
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
  return {
    harness,
    userId,
    defaultDeckId,
    noteTypeId,
    async createNote(id, front = `Front of ${id}`) {
      const result = await harness.actAs(userId).collection.createStandardNote({
        id,
        noteTypeId: noteTypeId("basic_reversed"),
        deckId: defaultDeckId,
        fields: { Front: front, Back: "Back" },
        tags: [],
      });
      if (!result.ok) throw new Error(result.error);
      return result.data.generatedCards.map((card) => card.id);
    },
    secret(scopes = TRASH_SCOPES) {
      return harness.mintToken(userId, scopes).secret;
    },
  };
}

async function readNote(
  { harness, secret }: Fixture,
  noteId: string,
): Promise<{ status: number; etag: string | null }> {
  const response = await harness.request(`/notes/${noteId}`, { token: secret(["notes:read"]) });
  return { status: response.status, etag: response.headers.get("etag") };
}

interface Preview {
  readonly status: number;
  readonly body: {
    code: string;
    impact: { decks: string[]; notes: string[]; cards: string[] };
    confirmationToken: string;
    expiresAt: string;
    etag: string;
  };
}

async function preview(
  { harness }: Fixture,
  noteId: string,
  token: string,
  headers: Record<string, string> = {},
): Promise<Preview> {
  const response = await harness.request(`/notes/${noteId}`, { method: "DELETE", token, headers });
  return { status: response.status, body: (await response.json()) as Preview["body"] };
}

function confirm(
  { harness }: Fixture,
  noteId: string,
  token: string,
  headers: { ifMatch?: string | null; confirmation?: string | null },
): Promise<Response> {
  const sent: Record<string, string> = {};
  if (headers.ifMatch) sent["if-match"] = headers.ifMatch;
  if (headers.confirmation) sent[CONFIRMATION_HEADER] = headers.confirmation;
  return harness.request(`/notes/${noteId}`, { method: "DELETE", token, headers: sent });
}

describe("DELETE /api/v1/notes/{id}: impact preview", () => {
  test("returns a 409 preview listing the Note and its active Cards, with a token, and writes nothing", async () => {
    const f = await fixture();
    const cardIds = await f.createNote("note-japan");
    const before = await readNote(f, "note-japan");

    const result = await preview(f, "note-japan", f.secret());

    expect(result.status).toBe(409);
    expect(result.body.code).toBe("confirmation_required");
    expect(result.body.impact.decks).toEqual([]);
    expect(result.body.impact.notes).toEqual(["note-japan"]);
    expect([...result.body.impact.cards].sort()).toEqual([...cardIds].sort());
    expect(result.body.confirmationToken).toEqual(expect.any(String));
    expect(result.body.etag).toBe(before.etag as string);
    expect(Date.parse(result.body.expiresAt)).toBeGreaterThan(Date.now());
    expect(await readNote(f, "note-japan")).toEqual(before);
  });
});

function trashState({ harness, userId }: Fixture, noteId: string) {
  const detail = harness.actAs(userId).collection.getNoteDetail(noteId);
  if (!detail.ok) throw new Error(detail.error);
  return {
    noteTrashed: detail.data.note.trashedAt !== null,
    cards: Object.fromEntries(
      detail.data.cards.map((card) => [card.id, card.trashedAt === null ? null : card.trashReason]),
    ),
  };
}

describe("DELETE /api/v1/notes/{id}: scopes and lookup", () => {
  test("without notes:delete the request is 403 before any lookup", async () => {
    const f = await fixture();
    await f.createNote("note-japan");

    const scopeSets: readonly (readonly ApiScope[])[] = [
      ["cards:delete"],
      ["notes:write", "cards:write"],
    ];
    for (const scopes of scopeSets) {
      const token = f.secret(scopes);
      for (const noteId of ["note-japan", "note-missing"]) {
        const response = await f.harness.request(`/notes/${noteId}`, { method: "DELETE", token });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          code: "insufficient_scope",
          requiredScopes: ["notes:delete"],
        });
      }
    }
    expect(trashState(f, "note-japan").noteTrashed).toBe(false);
  });

  test("the preview of a Note with active Cards is 403 without cards:delete, and nothing is shown or written", async () => {
    const f = await fixture();
    await f.createNote("note-japan");

    const response = await f.harness.request("/notes/note-japan", {
      method: "DELETE",
      token: f.secret(["notes:delete"]),
    });

    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body).toMatchObject({ code: "insufficient_scope", requiredScopes: ["cards:delete"] });
    expect(body).not.toHaveProperty("impact");
    expect(trashState(f, "note-japan").noteTrashed).toBe(false);
  });

  test("a Note with no active Cards moves to Trash with notes:delete alone", async () => {
    const f = await fixture();
    const [forward, reverse] = await f.createNote("note-japan");
    for (const cardId of [forward, reverse]) {
      expect(f.harness.actAs(f.userId).collection.trashCard({ cardId: cardId as string }).ok).toBe(
        true,
      );
    }
    const token = f.secret(["notes:delete"]);

    const { status, body } = await preview(f, "note-japan", token);
    expect(status).toBe(409);
    expect(body.impact).toEqual({ decks: [], notes: ["note-japan"], cards: [] });
    const response = await confirm(f, "note-japan", token, {
      ifMatch: body.etag,
      confirmation: body.confirmationToken,
    });

    expect(response.status).toBe(204);
    expect(trashState(f, "note-japan")).toEqual({
      noteTrashed: true,
      cards: { [forward as string]: "manual", [reverse as string]: "manual" },
    });
  });

  test("a missing, trashed, or other User's Note is the shared 404, for preview and confirmation alike", async () => {
    const f = await fixture();
    await f.createNote("note-japan");
    await f.createNote("note-trashed");
    expect(f.harness.actAs(f.userId).collection.trashNote({ noteId: "note-trashed" }).ok).toBe(
      true,
    );
    const bob = await f.harness.seedUser();
    const bobOverview = f.harness.actAs(bob).collection.getCollectionOverview();
    if (!bobOverview.ok) throw new Error(bobOverview.error);
    const bobNote = await f.harness.actAs(bob).collection.createStandardNote({
      id: "note-bob",
      noteTypeId: bobOverview.data.noteTypes.find((type) => type.builtInKind === "basic")
        ?.id as string,
      deckId: bobOverview.data.defaultDeckId,
      fields: { Front: "Bob", Back: "Bob" },
      tags: [],
    });
    expect(bobNote.ok).toBe(true);
    const token = f.secret();
    const { body } = await preview(f, "note-japan", token);

    for (const noteId of ["note-missing", "note-trashed", "note-bob"]) {
      const previewed = await f.harness.request(`/notes/${noteId}`, { method: "DELETE", token });
      expect(previewed.status).toBe(404);
      expect(await previewed.json()).toMatchObject({ code: "not_found" });
      const confirmed = await confirm(f, noteId, token, {
        ifMatch: body.etag,
        confirmation: body.confirmationToken,
      });
      expect(confirmed.status).toBe(404);
    }
  });
});

describe("DELETE /api/v1/notes/{id}: confirmation", () => {
  test("a valid token with If-Match moves the Note and all its active Cards to Trash and returns 204", async () => {
    const f = await fixture();
    const [forward, reverse] = await f.createNote("note-japan");
    const token = f.secret();
    const { body } = await preview(f, "note-japan", token);

    const response = await confirm(f, "note-japan", token, {
      ifMatch: body.etag,
      confirmation: body.confirmationToken,
    });

    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
    expect((await readNote(f, "note-japan")).status).toBe(404);
    expect(trashState(f, "note-japan")).toEqual({
      noteTrashed: true,
      cards: { [forward as string]: "note", [reverse as string]: "note" },
    });
  });

  test("Cards already in Trash are not in the impact and keep their Trash reason", async () => {
    const f = await fixture();
    const [forward, reverse] = await f.createNote("note-japan");
    expect(f.harness.actAs(f.userId).collection.trashCard({ cardId: reverse as string }).ok).toBe(
      true,
    );
    const token = f.secret();
    const { body } = await preview(f, "note-japan", token);
    expect(body.impact).toEqual({ decks: [], notes: ["note-japan"], cards: [forward as string] });

    const response = await confirm(f, "note-japan", token, {
      ifMatch: body.etag,
      confirmation: body.confirmationToken,
    });

    expect(response.status).toBe(204);
    expect(trashState(f, "note-japan").cards).toEqual({
      [forward as string]: "note",
      [reverse as string]: "manual",
    });
  });

  test("confirming without If-Match (or with *) is 428 and writes nothing", async () => {
    const f = await fixture();
    await f.createNote("note-japan");
    const token = f.secret();
    const { body } = await preview(f, "note-japan", token);

    for (const ifMatch of [null, "*"]) {
      const response = await confirm(f, "note-japan", token, {
        ifMatch,
        confirmation: body.confirmationToken,
      });
      expect(response.status).toBe(428);
      expect(await response.json()).toMatchObject({ code: "precondition_required" });
    }
    expect(trashState(f, "note-japan").noteTrashed).toBe(false);
  });

  test("a stale If-Match is 412 on preview and on confirmation", async () => {
    const f = await fixture();
    await f.createNote("note-japan");
    const stale = (await readNote(f, "note-japan")).etag as string;
    const token = f.secret();
    const { body } = await preview(f, "note-japan", token, { "if-match": stale });
    expect(body.code).toBe("confirmation_required");
    const updated = f.harness.actAs(f.userId).collection.updateNote({
      noteId: "note-japan",
      fields: { Front: "Changed", Back: "Back" },
    });
    expect(updated.ok).toBe(true);

    expect((await preview(f, "note-japan", token, { "if-match": stale })).status).toBe(412);
    const response = await confirm(f, "note-japan", token, {
      ifMatch: stale,
      confirmation: body.confirmationToken,
    });
    expect(response.status).toBe(412);
    expect(trashState(f, "note-japan").noteTrashed).toBe(false);
  });
});

describe("DELETE /api/v1/notes/{id}: rejected tokens", () => {
  async function expectInvalid(f: Fixture, noteId: string, response: Response): Promise<void> {
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "confirmation_invalid" });
    expect(trashState(f, noteId).noteTrashed).toBe(false);
  }

  test("an expired token is refused", async () => {
    const f = await fixture();
    await f.createNote("note-japan");
    const token = f.secret();
    setSystemTime(new Date("2026-03-04T05:06:07.000Z"));
    const { body } = await preview(f, "note-japan", token);
    expect(body.expiresAt).toBe("2026-03-04T05:11:07.000Z");

    setSystemTime(new Date("2026-03-04T05:11:07.000Z"));
    await expectInvalid(
      f,
      "note-japan",
      await confirm(f, "note-japan", token, {
        ifMatch: body.etag,
        confirmation: body.confirmationToken,
      }),
    );
  });

  test("a token issued to another PAT of the same User is refused", async () => {
    const f = await fixture();
    await f.createNote("note-japan");
    const { body } = await preview(f, "note-japan", f.secret());

    await expectInvalid(
      f,
      "note-japan",
      await confirm(f, "note-japan", f.secret(), {
        ifMatch: body.etag,
        confirmation: body.confirmationToken,
      }),
    );
  });

  test("a token issued for another Note is refused", async () => {
    const f = await fixture();
    await f.createNote("note-japan");
    await f.createNote("note-france");
    const token = f.secret();
    const { body: japan } = await preview(f, "note-japan", token);
    const france = await readNote(f, "note-france");

    await expectInvalid(
      f,
      "note-france",
      await confirm(f, "note-france", token, {
        ifMatch: france.etag,
        confirmation: japan.confirmationToken,
      }),
    );
  });

  test("a malformed or tampered token is refused", async () => {
    const f = await fixture();
    await f.createNote("note-japan");
    const token = f.secret();
    const { body } = await preview(f, "note-japan", token);
    const [version, payload, signature] = body.confirmationToken.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify(["another-nonce", Date.now() + 60_000]),
    ).toString("base64url");

    for (const confirmation of [
      "garbage",
      `${version}.${payload}`,
      `${version}.${forgedPayload}.${signature}`,
      `${body.confirmationToken}x`,
    ]) {
      await expectInvalid(
        f,
        "note-japan",
        await confirm(f, "note-japan", token, { ifMatch: body.etag, confirmation }),
      );
    }
  });

  test("a token is refused when the Note lost a Card or was edited since the preview", async () => {
    const f = await fixture();
    const [, reverse] = await f.createNote("note-japan");
    const token = f.secret();

    const { body: beforeCardTrash } = await preview(f, "note-japan", token);
    expect(f.harness.actAs(f.userId).collection.trashCard({ cardId: reverse as string }).ok).toBe(
      true,
    );
    await expectInvalid(
      f,
      "note-japan",
      await confirm(f, "note-japan", token, {
        ifMatch: (await readNote(f, "note-japan")).etag,
        confirmation: beforeCardTrash.confirmationToken,
      }),
    );

    const { body: beforeEdit } = await preview(f, "note-japan", token);
    const updated = f.harness.actAs(f.userId).collection.updateNote({
      noteId: "note-japan",
      fields: { Front: "Changed", Back: "Back" },
    });
    expect(updated.ok).toBe(true);
    await expectInvalid(
      f,
      "note-japan",
      await confirm(f, "note-japan", token, {
        ifMatch: (await readNote(f, "note-japan")).etag,
        confirmation: beforeEdit.confirmationToken,
      }),
    );
  });

  test("a PAT revoked after the preview cannot confirm", async () => {
    const f = await fixture();
    await f.createNote("note-japan");
    const minted = f.harness.mintToken(f.userId, TRASH_SCOPES);
    const { body } = await preview(f, "note-japan", minted.secret);
    expect(f.harness.actAs(f.userId).account.revokePersonalAccessToken(minted.id).ok).toBe(true);

    const response = await confirm(f, "note-japan", minted.secret, {
      ifMatch: body.etag,
      confirmation: body.confirmationToken,
    });
    expect(response.status).toBe(401);
    expect(trashState(f, "note-japan").noteTrashed).toBe(false);
  });
});

describe("DELETE /api/v1/notes/{id}: single use", () => {
  test("a token cannot be reused after a successful confirmation, even once the Note is restored unchanged", async () => {
    // Pinned time keeps `updatedAt` (so the ETag) identical across trash and restore, so
    // only single use can refuse the replay.
    setSystemTime(new Date("2026-03-04T05:06:07.000Z"));
    const f = await fixture();
    await f.createNote("note-japan");
    const token = f.secret();
    const { body } = await preview(f, "note-japan", token);
    const headers = { ifMatch: body.etag, confirmation: body.confirmationToken };
    expect((await confirm(f, "note-japan", token, headers)).status).toBe(204);

    expect((await confirm(f, "note-japan", token, headers)).status).toBe(404);

    expect(f.harness.actAs(f.userId).collection.restoreNote({ noteId: "note-japan" }).ok).toBe(
      true,
    );
    expect((await readNote(f, "note-japan")).etag).toBe(body.etag);
    const replay = await confirm(f, "note-japan", token, headers);
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ code: "confirmation_invalid" });
    expect(trashState(f, "note-japan").noteTrashed).toBe(false);
  });

  test("two concurrent confirmations with one token trash the Note once", async () => {
    const f = await fixture();
    await f.createNote("note-japan");
    const token = f.secret();
    const { body } = await preview(f, "note-japan", token);
    const headers = { ifMatch: body.etag, confirmation: body.confirmationToken };

    const responses = await Promise.all([
      confirm(f, "note-japan", token, headers),
      confirm(f, "note-japan", token, headers),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([204, 404]);
  });
});
