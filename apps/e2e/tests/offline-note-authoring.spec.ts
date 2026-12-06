import { expect, type Page } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

test.use({ ignoreHTTPSErrors: true });

async function browserNote(page: Page, title: string) {
  const note = page.locator("details").filter({ has: page.locator("summary", { hasText: title }) });
  await expect(note).toHaveCount(1);
  return note;
}

test("a Note and its Cards survive offline reload and reconcile once with the same IDs", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const title = "Created offline with two Cards";
  await signInOfflineUser(context.request, origin, offlineAdmin);
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  await page.goto(`${origin}/app/browser`);
  await page.getByRole("button", { name: "Add Note offline" }).click();
  const editor = page.getByRole("heading", { name: "Add Note" });
  await expect(editor).toBeVisible();
  await page
    .getByLabel("Note Type", { exact: true })
    .selectOption({ label: "Basic (and reversed card)" });
  await page.getByLabel("Front", { exact: true }).fill(title);
  await page.getByLabel("Back", { exact: true }).fill("Persisted answer");
  await page.getByRole("button", { name: "Add Note", exact: true }).click();
  const local = await browserNote(page, title);
  const noteId = await local.getAttribute("data-note-id");
  const cardIds = await local
    .locator("[data-card-id]")
    .evaluateAll((cards) => cards.map((card) => card.getAttribute("data-card-id")).sort());
  expect(noteId).toBeTruthy();
  expect(cardIds).toHaveLength(2);
  await page.reload();
  const reloaded = await browserNote(page, title);
  await expect(reloaded).toHaveAttribute("data-note-id", noteId ?? "");
  for (const id of cardIds) await expect(reloaded.locator(`[data-card-id="${id}"]`)).toHaveCount(1);

  const committed = Promise.withResolvers<unknown>();
  await page.route(
    "**/api/collection/sync",
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      const { receipt } = await response.json();
      await route.abort("failed");
      committed.resolve(receipt);
    },
    { times: 1 },
  );
  await context.setOffline(false);
  const firstReceipt = await committed.promise;
  expect(firstReceipt).toMatchObject({ replayed: false });
  const retry = page.waitForResponse(
    (response) =>
      response.url() === `${origin}/api/collection/sync` && response.request().method() === "POST",
  );
  await page.goto(`${origin}/app/sync`);
  expect((await (await retry).json()).receipt).toMatchObject({
    ...(firstReceipt as object),
    replayed: true,
  });
  await expect(page.getByRole("region", { name: "Verified on Instance" })).toContainText(
    "Create Note",
  );
  const response = await context.request.get(`${origin}/api/collection/snapshot`);
  expect(response.ok()).toBe(true);
  const snapshot = (await response.json()) as {
    notes: { id: string; fields: Record<string, string> }[];
    cards: { id: string; noteId: string }[];
  };
  expect(
    snapshot.notes.filter((note) => note.fields.Front?.includes(title)).map((note) => note.id),
  ).toEqual([noteId]);
  expect(
    snapshot.cards
      .filter((card) => card.noteId === noteId)
      .map((card) => card.id)
      .sort(),
  ).toEqual(cardIds);
});

test("a generation-changing edit confirms Trash and restores the same Card and Scheduling State", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const title = "Restore a scheduled reverse Card";
  const readSnapshot = async () =>
    (await (await api.get(`${origin}/api/collection/snapshot`)).json()) as {
      cursor: { collectionId: string; revision: number };
      decks: { id: string; isDefault: boolean }[];
      noteTypes: { id: string; builtInKind: string }[];
      cards: { id: string; scheduling: { suspended: boolean }; trashedAt: number | null }[];
    };
  const initial = await readSnapshot();
  const created = await postOfflineRequest(api, origin, "/api/collection/notes", {
    noteTypeId: initial.noteTypes.find((type) => type.builtInKind === "basic_optional_reversed")
      ?.id,
    deckId: initial.decks.find((deck) => deck.isDefault)?.id,
    fields: { Front: title, Back: "Reverse answer", "Add Reverse": "yes" },
    tags: [],
  });
  expect(created.status()).toBe(201);
  const {
    note: {
      generatedCards: [, reverse],
    },
  } = await created.json();
  const { cursor } = await readSnapshot();
  expect(
    (
      await postOfflineRequest(api, origin, "/api/collection/commands", {
        schemaVersion: 1,
        operationId: crypto.randomUUID(),
        collectionId: cursor.collectionId,
        baseRevision: cursor.revision,
        command: {
          type: "card.bulk_set_state",
          payload: { cardIds: [reverse.id], action: "suspend" },
        },
      })
    ).ok(),
  ).toBe(true);
  const before = (await readSnapshot()).cards.find(({ id }) => id === reverse.id);
  expect(before?.scheduling.suspended).toBe(true);

  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  await page.goto(`${origin}/app/browser`);
  const edit = async (value: string) => {
    const note = await browserNote(page, title);
    await note.locator("summary").click();
    await note.getByRole("button", { name: "Edit Note offline", exact: true }).click();
    await page.getByLabel("Add Reverse", { exact: true }).fill(value);
    await page.getByRole("button", { name: "Save Note", exact: true }).click();
    return note;
  };
  const local = await edit("");
  await expect(page.getByText("Move 1 Orphaned Card to Trash?", { exact: false })).toBeVisible();
  await expect(local.locator(`[data-card-id="${reverse.id}"]`)).toHaveCount(1);
  await page.getByRole("button", { name: "Confirm & move to Trash" }).click();
  await expect(local.locator(`[data-card-id="${reverse.id}"]`)).toHaveCount(0);
  await page.reload();
  await expect(local.locator(`[data-card-id="${reverse.id}"]`)).toHaveCount(0);
  await edit("yes again");
  await expect(local.locator(`[data-card-id="${reverse.id}"]`)).toHaveCount(1);
  await page.getByRole("searchbox", { name: "Search Notes" }).fill(`is:suspended`);
  await expect(local).toHaveCount(1);

  await context.setOffline(false);
  await expect(
    page.getByRole("status").filter({ hasText: /^2 verified on Instance\.$/ }),
  ).toBeVisible();
  const restored = (await readSnapshot()).cards.find(({ id }) => id === reverse.id);
  expect(restored?.trashedAt).toBeNull();
  expect(restored?.scheduling).toEqual(before?.scheduling);
});

