import { buildAnkiArchiveFixture } from "@openstudy/anki-interop/test-fixtures";
import { expect, type Page } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  holdNextOfflineRequest,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

const syncPath = "/api/collection/sync";
const snapshotPath = "/api/collection/snapshot";

test.use({ ignoreHTTPSErrors: true });

async function openNote(page: Page) {
  await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
}

async function editField(page: Page, name: string, value: string) {
  await page.getByRole("button", { name: `Edit ${name} offline` }).click({ timeout: 5000 });
  await page.getByRole("textbox", { name, exact: true }).fill(value);
  await page.getByRole("button", { name: "Save on device" }).click();
}

test("recovers after Replace without losing queued work or replaying an accepted edit", async ({
  context: device,
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const writer = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await signInOfflineUser(device.request, origin, offlineAdmin);
    await signInOfflineUser(writer.request, origin, offlineAdmin);
    const { deckId, noteId } = await addOfflineNote(writer.request, origin, "Before Replace");
    const page = await device.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await device.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    await openNote(page);
    await editField(page, "Front", "Accepted without a response");
    await editField(page, "Back", "Not uploaded before Replace");
    await editField(page, "Back", "Depends on the queued edit");
    await expect(page.getByText("3 not yet verified", { exact: false })).toBeVisible();

    const committed = Promise.withResolvers<void>();
    let acceptedUpload: string | null = null;
    await page.route(
      `**${syncPath}`,
      async (route) => {
        acceptedUpload = route.request().postData();
        const accepted = await route.fetch();
        expect(accepted.status()).toBe(200);
        await route.abort();
        committed.resolve();
      },
      { times: 1 },
    );
    await device.setOffline(false);
    await committed.promise;

    // Let the retry pull the old history, then pause the write until Replace commits.
    await using retry = await holdNextOfflineRequest(
      page,
      syncPath,
      (request) => request.method() === "POST",
      "POST retry of the accepted Pending Change",
    );
    await page.goto(`${origin}/app/sync`);
    const retriedUpload = await retry.waitForRequest();

    const api = writer.request;
    const path = `${origin}/api/collection/anki-import`;
    const staged = await api.post(`${path}?filename=recovery.colpkg&mode=replace`, {
      headers: { origin },
      data: Buffer.from(buildAnkiArchiveFixture({ version: 2, media: [] })),
    });
    expect(staged.status()).toBe(201);
    const { sessionId } = await staged.json();
    expect(
      (
        await api.put(`${path}?sessionId=${sessionId}&confirmReplacement=true`, {
          headers: { origin },
        })
      ).status(),
    ).toBe(200);
    const snapshot = async () => (await api.get(`${origin}${snapshotPath}`)).json();
    const replacement = await snapshot();
    expect(replacement.notes).not.toContainEqual(expect.objectContaining({ id: noteId }));

    const interrupted = page.waitForEvent(
      "requestfailed",
      (request) => request.url() === `${origin}${snapshotPath}` && request.method() === "POST",
    );
    {
      await using reseed = await holdNextOfflineRequest(
        page,
        snapshotPath,
        (request) => request.method() === "POST",
        "POST to refresh the offline snapshot after Replace",
      );
      expect(acceptedUpload).not.toBeNull();
      expect(retriedUpload.postData()).toBe(acceptedUpload);
      retry.release();
      expect((await retriedUpload.response())?.status()).toBe(409);
      await reseed.waitForRequest();
      // Disposing aborts the interrupted reseed and removes its handler so the retry can pass.
    }
    await interrupted;
    await expect(page.getByText("3 not yet verified", { exact: false })).toBeVisible();
    await expect(page.getByText("No changes verified yet")).toBeVisible();

    await page.getByRole("button", { name: "Refresh offline Collection" }).click();
    const verified = page.getByRole("region", { name: "Verified on Instance" });
    const queued = page.getByRole("region", { name: "Held / Queued on device" });
    await expect(verified.getByText("Edit Front")).toBeVisible();
    await expect(queued.getByText("Back: Not uploaded before Replace")).toBeVisible();
    await expect(queued.getByText("Back: Depends on the queued edit")).toBeVisible();
    await expect(
      queued.getByText("This Note is no longer available", { exact: false }),
    ).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Apply mine" })).toHaveCount(0);
    expect(await snapshot()).toEqual(replacement);
    await device.setOffline(true);
    await page.goto(`${origin}/app`);
    await expect(page.getByText("Child", { exact: true })).toBeVisible();
    await expect(page.getByText("Before Replace", { exact: true })).toHaveCount(0);
  } finally {
    await writer.close();
  }
});

