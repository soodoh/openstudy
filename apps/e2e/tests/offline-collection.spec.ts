import { type APIRequestContext, type Browser, expect } from "@playwright/test";
import type { ManagedHttpsOpenStudyServer } from "../scripts/https-e2e-harness";
import {
  addOfflineNote,
  downloadOfflineCollection as downloadCollection,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

const learnerEmail = "offline-learner@openstudy.test";
const snapshotPath = "/api/collection/snapshot";

let server: ManagedHttpsOpenStudyServer;
let browser: Browser;
let adminEmail: string;
let password: string;

function post(api: APIRequestContext, path: string, data: object) {
  return postOfflineRequest(api, server.origin, path, data);
}

function signIn(api: APIRequestContext, email = adminEmail) {
  return signInOfflineUser(api, server.origin, { email, password });
}

function addNote(api: APIRequestContext, title: string) {
  return addOfflineNote(api, server.origin, title);
}

async function inviteLearner(api: APIRequestContext, email: string) {
  const response = await post(api, "/api/admin/invitations", { email });
  expect(response.status()).toBe(201);
  const {
    invitation: { token },
  } = (await response.json()) as { invitation: { token: string } };
  const invitee = await browser.newContext({ ignoreHTTPSErrors: true });
  const redeemed = await post(invitee.request, `/api/invitations/${token}`, {
    name: "Offline Learner",
    password,
  });
  expect(redeemed.ok()).toBe(true);
  await invitee.close();
}

test.beforeAll(async ({ httpsServer, browser: workerBrowser, offlineAdmin }) => {
  server = httpsServer;
  browser = workerBrowser;
  adminEmail = offlineAdmin.email;
  password = offlineAdmin.password;
});

test("snapshot carries the active User's Collection and revision, not Review history", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const api = context.request;
  expect((await api.get(`${server.origin}${snapshotPath}`)).status()).toBe(401);
  const userId = await signIn(api);
  const { cardId, deckId, noteId } = await addNote(api, "Snapshot Deck");
  const rating = await post(api, "/api/study/rate", {
    cardId,
    deckId,
    rating: 3,
    durationMs: 2100,
  });
  expect(rating.status()).toBe(201);
  const response = await api.get(`${server.origin}${snapshotPath}?userId=not-the-active-user`);
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
  const snapshot = await response.json();
  expect(snapshot).toMatchObject({
    version: 1,
    instanceOrigin: server.origin,
    collection: { userId },
    decks: expect.arrayContaining([expect.objectContaining({ id: deckId })]),
    notes: expect.arrayContaining([
      expect.objectContaining({
        id: noteId,
        fields: { Front: "<b>Cold-open Note</b>", Back: "A searchable answer" },
        tags: ["offline::example"],
      }),
    ]),
    cards: expect.arrayContaining([expect.objectContaining({ id: cardId })]),
  });
  expect(snapshot.cursor).toEqual({
    collectionId: snapshot.collection.id,
    revision: snapshot.collection.revision,
    syncEpoch: expect.any(String),
  });
  expect(snapshot.cursor.revision).toBeGreaterThan(0);
  expect(snapshot).not.toHaveProperty("reviews");
  expect(snapshot).not.toHaveProperty("attempts");
  await context.close();
});

test("normal startup enables Note edits only through private offline sync", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const userId = await signIn(context.request);
    const { noteId } = await addNote(context.request, "Writable Replica Deck");
    const snapshot = await context.request.get(`${server.origin}${snapshotPath}`);
    expect(snapshot.headers()["x-openstudy-offline-note-edits"]).toBe("1");
    const { cursor } = await snapshot.json();
    const upload = {
      version: 1,
      operationId: "production-offline-edit",
      collectionId: cursor.collectionId,
      baseRevision: cursor.revision,
      syncEpoch: cursor.syncEpoch,
      dependsOn: [],
      command: {
        type: "note.edit_field",
        payload: { id: noteId, fieldName: "Back", value: "Verified by private sync" },
      },
    };
    expect((await post(context.request, "/api/collection/sync", upload)).status()).toBe(412);
    const response = await postOfflineRequest(
      context.request,
      server.origin,
      "/api/collection/sync",
      upload,
      userId,
    );
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ receipt: { operationId: upload.operationId } });
    const { collectionId, baseRevision, operationId, command } = upload;
    expect(
      (
        await post(context.request, "/api/collection/commands", {
          schemaVersion: 1,
          collectionId,
          baseRevision,
          operationId,
          command,
        })
      ).status(),
    ).toBe(403);
  } finally {
    await context.close();
  }
});

