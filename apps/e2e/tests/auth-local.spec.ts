import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { chooseTimezone } from "./study-day-rollover";

/** Creates the first local Admin with the host-only CLI. */
function createLocalAdmin(
  server: ManagedHttpsOpenStudyServer,
  admin: { readonly email: string; readonly name: string; readonly adminPassword: string },
): void {
  const { exitCode } = Bun.spawnSync(
    [
      "bun",
      server.adminScriptPath,
      "create-local-admin",
      "--email",
      admin.email,
      "--name",
      admin.name,
      "--password-stdin",
    ],
    {
      env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
      stdin: Buffer.from(`${admin.adminPassword}\n`),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  expect(exitCode).toBe(0);
}

test.describe("local invite-only auth E2E", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("bootstraps local Admin via host CLI, signs in with Secure HttpOnly cookie, redeems single-use invite, blocks reuse, and signs out cleanly", async ({
    browser,
  }) => {
    // 1. Unauthenticated access to protected /app redirects to /sign-in and /api/session returns 401
    const anonContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const anonPage = await anonContext.newPage();
    await anonPage.goto(`${server.origin}/app`);
    await expect(anonPage).toHaveURL(`${server.origin}/sign-in`);

    const anonSessionRes = await anonContext.request.get(`${server.origin}/api/session`);
    expect(anonSessionRes.status()).toBe(401);

    // Public signup endpoint MUST be blocked
    const publicSignup = await anonContext.request.post(`${server.origin}/api/auth/sign-up/email`, {
      data: {
        email: "public@example.com",
        password: "public-signup-attempt-123",
        name: "Public User",
      },
      headers: { origin: server.origin },
    });
    expect(publicSignup.status()).toBe(403);
    await anonContext.close();

    // 2. Host-only CLI creates the initial local Admin
    const adminPassword = "e2e-local-admin-password-001";
    createLocalAdmin(server, { email: "admin@openstudy.test", name: "E2E Admin", adminPassword });

    // 3. Admin signs in via /sign-in browser route
    const adminContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const adminPage = await adminContext.newPage();
    await adminPage.goto(`${server.origin}/sign-in`);
    await expect(adminPage.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await adminPage.getByLabel("Email").fill("admin@openstudy.test");
    await adminPage.getByLabel("Password").fill(adminPassword);
    await adminPage.getByRole("button", { name: "Sign in" }).click();

    await expect(adminPage).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(adminPage);
    await expect(adminPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(adminPage.getByRole("button", { name: /User menu for E2E Admin/i })).toBeVisible();

    await adminPage.goto(`${server.origin}/`);
    await expect(adminPage).toHaveURL(`${server.origin}/app`);

    await adminPage.goto(`${server.origin}/app/settings`);
    await expect(adminPage.getByTestId("authenticated-user-role")).toHaveText("admin");

    // Verify Secure + HttpOnly cookie flags in Chromium
    const adminCookies = await adminContext.cookies(server.origin);
    const sessionCookie = adminCookies.find((c) => c.name.includes("session_token"));
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.secure).toBe(true);

    // 4. Admin creates an expiring single-use invitation
    const inviteRes = await adminContext.request.post(`${server.origin}/api/invitations`, {
      data: { email: "invited@openstudy.test", expiresInHours: 24 },
      headers: { origin: server.origin },
    });
    expect(inviteRes.status()).toBe(201);
    const invitePayload = (await inviteRes.json()) as {
      invitation: { invitePath: string; token: string };
    };
    const inviteUrl = `${server.origin}${invitePayload.invitation.invitePath}`;
    await adminContext.close();

    // 5. Invited user redeems invitation in a fresh browser context
    const learnerContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      timezoneId: "Asia/Tokyo",
    });
    const learnerPage = await learnerContext.newPage();
    await learnerPage.goto(inviteUrl);
    await expect(learnerPage.getByRole("heading", { name: "Accept invitation" })).toBeVisible();
    // The invitation preselects the browser's time zone, and the User can change it.
    await expect(learnerPage.getByLabel("Timezone (IANA)")).toHaveValue("Asia/Tokyo");

    // On a slow connection, the server-rendered form is filled in before its scripts arrive.
    const formFilled = Promise.withResolvers<void>();
    await learnerPage.route("**/assets/*.js", async (route) => {
      await formFilled.promise;
      await route.continue();
    });
    await learnerPage.goto(inviteUrl, { waitUntil: "commit" });
    await learnerPage.getByLabel("Display name").fill("Invited Learner");
    await learnerPage
      .getByLabel("Password (minimum 12 characters)")
      .fill("learner-e2e-password-123");
    await learnerPage.getByLabel("Confirm password").fill("learner-e2e-password-123");
    await learnerPage.getByLabel("Timezone (IANA)").fill("Asia/Seoul");
    formFilled.resolve();
    // The browser's own time zone list replaces the short server-rendered one after hydration.
    await expect(learnerPage.locator('option[value="Pacific/Chatham"]')).toBeAttached();
    await expect(learnerPage.getByLabel("Display name")).toHaveValue("Invited Learner");
    await expect(learnerPage.getByLabel("Timezone (IANA)")).toHaveValue("Asia/Seoul");
    await learnerPage.getByRole("button", { name: "Set password & sign in" }).click();

    await expect(learnerPage).toHaveURL(`${server.origin}/app`);
    await expect(learnerPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(
      learnerPage.getByRole("button", { name: /User menu for Invited Learner/i }),
    ).toBeVisible();

    await learnerPage.goto(`${server.origin}/app/settings`);
    await expect(learnerPage.getByLabel("Timezone (IANA)")).toHaveValue("Asia/Seoul");

    // Redeeming invitation MUST NOT mark mailbox verified
    const learnerSessionRes = await learnerContext.request.get(`${server.origin}/api/session`);
    expect(learnerSessionRes.status()).toBe(200);
    const learnerSession = (await learnerSessionRes.json()) as {
      user: { emailVerified: boolean; role: string };
    };
    expect(learnerSession.user.emailVerified).toBe(false);
    expect(learnerSession.user.role).toBe("user");

    // 6. Reusing the same invitation link MUST be rejected
    const reuseContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const reusePage = await reuseContext.newPage();
    await reusePage.goto(inviteUrl);
    await expect(reusePage.getByRole("heading", { name: "Invitation unavailable" })).toBeVisible();
    await expect(reusePage.getByRole("alert")).toContainText("already been redeemed");
    await reuseContext.close();

    // 7. Sign out via footer User menu ends OpenStudy session and protects /app again
    await learnerPage.getByRole("button", { name: /User menu for Invited Learner/i }).click();
    await learnerPage.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(learnerPage).toHaveURL(`${server.origin}/sign-in`);

    await learnerPage.goto(`${server.origin}/app`);
    await expect(learnerPage).toHaveURL(`${server.origin}/sign-in`);
    const postSignOutApi = await learnerContext.request.get(`${server.origin}/api/session`);
    expect(postSignOutApi.status()).toBe(401);
    await learnerContext.close();
  });
});

test.describe("first local Admin time zone", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("the first sign-in asks for a time zone before anything can be studied, and never again", async ({
    browser,
  }) => {
    const adminPassword = "e2e-timezone-admin-password";
    createLocalAdmin(server, { email: "tz@openstudy.test", name: "TZ Admin", adminPassword });

    async function signIn(timezoneId: string) {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, timezoneId });
      const page = await context.newPage();
      await page.goto(`${server.origin}/sign-in`);
      await page.getByLabel("Email").fill("tz@openstudy.test");
      await page.getByLabel("Password").fill(adminPassword);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      return page;
    }

    const page = await signIn("America/Los_Angeles");
    const choice = page.getByLabel("Timezone (IANA)");
    await expect(choice).toHaveValue("America/Los_Angeles");
    // No route under /app shows anything else until a time zone is saved.
    await page.goto(`${server.origin}/app/study`);
    await expect(page.getByRole("heading", { name: "Choose your time zone" })).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await expect(page).toHaveTitle("Choose your time zone · OpenStudy");
    // Someone signed in as the wrong User can leave without choosing for them.
    await expect(page.getByText("Signed in as tz@openstudy.test")).toBeVisible();
    const wrongUser = await signIn("Europe/Paris");
    await wrongUser.getByRole("link", { name: "Sign out" }).click();
    await expect(wrongUser).toHaveURL(`${server.origin}/sign-in`);
    await wrongUser.context().close();
    await expect(choice).toHaveValue("America/Los_Angeles");
    // A second device is left on the same question.
    const otherDevice = await signIn("Asia/Tokyo");
    await expect(otherDevice.getByLabel("Timezone (IANA)")).toHaveValue("Asia/Tokyo");

    await choice.fill("Not/A_Zone");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("alert")).toContainText("Invalid IANA timezone");
    await chooseTimezone(page, "UTC");
    await page.goto(`${server.origin}/app`);
    await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(page).toHaveTitle("Decks · OpenStudy");

    // The late answer opens the app without replacing the saved choice.
    await otherDevice.getByRole("button", { name: "Continue" }).click();
    await expect(otherDevice.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(otherDevice).toHaveTitle("Decks · OpenStudy");
    await otherDevice.goto(`${server.origin}/app/settings`);
    await expect(otherDevice.getByLabel("Timezone (IANA)")).toHaveValue("UTC");

    // Nor does a later sign-in from another time zone ask or change it.
    const later = await signIn("Europe/Paris");
    await expect(later.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await later.goto(`${server.origin}/app/settings`);
    await expect(later.getByLabel("Timezone (IANA)")).toHaveValue("UTC");
    for (const opened of [page, otherDevice, later]) await opened.context().close();
  });
});
