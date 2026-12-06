import { expect, type Page } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  holdNextOfflineRequest,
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
    fields: { Front: title, Back: "Reverse answer ".repeat(4_400), "Add Reverse": "yes" },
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
  await page.goto(`${origin}/app/decks/${initial.decks.find((deck) => deck.isDefault)?.id}`);
  const edit = async (note: ReturnType<Page["locator"]>, field: string, value: string) => {
    await note.locator("summary").click();
    await note.getByRole("button", { name: "Edit Note offline", exact: true }).click();
    await page.getByLabel(field, { exact: true }).fill(value);
  };
  const original = await browserNote(page, title);
  const id = await original.getAttribute("data-note-id");
  const local = page.locator(`[data-note-id="${id}"]`);
  await edit(local, "Front", "");
  await page.getByLabel("Add Reverse", { exact: true }).fill("");
  await page.getByRole("button", { name: "Save Note", exact: true }).click();
  await expect(page.getByText("Move 2 Orphaned Cards to Trash?", { exact: false })).toBeVisible();
  await expect(local.locator(`[data-card-id="${reverse.id}"]`)).toHaveCount(1);
  await page.getByRole("button", { name: "Confirm & move to Trash" }).click();
  await expect(local.locator(`[data-card-id="${reverse.id}"]`)).toHaveCount(0);
  await page.reload();
  const search = page.getByRole("searchbox", { name: "Search Notes" });
  await search.fill("-is:new");
  await expect(local).toHaveCount(0);
  await search.fill("Reverse answer");
  await expect(local).toHaveCount(1);
  await expect(local.locator("[data-card-id]")).toHaveCount(0);
  await edit(local, "Front", title);
  await page.getByLabel("Add Reverse", { exact: true }).fill("yes again");
  await page.getByRole("button", { name: "Save Note", exact: true }).click();
  await expect(local.locator(`[data-card-id="${reverse.id}"]`)).toHaveCount(1);
  await search.fill("is:suspended");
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
    const { cursor } = await (await other.request.get(`${origin}/api/collection/snapshot`)).json();
    const tagEdit = await postOfflineRequest(other.request, origin, "/api/collection/commands", {
      schemaVersion: 1,
      operationId: crypto.randomUUID(),
      collectionId: cursor.collectionId,
      baseRevision: cursor.revision,
      command: {
        type: "note.bulk_update_tags",
        payload: { noteIds: [noteId], addTags: ["independent::tag"] },
      },
    });
    expect(tagEdit.ok()).toBe(true);
    await device.setOffline(false);
    await expect(
      page.getByRole("status").filter({ hasText: /^1 verified on Instance\.$/ }),
    ).toBeVisible();
    const readSnapshot = async () =>
      (await (await device.request.get(`${origin}/api/collection/snapshot`)).json()) as {
        notes: { id: string; noteTypeId: string; fields: Record<string, string>; tags: string[] }[];
        noteTypes: { id: string; builtInKind: string }[];
        cards: { id: string; noteId: string; trashedAt: number | null }[];
      };
    const accepted = await readSnapshot();
    const winner = accepted.notes.find(({ id }) => id === noteId);
    expect(winner?.tags).toContain("independent::tag");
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