test("pulls canonical online Note updates, permanent deletions, and new Decks from a snapshot checkpoint", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const api = context.request;
    await signIn(api);
    const { deckId, noteId, cardId } = await addNote(api, "Incremental Changes Deck");
    const { cursor } = await (await api.get(`${server.origin}${snapshotPath}`)).json();
    const page = await context.newPage();
    await page.goto(`${server.origin}/app/sync`);
    await downloadCollection(page);
    const noteUrl = `${server.origin}/api/collection/notes/${noteId}`;
    const headers = { origin: server.origin };
    const edit = await api.patch(noteUrl, {
      headers,
      data: {
        fields: { Front: "<b>Cold-open Note</b>", Back: "Edited on the Instance" },
        tags: ["offline::edited", "offline::example"],
      },
    });
    expect(edit.status()).toBe(200);
    const pull = (revision: number, syncEpoch = cursor.syncEpoch, version?: number) =>
      api.get(
        `${server.origin}/api/collection/sync?${new URLSearchParams({
          collectionId: cursor.collectionId,
          revision: String(revision),
          syncEpoch,
          ...(version === undefined ? {} : { version: String(version) }),
        })}`,
      );
    expect(await (await pull(cursor.revision + 1, "different-instance-epoch")).json()).toEqual({
      kind: "reseed-required",
    });
    const response = await pull(cursor.revision);
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("no-store");
    const batch = await response.json();
    expect(batch).toMatchObject({
      kind: "changes",
      from: cursor,
      cursor: { ...cursor, revision: cursor.revision + 1 },
      notes: {
        upserts: [
          {
            id: noteId,
            fields: { Back: "Edited on the Instance" },
            tags: ["offline::edited", "offline::example"],
          },
        ],
        deletedIds: [],
      },
      tags: { upserts: [{ name: "offline::edited" }] },
    });

    await page.getByRole("button", { name: "Sync now" }).click({ timeout: 5000 });
    await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
    await context.setOffline(true);
    await page.goto(`${server.origin}/app/decks/${deckId}`);
    await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
    await expect(page.getByText("Edited on the Instance", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit Back offline" })).toBeVisible();
    await context.setOffline(false);

    expect((await api.delete(noteUrl, { headers })).status()).toBe(200);
    const trashed = await (await pull(batch.cursor.revision)).json();
    expect(trashed).toMatchObject({
      kind: "changes",
      notes: { upserts: [{ id: noteId, trashedAt: expect.any(Number) }] },
      cards: { upserts: [{ id: cardId, trashedAt: expect.any(Number) }] },
    });
    expect((await post(api, "/api/collection/trash/purge", { noteIds: [noteId] })).status()).toBe(
      200,
    );
    expect(await (await pull(batch.cursor.revision)).json()).toMatchObject({
      kind: "changes",
      cursor: { ...cursor, revision: cursor.revision + 3 },
      notes: { upserts: [], deletedIds: [noteId] },
      cards: { upserts: [], deletedIds: [cardId] },
    });

    const { deckId: pulledDeckId } = await addNote(api, "Pulled Delta Deck");
    // A shell that predates Deck rows reseeds; a current shell pulls the Deck.
    expect(await (await pull(cursor.revision + 3)).json()).toEqual({ kind: "reseed-required" });
    expect(await (await pull(cursor.revision + 3, cursor.syncEpoch, 2)).json()).toMatchObject({
      kind: "changes",
      decks: { upserts: [{ id: pulledDeckId, name: "Pulled Delta Deck" }], deletedIds: [] },
    });
    const reseeds: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith(snapshotPath))
        reseeds.push(request.url());
    });
    await page.goto(`${server.origin}/app/sync`);
    await page.getByRole("button", { name: "Sync now" }).click({ timeout: 5000 });
    await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
    await context.setOffline(true);
    await page.goto(`${server.origin}/app`);
    await expect(page.getByRole("link", { name: "Pulled Delta Deck", exact: true })).toBeVisible();
    expect(reseeds).toEqual([]);
  } finally {
    await context.close();
  }
});

