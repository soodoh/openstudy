import { type APIRequestContext, expect, type Page } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  holdNextOfflineRequest,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

const sessionPath = "/api/session";
const syncPath = "/api/collection/sync";
const snapshotPath = "/api/collection/snapshot";

async function inviteLearner(
  admin: APIRequestContext,
  guest: APIRequestContext,
  origin: string,
  label: string,
) {
  const credentials = {
    email: `${label}-${crypto.randomUUID()}@openstudy.test`,
    password: "Offline-Learner-Password-123",
  };
  const invited = await postOfflineRequest(admin, origin, "/api/admin/invitations", {
    email: credentials.email,
  });
  expect(invited.status()).toBe(201);
  const {
    invitation: { token },
  } = await invited.json();
  const redeemed = await postOfflineRequest(guest, origin, `/api/invitations/${token}`, {
    name: label,
    password: credentials.password,
    timezone: "UTC",
    timezoneAutomatic: false,
  });
  expect(redeemed.ok()).toBe(true);
  return credentials;
}

test.use({ ignoreHTTPSErrors: true });

async function queueEdit(page: Page, origin: string, deckId: string, value: string) {
  await page.context().setOffline(true);
  await page.goto(`${origin}/app/decks/${deckId}`);
  await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
  await page.getByRole("button", { name: "Edit Back offline" }).click();
  await page.getByRole("textbox", { name: "Back", exact: true }).fill(value);
  await page.getByRole("button", { name: "Save on device" }).click();
  await expect(page.getByRole("textbox", { name: "Back", exact: true })).toHaveCount(0);
  await expect(page.getByText(value, { exact: true })).toBeVisible();
}

test("offline Sign-out Preflight preserves work on cancel and requires explicit discard", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  await signInOfflineUser(context.request, origin, offlineAdmin);
  const { deckId, noteId } = await addOfflineNote(context.request, origin, "Preflight Deck");
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await queueEdit(page, origin, deckId, "Pending preflight edit");

  await page.getByRole("link", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign-out Preflight" })).toBeVisible();
  await expect(page.getByText(/Pending preflight edit/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Sync Pending Changes & sign out" }),
  ).toBeDisabled();
  await expect(page.getByText(/Reconnect to sync/)).toBeVisible();
  const discard = page.getByRole("button", { name: "Discard Pending Changes & sign out" });
  await expect(discard).toBeDisabled();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText(/Saved on device/)).toBeVisible();

  await page.getByRole("link", { name: "Sign out", exact: true }).click();
  const confirmation = page.getByRole("checkbox", { name: /permanently discard/ });
  await confirmation.check();
  const anotherTab = await context.newPage();
  await queueEdit(anotherTab, origin, deckId, "Edit saved after the confirmation");
  await expect(anotherTab.getByText(/2 not yet verified/)).toBeVisible();
  await anotherTab.close();
  await discard.click();
  await expect(page.getByRole("alert")).toContainText("Review the latest Pending Changes");
  await expect(page.getByText(/Edit saved after the confirmation/)).toBeVisible();
  await expect(confirmation).not.toBeChecked();
  await expect(discard).toBeDisabled();
  await confirmation.check();
  await discard.click();
  await expect(page.getByRole("heading", { name: "Signed out on this device" })).toBeVisible();
  await page.goto(`${origin}/app/decks/${deckId}`);
  await expect(page.getByRole("heading", { name: "Collection unavailable offline" })).toBeVisible();
  await context.setOffline(false);
  expect((await context.request.get(`${origin}${sessionPath}`)).status()).toBe(401);
  await signInOfflineUser(context.request, origin, offlineAdmin);
  const snapshot = await (await context.request.get(`${origin}${snapshotPath}`)).json();
  expect(snapshot.notes.find((note: { id: string }) => note.id === noteId).fields.Back).toBe(
    "A searchable answer",
  );
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Collection unavailable offline" })).toBeVisible();
});

