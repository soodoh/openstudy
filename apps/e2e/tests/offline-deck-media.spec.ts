import { createTestWavBytes } from "@openstudy/config/test-media-fixtures";
import { type APIRequestContext, expect } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  holdNextOfflineRequest,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

test.use({ ignoreHTTPSErrors: true });

async function uploadAudio(
  api: APIRequestContext,
  origin: string,
  frequency: number,
  options?: { id: string; durationMs: number },
) {
  const response = await api.post(`${origin}/api/media`, {
    headers: { origin },
    multipart: {
      ...(options ? { id: options.id } : {}),
      file: {
        name: `tone-${frequency}.wav`,
        mimeType: "audio/wav",
        buffer: createTestWavBytes(options?.durationMs ?? 54_000, frequency),
      },
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()) as { mediaAsset: { id: string; byteSize: number }; uri: string };
}

test("resumes interrupted and budget-paused preparation without redownloading shared media or reclaiming edits", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  const userId = await signInOfflineUser(api, origin, offlineAdmin);
  const source = await addOfflineNote(api, origin, "Media source");
  const shared = await addOfflineNote(api, origin, "Media overlap");
  const spare = await addOfflineNote(api, origin, "Media spare");
  const a = await uploadAudio(api, origin, 300);
  const b = await uploadAudio(api, origin, 400);
  const c = await uploadAudio(api, origin, 500);
  const snapshotResponse = await api.get(`${origin}/api/collection/snapshot`);
  expect(snapshotResponse.ok()).toBe(true);
  const snapshot = await snapshotResponse.json();
  const basic = snapshot.noteTypes.find(
    ({ builtInKind }: { builtInKind: string }) => builtInKind === "basic",
  );
  async function addMediaNote(deckId: string, uris: string[]) {
    const note = await postOfflineRequest(api, origin, "/api/collection/notes", {
      noteTypeId: basic.id,
      deckId,
      fields: { Front: `Tones ${uris.map((uri) => `[sound:${uri}]`).join(" ")}`, Back: "Media" },
      tags: [],
    });
    expect(note.status()).toBe(201);
  }
  await addMediaNote(source.deckId, [a.uri, b.uri]);
  await addMediaNote(shared.deckId, [a.uri]);
  await addMediaNote(spare.deckId, [c.uri]);
  const mismatch = await postOfflineRequest(
    api,
    origin,
    "/api/media/sign",
    {
      mediaAssetIds: [a.mediaAsset.id],
    },
    `${userId}-wrong`,
  );
  expect(mismatch.status()).toBe(412);

  const page = await context.newPage();
  const assetPath = (id: string) => `/api/media/${id}`;
  const downloads: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/media/") && request.method() === "GET")
      downloads.push(url.pathname);
  });
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  const sourceRow = page.getByRole("region", { name: "Media source", exact: true });
  const sharedRow = page.getByRole("region", { name: "Media overlap", exact: true });
  const spareRow = page.getByRole("region", { name: "Media spare", exact: true });
  const gauge = page.getByRole("meter", { name: "Downloaded Media Budget" });
  await expect(gauge).toHaveAttribute("max", String(250 * 1024 ** 2));
  const failOnce = (url: URL) => url.pathname === assetPath(b.mediaAsset.id);
  await page.route(failOnce, (route) => route.abort(), { times: 1 });
  await sourceRow.getByRole("button", { name: "Prepare Deck" }).click();
  await expect(sourceRow.getByText("1/2 Media Assets available")).toBeVisible();
  await expect(sourceRow.getByText("Incomplete downloads")).toBeVisible();

  await sharedRow.getByRole("button", { name: "Prepare Deck" }).click();
  await expect(sharedRow.getByText("Ready for seven Study Days")).toBeVisible();
  expect(downloads.filter((path) => path === assetPath(a.mediaAsset.id))).toHaveLength(1);
  await spareRow.getByRole("button", { name: "Prepare Deck" }).click();
  await expect(spareRow.getByText("Ready for seven Study Days")).toBeVisible();
  await page.getByLabel("Budget (MiB)").fill("2");
  await page.getByRole("button", { name: "Save budget" }).click();
  await expect(gauge).toHaveAttribute("max", String(2 * 1024 ** 2));
  await sourceRow.getByRole("button", { name: "Resume preparation" }).click();
  await expect(sourceRow.getByText("Budget paused")).toBeVisible();
  expect(downloads.filter((path) => path === assetPath(b.mediaAsset.id))).toHaveLength(1);

  await context.setOffline(true);
  await page.goto(`${origin}/app/decks/${source.deckId}`);
  await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
  await page.getByRole("button", { name: "Edit Back offline" }).click();
  await page
    .getByRole("textbox", { name: "Back", exact: true })
    .fill("Pending while media is paused");
  await page.getByRole("button", { name: "Save on device" }).click();
  await page.getByRole("link", { name: /Sync Hub, 1 Pending Change/ }).click();
  await expect(gauge).toHaveAttribute(
    "value",
    String(a.mediaAsset.byteSize + c.mediaAsset.byteSize),
  );
  await spareRow.getByRole("button", { name: "Reclaim Deck downloads" }).click();
  await expect(gauge).toHaveAttribute("value", String(a.mediaAsset.byteSize));
  await expect(spareRow.getByText("0/1 Media Assets available")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Pending while media is paused").first()).toBeVisible();
  await expect(sourceRow.getByText("Budget paused")).toBeVisible();
  await expect(sourceRow.getByRole("button", { name: "Resume preparation" })).toBeDisabled();

  await context.setOffline(false);
  await page.goto(`${origin}/app/sync`);
  await sourceRow.getByRole("button", { name: "Resume preparation" }).click();
  await expect(sourceRow.getByText("2/2 Media Assets available")).toBeVisible();
  await expect(sourceRow.getByText("Ready for seven Study Days")).toBeVisible();
  expect(downloads.filter((path) => path === assetPath(a.mediaAsset.id))).toHaveLength(1);
  expect(downloads.filter((path) => path === assetPath(b.mediaAsset.id))).toHaveLength(2);

  await addMediaNote(source.deckId, [c.uri]);
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(sourceRow.getByText("2/3 Media Assets available")).toBeVisible();
  await expect(sourceRow.getByText("1 newly eligible Card missing media")).toBeVisible();
  await page.goto(`${origin}/app`);
  await expect(
    page.getByRole("link", { name: "Media source: 2/3 Media Assets available" }),
  ).toBeVisible();
  await context.setOffline(true);
  await page.goto(`${origin}/app?offline=1`);
  await page.getByRole("link", { name: "Media source: 2/3 Media Assets available" }).click();
  await expect(sourceRow).toBeFocused();
  await page.getByRole("link", { name: "Decks", exact: true }).click();

  await page.getByRole("link", { name: "Media source", exact: true }).click();
  await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
  await page.getByRole("button", { name: "Edit Back offline" }).click();
  await page.getByRole("textbox", { name: "Back", exact: true }).fill("Saved after quota reclaim");
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (Array.isArray(key) && key[1] === "pending-note-edit") {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("Test storage quota", "QuotaExceededError");
      }
      return put.call(this, value, key);
    };
  });
  await page.getByRole("button", { name: "Save on device" }).click();
  await page.getByRole("link", { name: /Sync Hub, 1 Pending Change/ }).click();
  await expect(gauge).toHaveAttribute("value", "0");
  await expect(sourceRow.getByText("0/3 Media Assets available")).toBeVisible();
  await expect(page.getByText("Saved after quota reclaim").first()).toBeVisible();
});

