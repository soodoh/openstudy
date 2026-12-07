import { createHash } from "node:crypto";
import { createTestPngBytes, createTestWavBytes } from "@openstudy/config/test-media-fixtures";
import { type APIRequestContext, expect, type Page } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  holdNextOfflineRequest,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

test.use({ ignoreHTTPSErrors: true });

const uploadPath = "/api/collection/sync/media";

interface InstanceSnapshot {
  readonly notes: { id: string; fields: Record<string, string> }[];
  readonly mediaAssets: { id: string; sha256: string; originalFilename: string }[];
}

async function instanceSnapshot(api: APIRequestContext, origin: string) {
  const response = await api.get(`${origin}/api/collection/snapshot`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as InstanceSnapshot;
}

function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function browserNote(page: Page, title: string) {
  return page.locator("details").filter({ has: page.locator("summary", { hasText: title }) });
}

async function addNoteWithMediaAsset(
  page: Page,
  title: string,
  file?: { readonly name: string; readonly buffer: Buffer },
) {
  await page.getByRole("button", { name: "Add Note offline" }).click();
  await expect(page.getByRole("heading", { name: "Add Note" })).toBeVisible();
  await page.getByLabel("Note Type", { exact: true }).selectOption({ label: "Basic" });
  await page.getByLabel("Front", { exact: true }).fill(title);
  if (file) {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Attach media (Back)" }).click();
    await (await chooser).setFiles({ ...file, mimeType: "image/png" });
    // The editor previews the new Media Asset from bytes held on this device.
    await expect(page.locator('img[src^="data:image/png"]').first()).toBeVisible();
  }
  await page.getByRole("button", { name: "Add Note", exact: true }).click();
}

async function openNoteEditor(page: Page, title: string) {
  const note = browserNote(page, title);
  await expect(note).toHaveCount(1);
  await note.locator("summary").click();
  await note.getByRole("button", { name: "Edit Note offline" }).click();
}

test("a Media Asset attached offline previews across reload and uploads once despite a lost acknowledgement", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const title = "Attached offline diagram";
  const png = createTestPngBytes(9, 7);
  await signInOfflineUser(context.request, origin, offlineAdmin);
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  await page.goto(`${origin}/app/browser`);
  await addNoteWithMediaAsset(page, title, { name: "diagram.png", buffer: png });
  await expect(browserNote(page, title)).toHaveCount(1);

  await page.reload();
  await openNoteEditor(page, title);
  await expect(page.locator('img[src^="data:image/png"]').first()).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();

  await using held = await holdNextOfflineRequest(
    page,
    uploadPath,
    (request) => request.method() === "POST",
    "offline Media Asset upload",
  );
  await context.setOffline(false);
  await held.waitForRequest();
  await held.commitAndDropResponse();

  const retry = page.waitForResponse(
    (response) =>
      response.url() === `${origin}${uploadPath}` && response.request().method() === "POST",
  );
  await page.goto(`${origin}/app/sync`);
  expect((await (await retry).json()).receipt).toMatchObject({
    commandType: "media_asset.create",
    replayed: true,
  });
  const verified = page.getByRole("region", { name: "Verified on Instance" });
  await expect(verified).toContainText("Attach diagram.png");
  await expect(verified).toContainText("Create Note");

  const snapshot = await instanceSnapshot(context.request, origin);
  const assets = snapshot.mediaAssets.filter((asset) => asset.sha256 === sha256(png));
  expect(assets).toHaveLength(1);
  expect(assets[0]?.originalFilename).toBe("diagram.png");
  const note = snapshot.notes.find(({ fields }) => fields.Front?.includes(title));
  expect(note?.fields.Back).toContain(`openstudy-media://${assets[0]?.id}`);
});

