import { type APIRequestContext, expect, type Page } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

test.use({ ignoreHTTPSErrors: true });

interface SnapshotDeck {
  readonly id: string;
  readonly name: string;
  readonly parentDeckId: string | null;
}

async function canonicalDecks(api: APIRequestContext, origin: string) {
  const response = await api.get(`${origin}/api/collection/snapshot`);
  expect(response.ok()).toBe(true);
  const { decks } = (await response.json()) as { decks: SnapshotDeck[] };
  return new Map(decks.map((deck) => [deck.id, deck]));
}

async function createOnlineDeck(api: APIRequestContext, origin: string, name: string) {
  const response = await postOfflineRequest(api, origin, "/api/collection/decks", {
    name,
    parentDeckId: null,
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { deckId: string }).deckId;
}

function deckManager(page: Page) {
  return page.getByRole("region", { name: "Manage Decks offline" });
}

async function createDeck(page: Page, name: string, parentPath?: string) {
  const form = deckManager(page).getByRole("form", { name: "Create Deck" });
  await form.getByLabel("New Deck name").fill(name);
  await form.getByLabel("Parent Deck").selectOption({ label: parentPath ?? "Top level" });
  await form.getByRole("button", { name: "Create Deck offline" }).click();
  await expect(deckManager(page).getByRole("status")).toHaveText(
    "Deck change saved on this device.",
  );
}

async function moveDeck(page: Page, deckPath: string, parentPath: string) {
  const form = deckManager(page).getByRole("form", { name: "Move Deck" });
  await form.getByLabel("Deck to move").selectOption({ label: deckPath });
  await form.getByLabel("New parent Deck").selectOption({ label: parentPath });
  await form.getByRole("button", { name: "Move Deck offline" }).click();
  await expect(deckManager(page).getByRole("status")).toHaveText(
    "Deck change saved on this device.",
  );
}

/**
 * Deck paths in the local view, keyed by Deck ID. A one-shot read: the select renders empty until
 * the local replica loads, so poll it (`expect.poll`) after any navigation or reload.
 */
async function localDeckPaths(page: Page) {
  const options = deckManager(page).getByLabel("Deck to move").locator("option");
  return new Map(
    await options.evaluateAll((items) =>
      items.map((item) => [(item as HTMLOptionElement).value, item.textContent ?? ""] as const),
    ),
  );
}

test("nested Decks created and moved offline keep their IDs and locations across reload and sync", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const suffix = crypto.randomUUID().slice(0, 8);
  const moved = `Verbs ${suffix}`;
  const languages = `Languages ${suffix}`;
  const romance = `Romance ${suffix}`;
  const { deckId, noteId } = await addOfflineNote(api, origin, moved);
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);

  await context.setOffline(true);
  await page.goto(`${origin}/app`);
  await createDeck(page, languages);
  await createDeck(page, romance, languages);
  await moveDeck(page, moved, `${languages}::${romance}`);

  const nestedPath = `${languages}::${romance}::${moved}`;
  const expectLocalHierarchy = async () => {
    const paths = await localDeckPaths(page);
    expect(paths.get(deckId)).toBe(nestedPath);
    return paths;
  };
  const before = await expectLocalHierarchy();
  const languagesId = [...before].find(([, path]) => path === languages)?.[0];
  const romanceId = [...before].find(([, path]) => path === `${languages}::${romance}`)?.[0];
  expect(languagesId).toBeTruthy();
  expect(romanceId).toBeTruthy();

  await page.reload();
  await expect.poll(() => localDeckPaths(page)).toEqual(before);
  await page.goto(`${origin}/app/decks/${deckId}`);
  await expect(page.locator(`details[data-note-id="${noteId}"] [data-card-id]`)).toContainText(
    nestedPath,
  );

  await context.setOffline(false);
  await page.goto(`${origin}/app/sync`);
  const verified = page.getByRole("region", { name: "Verified on Instance" });
  await expect(verified).toContainText("Move Deck");
  await expect(page.getByRole("region", { name: "Held / Queued on device" })).toContainText(
    "No held or queued changes",
  );
  const decks = await canonicalDecks(api, origin);
  expect(decks.get(languagesId ?? "")).toMatchObject({ name: languages, parentDeckId: null });
  expect(decks.get(romanceId ?? "")).toMatchObject({ name: romance, parentDeckId: languagesId });
  expect(decks.get(deckId)).toMatchObject({ name: moved, parentDeckId: romanceId });
});

test("a parent change on another device is surfaced for resolution instead of partially applying the move", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const suffix = crypto.randomUUID().slice(0, 8);
  const mine = `Mine ${suffix}`;
  const theirs = `Theirs ${suffix}`;
  const moving = `Moving ${suffix}`;
  const mineId = await createOnlineDeck(api, origin, mine);
  const theirsId = await createOnlineDeck(api, origin, theirs);
  const { deckId } = await addOfflineNote(api, origin, moving);
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);

  await context.setOffline(true);
  await page.goto(`${origin}/app`);
  await moveDeck(page, moving, mine);
  expect((await localDeckPaths(page)).get(deckId)).toBe(`${mine}::${moving}`);

  // Another device moves the same Deck elsewhere first.
  const otherDevice = await api.patch(`${origin}/api/collection/decks/${deckId}`, {
    headers: { origin },
    data: { parentDeckId: theirsId },
  });
  expect(otherDevice.status()).toBe(200);

  await context.setOffline(false);
  await page.goto(`${origin}/app/sync`);
  const conflicts = page.getByRole("region", { name: "Needs resolution" });
  await expect(conflicts).toContainText("This Deck was moved on the Instance.");
  await expect(conflicts).toContainText(`Currently at “${theirs}::${moving}”.`);
  expect((await canonicalDecks(api, origin)).get(deckId)?.parentDeckId).toBe(theirsId);

  // The local view shows the Instance hierarchy while the move waits for resolution.
  await page.goto(`${origin}/app?offline=1`);
  await expect
    .poll(async () => (await localDeckPaths(page)).get(deckId))
    .toBe(`${theirs}::${moving}`);

  await page.goto(`${origin}/app/sync`);
  await conflicts.getByRole("button", { name: "Apply mine" }).click();
  await expect(conflicts).toContainText("No conflicts");
  await expect(page.getByRole("region", { name: "Verified on Instance" })).toContainText(
    "Move Deck",
  );
  expect((await canonicalDecks(api, origin)).get(deckId)?.parentDeckId).toBe(mineId);
});