test("expiry pauses uploads, not local edits, and signing in as the same User resumes", async ({
  page,
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  await signInOfflineUser(context.request, origin, offlineAdmin);
  const { deckId, noteId } = await addOfflineNote(context.request, origin, "Expiring Session Deck");
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await queueEdit(page, origin, deckId, "Before session expiry");
  let uploads = 0;
  page.on("request", (request) => {
    if (request.url() === `${origin}${syncPath}` && request.method() === "POST") uploads++;
  });

  // A transport error cannot confirm revocation.
  await page.route(`**${sessionPath}`, (route) => route.abort("failed"));
  await context.setOffline(false);
  await expect(page.getByText("Before session expiry")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Offline Collection locked" })).not.toBeVisible();
  await context.clearCookies({ name: /better-auth.*session/ });
  await page.unroute(`**${sessionPath}`);
  await page.bringToFront();
  await expect(page.getByRole("status").filter({ hasText: "Your session expired" })).toBeVisible();
  await expect(page.getByRole("navigation").getByText("Session expired")).toBeVisible();
  await page.getByRole("button", { name: "Edit Back offline" }).click();
  await page.getByRole("textbox", { name: "Back", exact: true }).fill("During session expiry");
  await page.getByRole("button", { name: "Save on device" }).click();
  await expect(page.getByRole("textbox", { name: "Back", exact: true })).toHaveCount(0);
  await expect(page.getByText("During session expiry")).toBeVisible();
  await expect(page.getByText(/2 not yet verified/)).toBeVisible();
  expect(uploads).toBe(0);

  // A fresh offline document with no remembered 401 must also resume queued work.
  await context.setOffline(true);
  await page.goto(`${origin}/app/decks/${deckId}?offline=1`);
  await expect(page.getByText(/2 not yet verified/)).toBeVisible();
  await signInOfflineUser(context.request, origin, offlineAdmin);
  await page.close();
  await context.setOffline(false);
  const reopened = await context.newPage();
  const synced = reopened.waitForResponse(
    (response) =>
      response.url() === `${origin}${syncPath}` &&
      response.request().method() === "POST" &&
      response.ok(),
  );
  await reopened.goto(`${origin}/app/decks/${deckId}?offline=1`);
  await synced;
  await expect(reopened.getByText(/2 verified on Instance/)).toBeVisible();
  const snapshot = await (await context.request.get(`${origin}${snapshotPath}`)).json();
  expect(snapshot.notes.find((note: { id: string }) => note.id === noteId).fields.Back).toBe(
    "During session expiry",
  );
});

test("reauthentication retries after an older upload finishes and recovers from a transient failure", async ({
  page,
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  await signInOfflineUser(context.request, origin, offlineAdmin);
  const { deckId } = await addOfflineNote(context.request, origin, "Interrupted Upload Deck");
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await queueEdit(page, origin, deckId, "Retry after reauthentication");
  await using oldUpload = await holdNextOfflineRequest(
    page,
    syncPath,
    (request) => request.method() === "POST",
    "POST upload before session expiry",
  );
  await context.setOffline(false);
  await oldUpload.waitForRequest();

  await context.clearCookies({ name: /better-auth.*session/ });
  const expired = page.getByRole("status").filter({ hasText: "Your session expired" });
  await expect(expired).toBeVisible();
  await signInOfflineUser(context.request, origin, offlineAdmin);
  await expect(expired).toHaveCount(0);
  // Let a subsequent active-session probe finish before releasing the older upload.
  // This makes rejoining that pass distinguishable from queuing a fresh one.
  await page.waitForResponse(
    (response) => response.url() === `${origin}${sessionPath}` && response.ok(),
  );
  let interruptedRetry = false;
  await page.route(`**${syncPath}`, (route) => {
    if (interruptedRetry || route.request().method() !== "POST") return route.fallback();
    interruptedRetry = true;
    return route.fulfill({ status: 503 });
  });
  oldUpload.fail(503);
  await expect(page.getByText(/1 verified on Instance/)).toBeVisible({ timeout: 13_000 });
  expect(interruptedRetry).toBe(true);
});

test("sync-first sign-out stays in preflight after failure and exits only after verification", async ({
  page,
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  await signInOfflineUser(context.request, origin, offlineAdmin);
  const { deckId, noteId } = await addOfflineNote(context.request, origin, "Sync First Deck");
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await queueEdit(page, origin, deckId, "Verify before sign-out");
  await page.getByRole("link", { name: "Sign out", exact: true }).click();
  const sync = page.getByRole("button", { name: "Sync Pending Changes & sign out" });
  const confirmation = page.getByRole("checkbox", { name: /permanently discard/ });
  await expect(sync).toBeDisabled();
  await confirmation.check();
  const anotherTab = await context.newPage();
  await queueEdit(anotherTab, origin, deckId, "New work after the discard checkbox was checked");
  await expect(anotherTab.getByText(/2 not yet verified/)).toBeVisible();
  await anotherTab.close();
  await context.setOffline(false);
  await using failed = await holdNextOfflineRequest(
    page,
    syncPath,
    (request) => request.method() === "POST",
    "POST upload from sign-out preflight",
  );
  await sync.click();
  await failed.waitForRequest();
  failed.fail(503);
  await expect(page.getByRole("alert")).toContainText("Sync did not finish");
  await expect(page.getByText(/Verify before sign-out/)).toBeVisible();
  await expect(page.getByText(/New work after the discard checkbox was checked/)).toBeVisible();
  await expect(confirmation).not.toBeChecked();
  await expect(
    page.getByRole("button", { name: "Discard Pending Changes & sign out" }),
  ).toBeDisabled();
  expect((await context.request.get(`${origin}${sessionPath}`)).ok()).toBe(true);
  const before = await (await context.request.get(`${origin}${snapshotPath}`)).json();
  expect(before.notes.find((note: { id: string }) => note.id === noteId).fields.Back).toBe(
    "A searchable answer",
  );

  await sync.click();
  await expect(page).toHaveURL(`${origin}/sign-in`);
  expect((await context.request.get(`${origin}${sessionPath}`)).status()).toBe(401);
  await signInOfflineUser(context.request, origin, offlineAdmin);
  const after = await (await context.request.get(`${origin}${snapshotPath}`)).json();
  expect(after.notes.find((note: { id: string }) => note.id === noteId).fields.Back).toBe(
    "New work after the discard checkbox was checked",
  );
  await context.setOffline(true);
  await page.goto(`${origin}/app`);
  await expect(page.getByRole("heading", { name: "Collection unavailable offline" })).toBeVisible();
});

test("switching directly from a readable offline edit hides it without uploading either User's work", async ({
  browser,
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const admin = await browser.newContext({ ignoreHTTPSErrors: true });
  const guest = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await signInOfflineUser(admin.request, origin, offlineAdmin);
    const next = await inviteLearner(admin.request, guest.request, origin, "Switch");
    await signInOfflineUser(context.request, origin, offlineAdmin);
    const { deckId, noteId } = await addOfflineNote(admin.request, origin, "Switch from open Deck");
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await queueEdit(page, origin, deckId, "Readable before switching Users");
    await expect(page.getByText("Readable before switching Users")).toBeVisible();
    const uploads: string[] = [];
    page.on("request", (request) => {
      if (request.url() === `${origin}${syncPath}` && request.method() === "POST")
        uploads.push(request.url());
    });
    const nextId = await signInOfflineUser(context.request, origin, next);
    const unavailable = page.getByRole("heading", { name: "Collection unavailable offline" });
    await expect(unavailable).toBeVisible();
    await expect(page.getByText("Readable before switching Users")).toHaveCount(0);
    await page.reload();
    await expect(unavailable).toBeVisible();
    await context.setOffline(false);
    const nextTab = await context.newPage();
    await nextTab.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(nextTab);
    await expect(nextTab.getByText(/Readable before switching Users/)).toHaveCount(0);
    expect(await (await context.request.get(`${origin}${snapshotPath}`)).json()).toMatchObject({
      collection: { userId: nextId },
      notes: [],
    });
    const original = await (await admin.request.get(`${origin}${snapshotPath}`)).json();
    expect(original.notes.find((note: { id: string }) => note.id === noteId).fields.Back).toBe(
      "A searchable answer",
    );
    expect(uploads).toEqual([]);
  } finally {
    await Promise.all([admin.close(), guest.close()]);
  }
});

test("clean sign-out clears the remembered private Study target", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  await signInOfflineUser(context.request, origin, offlineAdmin);
  await addOfflineNote(context.request, origin, "Alpha fallback Deck");
  const remembered = await addOfflineNote(context.request, origin, "Zulu remembered Deck");
  const studyTarget = async () =>
    (await (await context.request.get(`${origin}/api/study/session`)).json()).session.deckId;
  const fallback = await studyTarget();
  expect(fallback).not.toBe(remembered.deckId);
  await page.goto(`${origin}/app/study?deckId=${remembered.deckId}`);
  await expect.poll(studyTarget).toBe(remembered.deckId);
  await page.goto(`${origin}/sign-out`);
  await expect(page).toHaveURL(`${origin}/sign-in`);
  await signInOfflineUser(context.request, origin, offlineAdmin);
  expect(await studyTarget()).toBe(fallback);
});

test("revocation seals each User's queue across tabs, reloads and late grant responses", async ({
  browser,
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const admin = await browser.newContext({ ignoreHTTPSErrors: true });
  const delayed = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await signInOfflineUser(admin.request, origin, offlineAdmin);
    const first = await inviteLearner(admin.request, delayed.request, origin, "First");
    const second = await inviteLearner(admin.request, delayed.request, origin, "Second");
    async function setDisabled(userId: string, disabled: boolean) {
      const response = await admin.request.patch(`${origin}/api/admin/users/${userId}/status`, {
        data: { disabled },
        headers: { origin },
      });
      expect(response.ok()).toBe(true);
    }
    const firstId = await signInOfflineUser(context.request, origin, first);
    const firstNote = await addOfflineNote(context.request, origin, "First Private Deck");
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await delayed.addCookies(await context.cookies(origin));
    await queueEdit(page, origin, firstNote.deckId, "First User pending value");
    await setDisabled(firstId, true);
    const oldResponse = await delayed.request.get(`${origin}${sessionPath}`);
    expect(oldResponse.headers()["set-cookie"]).toContain("openstudy-offline-revoked");
    await context.setOffline(false);
    const locked = page.getByRole("heading", { name: "Offline Collection locked" });
    await expect(locked).toBeVisible();
    await expect(page.getByText("First User pending value")).not.toBeVisible();
    await expect(page.getByRole("button", { name: "Edit Back offline" })).toHaveCount(0);

    // Keep the offline document open through the User switch, including a reload.
    const secondId = await signInOfflineUser(context.request, origin, second);
    await expect(
      page.getByRole("heading", { name: "Collection unavailable offline" }),
    ).toBeVisible();
    await context.setOffline(true);
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Collection unavailable offline" }),
    ).toBeVisible();
    await context.setOffline(false);
    const secondNote = await addOfflineNote(context.request, origin, "Second Private Deck");
    const secondTab = await context.newPage();
    await secondTab.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(secondTab);
    await queueEdit(secondTab, origin, secondNote.deckId, "Second User pending value");
    await setDisabled(secondId, true);
    await context.setOffline(false);
    await expect(
      secondTab.getByRole("alert").filter({ hasText: "Offline Collection locked" }),
    ).toBeVisible();

    const authPath = "/api/auth/get-session";
    await secondTab.route(`**${authPath}`, (route) => route.fulfill({ response: oldResponse }));
    await secondTab.evaluate((path) => fetch(path), authPath);
    await context.setOffline(true);
    await secondTab.reload();
    await expect(
      secondTab.getByRole("heading", { name: "Offline Collection locked" }),
    ).toBeVisible();
    await expect(secondTab.getByText(/User pending value/)).toHaveCount(0);

    await context.setOffline(false);
    await setDisabled(firstId, false);
    await signInOfflineUser(context.request, origin, first);
    await page.goto(`${origin}/app/sync`);
    const verifiedEdit = page
      .getByRole("region", { name: "Verified on Instance" })
      .getByText("Edit Back", { exact: true });
    await expect(verifiedEdit).toBeVisible();
    let snapshot = await (await context.request.get(`${origin}${snapshotPath}`)).json();
    expect(snapshot.notes).toEqual([
      expect.objectContaining({
        id: firstNote.noteId,
        fields: { Front: "<b>Cold-open Note</b>", Back: "First User pending value" },
      }),
    ]);
    await setDisabled(secondId, false);
    await signInOfflineUser(context.request, origin, second);
    await page.reload();
    await expect(verifiedEdit).toBeVisible();
    snapshot = await (await context.request.get(`${origin}${snapshotPath}`)).json();
    expect(snapshot.notes).toEqual([
      expect.objectContaining({
        id: secondNote.noteId,
        fields: { Front: "<b>Cold-open Note</b>", Back: "Second User pending value" },
      }),
    ]);
  } finally {
    await Promise.all([admin.close(), delayed.close()]);
  }
});