test("a rejected upload holds only the Note that references it", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const attached = "Held Media Asset Note";
  const unrelated = "Unrelated Note syncs anyway";
  await signInOfflineUser(context.request, origin, offlineAdmin);
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  await page.goto(`${origin}/app/browser`);
  await addNoteWithMediaAsset(page, attached, {
    name: "too-large.png",
    buffer: createTestPngBytes(11, 3),
  });
  await expect(browserNote(page, attached)).toHaveCount(1);
  await addNoteWithMediaAsset(page, unrelated);
  await expect(browserNote(page, unrelated)).toHaveCount(1);

  await using held = await holdNextOfflineRequest(
    page,
    uploadPath,
    (request) => request.method() === "POST",
    "offline Media Asset upload",
  );
  await page.goto(`${origin}/app/sync`);
  await context.setOffline(false);
  await held.waitForRequest();
  await held.fail(413);

  const verified = page.getByRole("region", { name: "Verified on Instance" });
  await expect(verified).toContainText("Create Note");
  const queued = page.getByRole("region", { name: "Held / Queued on device" });
  await expect(queued).toContainText("This file is larger than the Instance accepts.");
  await expect(queued).toContainText("Waiting for a required Pending Change to be verified.");

  const snapshot = await instanceSnapshot(context.request, origin);
  expect(snapshot.notes.some(({ fields }) => fields.Front?.includes(unrelated))).toBe(true);
  expect(snapshot.notes.some(({ fields }) => fields.Front?.includes(attached))).toBe(false);
});

test("storage pressure reclaims downloaded copies, keeps saved new Media Assets, and never queues an unsaved reference", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const deckName = "Prepared before attaching";
  const { deckId } = await addOfflineNote(api, origin, deckName);
  const audio = await api.post(`${origin}/api/media`, {
    headers: { origin },
    multipart: {
      file: { name: "tone.wav", mimeType: "audio/wav", buffer: createTestWavBytes(2_000, 440) },
    },
  });
  expect(audio.status()).toBe(201);
  const { uri } = (await audio.json()) as { uri: string };
  const overview = await (await api.get(`${origin}/api/collection/overview`)).json();
  const basic = overview.overview.noteTypes.find(
    ({ builtInKind }: { builtInKind: string }) => builtInKind === "basic",
  );
  expect(
    (
      await postOfflineRequest(api, origin, "/api/collection/notes", {
        noteTypeId: basic.id,
        deckId,
        fields: { Front: `Tone [sound:${uri}]`, Back: "Audio" },
        tags: [],
      })
    ).status(),
  ).toBe(201);

  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  const deckRow = page.getByRole("region", { name: deckName, exact: true });
  await deckRow.getByRole("button", { name: "Prepare Deck" }).click();
  await expect(deckRow.getByText("Ready for seven Study Days")).toBeVisible();

  const saved = "Saved before storage filled";
  const savedPng = createTestPngBytes(5, 13);
  await context.setOffline(true);
  await page.goto(`${origin}/app/browser`);
  await addNoteWithMediaAsset(page, saved, { name: "kept.png", buffer: savedPng });
  await expect(browserNote(page, saved)).toHaveCount(1);

  // From here the browser refuses to store any new Media Asset bytes.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (Array.isArray(key) && key[1] === "pending-media")
        throw new DOMException("Storage is full.", "QuotaExceededError");
      return put.call(this, value, key);
    };
  });
  const refused = "Refused for lack of storage";
  await addNoteWithMediaAsset(page, refused, {
    name: "refused.png",
    buffer: createTestPngBytes(3, 17),
  });
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: /^Unsaved edit\..*new Media Assets.*were not saved/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(browserNote(page, refused)).toHaveCount(0);

  // Disposable downloads were reclaimed first; the earlier Media Asset is still on the device.
  await page.reload();
  await openNoteEditor(page, saved);
  await expect(page.locator('img[src^="data:image/png"]').first()).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.goto(`${origin}/app/sync`);
  await expect(deckRow.getByText("0/1 Media Assets available")).toBeVisible();
  const queued = page.getByRole("region", { name: "Held / Queued on device" });
  await expect(queued).toContainText("Attach kept.png");
  await expect(queued).not.toContainText("refused.png");

  await context.setOffline(false);
  const verified = page.getByRole("region", { name: "Verified on Instance" });
  await expect(verified).toContainText("Attach kept.png");
  const snapshot = await instanceSnapshot(api, origin);
  const asset = snapshot.mediaAssets.find(({ sha256: digest }) => digest === sha256(savedPng));
  expect(asset).toBeDefined();
  expect(snapshot.notes.find(({ fields }) => fields.Front?.includes(saved))?.fields.Back).toContain(
    `openstudy-media://${asset?.id}`,
  );
  expect(snapshot.notes.some(({ fields }) => fields.Front?.includes(refused))).toBe(false);
});