test("independent Note fields merge at the private sync boundary", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const device = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const api = device.request;
    const userId = await signInOfflineUser(api, origin, offlineAdmin);
    const { noteId } = await addOfflineNote(api, origin, "Independent fields");
    const snapshot = async () => (await api.get(`${origin}${snapshotPath}`)).json();
    const { cursor } = await snapshot();
    const send = (operationId: string, fieldName: string, before: string, value: string) =>
      postOfflineRequest(
        api,
        origin,
        syncPath,
        {
          version: 2,
          operationId,
          collectionId: cursor.collectionId,
          baseRevision: cursor.revision,
          syncEpoch: cursor.syncEpoch,
          command: {
            type: "note.offline_change",
            payload: {
              id: noteId,
              dependsOn: [],
              resolution: false,
              change: {
                kind: "field",
                fieldName,
                before,
                value,
              },
            },
          },
        },
        userId,
      );
    expect(
      (await send("merge-front", "Front", "<b>Cold-open Note</b>", "Device title")).status(),
    ).toBe(200);
    const second = await send("merge-back", "Back", "A searchable answer", "Other answer");
    expect(second.status()).toBe(200);
    expect(await second.json()).toMatchObject({
      receipt: { resultingRevision: cursor.revision + 2 },
    });
    expect((await snapshot()).notes).toContainEqual(
      expect.objectContaining({
        id: noteId,
        fields: { Front: "Device title", Back: "Other answer" },
      }),
    );
  } finally {
    await device.close();
  }
});

test("a concurrent Tag removal is not undone by a dependent offline re-add", async ({
  context: { request: api },
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const userId = await signInOfflineUser(api, origin, offlineAdmin);
  const { noteId } = await addOfflineNote(api, origin, "Overlapping Tag changes");
  const { cursor } = await (await api.get(`${origin}${snapshotPath}`)).json();
  const noteUrl = `${origin}/api/collection/notes/${noteId}`;
  const remote = await api.patch(noteUrl, { headers: { origin }, data: { tags: [] } });
  expect(remote.status()).toBe(200);
  const submit = (operationId: string, change: object, dependsOn: string[] = []) =>
    postOfflineRequest(
      api,
      origin,
      syncPath,
      {
        version: 2,
        operationId,
        collectionId: cursor.collectionId,
        baseRevision: cursor.revision,
        syncEpoch: cursor.syncEpoch,
        command: {
          type: "note.offline_change",
          payload: { id: noteId, change, dependsOn, resolution: false },
        },
      },
      userId,
    );
  const remove = await submit("remove-tag", {
    kind: "tags",
    add: [],
    remove: ["offline::example"],
  });
  expect(remove.status()).toBe(200);
  const restored = await submit(
    "restore-tag",
    { kind: "tags", add: ["OFFLINE::example"], remove: [] },
    ["remove-tag"],
  );
  expect(restored.status()).toBe(409);
  expect(await restored.json()).toMatchObject({ code: "OFFLINE_NOTE_CONFLICT" });
  const { noteDetail } = await (await api.get(noteUrl)).json();
  expect(noteDetail.note.tags).toEqual([]);
});

test("listing an independent online edit receipt does not let stale Trash overwrite it", async ({
  context: { request: api },
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const userId = await signInOfflineUser(api, origin, offlineAdmin);
  const { noteId } = await addOfflineNote(api, origin, "Independent edit before Trash");
  const { cursor } = await (await api.get(`${origin}${snapshotPath}`)).json();
  const noteUrl = `${origin}/api/collection/notes/${noteId}`;
  const remote = await api.patch(noteUrl, {
    headers: { origin },
    data: {
      fields: {
        Front: "<b>Cold-open Note</b>",
        Back: "Independent edit",
      },
    },
  });
  expect(remote.status()).toBe(200);
  const { receipt } = await remote.json();
  const stale = await postOfflineRequest(
    api,
    origin,
    syncPath,
    {
      version: 2,
      operationId: "stale-trash",
      collectionId: cursor.collectionId,
      baseRevision: cursor.revision,
      syncEpoch: cursor.syncEpoch,
      command: {
        type: "note.offline_change",
        payload: {
          id: noteId,
          change: { kind: "trash" },
          dependsOn: [receipt.operationId],
          resolution: false,
        },
      },
    },
    userId,
  );
  expect(stale.status()).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "OFFLINE_NOTE_CONFLICT" });
  const { noteDetail } = await (await api.get(noteUrl)).json();
  expect(noteDetail.note).toMatchObject({ fields: { Back: "Independent edit" }, trashedAt: null });
});

