import { expect, type Page } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

const syncPath = "/api/collection/sync";
const workerPath = "/service-worker.js";

// iPhone 12–15 class phone viewport.
test.use({
  ignoreHTTPSErrors: true,
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

/**
 * Chromium's own manifest parse of the current document. Headless Chromium reports no
 * installability errors even without a manifest, so the install criteria are asserted directly.
 */
async function appManifest(page: Page): Promise<{ url: string; errors: unknown[] }> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { url, errors } = await cdp.send("Page.getAppManifest");
    return { url, errors };
  } finally {
    await cdp.detach();
  }
}

const minimumTouchTarget = 44;

interface ScreenAudit {
  readonly overflow: { readonly scrollWidth: number; readonly viewportWidth: number } | null;
  readonly undersizedTargets: string[];
}

/**
 * Reports page-level horizontal overflow and visible, enabled controls smaller than 44x44 CSS px.
 * Checkboxes and radios are measured by their label; links inside running text are exempt (the
 * WCAG 2.5.8 inline exception).
 */
function auditScreen(page: Page): Promise<ScreenAudit> {
  return page.evaluate((minimum) => {
    const viewportWidth = document.documentElement.clientWidth;
    const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    const selector = [
      "a[href]",
      "button",
      "input:not([type=hidden])",
      "select",
      "textarea",
      "summary",
      "[role=button]",
      "[role=link]",
      "[role=tab]",
      "[role=switch]",
      "[role=checkbox]",
      "[role=radio]",
      "[role=menuitem]",
    ].join(",");
    const isInlineTextLink = (element: Element) =>
      element.matches("a") &&
      getComputedStyle(element).display === "inline" &&
      (element.parentElement?.textContent?.trim().length ?? 0) >
        (element.textContent?.trim().length ?? 0);
    const describe = (element: Element, rect: DOMRect) => {
      const labelText = (element as HTMLInputElement).labels?.[0]?.textContent;
      const name = (
        element.getAttribute("aria-label") ||
        labelText ||
        element.getAttribute("data-testid") ||
        element.textContent ||
        element.getAttribute("name") ||
        ""
      )
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 40);
      return `${element.tagName.toLowerCase()} "${name}" ${Math.round(rect.width)}x${Math.round(rect.height)}`;
    };
    const undersizedTargets: string[] = [];
    for (const element of document.querySelectorAll(selector)) {
      if (element.closest("[inert], [aria-hidden=true]")) continue;
      if ((element as HTMLButtonElement).disabled) continue;
      const style = getComputedStyle(element);
      if (style.visibility === "hidden" || style.display === "none") continue;
      const own = element.getBoundingClientRect();
      // Visually hidden until focused, such as a skip link.
      if (own.width <= 1 || own.height <= 1) continue;
      if (isInlineTextLink(element)) continue;
      const input = element as HTMLInputElement;
      const label = element.matches("input[type=checkbox], input[type=radio]") && input.labels?.[0];
      const rect = label ? label.getBoundingClientRect() : own;
      if (rect.width < minimum || rect.height < minimum) {
        undersizedTargets.push(describe(element, rect));
      }
    }
    return {
      overflow: scrollWidth > viewportWidth ? { scrollWidth, viewportWidth } : null,
      undersizedTargets,
    };
  }, minimumTouchTarget);
}

async function expectPhoneFriendly(page: Page, screen: string): Promise<void> {
  // Soft, so one run reports every swept screen.
  expect.soft(await auditScreen(page), screen).toEqual({ overflow: null, undersizedTargets: [] });
}

function appCacheNames(page: Page): Promise<string[]> {
  return page.evaluate(async () =>
    (await caches.keys()).filter((key) => key.startsWith("openstudy-app-")),
  );
}