for (const offlineShell of [false, true]) {
  test(`preparation keeps running through media refresh in the ${offlineShell ? "offline shell" : "online route"}`, async ({
    context,
    httpsServer: { origin },
    offlineAdmin,
  }) => {
    const api = context.request;
    await signInOfflineUser(api, origin, offlineAdmin);
    const deckName = offlineShell ? "Updated shell audio" : "Updated audio";
    const { noteId } = await addOfflineNote(api, origin, deckName);
    const original = await uploadAudio(api, origin, 700);
    const editFront = (front: string) =>
      api.patch(`${origin}/api/collection/notes/${noteId}`, {
        headers: { origin },
        data: { fields: { Front: front, Back: "Media" } },
      });
    const front = `Tone [sound:${original.uri}]`;
    expect((await editFront(front)).ok()).toBe(true);
    const page = await context.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    if (offlineShell) await page.goto(`${origin}/app/sync?offline=1`);
    const deck = page.getByRole("region", { name: deckName, exact: true });
    const gauge = page.getByRole("meter", { name: "Downloaded Media Budget" });
    await deck.getByRole("button", { name: "Prepare Deck" }).click();
    await expect(gauge).toHaveAttribute("value", String(original.mediaAsset.byteSize));
    await expect(deck.getByRole("button", { name: "Refresh preparation" })).toBeEnabled();

    expect((await editFront("No current media")).ok()).toBe(true);
    const path = `/api/media/${original.mediaAsset.id}`;
    expect((await api.delete(`${origin}${path}`, { headers: { origin } })).ok()).toBe(true);
    const replacement = await uploadAudio(api, origin, 800, {
      id: original.mediaAsset.id,
      durationMs: 500,
    });
    expect(replacement.uri).toBe(original.uri);
    expect((await editFront(front)).ok()).toBe(true);

    await using transfer = await holdNextOfflineRequest(
      page,
      path,
      (request) => request.method() === "GET",
      "replacement download",
    );
    await deck.getByRole("button", { name: "Refresh preparation" }).click();
    await expect(gauge).toHaveAttribute("value", "0");
    await expect(deck.getByText("0/1 Media Assets available")).toBeVisible();
    await transfer.waitForRequest();
    try {
      await expect(deck.getByText("Preparing Deck…")).toBeVisible();
      await expect(deck.getByRole("button", { name: "Resume preparation" })).toBeDisabled();
    } finally {
      transfer.release();
    }
    await expect(gauge).toHaveAttribute("value", String(replacement.mediaAsset.byteSize));
    await expect(deck.getByText("1/1 Media Assets available")).toBeVisible();
    await expect(deck.getByRole("button", { name: "Refresh preparation" })).toBeEnabled();
  });
}