test("incompatible two-device conversions keep the losing attempt without applying any part of it", async ({
  context: device,
  page,
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const other = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await signInOfflineUser(device.request, origin, offlineAdmin);
    await signInOfflineUser(other.request, origin, offlineAdmin);
    const { deckId, noteId, cardId } = await addOfflineNote(
      device.request,
      origin,
      "Two-device conversion",
    );
    const otherPage = await other.newPage();
    for (const [client, context] of [
      [page, device],
      [otherPage, other],
    ] as const) {
      await client.goto(`${origin}/app/sync`);
      await downloadOfflineCollection(client);
      await context.setOffline(true);
      await client.goto(`${origin}/app/decks/${deckId}`);
      const local = await browserNote(client, "Cold-open Note");
      await local.locator("summary").click();
      await local.getByRole("button", { name: "Edit Note offline", exact: true }).click();
      await client.getByRole("button", { name: "Change Note Type", exact: true }).click();
    }
    const winningDialog = page.getByRole("dialog", { name: "Change Note Type" });
    const losingDialog = otherPage.getByRole("dialog", { name: "Change Note Type" });
    await winningDialog
      .getByLabel("Target Note Type")
      .selectOption({ label: "Basic (and reversed card)" });
    await losingDialog
      .getByLabel("Target Note Type")
      .selectOption({ label: "Basic (type in the answer)" });
    await losingDialog
      .getByRole("combobox", { name: /^Target Card Template for/ })
      .selectOption("");
    const confirm = losingDialog.getByRole("button", { name: "Change Note Type" });
    const checkbox = losingDialog.getByRole("checkbox", {
      name: /I confirm moving 1 Orphaned Card/,
    });
    await expect(checkbox).toBeVisible();
    await expect(confirm).toBeDisabled();
    await checkbox.check();
    await confirm.click();
    await expect(losingDialog).toHaveCount(0);
    const local = await browserNote(otherPage, "Cold-open Note");
    await expect(local.locator("[data-card-id]")).toHaveCount(1);
    await expect(local.locator(`[data-card-id="${cardId}"]`)).toHaveCount(0);

    await winningDialog.getByRole("button", { name: "Change Note Type" }).click();
    const winningNote = await browserNote(page, "Cold-open Note");
    const newCard = winningNote.locator(`[data-card-id]:not([data-card-id="${cardId}"])`);
    const newCardId = await newCard.getAttribute("data-card-id");
    expect(newCardId).toBeTruthy();
    await page.reload();
    await expect(newCard).toHaveAttribute("data-card-id", newCardId ?? "");
    await device.setOffline(false);
    await expect(
      page.getByRole("status").filter({ hasText: /^1 verified on Instance\.$/ }),
    ).toBeVisible();
    const readSnapshot = async () =>
      (await (await device.request.get(`${origin}/api/collection/snapshot`)).json()) as {
        notes: { id: string; noteTypeId: string; fields: Record<string, string> }[];
        noteTypes: { id: string; builtInKind: string }[];
        cards: { id: string; noteId: string; trashedAt: number | null }[];
      };
    const accepted = await readSnapshot();
    const winner = accepted.notes.find(({ id }) => id === noteId);
    expect(winner?.noteTypeId).toBe(
      accepted.noteTypes.find((type) => type.builtInKind === "basic_reversed")?.id,
    );
    expect(
      accepted.cards
        .filter((card) => card.noteId === noteId)
        .map(({ id, trashedAt }) => ({ id, trashedAt })),
    ).toEqual(
      expect.arrayContaining([
        { id: cardId, trashedAt: null },
        { id: newCardId, trashedAt: null },
      ]),
    );
    expect(accepted.cards.filter((card) => card.noteId === noteId)).toHaveLength(2);

    await other.setOffline(false);
    await otherPage.getByRole("link", { name: /Sync Hub.*needs resolution/i }).click();
    const conflict = otherPage.getByRole("region", { name: "Needs resolution" });
    await expect(conflict).toContainText("Change Note Type");
    await expect(conflict).toContainText("Basic (type in the answer)");
    await expect(conflict).toContainText("A searchable answer");
    const after = await readSnapshot();
    expect(after.notes.find(({ id }) => id === noteId)).toEqual(winner);
    expect(after.cards.filter((card) => card.noteId === noteId)).toEqual(
      accepted.cards.filter((card) => card.noteId === noteId),
    );
  } finally {
    await other.close();
  }
});