test("a trusted browser can cold-open Decks and search its Notes without Deck preparation", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await signIn(context.request);
  const { deckId } = await addNote(context.request, "Cold Reload Deck");
  // An online session from before offline browsing shipped can still opt in.
  await context.clearCookies({ name: "__Host-openstudy-offline-user" });
  const page = await context.newPage();
  const online = await page.goto(`${server.origin}/app/sync`);
  expect(online?.headers()["cache-control"]).toBe("no-store");
  await downloadCollection(page);
  const cachedPaths = await page.evaluate(async () => {
    const cacheEntries = await Promise.all(
      (await caches.keys()).map(async (name) => (await caches.open(name)).keys()),
    );
    return cacheEntries.flat().map(({ url }) => new URL(url).pathname);
  });
  expect(cachedPaths).toContain("/offline-shell.html");
  expect(cachedPaths).toContain("/mathjax/tex-svg-full.js");
  expect(cachedPaths.some((path) => path.startsWith("/assets/") && path.endsWith(".js"))).toBe(
    true,
  );
  expect(
    cachedPaths.every(
      (path) =>
        path === "/offline-shell.html" ||
        path.startsWith("/assets/") ||
        path.startsWith("/mathjax/"),
    ),
  ).toBe(true);
  await page.close();

  await context.setOffline(true);
  const cold = await context.newPage();
  const response = await cold.goto(`${server.origin}/app`);
  expect(response?.fromServiceWorker()).toBe(true);
  await expect(cold.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
  // The offline shell hosts Card iframes too, so it carries the Card host CSP (ADR-0010).
  await expect(cold.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
    "content",
    "frame-src 'none'",
  );
  await cold.getByRole("link", { name: "Cold Reload Deck", exact: true }).click();
  await expect(cold).toHaveURL(`${server.origin}/app/decks/${deckId}`);
  await expect(cold.getByRole("heading", { name: "Cold Reload Deck" })).toBeVisible();
  await cold.locator("summary").filter({ hasText: "Cold-open Note" }).click();
  await expect(cold.getByText("A searchable answer")).toBeVisible();
  await expect(cold.getByRole("button", { name: "Edit Back offline" })).toBeVisible();
  await cold.getByRole("link", { name: "Browser" }).click();
  await cold.reload();
  const search = cold.getByRole("searchbox", { name: "Search Notes" });
  await search.fill('field:Back:"searchable answer" tag:offline deck:"Cold Reload Deck"');
  await expect(cold.getByText("1 Note", { exact: true })).toBeVisible();
  await search.fill("NOT (rated:7 OR tag:offline)");
  await expect(cold.getByRole("alert")).toContainText("rated: is unavailable offline");
  await expect(cold.getByText("0 Notes", { exact: true })).toHaveCount(0);
  await context.close();
});

test("a non-opted-in browser cannot cold-open the Collection", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await signIn(context.request);
  const page = await context.newPage();
  await page.goto(`${server.origin}/app/sync`);
  await expect(page.getByRole("status")).toHaveText("Not available offline");
  await context.setOffline(true);
  const cold = await context.newPage();
  await expect(cold.goto(`${server.origin}/app/browser`)).rejects.toThrow("net::");
  await context.close();
});

test("reports when the browser prevents service worker registration", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: "block" });
  try {
    await signIn(context.request);
    const page = await context.newPage();
    await page.goto(`${server.origin}/app/sync`);
    await expect(downloadCollection(page)).rejects.toThrow("Could not register the service worker");
    await expect(page.getByRole("status")).toHaveText("Not available offline");
  } finally {
    await context.close();
  }
});

test("reports when a required app shell asset cannot be cached", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await context.route("**/mathjax/tex-svg-full.js", (route) => route.abort());
    await signIn(context.request);
    const page = await context.newPage();
    await page.goto(`${server.origin}/app/sync`);
    await expect(downloadCollection(page)).rejects.toThrow(
      "Could not prepare the cached app shell",
    );
  } finally {
    await context.close();
  }
});

test("reports blocked browser storage without leaking the browser error", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await signIn(context.request);
    const page = await context.newPage();
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new DOMException("private storage detail", "SecurityError");
      };
    });
    await page.goto(`${server.origin}/app/sync`);
    await expect(downloadCollection(page)).rejects.toThrow(
      "Could not save the offline Collection in browser storage",
    );
    await expect(page.getByRole("alert")).not.toContainText("private storage detail");
  } finally {
    await context.close();
  }
});