test("the manifest and Service Worker meet install criteria at the canonical origin", async ({
  context,
  page,
  playwright,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  await signInOfflineUser(context.request, origin, offlineAdmin);
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await page.goto(`${origin}/app`);

  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(manifestHref).toBeTruthy();
  const manifestUrl = new URL(manifestHref ?? "", origin);
  expect(manifestUrl.origin).toBe(origin);
  // The browser fetches the manifest without credentials, so it must be public.
  const anonymous = await playwright.request.newContext({ ignoreHTTPSErrors: true });
  const manifestResponse = await anonymous.get(manifestUrl.href);
  expect(manifestResponse.status()).toBe(200);
  expect(manifestResponse.headers()["content-type"]).toContain("application/manifest+json");
  const manifest = (await manifestResponse.json()) as {
    id: string;
    name: string;
    short_name: string;
    prefer_related_applications?: boolean;
    start_url: string;
    scope: string;
    display: string;
    icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
  };
  expect(new URL(manifest.start_url, manifestUrl).href).toBe(`${origin}/app`);
  expect(new URL(manifest.scope, manifestUrl).href).toBe(`${origin}/`);
  expect(new URL(manifest.id, manifestUrl).href).toBe(`${origin}/app`);
  expect(manifest.display).toBe("standalone");
  expect(manifest.name).toBe("OpenStudy");
  expect(manifest.short_name).toBe("OpenStudy");
  expect(manifest.prefer_related_applications).not.toBe(true);
  for (const size of ["192x192", "512x512"]) {
    const icon = manifest.icons.find((entry) => entry.sizes === size && entry.type === "image/png");
    expect(icon, `${size} PNG icon`).toBeDefined();
    const iconResponse = await anonymous.get(new URL(icon?.src ?? "", manifestUrl).href);
    expect(iconResponse.status()).toBe(200);
    expect(iconResponse.headers()["content-type"]).toContain("image/png");
  }

  expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
  expect(await appManifest(page)).toEqual({ url: manifestUrl.href, errors: [] });

  // The Service Worker controls the start URL and serves it without a connection.
  const worker = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/app");
    return {
      scope: registration?.scope,
      controller: navigator.serviceWorker.controller?.scriptURL,
    };
  });
  expect(worker).toEqual({ scope: `${origin}/`, controller: `${origin}/service-worker.js` });
  await context.setOffline(true);
  const offlineStart = await page.goto(`${origin}/app`);
  expect(offlineStart?.status()).toBe(200);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", manifestHref ?? "");
  await context.setOffline(false);
  await anonymous.dispose();
});

