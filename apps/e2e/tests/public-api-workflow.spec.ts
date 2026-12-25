import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { type Browser, expect, type Page, test } from "@playwright/test";
import type { OpenApiContract } from "openstudy/test-helpers/openapi-contract";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import {
  type CheckedResponse,
  createPublicApiClient,
  loadServedContract,
  type PublicApiClient,
} from "./public-api-contract";
import { chooseTimezone } from "./study-day-rollover";

interface Deck {
  id: string;
  name: string;
  parentDeckId: string | null;
}
interface Note {
  id: string;
  fields: Record<string, string>;
  cardIds: string[];
}
interface Card {
  id: string;
  noteId: string;
  homeDeckId: string;
}
interface MediaAsset {
  id: string;
}
interface ConfirmationRequired {
  code: string;
  impact: { decks: string[]; notes: string[]; cards: string[] };
  confirmationToken: string;
  etag: string;
}

const ADMIN_EMAIL = "api-admin@openstudy.test";
const ADMIN_PASSWORD = "e2e-api-admin-password-001";
const USER_EMAIL = "api-learner@openstudy.test";
const USER_PASSWORD = "e2e-api-learner-password-002";

/** Every scope the workflow needs; `deck-presets:read` is deliberately left out. */
const WORKFLOW_SCOPES = [
  "Decks: Write",
  "Decks: Delete",
  "Notes: Write",
  "Notes: Delete",
  "Cards: Write",
  "Cards: Delete",
  "Note Types: Read",
  "Media Assets: Write",
  "Media Assets: Delete",
];

function expectProblem(response: CheckedResponse, status: number, code: string): void {
  expect(response.status, response.text).toBe(status);
  expect(response.headers["content-type"]).toBe("application/problem+json");
  expect(response.json()).toMatchObject({ status, code });
}

