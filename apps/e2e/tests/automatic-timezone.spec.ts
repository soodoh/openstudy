import { type APIRequestContext, type Browser, expect, type Page } from "@playwright/test";
import {
  downloadOfflineCollection,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";
import { attachPageErrorGuard } from "./page-error-guard";

test.use({ ignoreHTTPSErrors: true, offlineServerGroup: "automatic-timezone" });

/**
 * Compute the calendar Study Day (YYYY-MM-DD) for `nowMs` in an IANA timezone and rollover hour.
 * Mirrors `@openstudy/scheduler`'s `getStudyDay` without adding a workspace dependency to `@openstudy/e2e`.
 */
function studyDayFor(nowMs: number, timezone: string, dayRolloverHour: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(nowMs));
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const year = value("year");
  const month = value("month");
  const day = value("day");
  const hour = value("hour");
  const baseUtc = Date.UTC(year, month - 1, day);
  const adjusted = hour < dayRolloverHour ? baseUtc - 86_400_000 : baseUtc;
  return new Date(adjusted).toISOString().slice(0, 10);
}

/**
 * Pick a `dayRolloverHour` (0..23) where `toTz`'s Study Day compares to `fromTz`'s Study Day as
 * requested across a 2-minute buffer starting now, so minute boundaries never flip a test.
 */
function pickRolloverHour(
  fromTz: string,
  toTz: string,
  relation: "ahead" | "same" | "behind",
): number {
  const now = Date.now();
  const check = (t: number, hour: number) => {
    const fromDay = studyDayFor(t, fromTz, hour);
    const toDay = studyDayFor(t, toTz, hour);
    if (relation === "ahead") return toDay > fromDay;
    if (relation === "behind") return toDay < fromDay;
    return toDay === fromDay;
  };
  for (let hour = 0; hour < 24; hour += 1) {
    if (check(now, hour) && check(now + 120_000, hour)) {
      return hour;
    }
  }
  throw new Error(`No stable rollover hour found for ${fromTz} -> ${toTz} (${relation})`);
}

async function createIsolatedUser(
  browser: Browser,
  origin: string,
  offlineAdmin: { readonly email: string; readonly password: string },
  options: {
    readonly label: string;
    readonly timezone: string;
    readonly timezoneAutomatic: boolean;
    readonly dayRolloverHour: number;
  },
) {
  const adminContext = await browser.newContext({ ignoreHTTPSErrors: true });
  const userContext = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await signInOfflineUser(adminContext.request, origin, offlineAdmin);
    const credentials = {
      email: `${options.label}-${crypto.randomUUID().slice(0, 8)}@openstudy.test`,
      password: "Auto-Timezone-Password-123",
    };
    const invited = await postOfflineRequest(
      adminContext.request,
      origin,
      "/api/admin/invitations",
      {
        email: credentials.email,
      },
    );
    expect(invited.status()).toBe(201);
    const {
      invitation: { token },
    } = (await invited.json()) as { invitation: { token: string } };
    const redeemed = await postOfflineRequest(
      userContext.request,
      origin,
      `/api/invitations/${token}`,
      {
        name: options.label,
        password: credentials.password,
        timezone: options.timezone,
        timezoneAutomatic: options.timezoneAutomatic,
      },
    );
    expect(redeemed.ok()).toBe(true);

    const prefs = await userContext.request.patch(`${origin}/api/collection/preferences`, {
      headers: { origin },
      data: {
        timezone: options.timezone,
        timezoneAutomatic: options.timezoneAutomatic,
        dayRolloverHour: options.dayRolloverHour,
        operationId: `e2e-auto-tz-init-${crypto.randomUUID()}`,
      },
    });
    expect(prefs.status()).toBe(200);

    await postOfflineRequest(userContext.request, origin, "/api/auth/sign-out", {});
    await postOfflineRequest(adminContext.request, origin, "/api/auth/sign-out", {});
    return credentials;
  } finally {
    await Promise.all([adminContext.close(), userContext.close()]);
  }
}