test("Sync Hub holds only dependent changes and checks the revision again when resolving", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const device = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    const api = device.request;
    await signInOfflineUser(api, origin, offlineAdmin);
    const { deckId, noteId } = await addOfflineNote(api, origin, "Conflict Ledger Deck");
    const noteUrl = `${origin}/api/collection/notes/${noteId}`;
    const revise = async (answer: string, front = "<b>Cold-open Note</b>") => {
      expect(
        (
          await api.patch(noteUrl, {
            headers: { origin },
            data: { fields: { Front: front, Back: answer } },
          })
        ).status(),
      ).toBe(200);
    };
    const page = await device.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await device.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    await openNote(page);
    await editField(page, "Back", "Offline answer");
    await editField(page, "Back", "Dependent answer");
    await editField(page, "Front", "Independent title");
    await expect(page.getByRole("link", { name: /Sync Hub, 3 Pending Changes/ })).toBeVisible();
    await page.getByRole("link", { name: "Decks" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await revise("Instance answer");
    await device.setOffline(false);
    await page.goto(`${origin}/app/sync`);
    const conflicts = page.getByRole("region", { name: "Needs resolution" });
    const held = page.getByRole("region", { name: "Held / Queued on device" });
    const verified = page.getByRole("region", { name: "Verified on Instance" });
    await expect(conflicts).toContainText("Offline answer");
    await expect(conflicts).toContainText("Instance answer");
    await expect(held).toContainText("Dependent answer");
    await expect(held).toContainText("Waiting for a required Pending Change");
    await expect(verified).toContainText("Edit Front");
    const syncTab = page
      .getByRole("navigation", { name: "Mobile navigation" })
      .getByRole("link", { name: /Sync Hub, 2 Pending Changes, needs resolution/ });
    await expect(syncTab).toBeVisible();
    await page
      .getByRole("navigation", { name: "Mobile navigation" })
      .getByRole("link", { name: "Decks" })
      .click();
    const urgent = page.getByRole("alert").filter({ hasText: /Pending Changes need resolution/ });
    await expect(urgent).toBeVisible();
    await urgent.getByRole("link", { name: "Open Sync Hub" }).press("Enter");
    await expect(conflicts).toBeVisible();

    await page.route(
      `**${syncPath}`,
      async (route) => {
        await revise("Changed again during resolution", "Independent title");
        await route.continue();
      },
      { times: 1 },
    );
    const applyMine = conflicts.getByRole("button", { name: "Apply mine" });
    await applyMine.focus();
    await page.keyboard.press("Enter");
    await expect(conflicts).toContainText("Changed again during resolution");
    await expect(conflicts).toContainText("Offline answer");
    await expect(page.getByRole("heading", { name: "Sync ledger" })).toBeFocused();

    await conflicts.getByRole("textbox", { name: "Merged edit" }).fill("Merged answer");
    await conflicts.getByRole("button", { name: "Apply merged edit" }).press("Enter");
    await expect(conflicts).toContainText("No conflicts");
    await expect(held).toContainText("Dependent answer");
    await expect(held).toContainText("The required result was not applied");
    const canonical = await (await api.get(noteUrl)).json();
    expect(canonical.noteDetail.note.fields).toEqual({
      Front: "Independent title",
      Back: "Merged answer",
    });
  } finally {
    await device.close();
  }
});