test("a late Deck media download cannot populate a fresh replica after opt-out", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const deckName = "Media opt-out";
  const { noteId } = await addOfflineNote(api, origin, deckName);
  const audio = await uploadAudio(api, origin, 900);
  const edit = await api.patch(`${origin}/api/collection/notes/${noteId}`, {
    headers: { origin },
    data: { fields: { Front: `Tone [sound:${audio.uri}]`, Back: "Media" } },
  });
  expect(edit.ok()).toBe(true);

  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  const deck = page.getByRole("region", { name: deckName, exact: true });
  const gauge = page.getByRole("meter", { name: "Downloaded Media Budget" });
  const prepare = deck.getByRole("button", { name: "Prepare Deck", exact: true });
  await using transfer = await holdNextOfflineRequest(
    page,
    `/api/media/${audio.mediaAsset.id}`,
    (request) => request.method() === "GET",
    "download from the original replica",
  );
  await prepare.click();
  const request = await transfer.waitForRequest();
  let delivered: ReturnType<typeof page.waitForResponse>;
  try {
    await page.getByRole("button", { name: "Remove offline Collection", exact: true }).click();
    await expect(gauge).toBeHidden();
    await downloadOfflineCollection(page);
    await expect(deck.getByText("0/1 Media Assets available")).toBeVisible();
    delivered = page.waitForResponse((response) => response.request() === request);
  } finally {
    transfer.release();
  }
  const response = await delivered;
  expect(response.status()).toBe(200);
  // Wait for the old preparation to finish processing the response, not just for HTTP 200.
  await page.evaluate(() => navigator.locks.request("openstudy-downloaded-media", () => {}));
  await expect(gauge).toHaveAttribute("value", "0");
  await expect(deck.getByText("0/1 Media Assets available")).toBeVisible();
  await prepare.click();
  await expect(gauge).toHaveAttribute("value", String(audio.mediaAsset.byteSize));
  await expect(deck.getByText("1/1 Media Assets available")).toBeVisible();
});

test("readiness updates at Study Day rollover without reconnecting", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  // Pin first so the Collection rollover this test reads and fakes the clock around is known.
  await pinSafeStudyDayRollover(api, origin);
  const { deckId } = await addOfflineNote(api, origin, "Rollover Deck");
  const audio = await uploadAudio(api, origin, 600);
  const snapshotResponse = await api.get(`${origin}/api/collection/snapshot`);
  expect(snapshotResponse.ok()).toBe(true);
  const { collection, studyUsage, noteTypes } = (await snapshotResponse.json()) as {
    collection: { timezone: string; dayRolloverHour: number };
    studyUsage: { studyDay: string };
    noteTypes: { id: string; builtInKind: string | null }[];
  };
  const basic = noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic || !studyUsage) throw new Error("Expected Basic and current Study Day");
  const note = await postOfflineRequest(api, origin, "/api/collection/notes", {
    noteTypeId: basic.id,
    deckId,
    fields: { Front: `Future tone [sound:${audio.uri}]`, Back: "Media" },
    tags: [],
  });
  expect(note.status()).toBe(201);
  const {
    note: { generatedCards },
  } = await note.json();
  const dueDate = await postOfflineRequest(api, origin, "/api/collection/browser/bulk", {
    action: "set_due_date",
    cardIds: [generatedCards[0].id],
    minOffsetDays: 7,
    maxOffsetDays: 7,
  });
  expect(dueDate.ok()).toBe(true);
  expect(collection.timezone).toBe("UTC");
  const rollover = new Date(`${studyUsage.studyDay}T00:00:00Z`);
  rollover.setUTCHours(24 + collection.dayRolloverHour);
  const page = await context.newPage();
  await page.clock.install({ time: new Date(rollover.getTime() - 60_000) });
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  const deck = page.getByRole("region", { name: "Rollover Deck", exact: true });
  await expect(deck.getByText("0/0 Media Assets available")).toBeVisible();
  await deck.getByRole("button", { name: "Prepare Deck" }).click();
  await expect(deck.getByRole("button", { name: "Refresh preparation" })).toBeEnabled();
  await context.setOffline(true);
  await page.clock.fastForward(60_000);
  await expect(deck.getByText("0/1 Media Assets available")).toBeVisible();
  await expect(deck.getByText("1 newly eligible Card missing media")).toBeVisible();
});