async function seedDeckWithCards(
  api: APIRequestContext,
  origin: string,
  deckName: string,
  cards: readonly { readonly front: string; readonly back: string }[],
): Promise<{ readonly deckId: string; readonly cardIds: readonly string[] }> {
  const overviewRes = await api.get(`${origin}/api/collection/overview`);
  expect(overviewRes.ok()).toBe(true);
  const { overview } = (await overviewRes.json()) as {
    overview: { noteTypes: Array<{ id: string; builtInKind: string | null }> };
  };
  const basic = overview.noteTypes.find((type) => type.builtInKind === "basic");
  if (!basic) throw new Error("Basic Note Type not seeded");

  const deckRes = await postOfflineRequest(api, origin, "/api/collection/decks", {
    name: deckName,
    parentDeckId: null,
  });
  expect(deckRes.status()).toBe(201);
  const { deckId } = (await deckRes.json()) as { deckId: string };

  const cardIds: string[] = [];
  for (const card of cards) {
    const noteRes = await postOfflineRequest(api, origin, "/api/collection/notes", {
      noteTypeId: basic.id,
      deckId,
      fields: { Front: card.front, Back: card.back },
      tags: ["auto-tz"],
    });
    expect(noteRes.status()).toBe(201);
    const body = (await noteRes.json()) as {
      note: { generatedCards: Array<{ id: string }> };
    };
    const cardId = body.note.generatedCards[0]?.id;
    if (!cardId) throw new Error("Card not generated");
    cardIds.push(cardId);
  }
  return { deckId, cardIds };
}

async function readCollection(api: APIRequestContext, origin: string) {
  const response = await api.get(`${origin}/api/collection/overview`);
  expect(response.ok()).toBe(true);
  const { overview } = (await response.json()) as {
    overview: {
      studyDay: string;
      collection: {
        timezone: string;
        timezoneAutomatic: boolean;
        dayRolloverHour: number;
      };
    };
  };
  return overview;
}

async function readCardReviewStudyDays(
  api: APIRequestContext,
  origin: string,
  cardId: string,
): Promise<readonly string[]> {
  const response = await api.get(`${origin}/api/study/cards/${cardId}/info`);
  expect(response.ok()).toBe(true);
  const { cardInfo } = (await response.json()) as {
    cardInfo: { reviews: Array<{ studyDay: string }> };
  };
  return cardInfo.reviews.map((review) => review.studyDay);
}

/**
 * Simulate leaving and returning to `page` in headless Chromium (where switching tabs via
 * `bringToFront` keeps every page visible/focused). Drives the real `visibilitychange` hidden ->
 * visible lifecycle that `useAutomaticTimezoneSync` listens to.
 */