async function signIn(page: Page, origin: string, email: string, password: string) {
  await page.goto(`${origin}/sign-in`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${origin}/app`);
}

async function inviteUser(browser: Browser, origin: string, adminPage: Page) {
  const invite = await adminPage.request.post(`${origin}/api/admin/invitations`, {
    headers: { origin },
    data: { email: USER_EMAIL, expiresInHours: 24 },
  });
  expect(invite.status()).toBe(201);
  const { invitation } = (await invite.json()) as { invitation: { invitePath: string } };

  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  await page.goto(`${origin}${invitation.invitePath}`);
  await page.getByLabel("Display name").fill("API Learner");
  await page.getByLabel("Password (minimum 12 characters)").fill(USER_PASSWORD);
  await page.getByLabel("Confirm password").fill(USER_PASSWORD);
  await page.getByRole("button", { name: "Set password & sign in" }).click();
  await expect(page).toHaveURL(`${origin}/app`);
  return { context, page };
}

/** Mints a PAT on the API Tokens page and returns the secret shown once. */
async function mintPatInUi(page: Page, origin: string, label: string, scopes: readonly string[]) {
  await page.goto(`${origin}/app/tokens`);
  await expect(page.getByRole("heading", { name: "API Tokens" })).toBeVisible();
  await page.getByLabel("Label").fill(label);
  for (const scope of scopes) await page.getByRole("checkbox", { name: scope }).check();
  await page.getByRole("button", { name: "Create PAT" }).click();
  const secretLocator = page.getByTestId("pat-secret");
  await expect(secretLocator).toHaveText(/^osp_[A-Za-z0-9_-]{43}$/);
  return (await secretLocator.textContent()) ?? "";
}

test.describe("M8 exit criteria: a User automates their Collection through /api/v1 (#122)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("a PAT minted in the UI creates, edits, and trashes content with Collection isolation, scopes, ETags, confirmations, and Idempotency-Key, then stops working once its User is disabled", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const { origin } = server;

    const bootstrap = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        ADMIN_EMAIL,
        "--name",
        "API Admin",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${ADMIN_PASSWORD}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrap.exitCode).toBe(0);

    const adminContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
    });
    const adminPage = await adminContext.newPage();
    const adminGuard = attachPageErrorGuard(adminPage);
    await signIn(adminPage, origin, ADMIN_EMAIL, ADMIN_PASSWORD);
    await chooseTimezone(adminPage);

    const learner = await inviteUser(browser, origin, adminPage);
    const learnerGuard = attachPageErrorGuard(learner.page);

    // 1. The User mints a scoped PAT in the browser UI.
    const secret = await mintPatInUi(learner.page, origin, "Automation", WORKFLOW_SCOPES);
    const readerSecret = await mintPatInUi(learner.page, origin, "Deck reader", ["Decks: Read"]);
    const otherUserSecret = await mintPatInUi(adminPage, origin, "Admin automation", [
      "Decks: Write",
      "Decks: Delete",
      "Notes: Write",
      "Notes: Delete",
      "Cards: Write",
      "Cards: Delete",
      "Media Assets: Write",
      "Media Assets: Delete",
    ]);

    const contract: OpenApiContract = await loadServedContract(origin);
    const api = await createPublicApiClient(origin, secret, contract);
    const reader = await createPublicApiClient(origin, readerSecret, contract);
    const otherUser = await createPublicApiClient(origin, otherUserSecret, contract);
    const clients: PublicApiClient[] = [api, reader, otherUser];

    try {
      // Scope checks: write implies read on the same resource only, and nothing else.
      expectProblem(await api.get("/deck-presets"), 403, "insufficient_scope");
      expect((await reader.get("/decks")).status).toBe(200);
      expectProblem(
        await reader.post("/decks", { data: { name: "Not allowed" } }),
        403,
        "insufficient_scope",
      );

      const noteTypes = await api.get("/note-types");
      expect(noteTypes.status).toBe(200);
      const basic = noteTypes
        .json<{ items: { id: string; builtInKind: string | null }[] }>()
        .items.find((noteType) => noteType.builtInKind === "basic");
      expect(basic).toBeDefined();
      const basicNoteTypeId = basic?.id ?? "";

      // 2. Create a Deck; the same Idempotency-Key replays, a different body is refused.
      const createSpanish = await api.post("/decks", {
        headers: { "idempotency-key": "deck-spanish-1" },
        data: { name: "API Spanish" },
      });
      expect(createSpanish.status).toBe(201);
      const spanish = createSpanish.json<Deck>();
      expect(spanish).toMatchObject({ name: "API Spanish", parentDeckId: null });
      expect(createSpanish.headers.location).toBe(`/api/v1/decks/${spanish.id}`);

      const replayedDeck = await api.post("/decks", {
        headers: { "idempotency-key": "deck-spanish-1" },
        data: { name: "API Spanish" },
      });
      expect(replayedDeck.status).toBe(201);
      expect(replayedDeck.headers["idempotent-replayed"]).toBe("true");
      expect(replayedDeck.json<Deck>().id).toBe(spanish.id);
      expectProblem(
        await api.post("/decks", {
          headers: { "idempotency-key": "deck-spanish-1" },
          data: { name: "API French" },
        }),
        409,
        "idempotency_key_reused",
      );
      const spanishDecks = (await api.get("/decks")).json<{ items: Deck[] }>().items;
      expect(spanishDecks.filter((deck) => deck.name === "API Spanish")).toHaveLength(1);

      const createArchive = await api.post("/decks", {
        headers: { "idempotency-key": "deck-archive-1" },
        data: { name: "Archive", parentDeckId: spanish.id },
      });
      expect(createArchive.status).toBe(201);
      const archive = createArchive.json<Deck>();
      const createReview = await api.post("/decks", { data: { name: "API Review" } });
      expect(createReview.status).toBe(201);
      const review = createReview.json<Deck>();

      // 3. Upload a Media Asset (replayed by its Idempotency-Key) and an unused one.
      const png = Buffer.from(createTestPngBytes(4, 4));
      const upload = () =>
        api.post("/media", {
          headers: { "idempotency-key": "media-map-1" },
          multipart: { file: { name: "map.png", mimeType: "image/png", buffer: png } },
        });
      const uploaded = await upload();
      expect(uploaded.status).toBe(201);
      const map = uploaded.json<MediaAsset>();
      const replayedUpload = await upload();
      expect(replayedUpload.status).toBe(201);
      expect(replayedUpload.headers["idempotent-replayed"]).toBe("true");
      expect(replayedUpload.json<MediaAsset>().id).toBe(map.id);

      const unusedUpload = await api.post("/media", {
        multipart: {
          file: {
            name: "unused.png",
            mimeType: "image/png",
            buffer: Buffer.from(createTestPngBytes(2, 2)),
          },
        },
      });
      expect(unusedUpload.status).toBe(201);
      const unused = unusedUpload.json<MediaAsset>();
      const unusedEtag = unusedUpload.headers.etag ?? "";

      const content = await api.get(`/media/${map.id}/content`);
      expect(content.status).toBe(200);
      expect(content.headers["content-type"]).toBe("image/png");

      // 4. Create Notes; one references the uploaded Media Asset.
      const createMapNote = await api.post("/notes", {
        headers: { "idempotency-key": "note-map-1" },
        data: {
          noteTypeId: basicNoteTypeId,
          homeDeckId: archive.id,
          fields: { Front: `Where? <img src="openstudy-media://${map.id}">`, Back: "Madrid" },
          tags: ["geo::spain"],
        },
      });
      expect(createMapNote.status).toBe(201);
      const mapNote = createMapNote.json<Note>();
      expect(mapNote.fields.Front).toContain(`openstudy-media://${map.id}`);
      expect(mapNote.cardIds).toHaveLength(1);
      const replayedNote = await api.post("/notes", {
        headers: { "idempotency-key": "note-map-1" },
        data: {
          noteTypeId: basicNoteTypeId,
          homeDeckId: archive.id,
          fields: { Front: `Where? <img src="openstudy-media://${map.id}">`, Back: "Madrid" },
          tags: ["geo::spain"],
        },
      });
      expect(replayedNote.headers["idempotent-replayed"]).toBe("true");
      expect(replayedNote.json<Note>().id).toBe(mapNote.id);

      const createWordNote = await api.post("/notes", {
        data: {
          noteTypeId: basicNoteTypeId,
          homeDeckId: spanish.id,
          fields: { Front: "perro", Back: "dog" },
        },
      });
      expect(createWordNote.status).toBe(201);
      const wordNote = createWordNote.json<Note>();
      const [mapCardId = ""] = mapNote.cardIds;
      const [wordCardId = ""] = wordNote.cardIds;

      // 5. Move a Card's Home Deck under If-Match: 428 without it, 412 when stale.
      const mapCard = await api.get(`/cards/${mapCardId}`);
      expect(mapCard.json<Card>()).toMatchObject({ noteId: mapNote.id, homeDeckId: archive.id });
      const cardEtag = mapCard.headers.etag ?? "";
      expectProblem(
        await api.patch(`/cards/${mapCardId}`, { data: { homeDeckId: review.id } }),
        428,
        "precondition_required",
      );
      const moved = await api.patch(`/cards/${mapCardId}`, {
        headers: { "if-match": cardEtag },
        data: { homeDeckId: review.id },
      });
      expect(moved.status).toBe(200);
      expect(moved.json<Card>().homeDeckId).toBe(review.id);
      expect(moved.headers.etag).not.toBe(cardEtag);
      expectProblem(
        await api.patch(`/cards/${mapCardId}`, {
          headers: { "if-match": cardEtag },
          data: { homeDeckId: archive.id },
        }),
        412,
        "precondition_failed",
      );
      const reviewCards = (await api.get(`/cards?homeDeck=${review.id}`)).json<{ items: Card[] }>();
      expect(reviewCards.items.map((card) => card.id)).toEqual([mapCardId]);

      // Collection isolation: another User's PAT gets the same 404 for everything above.
      const missingDeck = await otherUser.get("/decks/never-created");
      expectProblem(missingDeck, 404, "not_found");
      const indistinguishable = (response: CheckedResponse) => {
        expectProblem(response, 404, "not_found");
        expect(response.text).toBe(missingDeck.text);
      };
      for (const path of [
        `/decks/${spanish.id}`,
        `/decks/${archive.id}`,
        `/decks/${review.id}`,
        `/notes/${mapNote.id}`,
        `/notes/${wordNote.id}`,
        `/cards/${mapCardId}`,
        `/cards/${wordCardId}`,
        `/media/${map.id}`,
        `/media/${map.id}/content`,
        `/media/${unused.id}`,
      ]) {
        indistinguishable(await otherUser.get(path));
      }
      const ownerDeckEtag = (await api.get(`/decks/${review.id}`)).headers.etag ?? "";
      const ownerNoteEtag = (await api.get(`/notes/${wordNote.id}`)).headers.etag ?? "";
      indistinguishable(
        await otherUser.patch(`/decks/${review.id}`, {
          headers: { "if-match": ownerDeckEtag },
          data: { name: "Hijacked" },
        }),
      );
      indistinguishable(
        await otherUser.patch(`/notes/${wordNote.id}`, {
          headers: { "if-match": ownerNoteEtag },
          data: { fields: { Back: "Hijacked" } },
        }),
      );
      indistinguishable(
        await otherUser.patch(`/cards/${wordCardId}`, {
          headers: { "if-match": moved.headers.etag ?? "" },
          data: { homeDeckId: review.id },
        }),
      );
      indistinguishable(await otherUser.delete(`/notes/${wordNote.id}`));
      indistinguishable(await otherUser.delete(`/decks/${spanish.id}`));
      indistinguishable(
        await otherUser.delete(`/media/${unused.id}`, { headers: { "if-match": unusedEtag } }),
      );
      for (const list of ["/decks", "/notes", "/cards", "/media"]) {
        const page = await otherUser.get(list);
        expect(page.status).toBe(200);
        const ids = page.json<{ items: { id: string }[] }>().items.map((item) => item.id);
        for (const ownId of [spanish.id, archive.id, review.id, mapNote.id, wordNote.id]) {
          expect(ids).not.toContain(ownId);
        }
        for (const ownId of [mapCardId, wordCardId, map.id, unused.id]) {
          expect(ids).not.toContain(ownId);
        }
      }
      // Nothing the other User tried changed anything.
      expect((await api.get(`/decks/${review.id}`)).headers.etag).toBe(ownerDeckEtag);
      expect((await api.get(`/notes/${wordNote.id}`)).headers.etag).toBe(ownerNoteEtag);

      // 6. Trash a Note through its 409 confirmation.
      const notePreview = await api.delete(`/notes/${mapNote.id}`);
      expectProblem(notePreview, 409, "confirmation_required");
      const noteConfirmation = notePreview.json<ConfirmationRequired>();
      expect(noteConfirmation.impact).toEqual({
        decks: [],
        notes: [mapNote.id],
        cards: [mapCardId],
      });
      expect((await api.get(`/notes/${mapNote.id}`)).status).toBe(200);
      const trashedNote = await api.delete(`/notes/${mapNote.id}`, {
        headers: {
          "if-match": noteConfirmation.etag,
          "openstudy-confirmation": noteConfirmation.confirmationToken,
        },
      });
      expect(trashedNote.status).toBe(204);
      expectProblem(await api.get(`/notes/${mapNote.id}`), 404, "not_found");
      expectProblem(await api.get(`/cards/${mapCardId}`), 404, "not_found");

      // 7. Trash a Deck subtree through its 409 confirmation.
      const deckPreview = await api.delete(`/decks/${spanish.id}`);
      expectProblem(deckPreview, 409, "confirmation_required");
      const deckConfirmation = deckPreview.json<ConfirmationRequired>();
      expect(deckConfirmation.impact).toEqual({
        decks: [spanish.id, archive.id],
        notes: [wordNote.id],
        cards: [wordCardId],
      });
      const trashedDeck = await api.delete(`/decks/${spanish.id}`, {
        headers: {
          "if-match": deckConfirmation.etag,
          "openstudy-confirmation": deckConfirmation.confirmationToken,
        },
      });
      expect(trashedDeck.status).toBe(204);
      // The confirmation token is single use.
      expectProblem(
        await api.delete(`/decks/${spanish.id}`, {
          headers: {
            "if-match": deckConfirmation.etag,
            "openstudy-confirmation": deckConfirmation.confirmationToken,
          },
        }),
        404,
        "not_found",
      );
      for (const path of [
        `/decks/${spanish.id}`,
        `/decks/${archive.id}`,
        `/notes/${wordNote.id}`,
      ]) {
        expectProblem(await api.get(path), 404, "not_found");
      }
      expect((await api.get(`/decks/${review.id}`)).status).toBe(200);

      // 8. A Media Asset referenced by a trashed Note cannot be deleted; an unreferenced one can.
      const mapMetadata = await api.get(`/media/${map.id}`);
      expectProblem(
        await api.delete(`/media/${map.id}`, {
          headers: { "if-match": mapMetadata.headers.etag ?? "" },
        }),
        409,
        "media_referenced",
      );
      expectProblem(await api.delete(`/media/${unused.id}`), 428, "precondition_required");
      const deletedMedia = await api.delete(`/media/${unused.id}`, {
        headers: { "if-match": unusedEtag },
      });
      expect(deletedMedia.status).toBe(204);
      expectProblem(await api.get(`/media/${unused.id}`), 404, "not_found");
      expect((await api.get(`/media/${map.id}`)).status).toBe(200);

      // 9. An Instance Admin disables the User: the same PAT is refused at once, and
      // re-enabling the User does not bring it back.
      expect((await api.get(`/decks/${review.id}`)).status).toBe(200);
      await adminPage.goto(`${origin}/app/admin`);
      const learnerRow = adminPage.getByTestId(`admin-user-row-${USER_EMAIL}`);
      await learnerRow.getByRole("button", { name: "Disable" }).click();
      await expect(adminPage.getByTestId(`user-status-${USER_EMAIL}`)).toHaveText("Disabled");
      expectProblem(await api.get(`/decks/${review.id}`), 401, "unauthorized");
      expectProblem(await reader.get("/decks"), 401, "unauthorized");

      await learnerRow.getByRole("button", { name: "Re-enable" }).click();
      await expect(adminPage.getByTestId(`user-status-${USER_EMAIL}`)).toHaveText("Active");
      expectProblem(await api.get(`/decks/${review.id}`), 401, "unauthorized");
      expectProblem(
        await api.post("/decks", { data: { name: "After re-enable" } }),
        401,
        "unauthorized",
      );
      // The other User's PAT is unaffected.
      expect((await otherUser.get("/decks")).status).toBe(200);

      await signIn(learner.page, origin, USER_EMAIL, USER_PASSWORD);
      await learner.page.goto(`${origin}/app/tokens`);
      await expect(
        learner.page.getByTestId("pat-row-Automation").getByTestId("pat-status"),
      ).toHaveText("Revoked");
    } finally {
      for (const client of clients) await client.dispose();
    }

    adminGuard.assertClean();
    learnerGuard.assertClean();
    await learner.context.close();
    await adminContext.close();
  });
});
