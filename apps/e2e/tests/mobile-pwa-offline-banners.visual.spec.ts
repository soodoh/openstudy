import { pinVisualClock, waitForVisualReady } from "@openstudy/config/visual";
import { type Browser, expect, type Page } from "@playwright/test";
import {
  downloadOfflineCollection,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";
import { attachPageErrorGuard } from "./page-error-guard";

test.use({
  ignoreHTTPSErrors: true,
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  hasTouch: true,
  isMobile: true,
});

interface SeededLearner {
  readonly credentials: { readonly email: string; readonly password: string };
  readonly deckId: string;
  readonly noteIds: readonly string[];
}

async function seedIsolatedOfflineLearner(
  browser: Browser,
  origin: string,
  offlineAdmin: { readonly email: string; readonly password: string },
  label: string,
  cards: ReadonlyArray<{ readonly front: string; readonly back: string }>,
): Promise<SeededLearner> {
  const adminContext = await browser.newContext({ ignoreHTTPSErrors: true });
  const learnerContext = await browser.newContext({ ignoreHTTPSErrors: true });

  try {
    await signInOfflineUser(adminContext.request, origin, offlineAdmin);
    const credentials = {
      email: `visual-${label}-${crypto.randomUUID()}@openstudy.test`,
      password: "Offline-Visual-Password-123",
    };
    const invited = await postOfflineRequest(
      adminContext.request,
      origin,
      "/api/admin/invitations",
      { email: credentials.email },
    );
    expect(invited.status()).toBe(201);
    const {
      invitation: { token },
    } = (await invited.json()) as { invitation: { token: string } };

    const redeemed = await postOfflineRequest(
      learnerContext.request,
      origin,
      `/api/invitations/${token}`,
      {
        name: "Mobile Learner",
        password: credentials.password,
      },
    );
    expect(redeemed.ok()).toBe(true);

    await signInOfflineUser(learnerContext.request, origin, credentials);

    // Keep Study Day rollover fixed at 04:00 UTC so pinned visual clock 12:00 UTC is invariant.
    const prefsResponse = await learnerContext.request.patch(
      `${origin}/api/collection/preferences`,
      {
        headers: { origin },
        data: {
          timezone: "UTC",
          dayRolloverHour: 4,
          operationId: `visual-rollover-${crypto.randomUUID()}`,
        },
      },
    );
    expect(prefsResponse.status()).toBe(200);

    const overviewResponse = await learnerContext.request.get(`${origin}/api/collection/overview`);
    expect(overviewResponse.ok()).toBe(true);
    const { overview } = (await overviewResponse.json()) as {
      overview: { noteTypes: Array<{ id: string; builtInKind: string | null }> };
    };
    const basicNoteType = overview.noteTypes.find((type) => type.builtInKind === "basic");
    expect(basicNoteType).toBeDefined();
    if (!basicNoteType) {
      throw new Error("Basic Note Type not seeded");
    }

    const deckResponse = await postOfflineRequest(
      learnerContext.request,
      origin,
      "/api/collection/decks",
      {
        name: "Anatomy",
        parentDeckId: null,
      },
    );
    expect(deckResponse.status()).toBe(201);
    const { deckId } = (await deckResponse.json()) as { deckId: string };

    const noteIds: string[] = [];
    for (const card of cards) {
      const noteResponse = await postOfflineRequest(
        learnerContext.request,
        origin,
        "/api/collection/notes",
        {
          noteTypeId: basicNoteType.id,
          deckId,
          fields: { Front: card.front, Back: card.back },
          tags: ["anatomy"],
        },
      );
      expect(noteResponse.status()).toBe(201);
      const { note } = (await noteResponse.json()) as { note: { noteId: string } };
      noteIds.push(note.noteId);
    }

    await postOfflineRequest(learnerContext.request, origin, "/api/auth/sign-out", {});
    await postOfflineRequest(adminContext.request, origin, "/api/auth/sign-out", {});

    return { credentials, deckId, noteIds };
  } finally {
    await Promise.all([adminContext.close(), learnerContext.close()]);
  }
}

async function clearPointerAndFocus(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
}

test.describe("Mobile PWA offline status banners visual regression", () => {
  test("renders phone-viewport offline Active Review with pending-sync status banner", async ({
    browser,
    context,
    page,
    httpsServer: { origin },
    offlineAdmin,
  }) => {
    const guard = attachPageErrorGuard(page);
    await pinVisualClock(page);

    const learner = await seedIsolatedOfflineLearner(browser, origin, offlineAdmin, "pending", [
      { front: "<b>Optic nerve</b> function", back: "Mediates vision (CN II)" },
      { front: "<b>Primary cardiac pacemaker</b>", back: "Sinoatrial (SA) node" },
    ]);

    await signInOfflineUser(context.request, origin, learner.credentials);
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);

    await context.setOffline(true);
    await page.goto(`${origin}/app/study?deckId=${learner.deckId}`);

    const frame = page.frameLocator("iframe");
    await expect(frame.getByText("Optic nerve")).toBeVisible();
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(frame.getByText("Mediates vision (CN II)")).toBeVisible();
    await page.getByRole("button", { name: /^Easy/ }).click();

    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "Saved on device · 1 not yet verified on Instance." }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Sync Hub, 1 Pending Change" })).toBeVisible();
    await expect(page.getByText("1 New · 0 Learning · 0 Due")).toBeVisible();
    await expect(frame.getByText("Primary cardiac pacemaker")).toBeVisible();

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: false } });

    await expect(page).toHaveScreenshot("mobile-offline-study-pending-sync.png");
    guard.assertClean();
  });

  test("renders phone-viewport session-expired offline notice banner on the mobile Decks shell", async ({
    browser,
    context,
    page,
    httpsServer: { origin },
    offlineAdmin,
  }) => {
    const guard = attachPageErrorGuard(page);
    await pinVisualClock(page);

    const learner = await seedIsolatedOfflineLearner(browser, origin, offlineAdmin, "expired", [
      { front: "<b>Optic nerve</b> function", back: "Mediates vision (CN II)" },
      { front: "<b>Primary cardiac pacemaker</b>", back: "Sinoatrial (SA) node" },
    ]);

    await signInOfflineUser(context.request, origin, learner.credentials);
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);

    const initialSessionCheck = page.waitForResponse(
      (response) =>
        response.url() === `${origin}/api/session` &&
        response.request().method() === "GET" &&
        response.ok(),
    );
    await page.goto(`${origin}/app`);
    await initialSessionCheck;
    await expect(page.getByRole("button", { name: "Study Anatomy" })).toBeVisible();

    const expiredBanner = page
      .getByRole("status")
      .filter({ hasText: "Your session expired. Sync is paused; you can keep working offline." });

    await context.clearCookies({ name: /better-auth.*session/ });
    await expect(async () => {
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await expect(expiredBanner).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 10_000 });

    await expect(
      page.getByRole("navigation", { name: "Mobile navigation" }).getByText("Session expired"),
    ).toBeVisible();

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });

    await expect(page).toHaveScreenshot("mobile-decks-session-expired-banner.png");
    guard.assertClean();
  });

  test("renders phone-viewport urgent conflict resolution banner on the mobile Decks shell", async ({
    browser,
    context,
    page,
    httpsServer: { origin },
    offlineAdmin,
  }) => {
    const guard = attachPageErrorGuard(page);
    await pinVisualClock(page);

    const learner = await seedIsolatedOfflineLearner(browser, origin, offlineAdmin, "conflict", [
      { front: "<b>Optic nerve</b> function", back: "Mediates vision (CN II)" },
    ]);
    const noteId = learner.noteIds[0];
    expect(noteId).toBeDefined();

    await signInOfflineUser(context.request, origin, learner.credentials);
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);

    await context.setOffline(true);
    await page.goto(`${origin}/app/decks/${learner.deckId}`);
    await page.locator("summary").filter({ hasText: "Optic nerve" }).click();
    await page.getByRole("button", { name: "Edit Back offline" }).click();
    await page
      .getByRole("textbox", { name: "Back", exact: true })
      .fill("Offline cranial nerve II note");
    await page.getByRole("button", { name: "Save on device" }).click();
    await expect(page.getByText(/1 not yet verified on Instance/)).toBeVisible();

    const onlinePatch = await context.request.patch(`${origin}/api/collection/notes/${noteId}`, {
      headers: { origin },
      data: {
        fields: {
          Front: "<b>Optic nerve</b> function",
          Back: "Instance cranial nerve II note",
        },
      },
    });
    expect(onlinePatch.status()).toBe(200);

    await context.setOffline(false);
    await page.goto(`${origin}/app/sync`);
    const conflicts = page.getByRole("region", { name: "Needs resolution" });
    await expect(conflicts).toContainText("Offline cranial nerve II note");
    await expect(conflicts).toContainText("Instance cranial nerve II note");

    const mobileNav = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(
      mobileNav.getByRole("link", { name: /Sync Hub, 1 Pending Change, needs resolution/ }),
    ).toBeVisible();

    await mobileNav.getByRole("link", { name: "Decks" }).click();
    await expect(page).toHaveURL(`${origin}/app`);

    const urgentBanner = page
      .getByRole("alert")
      .filter({ hasText: "Pending Changes need resolution." });
    await expect(urgentBanner).toBeVisible();
    await expect(urgentBanner.getByRole("link", { name: "Open Sync Hub" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Study Anatomy" })).toBeVisible();

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });

    await expect(page).toHaveScreenshot("mobile-decks-conflict-resolution-banner.png");
    guard.assertClean();
  });
});