async function leaveAndReturnToPage(page: Page): Promise<void> {
  await page.evaluate(() => {
    const original = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    if (original) {
      Object.defineProperty(document, "visibilityState", original);
    } else {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

test("Settings offers Automatic with UTC guidance, applies forward LA -> Tokyo moves while keeping past Review Study Days, stops when fixed, and ignores invalid zones", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const rolloverHour = pickRolloverHour("America/Los_Angeles", "Asia/Tokyo", "ahead");
  const laStudyDay = studyDayFor(Date.now(), "America/Los_Angeles", rolloverHour);
  const credentials = await createIsolatedUser(browser, origin, offlineAdmin, {
    label: "auto-forward",
    timezone: "America/Los_Angeles",
    timezoneAutomatic: true,
    dayRolloverHour: rolloverHour,
  });

  // 1. Seed and rate a Card in Los Angeles, verify Settings copy for Automatic + UTC browsers.
  const laContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    timezoneId: "America/Los_Angeles",
  });
  const laPage = await laContext.newPage();
  const laGuard = attachPageErrorGuard(laPage);
  let cardId = "";
  try {
    await signInOfflineUser(laContext.request, origin, credentials);
    const seeded = await seedDeckWithCards(laContext.request, origin, "Travel Forward", [
      { front: "LA question", back: "LA answer" },
    ]);
    cardId = seeded.cardIds[0] ?? "";

    const rateRes = await postOfflineRequest(laContext.request, origin, "/api/study/rate", {
      cardId,
      deckId: seeded.deckId,
      rating: 4,
      durationMs: 1500,
    });
    expect(rateRes.status()).toBe(201);
    expect(await readCardReviewStudyDays(laContext.request, origin, cardId)).toEqual([laStudyDay]);

    await laPage.goto(`${origin}/app/settings`);
    await expect(laPage.getByRole("radio", { name: "Automatic" })).toBeChecked();
    await expect(laPage.getByText("Zone in use: America/Los_Angeles.")).toBeVisible();
    await expect(laPage.getByText(/always report UTC/i)).toBeVisible();
    laGuard.assertClean();
  } finally {
    await laContext.close();
  }

  // 2. Open the app in Tokyo -> moves Study Day forward immediately, notifies User briefly,
  //    and preserves the earlier Review's stamped Los Angeles Study Day (ADR-0014).
  const tokyoContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    timezoneId: "Asia/Tokyo",
  });
  const tokyoPage = await tokyoContext.newPage();
  const tokyoGuard = attachPageErrorGuard(tokyoPage);
  try {
    await signInOfflineUser(tokyoContext.request, origin, credentials);
    await tokyoPage.goto(`${origin}/app`);
    await expect(tokyoPage.getByTestId("automatic-timezone-notice")).toContainText(
      "Time zone updated to Asia/Tokyo.",
    );

    const afterMove = await readCollection(tokyoContext.request, origin);
    expect(afterMove.collection.timezone).toBe("Asia/Tokyo");
    expect(afterMove.collection.timezoneAutomatic).toBe(true);
    expect(await readCardReviewStudyDays(tokyoContext.request, origin, cardId)).toEqual([
      laStudyDay,
    ]);

    // 3. Switch to a fixed time zone in Settings -> stops automatic changes even when ahead.
    await tokyoPage.goto(`${origin}/app/settings`);
    await expect(tokyoPage.getByText("Zone in use: Asia/Tokyo.")).toBeVisible();
    await tokyoPage.getByRole("radio", { name: "Fixed time zone" }).check();
    await tokyoPage.getByLabel("Timezone (IANA)").fill("America/New_York");
    await tokyoPage.getByRole("button", { name: "Save Study Day settings" }).click();
    await expect(tokyoPage.getByTestId("study-day-settings-status")).toContainText(
      "America/New_York",
    );

    // Reopen in Tokyo: fixed zone MUST NOT change.
    await tokyoPage.goto(`${origin}/app`);
    await expect(tokyoPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(tokyoPage.getByTestId("automatic-timezone-notice")).toHaveCount(0);
    expect((await readCollection(tokyoContext.request, origin)).collection).toMatchObject({
      timezone: "America/New_York",
      timezoneAutomatic: false,
    });
    tokyoGuard.assertClean();
  } finally {
    await tokyoContext.close();
  }

  // 4. Re-enable Automatic and open in a browser reporting an invalid zone -> changes nothing.
  const invalidContext = await browser.newContext({ ignoreHTTPSErrors: true });
  const invalidPage = await invalidContext.newPage();
  const invalidGuard = attachPageErrorGuard(invalidPage);
  try {
    await invalidPage.addInitScript(() => {
      const original = Intl.DateTimeFormat.prototype.resolvedOptions;
      Intl.DateTimeFormat.prototype.resolvedOptions = function () {
        return { ...original.call(this), timeZone: "Etc/Unknown" };
      };
    });
    await signInOfflineUser(invalidContext.request, origin, credentials);
    const reEnable = await invalidContext.request.patch(`${origin}/api/collection/preferences`, {
      headers: { origin },
      data: {
        timezone: "America/New_York",
        timezoneAutomatic: true,
        operationId: `e2e-auto-re-enable-${crypto.randomUUID()}`,
      },
    });
    expect(reEnable.status()).toBe(200);

    await invalidPage.goto(`${origin}/app`);
    await expect(invalidPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(invalidPage.getByTestId("automatic-timezone-notice")).toHaveCount(0);
    expect((await readCollection(invalidContext.request, origin)).collection.timezone).toBe(
      "America/New_York",
    );
    invalidGuard.assertClean();
  } finally {
    await invalidContext.close();
  }
});

test("waits when a zone change would move the Study Day backwards (Tokyo -> LA and NY -> LA just after rollover) and applies once caught up", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  // 1. Tokyo -> Los Angeles while Los Angeles is on the previous Study Day.
  const tokyoBehindRollover = pickRolloverHour("Asia/Tokyo", "America/Los_Angeles", "behind");
  const tokyoSameRollover = pickRolloverHour("Asia/Tokyo", "America/Los_Angeles", "same");
  const credentials = await createIsolatedUser(browser, origin, offlineAdmin, {
    label: "auto-backward",
    timezone: "Asia/Tokyo",
    timezoneAutomatic: true,
    dayRolloverHour: tokyoBehindRollover,
  });

  const laContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    timezoneId: "America/Los_Angeles",
  });
  const page = await laContext.newPage();
  const guard = attachPageErrorGuard(page);
  try {
    await signInOfflineUser(laContext.request, origin, credentials);
    await page.goto(`${origin}/app`);
    await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(page.getByTestId("automatic-timezone-notice")).toHaveCount(0);
    expect((await readCollection(laContext.request, origin)).collection.timezone).toBe(
      "Asia/Tokyo",
    );

    await page.goto(`${origin}/app/settings`);
    await expect(
      page.getByText("Zone in use: Asia/Tokyo (waiting for America/Los_Angeles to catch up)."),
    ).toBeVisible();

    // Once Los Angeles catches up to Tokyo's Study Day, returning to the app applies the change.
    const catchUpTokyo = await laContext.request.patch(`${origin}/api/collection/preferences`, {
      headers: { origin },
      data: {
        dayRolloverHour: tokyoSameRollover,
        operationId: `e2e-catchup-tokyo-${crypto.randomUUID()}`,
      },
    });
    expect(catchUpTokyo.status()).toBe(200);

    await leaveAndReturnToPage(page);
    await expect(page.getByTestId("automatic-timezone-notice")).toContainText(
      "Time zone updated to America/Los_Angeles.",
    );
    expect((await readCollection(laContext.request, origin)).collection.timezone).toBe(
      "America/Los_Angeles",
    );

    // 2. New York -> Los Angeles just after rollover (NY rolled over, LA still on yesterday).
    const nyBehindRollover = pickRolloverHour("America/New_York", "America/Los_Angeles", "behind");
    const nySameRollover = pickRolloverHour("America/New_York", "America/Los_Angeles", "same");
    const pinNy = await laContext.request.patch(`${origin}/api/collection/preferences`, {
      headers: { origin },
      data: {
        timezone: "America/New_York",
        timezoneAutomatic: true,
        dayRolloverHour: nyBehindRollover,
        operationId: `e2e-ny-rollover-${crypto.randomUUID()}`,
      },
    });
    expect(pinNy.status()).toBe(200);

    await page.goto(`${origin}/app/settings`);
    await expect(page.getByTestId("automatic-timezone-notice")).toHaveCount(0);
    await expect(
      page.getByText(
        "Zone in use: America/New_York (waiting for America/Los_Angeles to catch up).",
      ),
    ).toBeVisible();
    expect((await readCollection(laContext.request, origin)).collection.timezone).toBe(
      "America/New_York",
    );

    // Once Los Angeles crosses rollover too, returning to the app switches to Los Angeles.
    const catchUpNy = await laContext.request.patch(`${origin}/api/collection/preferences`, {
      headers: { origin },
      data: {
        dayRolloverHour: nySameRollover,
        operationId: `e2e-catchup-ny-${crypto.randomUUID()}`,
      },
    });
    expect(catchUpNy.status()).toBe(200);

    await leaveAndReturnToPage(page);
    await expect(page.getByTestId("automatic-timezone-notice")).toContainText(
      "Time zone updated to America/Los_Angeles.",
    );
    expect((await readCollection(laContext.request, origin)).collection.timezone).toBe(
      "America/Los_Angeles",
    );
    guard.assertClean();
  } finally {
    await laContext.close();
  }
});

