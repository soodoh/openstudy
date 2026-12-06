import { expect, type Page } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

const syncPath = "/api/collection/sync";
const snapshotPath = "/api/collection/snapshot";

test.use({ offlineNoteEdits: true });

async function openNote(page: Page) {
  await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
}

async function editField(page: Page, name: string, value: string) {
  await page.getByRole("button", { name: `Edit ${name} offline` }).click({ timeout: 5000 });
  await page.getByRole("textbox", { name, exact: true }).fill(value);
  await page.getByRole("button", { name: "Save on device" }).click();
}

test("a cold offline reload preserves the edit, and a lost committed response replays once across devices", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const writer = await browser.newContext({ ignoreHTTPSErrors: true });
  const observer = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await signInOfflineUser(writer.request, origin, offlineAdmin);
    await signInOfflineUser(observer.request, origin, offlineAdmin);
    const { deckId, noteId, cardId } = await addOfflineNote(
      writer.request,
      origin,
      "Once-only Edit Deck",
    );
    const initial = await (await writer.request.get(`${origin}${snapshotPath}`)).json();
    const writerPage = await writer.newPage();
    const observerPage = await observer.newPage();
    for (const page of [writerPage, observerPage]) {
      await page.goto(`${origin}/app/sync`);
      await downloadOfflineCollection(page);
    }

    await writer.setOffline(true);
    await writerPage.goto(`${origin}/app/decks/${deckId}`);
    await openNote(writerPage);
    const originalEdit = '<b>Updated on device</b><span style="position:fixed">!</span>';
    await editField(writerPage, "Back", originalEdit);
    await expect(writerPage.getByText("Saved on device", { exact: false })).toBeVisible();
    await writerPage.reload();
    await openNote(writerPage);
    await expect(writerPage.getByText("Updated on device!")).toBeVisible();
    await expect(writerPage.getByText("Verified on Instance", { exact: true })).toHaveCount(0);

    const firstCommit = Promise.withResolvers<void>();
    let firstUpload: unknown;
    let firstReceipt: unknown;
    await writerPage.route(
      `**${syncPath}`,
      async (route) => {
        firstUpload = route.request().postDataJSON();
        const committed = await route.fetch();
        expect(committed.status()).toBe(200);
        firstReceipt = (await committed.json()).receipt;
        await route.abort("failed");
        firstCommit.resolve();
      },
      { times: 1 },
    );
    await writer.setOffline(false);
    await firstCommit.promise;
    expect(firstUpload).toMatchObject({
      version: 1,
      operationId: expect.any(String),
      baseRevision: initial.cursor.revision,
      syncEpoch: initial.cursor.syncEpoch,
      dependsOn: [],
      command: {
        type: "note.edit_field",
        payload: { id: noteId, fieldName: "Back", value: originalEdit },
      },
    });
    expect(firstReceipt).toMatchObject({
      resultingRevision: initial.cursor.revision + 1,
      replayed: false,
    });
    await expect(writerPage.getByText("Saved on device", { exact: false })).toBeVisible();

    const retried = writerPage.waitForResponse(
      (response) =>
        response.url() === `${origin}${syncPath}` && response.request().method() === "POST",
    );
    await writerPage.goto(`${origin}/app/sync`);
    const replay = await retried;
    expect(replay.request().postDataJSON()).toEqual(firstUpload);
    expect((await replay.json()).receipt).toMatchObject({
      ...(firstReceipt as object),
      replayed: true,
    });
    await expect(writerPage.getByText("Verified on Instance", { exact: true })).toBeVisible();

    await observerPage.getByRole("button", { name: "Sync now" }).click();
    await expect(observerPage.getByRole("button", { name: "Sync now" })).toBeEnabled();
    await observer.setOffline(true);
    await observerPage.goto(`${origin}/app/decks/${deckId}`);
    await openNote(observerPage);
    await expect(observerPage.getByText("Updated on device!")).toBeVisible();

    const canonical = await (await writer.request.get(`${origin}${snapshotPath}`)).json();
    expect(canonical.cursor.revision).toBe(initial.cursor.revision + 1);
    expect(canonical.cards.find((card: { id: string }) => card.id === cardId)).toEqual(
      initial.cards.find((card: { id: string }) => card.id === cardId),
    );
    expect(canonical.notes.find((note: { id: string }) => note.id === noteId).fields.Back).toBe(
      "<b>Updated on device</b><span>!</span>",
    );
  } finally {
    await Promise.all([writer.close(), observer.close()]);
  }
});

