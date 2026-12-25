import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { type SmtpTestStub, startSmtpTestStub } from "../scripts/smtp-test-stub";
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

/** Submits a route's SSR form before client scripts arrive and asserts a native POST with no query string. */
async function expectPreHydrationPostSubmit(
  browser: Browser,
  options: {
    readonly url: string;
    readonly heading: string;
    readonly fill: (page: Page) => Promise<void>;
    readonly submitName: string;
  },
): Promise<void> {
  const expectedPathname = new URL(options.url).pathname;
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const releaseScripts = Promise.withResolvers<void>();
  await page.route("**/assets/*.js", async (route) => {
    await releaseScripts.promise;
    await route.continue();
  });
  try {
    await page.goto(options.url, { waitUntil: "commit" });
    await expect(page.getByRole("heading", { name: options.heading })).toBeVisible();
    await options.fill(page);
    const nativeSubmit = page.waitForRequest(
      (request) =>
        request.isNavigationRequest() && new URL(request.url()).pathname === expectedPathname,
    );
    await page.getByRole("button", { name: options.submitName }).click();
    const submitRequest = await nativeSubmit;
    expect(submitRequest.method()).toBe("POST");
    expect(new URL(submitRequest.url()).search).toBe("");
  } finally {
    releaseScripts.resolve();
    await context.close();
  }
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

    // 3. Submitting /sign-in before hydration must use POST so credentials never leak into the URL.
    await expectPreHydrationPostSubmit(browser, {
      url: `${server.origin}/sign-in`,
      heading: "Sign in",
      fill: async (page) => {
        await page.getByLabel("Email").fill("prehydrate@openstudy.test");
        await page.getByLabel("Password").fill("secret-prehydration-password");
      },
      submitName: "Sign in",
    });

    // Admin signs in via /sign-in browser route, including values entered before scripts arrive
    const adminContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const adminPage = await adminContext.newPage();
    const signInFormFilled = Promise.withResolvers<void>();
    await adminPage.route("**/assets/*.js", async (route) => {
      await signInFormFilled.promise;
      await route.continue();
    });
    await adminPage.goto(`${server.origin}/sign-in`, { waitUntil: "commit" });
    await expect(adminPage.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await adminPage.getByLabel("Email").fill("admin@openstudy.test");
    await adminPage.getByLabel("Password").fill(adminPassword);
    signInFormFilled.resolve();
    await adminPage.waitForLoadState("load");
    await adminPage.unroute("**/assets/*.js");
    await adminPage.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(adminPage.getByLabel("Email")).toHaveValue("admin@openstudy.test");
    await expect(adminPage.getByLabel("Password")).toHaveValue(adminPassword);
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

    // 5. Submitting /invite/$token before hydration must use POST so passwords never leak into the URL.
    await expectPreHydrationPostSubmit(browser, {
      url: inviteUrl,
      heading: "Accept invitation",
      fill: async (page) => {
        await page.getByLabel("Display name").fill("Prehydrate Learner");
        await page
          .getByLabel("Password (minimum 12 characters)")
          .fill("secret-prehydration-password");
        await page.getByLabel("Confirm password").fill("secret-prehydration-password");
      },
      submitName: "Set password & sign in",
    });

    // Invited user redeems invitation in a fresh browser context
    const learnerContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      timezoneId: "Asia/Tokyo",
    });
    const learnerPage = await learnerContext.newPage();
    await learnerPage.goto(inviteUrl);
    await expect(learnerPage.getByRole("heading", { name: "Accept invitation" })).toBeVisible();
    // The invitation preselects Automatic with the browser's detected time zone, and the User can
    // switch to a fixed zone.
    await expect(learnerPage.getByRole("radio", { name: "Automatic" })).toBeChecked();
    await expect(learnerPage.getByText("detected: Asia/Tokyo")).toBeVisible();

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
    await learnerPage.getByRole("radio", { name: "Fixed time zone" }).check();
    formFilled.resolve();
    // Pre-hydration mode selection survives hydration and mounts the full browser time zone list.
    await expect(learnerPage.getByRole("radio", { name: "Fixed time zone" })).toBeChecked();
    await expect(learnerPage.locator('option[value="Pacific/Chatham"]')).toBeAttached();
    await expect(learnerPage.getByLabel("Display name")).toHaveValue("Invited Learner");
    await learnerPage.getByLabel("Timezone (IANA)").fill("Asia/Seoul");
    await expect(learnerPage.getByLabel("Timezone (IANA)")).toHaveValue("Asia/Seoul");
    await learnerPage.getByRole("button", { name: "Set password & sign in" }).click();

    await expect(learnerPage).toHaveURL(`${server.origin}/app`);
    await expect(learnerPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(
      learnerPage.getByRole("button", { name: /User menu for Invited Learner/i }),
    ).toBeVisible();

    await learnerPage.goto(`${server.origin}/app/settings`);
    await expect(learnerPage.getByRole("radio", { name: "Fixed time zone" })).toBeChecked();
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
    await expect(page.getByRole("radio", { name: "Automatic" })).toBeChecked();
    await expect(page.getByText("detected: America/Los_Angeles")).toBeVisible();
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
    await expect(page.getByRole("radio", { name: "Automatic" })).toBeChecked();
    await expect(page.getByText("detected: America/Los_Angeles")).toBeVisible();
    // A second device is left on the same question.
    const otherDevice = await signIn("Asia/Tokyo");
    await expect(otherDevice.getByRole("radio", { name: "Automatic" })).toBeChecked();
    await expect(otherDevice.getByText("detected: Asia/Tokyo")).toBeVisible();

    await page.getByRole("radio", { name: "Fixed time zone" }).check();
    await page.getByLabel("Timezone (IANA)").fill("Not/A_Zone");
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
    await expect(otherDevice.getByRole("radio", { name: "Fixed time zone" })).toBeChecked();
    await expect(otherDevice.getByLabel("Timezone (IANA)")).toHaveValue("UTC");

    // Nor does a later sign-in from another time zone ask or change a fixed zone.
    const later = await signIn("Europe/Paris");
    await expect(later.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await later.goto(`${server.origin}/app/settings`);
    await expect(later.getByRole("radio", { name: "Fixed time zone" })).toBeChecked();
    await expect(later.getByLabel("Timezone (IANA)")).toHaveValue("UTC");
    for (const opened of [page, otherDevice, later]) await opened.context().close();
  });
});