test("nothing changes during an active study session and the automatic zone update applies once it ends", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const rolloverHour = pickRolloverHour("America/Los_Angeles", "Asia/Tokyo", "ahead");
  const laStudyDay = studyDayFor(Date.now(), "America/Los_Angeles", rolloverHour);
  const credentials = await createIsolatedUser(browser, origin, offlineAdmin, {
    label: "auto-session",
    timezone: "America/Los_Angeles",
    timezoneAutomatic: true,
    dayRolloverHour: rolloverHour,
  });

  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const guard = attachPageErrorGuard(page);
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" });
    await signInOfflineUser(context.request, origin, credentials);
    const { deckId, cardIds } = await seedDeckWithCards(context.request, origin, "Session Defer", [
      { front: "Study session prompt", back: "Study session answer" },
    ]);
    const cardId = cardIds[0] ?? "";

    await page.goto(`${origin}/app/study?deckId=${encodeURIComponent(deckId)}`);
    await expect(page.frameLocator("iframe").getByText("Study session prompt")).toBeVisible();

    // Device timezone changes to Tokyo and User returns to the tab mid-session.
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "" });
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Tokyo" });
    await leaveAndReturnToPage(page);

    // Must NOT update during the study session.
    await expect(page.getByTestId("automatic-timezone-notice")).toHaveCount(0);
    expect((await readCollection(context.request, origin)).collection.timezone).toBe(
      "America/Los_Angeles",
    );

    // Finish the study session -> Review keeps Los Angeles Study Day, then zone updates to Tokyo.
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();

    await expect(page.getByTestId("automatic-timezone-notice")).toContainText(
      "Time zone updated to Asia/Tokyo.",
    );
    expect((await readCollection(context.request, origin)).collection.timezone).toBe("Asia/Tokyo");
    expect(await readCardReviewStudyDays(context.request, origin, cardId)).toEqual([laStudyDay]);
    guard.assertClean();
  } finally {
    await context.close();
  }
});

