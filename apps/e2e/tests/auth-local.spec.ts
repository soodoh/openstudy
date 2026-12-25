import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";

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
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "admin@openstudy.test",
        "--name",
        "E2E Admin",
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

    // 3. Admin signs in via /sign-in browser route
    const adminContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const adminPage = await adminContext.newPage();
    await adminPage.goto(`${server.origin}/sign-in`);
    await expect(adminPage.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await adminPage.getByLabel("Email").fill("admin@openstudy.test");
    await adminPage.getByLabel("Password").fill(adminPassword);
    await adminPage.getByRole("button", { name: "Sign in" }).click();

    await expect(adminPage).toHaveURL(`${server.origin}/app`);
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
    const learnerContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const learnerPage = await learnerContext.newPage();
    await learnerPage.goto(inviteUrl);
    await expect(learnerPage.getByRole("heading", { name: "Accept invitation" })).toBeVisible();
    await learnerPage.getByLabel("Display name").fill("Invited Learner");
    await learnerPage
      .getByLabel("Password (minimum 12 characters)")
      .fill("learner-e2e-password-123");
    await learnerPage.getByLabel("Confirm password").fill("learner-e2e-password-123");
    await learnerPage.getByRole("button", { name: "Set password & sign in" }).click();

    await expect(learnerPage).toHaveURL(`${server.origin}/app`);
    await expect(learnerPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(
      learnerPage.getByRole("button", { name: /User menu for Invited Learner/i }),
    ).toBeVisible();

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
