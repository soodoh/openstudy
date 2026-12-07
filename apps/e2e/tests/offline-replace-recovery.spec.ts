import { buildAnkiArchiveFixture } from "@openstudy/anki-interop/test-fixtures";
import { expect, type Page } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  holdNextOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

const syncPath = "/api/collection/sync";
const snapshotPath = "/api/collection/snapshot";

// Replace swaps the worker's whole Collection (including the Default Deck Preset), so these
// tests run on their own server instead of leaking the imported state into later tests.
test.use({ ignoreHTTPSErrors: true, offlineServerGroup: "replace" });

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