test("two devices in different zones do not switch back and forth until the User returns to the other device", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  // Choose a rollover where LA and Tokyo share the same Study Day so both directions are eligible
  // whenever a device is actively used — isolating the "device in use wins" guarantee.
  const rolloverHour = pickRolloverHour("America/Los_Angeles", "Asia/Tokyo", "same");
  const credentials = await createIsolatedUser(browser, origin, offlineAdmin, {
    label: "auto-two-devices",
    timezone: "America/Los_Angeles",
    timezoneAutomatic: true,
    dayRolloverHour: rolloverHour,
  });

  const laContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    timezoneId: "America/Los_Angeles",
  });
  const tokyoContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    timezoneId: "Asia/Tokyo",
  });
  const laPage = await laContext.newPage();
  const tokyoPage = await tokyoContext.newPage();
  const laGuard = attachPageErrorGuard(laPage);
  const tokyoGuard = attachPageErrorGuard(tokyoPage);

  let laPrefsPatches = 0;
  let tokyoPrefsPatches = 0;
  laPage.on("request", (req) => {
    if (req.method() === "PATCH" && new URL(req.url()).pathname === "/api/collection/preferences") {
      laPrefsPatches += 1;
    }
  });
  tokyoPage.on("request", (req) => {
    if (req.method() === "PATCH" && new URL(req.url()).pathname === "/api/collection/preferences") {
      tokyoPrefsPatches += 1;
    }
  });

  try {
    await signInOfflineUser(laContext.request, origin, credentials);
    await signInOfflineUser(tokyoContext.request, origin, credentials);

    // 1. Device A (LA) opens first.
    await laPage.goto(`${origin}/app`);
    await expect(laPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    expect(laPrefsPatches).toBe(0);

    // 2. Device B (Tokyo) opens -> takes over Collection timezone.
    await tokyoPage.goto(`${origin}/app`);
    await expect(tokyoPage.getByTestId("automatic-timezone-notice")).toContainText(
      "Time zone updated to Asia/Tokyo.",
    );
    expect(tokyoPrefsPatches).toBe(1);

    // 3. Untouched Device A must NOT switch it back.
    await expect
      .poll(async () => (await readCollection(tokyoContext.request, origin)).collection.timezone)
      .toBe("Asia/Tokyo");
    expect(laPrefsPatches).toBe(0);

    // 4. User actively returns to Device A -> Device A takes over; untouched Device B stays quiet.
    await leaveAndReturnToPage(laPage);
    await expect(laPage.getByTestId("automatic-timezone-notice")).toContainText(
      "Time zone updated to America/Los_Angeles.",
    );
    expect(laPrefsPatches).toBe(1);
    expect((await readCollection(laContext.request, origin)).collection.timezone).toBe(
      "America/Los_Angeles",
    );
    expect(tokyoPrefsPatches).toBe(1);
    laGuard.assertClean();
    tokyoGuard.assertClean();
  } finally {
    await Promise.all([laContext.close(), tokyoContext.close()]);
  }
});