test("interrupted seeding never exposes a partial Collection and can be retried", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await signIn(context.request);
  await addNote(context.request, "Interrupted Deck");
  const page = await context.newPage();
  const { promise: snapshotRequested, resolve: requested } = Promise.withResolvers<void>();
  const { promise: interruption, resolve: interrupt } = Promise.withResolvers<void>();
  await page.route(`**${snapshotPath}`, async (route) => {
    requested();
    await interruption;
    await route.abort();
  });
  await page.goto(`${server.origin}/app/sync`);
  await page.getByRole("button", { name: "Download Collection" }).click();
  await snapshotRequested;
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await expect(page.getByRole("status")).toHaveText("Preparing offline access…");
  await context.setOffline(true);
  interrupt();
  await expect(page.getByRole("alert")).toContainText("Could not download the Collection snapshot");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Collection unavailable offline" })).toBeVisible();
  await context.setOffline(false);
  await page.unroute(`**${snapshotPath}`);
  await page.reload();
  await downloadCollection(page);
  await context.close();
});

test("a User switch cannot reopen the old replica, even after switching back", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const adminId = await signIn(context.request);
  await addNote(context.request, "Admin-only Deck");
  await inviteLearner(context.request, learnerEmail);

  const page = await context.newPage();
  await page.goto(`${server.origin}/app/sync`);
  await downloadCollection(page);
  await context.setOffline(true);
  const open = await context.newPage();
  await open.goto(`${server.origin}/app`);
  await expect(open.getByRole("link", { name: "Admin-only Deck", exact: true })).toBeVisible();
  await context.setOffline(false);
  const learnerId = await signIn(context.request, learnerEmail);
  await expect(open.getByRole("heading", { name: "Collection unavailable offline" })).toBeVisible();
  expect(learnerId).not.toBe(adminId);
  const response = await context.request.get(`${server.origin}${snapshotPath}?userId=${adminId}`);
  expect(response.ok()).toBe(true);
  const learnerSnapshot = await response.json();
  expect(learnerSnapshot).toMatchObject({ collection: { userId: learnerId }, notes: [] });
  expect(JSON.stringify(learnerSnapshot)).not.toContain("Admin-only Deck");
  await context.setOffline(true);
  const second = await context.newPage();
  await second.goto(`${server.origin}/app`);
  await expect(
    second.getByRole("heading", { name: "Collection unavailable offline" }),
  ).toBeVisible();
  await context.setOffline(false);
  await signIn(context.request);
  await context.setOffline(true);
  await second.reload();
  await expect(
    second.getByRole("heading", { name: "Collection unavailable offline" }),
  ).toBeVisible();
  await context.close();
});

test("ordinary session expiry keeps the replica, but confirmed revocation locks it", async () => {
  const admin = await browser.newContext({ ignoreHTTPSErrors: true });
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const retryContext = await browser.newContext({ ignoreHTTPSErrors: true });
  const email = "offline-revokable@openstudy.test";
  await signIn(admin.request);
  await inviteLearner(admin.request, email);
  const userId = await signIn(context.request, email);
  await addNote(context.request, "Revocable Deck");
  const page = await context.newPage();
  await page.goto(`${server.origin}/app/sync`);
  await downloadCollection(page);

  // Lose the online session without taking an explicit sign-out action.
  await context.clearCookies({ name: /better-auth.*session/ });
  const expired = await context.request.get(`${server.origin}/api/session`);
  expect(expired.status()).toBe(401);
  await page.goto(`${server.origin}/app`);
  await expect(page).toHaveURL(`${server.origin}/sign-in`);
  await context.setOffline(true);
  await page.goto(`${server.origin}/app`);
  await expect(page.getByRole("link", { name: "Revocable Deck", exact: true })).toBeVisible();
  await context.setOffline(false);
  await signIn(retryContext.request, email);
  const retryPage = await retryContext.newPage();
  await retryPage.goto(`${server.origin}/app/sync`);
  await downloadCollection(retryPage);

  const disabled = await admin.request.patch(`${server.origin}/api/admin/users/${userId}/status`, {
    data: { disabled: true },
    headers: { origin: server.origin },
  });
  expect(disabled.ok()).toBe(true);
  await page.goto(`${server.origin}/app`);
  await expect(page.getByRole("heading", { name: "Offline Collection locked" })).toBeVisible();
  await context.setOffline(true);
  await page.goto(`${server.origin}/app`);
  await expect(page.getByRole("heading", { name: "Offline Collection locked" })).toBeVisible();

  const failedSignIn = await post(retryContext.request, "/api/auth/sign-in/email", {
    email,
    password,
  });
  expect(failedSignIn.status()).toBe(403);
  await retryContext.setOffline(true);
  await retryPage.goto(`${server.origin}/app`);
  await expect(retryPage.getByRole("heading", { name: "Offline Collection locked" })).toBeVisible();
  await retryContext.close();
  await admin.close();
  await context.close();
});