test("a failed local transaction saves neither the edited field nor a Pending Change", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await signInOfflineUser(context.request, origin, offlineAdmin);
    const { deckId } = await addOfflineNote(context.request, origin, "Atomic Local Write Deck");
    const page = await context.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await context.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    await openNote(page);
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
        const request = original.call(this, value, key);
        // Fail the browser storage boundary after the projected field was queued.
        if (key === "pending-note-edit") this.transaction.abort();
        return request;
      };
    });
    await editField(page, "Back", "Must not survive");
    await expect(page.getByRole("alert")).toContainText("Unsaved edit");
    await expect(page.getByRole("textbox", { name: "Back", exact: true })).toHaveValue(
      "Must not survive",
    );
    await page.reload();
    await openNote(page);
    await expect(page.getByText("A searchable answer", { exact: true })).toBeVisible();
    await expect(page.getByText("Saved on device")).toHaveCount(0);
    const uploads: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url() === `${origin}${syncPath}`)
        uploads.push(request.url());
    });
    await context.setOffline(false);
    await page.goto(`${origin}/app/sync`);
    await page.getByRole("button", { name: "Sync now" }).click();
    await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
    expect(uploads).toEqual([]);
  } finally {
    await context.close();
  }
});

test("a canonical pull keeps a stale edit recoverable instead of retrying it against a new base", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const api = context.request;
    await signInOfflineUser(api, origin, offlineAdmin);
    const { deckId, noteId } = await addOfflineNote(api, origin, "Stale Offline Write Deck");
    const page = await context.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await context.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    await openNote(page);
    await editField(page, "Back", "Keep my local answer");
    await expect(page.getByText("Saved on device")).toBeVisible();
    // The request context can reach the Instance even while the browser tab is offline.
    const noteUrl = `${origin}/api/collection/notes/${noteId}`;
    expect(
      (
        await api.patch(noteUrl, {
          headers: { origin },
          data: {
            fields: { Front: "Canonical title", Back: "Canonical answer" },
          },
        })
      ).status(),
    ).toBe(200);
    await context.setOffline(false);
    await page.goto(`${origin}/app/sync`);
    await expect(page.getByRole("alert")).toContainText("The Collection has changed");
    await expect(page.getByText("Back: Keep my local answer")).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove offline Collection" })).toBeDisabled();
    await context.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    await page.locator("summary").filter({ hasText: "Canonical title" }).click();
    await expect(page.getByText("Keep my local answer", { exact: true })).toBeVisible();
    await expect(page.getByText("Canonical answer", { exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

for (const action of ["edited", "trashed"] as const) {
  test(`an open edit keeps its original checkpoint when its Note is ${action} online`, async ({
    browser,
    httpsServer: { origin },
    offlineAdmin,
  }) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const api = context.request;
      await signInOfflineUser(api, origin, offlineAdmin);
      const { deckId, noteId } = await addOfflineNote(
        api,
        origin,
        `Open Offline Editor Deck (${action})`,
      );
      const page = await context.newPage();
      await page.goto(`${origin}/app/sync`);
      await downloadOfflineCollection(page);
      await context.setOffline(true);
      await page.goto(`${origin}/app/decks/${deckId}`);
      await openNote(page);
      await page.getByRole("button", { name: "Edit Back offline" }).click();
      const editor = page.getByRole("textbox", { name: "Back", exact: true });
      await editor.fill("Do not silently overwrite");
      const noteUrl = `${origin}/api/collection/notes/${noteId}`;
      const response =
        action === "trashed"
          ? await api.delete(noteUrl, { headers: { origin } })
          : await api.patch(noteUrl, {
              headers: { origin },
              data: {
                fields: { Front: "<b>Cold-open Note</b>", Back: "Newer canonical answer" },
              },
            });
      expect(response.status()).toBe(200);
      await context.setOffline(false);
      await expect(
        page.getByText(action === "trashed" ? "0 Notes" : "Newer canonical answer", {
          exact: true,
        }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Save on device" }).click({ timeout: 5000 });
      await expect(page.getByRole("alert")).toContainText(
        "The offline Collection changed while you were editing",
      );
      await expect(editor).toHaveValue("Do not silently overwrite");
      await expect(page.getByText("Saved on device")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}

test("generic Collection commands cannot execute a sync-only edit even with offline writes enabled", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const api = context.request;
    await signInOfflineUser(api, origin, offlineAdmin);
    const { deckId, noteId } = await addOfflineNote(api, origin, "Command Access Deck");
    const { cursor } = await (await api.get(`${origin}${snapshotPath}`)).json();
    const edit = {
      operationId: "sync-only-note-edit",
      collectionId: cursor.collectionId,
      baseRevision: cursor.revision,
      command: {
        type: "note.edit_field",
        payload: { id: noteId, fieldName: "Back", value: "Verified through sync" },
      },
    };
    const generic = (envelope: object) =>
      postOfflineRequest(api, origin, "/api/collection/commands", {
        schemaVersion: 1,
        ...envelope,
      });
    const denied = await generic(edit);
    expect(denied.status()).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "FORBIDDEN" });

    const synced = await postOfflineRequest(api, origin, syncPath, {
      ...edit,
      version: 1,
      syncEpoch: cursor.syncEpoch,
      dependsOn: [],
    });
    expect(synced.status()).toBe(200);
    expect(await synced.json()).toMatchObject({ receipt: { replayed: false } });

    const allowed = await generic({
      ...edit,
      operationId: "generic-deck-rename",
      baseRevision: cursor.revision + 1,
      command: {
        type: "deck.rename",
        payload: { id: deckId, name: "Renamed via generic command" },
      },
    });
    expect(allowed.status()).toBe(200);
    expect(await allowed.json()).toMatchObject({ receipt: { entityIds: [deckId] } });
  } finally {
    await context.close();
  }
});

test("sync rejects another User, unsupported commands, and an operation ID reused with different content", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const owner = await browser.newContext({ ignoreHTTPSErrors: true });
  const other = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const api = owner.request;
    await signInOfflineUser(api, origin, offlineAdmin);
    const { noteId } = await addOfflineNote(api, origin, "Private Sync Deck");
    const { cursor } = await (await api.get(`${origin}${snapshotPath}`)).json();
    const pullUrl = `${origin}${syncPath}?${new URLSearchParams({
      collectionId: cursor.collectionId,
      revision: String(cursor.revision),
      syncEpoch: cursor.syncEpoch,
    })}`;
    const upload = {
      version: 1,
      operationId: "private-sync-edit",
      collectionId: cursor.collectionId,
      baseRevision: cursor.revision,
      syncEpoch: cursor.syncEpoch,
      dependsOn: [],
      command: {
        type: "note.edit_field",
        payload: { id: noteId, fieldName: "Back", value: "Verified answer" },
      },
    };
    const send = (input: object) => postOfflineRequest(api, origin, syncPath, input);
    expect((await other.request.get(pullUrl)).status()).toBe(401);
    expect((await postOfflineRequest(other.request, origin, syncPath, upload)).status()).toBe(401);

    const credentials = {
      email: "private-sync-learner@openstudy.test",
      password: offlineAdmin.password,
    };
    const created = await postOfflineRequest(api, origin, "/api/admin/invitations", {
      email: credentials.email,
    });
    expect(created.status()).toBe(201);
    const {
      invitation: { token },
    } = await created.json();
    expect(
      (
        await postOfflineRequest(other.request, origin, `/api/invitations/${token}`, {
          name: "Private Sync Learner",
          password: credentials.password,
        })
      ).ok(),
    ).toBe(true);
    await signInOfflineUser(other.request, origin, credentials);
    expect((await other.request.get(pullUrl)).status()).toBe(403);
    expect((await postOfflineRequest(other.request, origin, syncPath, upload)).status()).toBe(403);
    const foreignScope = await (await other.request.get(`${origin}${snapshotPath}`)).json();
    expect(
      (
        await postOfflineRequest(other.request, origin, syncPath, {
          ...upload,
          collectionId: foreignScope.cursor.collectionId,
          baseRevision: foreignScope.cursor.revision,
        })
      ).status(),
    ).toBe(404);

    expect((await send({ ...upload, version: 2 })).status()).toBe(400);
    expect((await send({ ...upload, syncEpoch: undefined })).status()).toBe(400);
    expect((await send({ ...upload, syncEpoch: "previous-instance-boot" })).status()).toBe(409);
    expect((await send({ ...upload, dependsOn: ["other-operation"] })).status()).toBe(400);
    expect(
      (
        await send({ ...upload, command: { type: "note.trash", payload: { id: noteId } } })
      ).status(),
    ).toBe(400);
    const wouldOrphan = {
      ...upload,
      command: { ...upload.command, payload: { id: noteId, fieldName: "Front", value: "" } },
    };
    expect((await send(wouldOrphan)).status()).toBe(422);
    expect((await send(upload)).status()).toBe(200);
    for (const changed of [
      { ...upload, baseRevision: cursor.revision + 1 },
      {
        ...upload,
        command: {
          ...upload.command,
          payload: { ...upload.command.payload, value: "Different answer" },
        },
      },
    ]) {
      const conflict = await send(changed);
      expect(conflict.status()).toBe(409);
      expect(await conflict.json()).toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    }
  } finally {
    await Promise.all([owner.close(), other.close()]);
  }
});