test("an offline automatic zone change syncs once on reconnect without holding or conflicting with ratings before or after it", async ({
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const rolloverHour = pickRolloverHour("America/Los_Angeles", "Asia/Tokyo", "ahead");
  const laStudyDay = studyDayFor(Date.now(), "America/Los_Angeles", rolloverHour);
  const tokyoStudyDay = studyDayFor(Date.now(), "Asia/Tokyo", rolloverHour);
  const credentials = await createIsolatedUser(browser, origin, offlineAdmin, {
    label: "auto-offline",
    timezone: "America/Los_Angeles",
    timezoneAutomatic: true,
    dayRolloverHour: rolloverHour,
  });

  const device = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await device.newPage();
  const guard = attachPageErrorGuard(page);
  const cdp = await device.newCDPSession(page);
  try {
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" });
    await signInOfflineUser(device.request, origin, credentials);
    const { deckId, cardIds } = await seedDeckWithCards(device.request, origin, "Offline Travel", [
      { front: "Before flight prompt", back: "Before flight answer" },
      { front: "After flight prompt", back: "After flight answer" },
    ]);
    const cardBefore = cardIds[0] ?? "";
    const cardAfter = cardIds[1] ?? "";

    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await device.setOffline(true);

    // 1. Rate the first Card offline in Los Angeles.
    await page.goto(`${origin}/app/study?deckId=${encodeURIComponent(deckId)}`);
    await expect(page.frameLocator("iframe").getByText("Before flight prompt")).toBeVisible();
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await expect(page.frameLocator("iframe").getByText("After flight prompt")).toBeVisible();

    // 2. Exit study, travel to Tokyo, and return to the offline app -> queues automatic change.
    await page.getByRole("link", { name: "Decks", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "" });
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Tokyo" });
    await leaveAndReturnToPage(page);
    await expect(page.getByTestId("automatic-timezone-notice")).toContainText(
      "Time zone updated to Asia/Tokyo.",
    );

    // Offline Settings reflects the automatic zone in use right away.
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("radio", { name: "Automatic" })).toBeChecked();
    await expect(page.getByText("Zone in use: Asia/Tokyo.")).toBeVisible();

    // 3. Rate the second Card offline in Tokyo.
    await page.goto(`${origin}/app/study?deckId=${encodeURIComponent(deckId)}`);
    await expect(page.frameLocator("iframe").getByText("After flight prompt")).toBeVisible();
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await expect(page.getByText("All caught up")).toBeVisible();

    // 4. Reconnect and sync once: ratingBefore, automatic timezone change, and ratingAfter all verify
    //    without sending a duplicate online preferences PATCH.
    let reconnectPreferencePatches = 0;
    page.on("request", (req) => {
      if (
        req.method() === "PATCH" &&
        new URL(req.url()).pathname === "/api/collection/preferences"
      ) {
        reconnectPreferencePatches += 1;
      }
    });
    await device.setOffline(false);
    await page.goto(`${origin}/app/sync`);
    await page.getByRole("button", { name: "Sync now" }).click();

    const conflicts = page.getByRole("region", { name: "Needs resolution" });
    const verified = page.getByRole("region", { name: "Verified on Instance" });
    await expect(conflicts.getByText("No conflicts")).toBeVisible();
    await expect(verified.getByText("Update time zone automatically")).toHaveCount(1);
    await expect(verified.getByText("Rate Card")).toHaveCount(2);
    expect(reconnectPreferencePatches).toBe(0);

    // Canonical Collection updated to Tokyo; each Review kept its recorded Study Day (ADR-0014).
    const canonical = await readCollection(device.request, origin);
    expect(canonical.collection).toMatchObject({
      timezone: "Asia/Tokyo",
      timezoneAutomatic: true,
    });
    expect(await readCardReviewStudyDays(device.request, origin, cardBefore)).toEqual([laStudyDay]);
    expect(await readCardReviewStudyDays(device.request, origin, cardAfter)).toEqual([
      tokyoStudyDay,
    ]);
    guard.assertClean();
  } finally {
    await device.close();
  }
});