test("a delayed revocation for a previous User cannot unlock the current User's replica", async () => {
  const admin = await browser.newContext({ ignoreHTTPSErrors: true });
  const profile = await browser.newContext({ ignoreHTTPSErrors: true });
  const delayed = await browser.newContext({ ignoreHTTPSErrors: true });
  await signIn(admin.request);
  const firstEmail = "offline-delayed-first@openstudy.test";
  const secondEmail = "offline-delayed-second@openstudy.test";
  await inviteLearner(admin.request, firstEmail);
  await inviteLearner(admin.request, secondEmail);
  const firstId = await signIn(profile.request, firstEmail);
  const page = await profile.newPage();
  await page.goto(`${server.origin}/app/sync`);
  await downloadCollection(page);
  await delayed.addCookies(await profile.cookies(server.origin));

  async function disableUser(id: string) {
    const response = await admin.request.patch(`${server.origin}/api/admin/users/${id}/status`, {
      data: { disabled: true },
      headers: { origin: server.origin },
    });
    expect(response.ok()).toBe(true);
  }

  await disableUser(firstId);
  const authPath = "/api/auth/get-session";
  const lateFirstResponse = await delayed.request.get(`${server.origin}${authPath}`);
  expect(lateFirstResponse.headers()["set-cookie"]).toContain("openstudy-offline-revoked");

  const secondId = await signIn(profile.request, secondEmail);
  await page.reload();
  await downloadCollection(page);
  await disableUser(secondId);
  const revoked = await profile.request.get(`${server.origin}/api/session`);
  expect(revoked.status()).toBe(401);
  await profile.setOffline(true);
  const cold = await profile.newPage();
  await cold.goto(`${server.origin}/app`);
  await expect(cold.getByRole("heading", { name: "Offline Collection locked" })).toBeVisible();

  await profile.setOffline(false);
  await page.route(`**${authPath}`, (route) => route.fulfill({ response: lateFirstResponse }));
  await page.evaluate((path) => fetch(path).then((response) => response.json()), authPath);
  await profile.setOffline(true);
  await cold.reload();
  await expect(cold.getByRole("heading", { name: "Offline Collection locked" })).toBeVisible();
  await delayed.close();
  await profile.close();
  await admin.close();
});

test("opt-out and clean sign-out remove the local Collection across tabs", async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await signIn(context.request);
  const page = await context.newPage();
  await page.goto(`${server.origin}/app/sync`);
  const readiness = page.getByRole("status").filter({ hasText: /^Not available offline$/ });
  await downloadCollection(page);
  await page.getByRole("button", { name: "Remove offline Collection" }).click();
  await expect(readiness).toBeVisible();
  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.goto(`${server.origin}/app`);
  await expect(
    offline.getByRole("heading", { name: "Collection unavailable offline" }),
  ).toBeVisible();
  await context.setOffline(false);
  await downloadCollection(page);
  const signOut = await context.newPage();
  await signOut.goto(`${server.origin}/sign-out`);
  await expect(signOut).toHaveURL(`${server.origin}/sign-in`);
  await expect(
    page.getByRole("status").filter({ hasText: "This tab is no longer signed in" }),
  ).toBeVisible();
  await signIn(context.request);
  await context.setOffline(true);
  await offline.reload();
  await expect(
    offline.getByRole("heading", { name: "Collection unavailable offline" }),
  ).toBeVisible();
  await context.close();
});