test("a Service Worker update is picked up without losing Pending Changes", async ({
  context,
  page,
  httpsServer,
  offlineAdmin,
}) => {
  const { origin } = httpsServer;
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const { deckId, noteId } = await addOfflineNote(api, origin, "Worker Update Deck");
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  const [installedCache] = await appCacheNames(page);
  expect(installedCache).toMatch(/^openstudy-app-[0-9a-f]{64}$/);

  // Queue a Pending Change offline, then keep it unverified while the update arrives.
  await context.setOffline(true);
  await page.goto(`${origin}/app/decks/${deckId}`);
  await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
  await page.getByRole("button", { name: "Edit Back offline" }).click();
  await page.getByRole("textbox", { name: "Back", exact: true }).fill("Kept across the update");
  await page.getByRole("button", { name: "Save on device" }).click();
  await expect(page.getByText(/1 not yet verified on Instance/)).toBeVisible();
  await page.route(`**${syncPath}`, (route) =>
    route.request().method() === "POST" ? route.fulfill({ status: 503 }) : route.fallback(),
  );

  const nextBuild = "f".repeat(64);
  httpsServer.rewriteResponseText(workerPath, (body) =>
    body.replace(/installOfflineWorker\("[0-9a-f]{64}"/, `installOfflineWorker("${nextBuild}"`),
  );
  try {
    await context.setOffline(false);
    // Any in-scope navigation checks for a new worker script.
    await page.goto(`${origin}/app/sync`);
    await expect.poll(() => appCacheNames(page)).toEqual([`openstudy-app-${nextBuild}`]);
    await expect(page.getByRole("status").filter({ hasText: /^Ready offline$/ })).toBeVisible();

    // The updated worker serves the offline shell over the same local replica.
    await context.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
    await expect(page.getByText("Kept across the update", { exact: true })).toBeVisible();
    await expect(page.getByText(/1 not yet verified on Instance/)).toBeVisible();

    await page.unroute(`**${syncPath}`);
    const uploads: string[] = [];
    page.on("response", (response) => {
      if (response.url() === `${origin}${syncPath}` && response.request().method() === "POST") {
        uploads.push(`${response.status()}`);
      }
    });
    await context.setOffline(false);
    await expect(page.getByText(/1 verified on Instance/)).toBeVisible();
    expect(uploads).toEqual(["200"]);
    const snapshot = await (await api.get(`${origin}/api/collection/snapshot`)).json();
    expect(snapshot.notes.find((note: { id: string }) => note.id === noteId).fields.Back).toBe(
      "Kept across the update",
    );
  } finally {
    httpsServer.rewriteResponseText(workerPath, null);
  }
});

test("at a phone viewport a learner signs in, studies a Deck, adds a Note offline, and it syncs once", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  const title = `Added on a phone ${crypto.randomUUID()}`;

  await page.goto(`${origin}/sign-in`);
  await expectPhoneFriendly(page, "Sign in");
  await page.getByLabel("Email").fill(offlineAdmin.email);
  await page.getByLabel("Password").fill(offlineAdmin.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${origin}/app`);
  await pinSafeStudyDayRollover(api, origin);

  const deckName = `Phone Deck ${crypto.randomUUID().slice(0, 8)}`;
  const { deckId } = await addOfflineNote(api, origin, deckName);
  const { noteTypes } = (await (await api.get(`${origin}/api/collection/snapshot`)).json()) as {
    noteTypes: Array<{ id: string; builtInKind: string | null }>;
  };
  const second = await postOfflineRequest(api, origin, "/api/collection/notes", {
    noteTypeId: noteTypes.find((type) => type.builtInKind === "basic")?.id,
    deckId,
    fields: { Front: "Second phone Card", Back: "Second answer" },
    tags: [],
  });
  expect(second.status()).toBe(201);

  await page.goto(`${origin}/app/sync`);
  await expectPhoneFriendly(page, "Sync Hub");
  await downloadOfflineCollection(page);
  await expectPhoneFriendly(page, "Sync Hub ready offline");

  // Open the Deck from the Decks screen and study both Cards.
  await page.getByRole("link", { name: "Decks" }).click();
  await expect(page.getByRole("button", { name: `Study ${deckName}` })).toBeVisible();
  await expectPhoneFriendly(page, "Decks");
  await page.getByRole("button", { name: `Actions for ${deckName}` }).click();
  await page.getByRole("menuitem", { name: "Deck Overview" }).click();
  await expect(page).toHaveURL(`${origin}/app/decks/${deckId}`);
  await expect(page.getByRole("button", { name: "Study Now" })).toBeVisible();
  await expectPhoneFriendly(page, "Deck Overview");
  await page.getByRole("button", { name: "Study Now" }).click();
  await expect(page).toHaveURL(new RegExp(`/app/study\\?deckId=${deckId}`));
  for (const front of ["Cold-open Note", "Second phone Card"]) {
    await expect(page.frameLocator("iframe").getByText(front)).toBeVisible();
    await expectPhoneFriendly(page, `Study question: ${front}`);
    await page.getByTestId("study-reveal-button").click();
    await expect(page.getByTestId("rate-button-4")).toBeVisible();
    await expectPhoneFriendly(page, `Study answer: ${front}`);
    await page.getByTestId("rate-button-4").click();
  }
  await expect(page.getByText(/caught up|Congratulations/i).first()).toBeVisible();
  await expectPhoneFriendly(page, "Study finished");

  // Add a Note without a connection, then reconnect.
  await context.setOffline(true);
  await page.goto(`${origin}/app/browser`);
  await expect(page.getByRole("button", { name: "Add Note offline" })).toBeVisible();
  await expectPhoneFriendly(page, "Offline Browser");
  await page.getByRole("button", { name: "Add Note offline" }).click();
  await expect(page.getByRole("heading", { name: "Add Note" })).toBeVisible();
  await expectPhoneFriendly(page, "Offline Add Note");
  await page.getByLabel("Home Deck", { exact: true }).selectOption({ label: deckName });
  await page.getByLabel("Front", { exact: true }).fill(title);
  await page.getByLabel("Back", { exact: true }).fill("Synced from a phone");
  await page.getByRole("button", { name: "Add Note", exact: true }).click();
  await expect(page.getByText(/1 not yet verified on Instance/)).toBeVisible();
  await expectPhoneFriendly(page, "Offline Browser with a Pending Change");

  const uploads: number[] = [];
  page.on("response", (response) => {
    if (
      response.url() === `${origin}/api/collection/sync` &&
      response.request().method() === "POST"
    )
      uploads.push(response.status());
  });
  await context.setOffline(false);
  await expect(page.getByText(/1 verified on Instance/)).toBeVisible();
  await page.goto(`${origin}/app/sync`);
  await expect(page.getByRole("region", { name: "Verified on Instance" })).toContainText(
    "Create Note",
  );
  await expectPhoneFriendly(page, "Sync Hub verified");
  expect(uploads).toEqual([200]);

  const snapshot = (await (await api.get(`${origin}/api/collection/snapshot`)).json()) as {
    notes: Array<{ id: string; fields: Record<string, string> }>;
    cards: Array<{ noteId: string; deckId: string; scheduling: { reps: number } }>;
  };
  const added = snapshot.notes.filter((note) => note.fields.Front?.includes(title));
  expect(added).toHaveLength(1);
  expect(snapshot.cards.filter((card) => card.noteId === added[0]?.id)).toEqual([
    expect.objectContaining({ deckId }),
  ]);
  const studied = snapshot.cards.filter(
    (card) => card.deckId === deckId && card.noteId !== added[0]?.id,
  );
  expect(studied.map((card) => card.scheduling.reps)).toEqual([1, 1]);
});