test("a rejected merged edit keeps the original conflict, and Apply mine releases its dependent", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const device = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const api = device.request;
    await signInOfflineUser(api, origin, offlineAdmin);
    const { deckId, noteId } = await addOfflineNote(api, origin, "Apply Mine Deck");
    const page = await device.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await device.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    await openNote(page);
    await editField(page, "Front", "My first edit");
    await expect(page.getByRole("link", { name: "Sync Hub, 1 Pending Change" })).toBeVisible();
    const noteUrl = `${origin}/api/collection/notes/${noteId}`;
    const revised = await api.patch(noteUrl, {
      headers: { origin },
      data: {
        fields: { Front: "Instance title", Back: "A searchable answer" },
      },
    });
    expect(revised.ok()).toBe(true);
    await device.setOffline(false);
    await page.goto(`${origin}/app/sync`);
    const conflicts = page.getByRole("region", { name: "Needs resolution" });
    const held = page.getByRole("region", { name: "Held / Queued on device" });
    await conflicts.getByRole("textbox", { name: "Merged edit" }).fill("");
    await conflicts.getByRole("button", { name: "Apply merged edit" }).press("Enter");
    await expect(conflicts).toContainText("This resolution is not valid");
    await expect(conflicts).toContainText("My first edit");
    await expect(conflicts).toContainText("Instance title");
    await expect(conflicts.getByRole("textbox", { name: "Merged edit" })).toHaveValue("");
    await device.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    await page.locator("summary").click();
    await page.getByRole("button", { name: "Edit Front offline" }).click();
    const front = page.getByRole("textbox", { name: "Front", exact: true });
    await expect(front).toHaveValue("My first edit");
    await front.fill("My dependent edit");
    await page.getByRole("button", { name: "Save on device" }).click();
    await expect(
      page.getByRole("link", { name: "Sync Hub, 2 Pending Changes, needs resolution" }),
    ).toBeVisible();
    // A new resolution must start its own sync pass if the current pass cannot send it.
    await using pull = await holdNextOfflineRequest(
      page,
      syncPath,
      (request) => request.method() === "GET" && request.frame().url() === `${origin}/app/sync`,
      "GET to pull Collection changes from Sync Hub",
    );
    await device.setOffline(false);
    await page.goto(`${origin}/app/sync`);
    await pull.waitForRequest();
    await expect(held).toContainText("Waiting for a required Pending Change");
    await conflicts.getByRole("button", { name: "Apply mine" }).press("Enter");
    await expect(held).toContainText("Queued on device.");
    pull.fail(503);
    await expect(
      page.getByRole("region", { name: "Verified on Instance" }).getByRole("listitem"),
    ).toHaveCount(2);
    await expect(held).toContainText("No held or queued changes");
    const { noteDetail } = await (await api.get(noteUrl)).json();
    expect(noteDetail.note.fields.Front).toBe("My dependent edit");
  } finally {
    await device.close();
  }
});

test("offline Tag additions and removals merge with an independent online bulk Tag change", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const api = context.request;
    await signInOfflineUser(api, origin, offlineAdmin);
    const { deckId, noteId } = await addOfflineNote(api, origin, "Tag Change Deck");
    const page = await context.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await context.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    await openNote(page);
    await page.getByRole("button", { name: "Edit Tags offline" }).click();
    await page.getByRole("textbox", { name: "Tags", exact: true }).fill("device::added");
    await page.getByRole("button", { name: "Save on device" }).click();
    await expect(page.getByRole("status").filter({ hasText: /Saved on device/ })).toBeVisible();
    await expect(page.getByText("device::added", { exact: true })).toBeVisible();
    const { cursor } = await (await api.get(`${origin}${snapshotPath}`)).json();
    const online = await postOfflineRequest(api, origin, "/api/collection/commands", {
      schemaVersion: 1,
      operationId: "sync-test-online-tag",
      collectionId: cursor.collectionId,
      baseRevision: cursor.revision,
      command: {
        type: "note.bulk_update_tags",
        payload: { noteIds: [noteId], addTags: ["instance::added"] },
      },
    });
    expect(online.status()).toBe(200);
    await context.setOffline(false);
    await page.goto(`${origin}/app/sync`);
    await expect(page.getByRole("region", { name: "Verified on Instance" })).toContainText(
      "Edit Tags",
      { timeout: 5000 },
    );
    const { noteDetail } = await (await api.get(`${origin}/api/collection/notes/${noteId}`)).json();
    expect(noteDetail.note.tags.toSorted()).toEqual(["device::added", "instance::added"]);
  } finally {
    await context.close();
  }
});

