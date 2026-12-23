import { createTestPngBytes, createTestWavBytes } from "@openstudy/config/test-media-fixtures";
import { type APIRequestContext, expect, type Request } from "@playwright/test";
import {
  downloadOfflineCollection,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

test.use({ ignoreHTTPSErrors: true });

async function uploadMedia(
  api: APIRequestContext,
  origin: string,
  file: { name: string; mimeType: string; buffer: Buffer },
) {
  const response = await api.post(`${origin}/api/media`, {
    headers: { origin },
    multipart: { file },
  });
  expect(response.status()).toBe(201);
  return (await response.json()) as { mediaAsset: { id: string }; uri: string };
}

test("studies prepared image, audio, and MathJax Cards offline without network and skips a Card missing media", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const overview = await (await api.get(`${origin}/api/collection/overview`)).json();
  const basic = overview.overview.noteTypes.find(
    ({ builtInKind }: { builtInKind: string | null }) => builtInKind === "basic",
  );
  const deckResponse = await postOfflineRequest(api, origin, "/api/collection/decks", {
    name: "Offline Card Media",
    parentDeckId: null,
  });
  expect(deckResponse.status()).toBe(201);
  const { deckId } = (await deckResponse.json()) as { deckId: string };
  const image = await uploadMedia(api, origin, {
    name: "figure.png",
    mimeType: "image/png",
    buffer: createTestPngBytes(5, 3),
  });
  const tone = await uploadMedia(api, origin, {
    name: "tone.wav",
    mimeType: "audio/wav",
    buffer: createTestWavBytes(400, 440),
  });
  const absent = await uploadMedia(api, origin, {
    name: "absent.png",
    mimeType: "image/png",
    buffer: createTestPngBytes(7, 7),
  });
  async function addNote(front: string, back: string) {
    const response = await postOfflineRequest(api, origin, "/api/collection/notes", {
      noteTypeId: basic.id,
      deckId,
      fields: { Front: front, Back: back },
      tags: [],
    });
    expect(response.status()).toBe(201);
  }
  await addNote(`Picture and tone <img src="${image.uri}"> [sound:${tone.uri}]`, "Media answer");
  await addNote(`Absent figure <img src="${absent.uri}">`, "Absent answer");
  await addNote("Energy \\(E = mc^2\\)", "Math answer");

  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  const deckRow = page.getByRole("region", { name: "Offline Card Media", exact: true });
  await page.route(
    (url) => url.pathname === `/api/media/${absent.mediaAsset.id}`,
    (route) => route.abort(),
  );
  await deckRow.getByRole("button", { name: "Prepare Deck" }).click();
  await expect(deckRow.getByText("2/3 Media Assets available")).toBeVisible();
  // The absent asset may not be requested yet: keep the route until preparation is no longer busy.
  await expect(deckRow.getByRole("button", { name: "Resume preparation" })).toBeEnabled();
  await page.unrouteAll();

  // Every HTTP(S) request (page, iframe, or worker) must be answered by the service worker.
  const requests: Request[] = [];
  const record = (request: Request) => {
    if (/^https?:/.test(request.url())) requests.push(request);
  };
  async function networkRequests() {
    const served = await Promise.all(
      requests.map(async (request) => ({
        path: `${request.method()} ${new URL(request.url()).pathname}`,
        fromServiceWorker: Boolean((await request.response())?.fromServiceWorker()),
      })),
    );
    expect(served.filter(({ path }) => path.startsWith("GET /mathjax/"))).toEqual([
      { path: expect.stringContaining("/mathjax/"), fromServiceWorker: true },
    ]);
    return served.filter(({ fromServiceWorker }) => !fromServiceWorker).map(({ path }) => path);
  }
  await context.setOffline(true);
  context.on("request", record);
  await page.goto(`${origin}/app/study?deckId=${deckId}&offline=1`);
  const study = page.getByRole("region", { name: "Offline Deck study" });
  const frame = page.frameLocator("iframe");

  // Image and host-owned audio come from IndexedDB Blobs.
  await expect(study.getByText("3 New · 0 Learning · 0 Due")).toBeVisible();
  await expect(page.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
  await expect(frame.locator("img")).toHaveAttribute("src", /^blob:null\//);
  await expect
    .poll(() => frame.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(5);
  await frame.getByRole("button", { name: "Replay audio 1" }).click();
  const audio = page.locator("audio");
  await expect(audio).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(() => audio.evaluate((element: HTMLAudioElement) => element.duration))
    .toBeGreaterThan(0.3);
  await page.getByRole("button", { name: "Show Answer" }).click();
  await expect(frame.getByText("Media answer")).toBeVisible();
  await page.getByRole("button", { name: /^Easy/ }).click();

  // A Card missing a downloaded Media Asset can be skipped without writing anything.
  await expect(frame.getByText("Absent figure")).toBeVisible();
  await expect(frame.getByRole("img", { name: "Media unavailable offline" })).toBeVisible();
  await expect(frame.locator("img")).toHaveCount(0);
  await expect(study.getByText("Some media for this Card isn't downloaded")).toBeVisible();
  await expect(study.getByText("2 New · 0 Learning · 0 Due")).toBeVisible();
  await study.getByRole("button", { name: "Skip" }).click();
  await expect(study.getByText("Skipped 1 Card")).toBeVisible();
  await expect(study.getByText("2 New · 0 Learning · 0 Due")).toBeVisible();
  await expect(page.getByRole("link", { name: /Sync Hub, 1 Pending Change/ })).toBeVisible();

  // The next Card can still be rated, and MathJax loads lazily from the precached bundle.
  await expect(frame.getByText("Energy")).toBeVisible();
  await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
    timeout: 15_000,
  });
  await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(1);
  await page.getByRole("button", { name: "Show Answer" }).click();
  await page.getByRole("button", { name: /^Easy/ }).click();
  await expect(page.getByRole("link", { name: /Sync Hub, 2 Pending Changes/ })).toBeVisible();
  await expect(study.getByText("All caught up")).toBeVisible();
  await expect(study.getByText("1 New · 0 Learning · 0 Due")).toBeVisible();
  await expect(study.getByRole("alert")).toHaveCount(0);
  context.off("request", record);
  expect(await networkRequests()).toEqual([]);

  // Skip is session-only: the Card returns unchanged after reload.
  await page.reload();
  await expect(frame.getByText("Absent figure")).toBeVisible();
  await expect(study.getByText("1 New · 0 Learning · 0 Due")).toBeVisible();
  await page.getByRole("link", { name: /Sync Hub, 2 Pending Changes/ }).click();
  await expect(page.getByText("Rate Card: Easy")).toHaveCount(2);
});