/** Navigates to `/reset-password` with JS assets held until pre-hydration inputs are filled. */
async function fillResetPasswordBeforeHydration(
  page: Page,
  url: string,
  fillBeforeHydration: () => Promise<void>,
): Promise<void> {
  const filled = Promise.withResolvers<void>();
  await page.route("**/assets/*.js", async (route) => {
    await filled.promise;
    await route.continue();
  });
  try {
    await page.goto(url, { waitUntil: "commit" });
    await expect(page.getByRole("heading", { name: "Reset password" })).toBeVisible();
    await fillBeforeHydration();
    filled.resolve();
    await page.waitForLoadState("load");
  } finally {
    filled.resolve();
    await page.unroute("**/assets/*.js");
  }
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

test.describe("local email verification and SMTP password reset E2E", () => {
  let smtp: SmtpTestStub;
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    smtp = await startSmtpTestStub();
    server = await startHttpsOpenStudyServer({
      mode: "local",
      smtp: {
        host: smtp.host,
        port: smtp.port,
        from: smtp.from,
        tlsMode: "none",
      },
    });
  });

  test.afterAll(async () => {
    await server?.stop();
    await smtp?.stop();
  });

  test("goes from invitation through Settings email verification (surfacing SMTP failure) to emailed password reset without mutating email_verified in SQLite", async ({
    browser,
  }) => {
    // 1. Bootstrap local Admin via host CLI and invite a learner
    const adminPassword = "e2e-smtp-admin-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "admin-smtp@openstudy.test",
        "--name",
        "SMTP Admin",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${adminPassword}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrapProc.exitCode).toBe(0);

    const adminContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const adminPage = await adminContext.newPage();
    await adminPage.goto(`${server.origin}/sign-in`);
    await adminPage.getByLabel("Email").fill("admin-smtp@openstudy.test");
    await adminPage.getByLabel("Password").fill(adminPassword);
    await adminPage.getByRole("button", { name: "Sign in" }).click();
    await expect(adminPage).toHaveURL(`${server.origin}/app`);

    const inviteRes = await adminContext.request.post(`${server.origin}/api/invitations`, {
      data: { email: "verified-learner@openstudy.test", expiresInHours: 24 },
      headers: { origin: server.origin },
    });
    expect(inviteRes.status()).toBe(201);
    const { invitation } = (await inviteRes.json()) as {
      invitation: { inviteUrl: string };
    };
    await adminContext.close();

    // 2. Redeem invitation as the learner (starts unverified)
    const learnerContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const learnerPage = await learnerContext.newPage();
    await learnerPage.goto(invitation.inviteUrl);
    await learnerPage.getByLabel("Display name").fill("Verified Learner");
    await learnerPage
      .getByLabel("Password (minimum 12 characters)")
      .fill("learner-initial-password-123");
    await learnerPage.getByLabel("Confirm password").fill("learner-initial-password-123");
    await learnerPage.getByRole("button", { name: "Set password & sign in" }).click();
    await expect(learnerPage).toHaveURL(`${server.origin}/app`);

    // 3. Before verification, password reset stays neutral and sends NO email
    const resetProbeContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const resetProbePage = await resetProbeContext.newPage();
    await resetProbePage.goto(`${server.origin}/reset-password`);
    await resetProbePage.getByLabel("Email").fill("verified-learner@openstudy.test");
    await resetProbePage.getByRole("button", { name: "Send reset link" }).click();
    await expect(resetProbePage.getByRole("status")).toContainText(
      "If an active User with a verified email exists, a password reset link has been sent.",
    );
    expect(smtp.messages).toHaveLength(0);
    await resetProbeContext.close();

    // 4. Settings shows Unverified; a send failure is shown to the signed-in User
    await learnerPage.goto(`${server.origin}/app/settings`);
    await expect(learnerPage.getByTestId("email-verification-status")).toHaveText("Unverified");

    smtp.setRejectNextSend(true);
    await learnerPage.getByRole("button", { name: "Send verification email" }).click();
    await expect(learnerPage.getByRole("alert")).toContainText(
      "Could not send the verification email",
    );
    expect(smtp.messages).toHaveLength(0);

    // 5. Request verification email again -> arrives over SMTP with OPENSTUDY_ORIGIN link
    await learnerPage.getByRole("button", { name: "Send verification email" }).click();
    await expect(learnerPage.getByRole("status")).toContainText(
      "Verification email sent to verified-learner@openstudy.test",
    );

    const verificationEmail = await smtp.waitForMessage(
      (msg) =>
        msg.rcptTo.includes("verified-learner@openstudy.test") &&
        msg.subject.toLowerCase().includes("verify"),
    );
    const verificationUrlMatch = verificationEmail.text.match(/https?:\/\/\S+/);
    expect(verificationUrlMatch?.[0]).toBeDefined();
    const verificationUrl = verificationUrlMatch?.[0] ?? "";
    expect(new URL(verificationUrl).origin).toBe(server.origin);
    expect(new URL(verificationUrl).pathname).toMatch(/^\/verify-email\/[A-Za-z0-9_-]+$/);

    // 6. Opening the link verifies the address; Settings reflects Verified
    await learnerPage.goto(verificationUrl);
    await expect(learnerPage.getByRole("heading", { name: "Email verified" })).toBeVisible();
    await learnerPage.getByRole("link", { name: "Return to Settings" }).click();
    await expect(learnerPage).toHaveURL(`${server.origin}/app/settings`);
    await expect(learnerPage.getByTestId("email-verification-status")).toHaveText("Verified");
    await expect(learnerPage.getByRole("button", { name: "Send verification email" })).toHaveCount(
      0,
    );

    // 7. Reopening the single-use verification link in a fresh context is rejected
    const reuseContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const reusePage = await reuseContext.newPage();
    await reusePage.goto(verificationUrl);
    await expect(
      reusePage.getByRole("heading", { name: "Verification unavailable" }),
    ).toBeVisible();
    await expect(reusePage.getByRole("alert")).toContainText("invalid or has already been used");
    await reuseContext.close();

    // 8. Sign out and complete an emailed password reset end-to-end, including values entered
    // before client scripts finish loading. Submitting either form before hydration must use POST
    // so entered values never leak into the URL query string (and ?token=... stays intact).
    const preHydrationSubmitContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const preHydrationSubmitPage = await preHydrationSubmitContext.newPage();
    const releasePreHydrationScripts = Promise.withResolvers<void>();
    await preHydrationSubmitPage.route("**/assets/*.js", async (route) => {
      await releasePreHydrationScripts.promise;
      await route.continue();
    });
    try {
      await preHydrationSubmitPage.goto(`${server.origin}/reset-password`, { waitUntil: "commit" });
      await expect(
        preHydrationSubmitPage.getByRole("heading", { name: "Reset password" }),
      ).toBeVisible();
      await preHydrationSubmitPage.getByLabel("Email").fill("prehydrate@openstudy.test");
      const nativeEmailSubmit = preHydrationSubmitPage.waitForRequest(
        (request) =>
          request.isNavigationRequest() && new URL(request.url()).pathname === "/reset-password",
      );
      await preHydrationSubmitPage.getByRole("button", { name: "Send reset link" }).click();
      const emailSubmitRequest = await nativeEmailSubmit;
      expect(emailSubmitRequest.method()).toBe("POST");
      expect(new URL(emailSubmitRequest.url()).search).toBe("");

      await preHydrationSubmitPage.goto(
        `${server.origin}/reset-password?token=prehydration-post-check`,
        { waitUntil: "commit" },
      );
      await expect(
        preHydrationSubmitPage.getByRole("heading", { name: "Reset password" }),
      ).toBeVisible();
      await preHydrationSubmitPage
        .getByLabel("New password", { exact: true })
        .fill("secret-prehydration-password");
      await preHydrationSubmitPage
        .getByLabel("Confirm new password", { exact: true })
        .fill("secret-prehydration-password");
      const nativeResetSubmit = preHydrationSubmitPage.waitForRequest(
        (request) =>
          request.isNavigationRequest() && new URL(request.url()).pathname === "/reset-password",
      );
      await preHydrationSubmitPage.getByRole("button", { name: "Update password" }).click();
      const resetSubmitRequest = await nativeResetSubmit;
      expect(resetSubmitRequest.method()).toBe("POST");
      expect(new URL(resetSubmitRequest.url()).search).toBe("?token=prehydration-post-check");
    } finally {
      releasePreHydrationScripts.resolve();
      await preHydrationSubmitContext.close();
    }

    await learnerPage.goto(`${server.origin}/sign-out`);
    await expect(learnerPage).toHaveURL(`${server.origin}/sign-in`);
    await expect(learnerPage.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await learnerPage.getByRole("link", { name: "Forgot password?" }).click();
    await expect(learnerPage).toHaveURL(`${server.origin}/reset-password`);
    await expect(learnerPage.getByRole("heading", { name: "Reset password" })).toBeVisible();

    await fillResetPasswordBeforeHydration(learnerPage, `${server.origin}/reset-password`, () =>
      learnerPage.getByLabel("Email").fill("verified-learner@openstudy.test"),
    );
    await expect(learnerPage.getByLabel("Email")).toHaveValue("verified-learner@openstudy.test");
    const requestResetPost = learnerPage.waitForRequest(
      (request) =>
        request.url() === `${server.origin}/api/auth/request-password-reset` &&
        request.method() === "POST",
    );
    await learnerPage.getByRole("button", { name: "Send reset link" }).click();
    expect((await requestResetPost).postDataJSON()).toEqual({
      email: "verified-learner@openstudy.test",
      redirectTo: `${server.origin}/reset-password`,
    });
    await expect(learnerPage.getByRole("status")).toContainText(
      "If an active User with a verified email exists, a password reset link has been sent.",
    );
    await expect(learnerPage.getByLabel("Email")).toHaveValue("verified-learner@openstudy.test");

    const resetEmail = await smtp.waitForMessage(
      (msg) =>
        msg.rcptTo.includes("verified-learner@openstudy.test") &&
        msg.subject.toLowerCase().includes("password reset"),
    );
    const resetUrlMatch = resetEmail.text.match(/https?:\/\/\S+/);
    expect(resetUrlMatch?.[0]).toBeDefined();
    const resetUrl = resetUrlMatch?.[0] ?? "";
    expect(new URL(resetUrl).origin).toBe(server.origin);

    // Entering New password before hydration survives post-hydration input, client validation
    // errors, and server errors without wiping either field.
    const partialPassword = "  learner-partial-password-123  ";
    await fillResetPasswordBeforeHydration(
      learnerPage,
      `${server.origin}/reset-password?token=invalid-prehydration-token`,
      () => learnerPage.getByLabel("New password", { exact: true }).fill(partialPassword),
    );
    await learnerPage
      .getByLabel("Confirm new password", { exact: true })
      .fill("different-reset-password");
    await expect(learnerPage.getByLabel("New password", { exact: true })).toHaveValue(
      partialPassword,
    );
    await learnerPage.getByRole("button", { name: "Update password" }).click();
    await expect(learnerPage.getByRole("alert")).toContainText("Passwords do not match.");
    await expect(learnerPage.getByLabel("New password", { exact: true })).toHaveValue(
      partialPassword,
    );
    await expect(learnerPage.getByLabel("Confirm new password", { exact: true })).toHaveValue(
      "different-reset-password",
    );

    await learnerPage.getByLabel("Confirm new password", { exact: true }).fill(partialPassword);
    const invalidResetPost = learnerPage.waitForRequest(
      (request) =>
        request.url() === `${server.origin}/api/auth/reset-password` && request.method() === "POST",
    );
    await learnerPage.getByRole("button", { name: "Update password" }).click();
    expect((await invalidResetPost).postDataJSON()).toEqual({
      token: "invalid-prehydration-token",
      newPassword: partialPassword,
    });
    await expect(learnerPage.getByRole("alert")).toContainText(
      "Reset token is invalid or expired.",
    );
    await expect(learnerPage.getByLabel("New password", { exact: true })).toHaveValue(
      partialPassword,
    );
    await expect(learnerPage.getByLabel("Confirm new password", { exact: true })).toHaveValue(
      partialPassword,
    );

    // Entering both password fields before hydration preserves them, passes validation, and
    // submits the entered password with the query token.
    await fillResetPasswordBeforeHydration(learnerPage, resetUrl, async () => {
      await learnerPage
        .getByLabel("New password", { exact: true })
        .fill("learner-reset-password-456");
      await learnerPage
        .getByLabel("Confirm new password", { exact: true })
        .fill("learner-reset-password-456");
    });
    await expect(learnerPage).toHaveURL(
      new RegExp(`^${server.origin.replaceAll(".", "\\.")}/reset-password\\?token=`),
    );
    await expect(learnerPage.getByLabel("New password", { exact: true })).toHaveValue(
      "learner-reset-password-456",
    );
    await expect(learnerPage.getByLabel("Confirm new password", { exact: true })).toHaveValue(
      "learner-reset-password-456",
    );
    const resetPageToken = new URL(learnerPage.url()).searchParams.get("token");
    expect(resetPageToken).toBeTruthy();
    const completeResetPost = learnerPage.waitForRequest(
      (request) =>
        request.url() === `${server.origin}/api/auth/reset-password` && request.method() === "POST",
    );
    await learnerPage.getByRole("button", { name: "Update password" }).click();
    expect((await completeResetPost).postDataJSON()).toEqual({
      token: resetPageToken,
      newPassword: "learner-reset-password-456",
    });
    await expect(learnerPage.getByRole("status")).toContainText("Password updated");

    // 9. Sign in with the reset password succeeds
    await learnerPage.getByRole("link", { name: "Back to sign in" }).click();
    await expect(learnerPage).toHaveURL(`${server.origin}/sign-in`);
    await expect(learnerPage.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await learnerPage.getByLabel("Email").fill("verified-learner@openstudy.test");
    await learnerPage.getByLabel("Password").fill("learner-reset-password-456");
    await learnerPage.getByRole("button", { name: "Sign in" }).click();
    await expect(learnerPage).toHaveURL(`${server.origin}/app`);
    await expect(
      learnerPage.getByRole("button", { name: /User menu for Verified Learner/i }),
    ).toBeVisible();
    await learnerContext.close();
  });
});
