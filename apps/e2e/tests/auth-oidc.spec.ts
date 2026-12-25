import { expect, test } from "@playwright/test";
import { type OidcTestStub, startOidcTestStub } from "openstudy/test-helpers/oidc-stub";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { chooseTimezone } from "./study-day-rollover";

test.describe("OIDC auth E2E", () => {
  let stub: OidcTestStub;
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    stub = await startOidcTestStub({
      initialUser: {
        sub: "e2e-sub-alice",
        email: "alice@idp.test",
        name: "Alice OIDC",
        emailVerified: true,
        extraClaims: {
          role: "admin",
          groups: ["admins"],
        },
      },
    });
    server = await startHttpsOpenStudyServer({
      mode: "oidc",
      oidc: {
        issuer: stub.issuer,
        clientId: stub.clientId,
        clientSecret: stub.clientSecret,
        extraCaCertPath: stub.certPath,
      },
      // Configure SMTP too so E2E confirms OIDC hides email-verification controls regardless of SMTP
      smtp: {
        host: "127.0.0.1",
        port: 2525,
        from: "noreply@openstudy.test",
        tlsMode: "none",
      },
    });
  });

  test.afterAll(async () => {
    await server?.stop();
    stub?.stop();
  });

  test("signs in via HTTPS OIDC discovery, binds (issuer, subject), promotes exact User ID via CLI, survives email change, and refuses colliding email for another subject", async ({
    browser,
  }) => {
    // 1. /sign-in renders ONLY OIDC button (no local email/password fallback)
    const aliceContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const alicePage = await aliceContext.newPage();
    await alicePage.goto(`${server.origin}/sign-in`);
    await expect(alicePage.getByRole("button", { name: "Sign in with OIDC" })).toBeVisible();
    await expect(alicePage.getByLabel("Password")).toHaveCount(0);

    // 2. Full browser redirect flow through HTTPS OIDC stub -> /app
    await alicePage.getByRole("button", { name: "Sign in with OIDC" }).click();
    await expect(alicePage).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(alicePage);
    await expect(alicePage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await alicePage.goto(`${server.origin}/app/settings`);
    // IdP admin claims MUST be ignored
    await expect(alicePage.getByTestId("authenticated-user-role")).toHaveText("user");
    // Email verification controls must never appear in OIDC mode
    await expect(alicePage.getByTestId("email-verification-status")).toHaveCount(0);
    await expect(alicePage.getByRole("button", { name: "Send verification email" })).toHaveCount(0);

    const aliceUserId =
      (await alicePage.getByTestId("authenticated-user-id").textContent())?.trim() ?? "";
    expect(aliceUserId.length).toBeGreaterThan(0);

    // Verify Secure + HttpOnly session cookie
    const cookies = await aliceContext.cookies(server.origin);
    const sessionCookie = cookies.find((c) => c.name.includes("session_token"));
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.secure).toBe(true);

    // 3. Host-only CLI promotes Alice's exact immutable User ID to Admin
    const promoteProc = Bun.spawnSync(
      ["bun", server.adminScriptPath, "promote-oidc-admin", "--user-id", aliceUserId],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(promoteProc.exitCode).toBe(0);

    await alicePage.reload();
    await expect(alicePage.getByTestId("authenticated-user-role")).toHaveText("admin");

    // 4. Sign out via /sign-out route
    await alicePage.goto(`${server.origin}/sign-out`);
    await expect(alicePage).toHaveURL(`${server.origin}/sign-in`);

    // 5. Same subject changes email at IdP -> keeps exact immutable User ID & Admin role
    stub.setNextUser({
      sub: "e2e-sub-alice",
      email: "alice-changed@idp.test",
      name: "Alice Changed",
      emailVerified: true,
    });
    await alicePage.getByRole("button", { name: "Sign in with OIDC" }).click();
    await expect(alicePage).toHaveURL(`${server.origin}/app`);
    await alicePage.goto(`${server.origin}/app/settings`);
    await expect(alicePage.getByTestId("authenticated-user-id")).toHaveText(aliceUserId);
    await expect(alicePage.getByTestId("authenticated-user-role")).toHaveText("admin");
    await expect(alicePage.getByText("alice-changed@idp.test").first()).toBeVisible();
    await aliceContext.close();

    // 6. Different subject with colliding email MUST be refused
    stub.setNextUser({
      sub: "e2e-sub-impostor",
      email: "alice-changed@idp.test",
      name: "Impostor",
      emailVerified: true,
    });
    const impostorContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const impostorPage = await impostorContext.newPage();
    await impostorPage.goto(`${server.origin}/sign-in`);
    await impostorPage.getByRole("button", { name: "Sign in with OIDC" }).click();
    await expect(impostorPage).toHaveURL(
      new RegExp(`^${server.origin.replaceAll(".", "\\.")}/sign-in\\?error=`),
    );
    await expect(impostorPage.getByRole("alert")).toBeVisible();

    const impostorSessionRes = await impostorContext.request.get(`${server.origin}/api/session`);
    expect(impostorSessionRes.status()).toBe(401);
    await impostorContext.close();
  });

  test("a new OIDC User chooses a time zone preselected from the browser, or UTC when it has none, and keeps it", async ({
    browser,
  }) => {
    async function signIn(sub: string, timezoneId?: string) {
      stub.setNextUser({ sub, email: `${sub}@idp.test`, name: sub, emailVerified: true });
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        ...(timezoneId ? { timezoneId } : {}),
      });
      const page = await context.newPage();
      if (!timezoneId) {
        await page.addInitScript(() => {
          const original = Intl.DateTimeFormat.prototype.resolvedOptions;
          Intl.DateTimeFormat.prototype.resolvedOptions = function () {
            return { ...original.call(this), timeZone: "Etc/Unknown" };
          };
        });
      }
      await page.goto(`${server.origin}/sign-in`);
      await page.getByRole("button", { name: "Sign in with OIDC" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      return page;
    }

    for (const [sub, timezoneId, preselected] of [
      ["e2e-sub-tz", "America/Los_Angeles", "America/Los_Angeles"],
      ["e2e-sub-no-tz", undefined, "UTC"],
    ] as const) {
      const page = await signIn(sub, timezoneId);
      await expect(page.getByRole("heading", { name: "Choose your time zone" })).toBeVisible();
      await expect(page.getByLabel("Timezone (IANA)")).toHaveValue(preselected);
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
      await page.context().close();

      const later = await signIn(sub, "Asia/Tokyo");
      await expect(later.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
      await later.goto(`${server.origin}/app/settings`);
      await expect(later.getByLabel("Timezone (IANA)")).toHaveValue(preselected);
      await later.context().close();
    }
  });
});