test("a full Note edit cannot save against a conflicting quick field edit", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  await signInOfflineUser(context.request, origin, offlineAdmin);
  const { deckId, noteId } = await addOfflineNote(context.request, origin, "Editor conflict base");
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  const deck = `${origin}/app/decks/${deckId}`;
  await context.setOffline(true);
  await page.goto(deck);
  // The worker's Collection can contain other Notes with the same title.
  const note = page.locator(`details[data-note-id="${noteId}"]`);
  await note.locator("summary").click();
  await note.getByRole("button", { name: "Edit Back offline" }).click();
  await page.getByRole("textbox", { name: "Back", exact: true }).fill("Conflicting quick edit");
  await page.getByRole("button", { name: "Save on device" }).click();
  await expect(note).toContainText("Conflicting quick edit");
  expect(
    (
      await context.request.patch(`${origin}/api/collection/notes/${noteId}`, {
        headers: { origin },
        data: { fields: { Front: "<b>Cold-open Note</b>", Back: "Instance answer" } },
      })
    ).ok(),
  ).toBe(true);
  await context.setOffline(false);
  const pending = page.getByRole("link", { name: "Sync Hub, 1 Pending Change, needs resolution" });
  await expect(pending).toBeVisible();
  await context.setOffline(true);
  await note.getByRole("button", { name: "Edit Note offline", exact: true }).click();
  await page.getByLabel("Front", { exact: true }).fill("Keep this edit open");
  await page.getByRole("button", { name: "Save Note", exact: true }).click();
  await expect(
    page
      .locator("#unsaved-note-change")
      .getByRole("alert")
      .filter({ hasText: "Resolve the earlier conflict for this Note" }),
  ).toBeVisible();
  await expect(page.getByLabel("Front", { exact: true })).toHaveText("Keep this edit open");
  await expect(pending).toBeVisible();

  await page.locator("#unsaved-note-change").getByRole("button", { name: "Cancel" }).click();
  await context.setOffline(false);
  await page.goto(`${origin}/app/sync?offline=1`);
  await using merge = await holdNextOfflineRequest(
    page,
    "/api/collection/sync",
    (request) =>
      request.method() === "POST" && request.postDataJSON()?.command?.payload?.resolution === true,
  );
  await page.getByLabel("Merged edit").fill("A different merged resolution");
  await page.getByRole("button", { name: "Apply merged edit" }).click();
  await merge.request;
  await page.getByRole("link", { name: "Browser", exact: true }).click();
  await note.locator("summary").click();
  await expect(note).toContainText("Conflicting quick edit");
  await note.getByRole("button", { name: "Edit Note offline", exact: true }).click();
  await page.getByLabel("Front", { exact: true }).fill("Keep this edit open too");
  await page.getByRole("button", { name: "Save Note", exact: true }).click();
  await expect(page.locator("#unsaved-note-change").getByRole("alert")).toContainText(
    "Resolve the earlier conflict for this Note",
  );
  await expect(page.getByLabel("Front", { exact: true })).toHaveText("Keep this edit open too");
  const acknowledged = page.waitForResponse(
    (response) =>
      response.url() === `${origin}/api/collection/sync` && response.request().method() === "POST",
  );
  merge.release();
  expect((await acknowledged).ok()).toBe(true);
  await expect(
    page.getByRole("status").filter({ hasText: /1 verified on Instance/ }),
  ).toBeVisible();
});

for (const result of ["conflicted", "converged"] as const) {
  test(`conversion can sync while an independent local Tag edit is ${result}`, async ({
    context,
    page,
    httpsServer: { origin },
    offlineAdmin,
  }) => {
    await signInOfflineUser(context.request, origin, offlineAdmin);
    const { deckId, noteId } = await addOfflineNote(
      context.request,
      origin,
      "Conversion with a Tag conflict",
    );
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await context.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    const note = await browserNote(page, "Cold-open Note");
    await note.locator("summary").click();
    await note.getByRole("button", { name: "Edit Tags offline" }).click();
    await page
      .getByRole("textbox", { name: "Tags", exact: true })
      .fill("offline::example local::tag");
    await page.getByRole("button", { name: "Save on device" }).click();
    await expect(note).toContainText("local::tag");

    const add = { addTags: ["local::tag"] };
    // Returning membership to the original value makes the pending add conflict instead of converge.
    const writes = result === "conflicted" ? [add, { removeTags: ["local::tag"] }] : [add];
    for (const tags of writes) {
      const { cursor } = await (
        await context.request.get(`${origin}/api/collection/snapshot`)
      ).json();
      expect(
        (
          await postOfflineRequest(context.request, origin, "/api/collection/commands", {
            schemaVersion: 1,
            operationId: crypto.randomUUID(),
            collectionId: cursor.collectionId,
            baseRevision: cursor.revision,
            command: { type: "note.bulk_update_tags", payload: { noteIds: [noteId], ...tags } },
          })
        ).ok(),
      ).toBe(true);
    }
    const conflictLink = page.getByRole("link", {
      name: "Sync Hub, 1 Pending Change, needs resolution",
    });
    if (result === "conflicted") {
      await context.setOffline(false);
      await expect(conflictLink).toBeVisible();
      await context.setOffline(true);
    }
    await note.getByRole("button", { name: "Edit Note offline", exact: true }).click();
    await page.getByRole("button", { name: "Change Note Type", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Change Note Type" });
    await dialog
      .getByLabel("Target Note Type")
      .selectOption({ label: "Basic (and reversed card)" });
    await dialog.getByRole("button", { name: "Change Note Type" }).click();
    await expect(note.locator("[data-card-id]")).toHaveCount(2);
    await context.setOffline(false);
    await page.getByRole("link", { name: /^Sync Hub/ }).click();
    await expect(page.getByRole("region", { name: "Verified on Instance" })).toContainText(
      "Change Note Type",
    );
    if (result === "conflicted") {
      await expect(page.getByRole("region", { name: "Needs resolution" })).toContainText(
        "local::tag",
      );
    } else {
      await expect(page.getByRole("region", { name: "Verified on Instance" })).toContainText(
        "Edit Tags",
      );
      await expect(page.getByRole("region", { name: "Needs resolution" })).toContainText(
        "No conflicts",
      );
    }
    const { noteDetail } = await (
      await context.request.get(`${origin}/api/collection/notes/${noteId}`)
    ).json();
    expect(noteDetail.note.tags.toSorted()).toEqual(
      result === "conflicted" ? ["offline::example"] : ["local::tag", "offline::example"],
    );
  });
}