test("edit versus delete preserves both attempts without offering to restore a deleted Note", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const api = context.request;
    await signInOfflineUser(api, origin, offlineAdmin);
    const editedOnDevice = await addOfflineNote(api, origin, "Edited Offline Deck");
    const trashedOnDevice = await addOfflineNote(api, origin, "Trashed Offline Deck");
    const page = await context.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await context.setOffline(true);
    await page.goto(`${origin}/app/decks/${editedOnDevice.deckId}`);
    await openNote(page);
    await editField(page, "Back", "Local work on a deleted Note");
    await expect(page.getByRole("link", { name: "Sync Hub, 1 Pending Change" })).toBeVisible();
    await expect(page.getByText("Local work on a deleted Note", { exact: true })).toBeVisible();
    await page.goto(`${origin}/app/decks/${trashedOnDevice.deckId}`);
    await openNote(page);
    await page.getByRole("button", { name: "Move Note to Trash offline" }).click();
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.getByRole("button", { name: "Save on device" }).click();
    await expect(page.getByText("0 Notes", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Sync Hub, 2 Pending Changes" })).toBeVisible();

    const { cursor } = await (await api.get(`${origin}${snapshotPath}`)).json();
    const trash = await postOfflineRequest(api, origin, "/api/collection/commands", {
      schemaVersion: 1,
      operationId: "sync-test-online-trash",
      collectionId: cursor.collectionId,
      baseRevision: cursor.revision,
      command: { type: "note.bulk_trash", payload: { noteIds: [editedOnDevice.noteId] } },
    });
    expect(trash.status()).toBe(200);
    const purge = await postOfflineRequest(api, origin, "/api/collection/trash/purge", {
      noteIds: [editedOnDevice.noteId],
    });
    expect(purge.status()).toBe(200);
    const noteUrl = `${origin}/api/collection/notes/${trashedOnDevice.noteId}`;
    const edit = await api.patch(noteUrl, {
      headers: { origin },
      data: {
        fields: { Front: "Still active", Back: "Instance work before deletion" },
      },
    });
    expect(edit.status()).toBe(200);

    await context.setOffline(false);
    await page.goto(`${origin}/app/sync`);
    const conflicts = page.getByRole("region", { name: "Needs resolution" });
    const offlineEdit = conflicts
      .getByRole("listitem")
      .filter({ hasText: "Local work on a deleted Note" });
    await expect(offlineEdit).toContainText("This Note was deleted or is no longer available.");
    await expect(offlineEdit.getByRole("button", { name: "Apply mine" })).toHaveCount(0);
    await expect(offlineEdit.getByRole("textbox", { name: "Merged edit" })).toHaveCount(0);
    const offlineDelete = conflicts
      .getByRole("listitem")
      .filter({ hasText: "Instance work before deletion" });
    await expect(offlineDelete.getByRole("button", { name: "Apply mine" })).toBeVisible();
    await offlineDelete.getByRole("button", { name: "Keep Instance" }).press("Enter");
    // A saved resolution moves focus to the ledger heading. Wait for it before the next key
    // press, or the heading can take focus between Playwright focusing the button and Enter.
    await expect(offlineDelete).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Sync ledger" })).toBeFocused();
    await offlineEdit.getByRole("button", { name: "Keep Instance" }).press("Enter");
    await expect(conflicts).toContainText("No conflicts");
    expect(
      (await api.get(`${origin}/api/collection/notes/${editedOnDevice.noteId}`)).status(),
    ).toBe(404);
    const { noteDetail } = await (await api.get(noteUrl)).json();
    expect(noteDetail.note).toMatchObject({
      fields: { Back: "Instance work before deletion" },
      trashedAt: null,
    });
  } finally {
    await context.close();
  }
});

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
      version: 2,
      operationId: expect.any(String),
      baseRevision: initial.cursor.revision,
      syncEpoch: initial.cursor.syncEpoch,
      command: {
        type: "note.offline_change",
        payload: {
          id: noteId,
          dependsOn: [],
          resolution: false,
          change: {
            kind: "field",
            fieldName: "Back",
            before: "A searchable answer",
            value: originalEdit,
          },
        },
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
        // Fail the transaction after queuing the durable command and its projected edit.
        if (Array.isArray(key) && key[1] === "pending-note-edit") this.transaction.abort();
        return request;
      };
    });
    await editField(page, "Back", "Must not survive");
    const writeFailure = page.getByRole("alert");
    await expect(writeFailure).toContainText("Unsaved edit");
    await page.getByRole("link", { name: "Decks", exact: true }).press("Enter");
    await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeFocused();
    await expect(writeFailure).toContainText("Unsaved edit");
    await context.setOffline(false);
    await page.getByRole("link", { name: "Sync Hub", exact: true }).press("Enter");
    const onlineLink = page.getByRole("link", { name: "Open online Sync Hub in a new tab" });
    const [onlineHub] = await Promise.all([
      context.waitForEvent("page"),
      onlineLink.click({ timeout: 5000 }),
    ]);
    await expect(onlineHub).toHaveURL(`${origin}/app/sync`);
    await expect(onlineHub.getByRole("button", { name: "Sync now" })).toBeVisible();
    await onlineHub.getByRole("button", { name: "Remove offline Collection" }).click();
    await expect(onlineHub.getByRole("alert")).toContainText(
      "Another tab is editing a Note or updating the offline Collection",
    );
    await onlineHub.close();
    await page.bringToFront();
    await onlineLink.focus();
    await context.setOffline(true);
    await expect(page.getByRole("heading", { name: "Sync Hub", exact: true })).toBeFocused();
    await writeFailure.getByRole("link", { name: "Return to unsaved edit" }).press("Enter");
    await expect(page.locator("#unsaved-note-change")).toBeFocused();
    await expect(page.getByRole("textbox", { name: "Back", exact: true })).toHaveValue(
      "Must not survive",
    );
    await openNote(page); // Collapse the Note so the original Edit button cannot receive focus.
    await page.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
    await expect(page.getByRole("searchbox", { name: "Search Notes" })).toBeFocused();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Sync Hub", exact: true })).toBeFocused();
    await page.goForward();
    await expect(page.getByRole("heading", { name: "Atomic Local Write Deck" })).toBeFocused();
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
    const conflicts = page.getByRole("region", { name: "Needs resolution" });
    await expect(conflicts).toContainText("The Note changed on the Instance");
    await expect(conflicts).toContainText("Back: Keep my local answer");
    await expect(conflicts).toContainText("Canonical answer");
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
    const userId = await signInOfflineUser(api, origin, offlineAdmin);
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

    const synced = await postOfflineRequest(
      api,
      origin,
      syncPath,
      {
        ...edit,
        version: 1,
        syncEpoch: cursor.syncEpoch,
        dependsOn: [],
      },
      userId,
    );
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
    const ownerId = await signInOfflineUser(api, origin, offlineAdmin);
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
    const send = (input: object) => postOfflineRequest(api, origin, syncPath, input, ownerId);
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
    const otherId = await signInOfflineUser(other.request, origin, credentials);
    expect((await other.request.get(pullUrl)).status()).toBe(403);
    for (const path of [syncPath, snapshotPath]) {
      expect(
        (await postOfflineRequest(other.request, origin, path, upload, ownerId)).status(),
      ).toBe(412);
    }
    expect(
      (await postOfflineRequest(other.request, origin, syncPath, upload, otherId)).status(),
    ).toBe(403);
    const foreignScope = await (await other.request.get(`${origin}${snapshotPath}`)).json();
    expect(
      (
        await postOfflineRequest(
          other.request,
          origin,
          syncPath,
          {
            ...upload,
            collectionId: foreignScope.cursor.collectionId,
            baseRevision: foreignScope.cursor.revision,
            syncEpoch: foreignScope.cursor.syncEpoch,
          },
          otherId,
        )
      ).status(),
    ).toBe(404);

    expect((await send({ ...upload, version: 2 })).status()).toBe(400);
    expect((await send({ ...upload, syncEpoch: undefined })).status()).toBe(400);
    expect((await send({ ...upload, syncEpoch: "previous-instance-history" })).status()).toBe(409);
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
