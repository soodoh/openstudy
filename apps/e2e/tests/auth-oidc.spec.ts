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

  test("a new OIDC User preselects Automatic from the browser (or UTC fallback), follows later devices in Automatic mode, and stays pinned when choosing a fixed zone", async ({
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

    // 1. Preselected Automatic with a detected browser zone follows a later forward device.
    const autoPage = await signIn("e2e-sub-tz", "America/Los_Angeles");
    await expect(autoPage.getByRole("heading", { name: "Choose your time zone" })).toBeVisible();
    await expect(autoPage.getByRole("radio", { name: "Automatic" })).toBeChecked();
    await expect(autoPage.getByText("detected: America/Los_Angeles")).toBeVisible();
    await autoPage.getByRole("button", { name: "Continue" }).click();
    await expect(autoPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await autoPage.context().close();

    const laterAuto = await signIn("e2e-sub-tz", "Asia/Tokyo");
    await expect(laterAuto.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(laterAuto.getByTestId("automatic-timezone-notice")).toContainText("Asia/Tokyo");
    await laterAuto.goto(`${server.origin}/app/settings`);
    await expect(laterAuto.getByRole("radio", { name: "Automatic" })).toBeChecked();
    await expect(laterAuto.getByText("Zone in use: Asia/Tokyo.")).toBeVisible();
    await laterAuto.context().close();

    // 2. When the browser reports an invalid zone, Automatic falls back to UTC and invalid zones
    //    do not change it later.
    const noTzPage = await signIn("e2e-sub-no-tz", undefined);
    await expect(noTzPage.getByRole("heading", { name: "Choose your time zone" })).toBeVisible();
    await expect(noTzPage.getByRole("radio", { name: "Automatic" })).toBeChecked();
    await expect(
      noTzPage.getByText("starting on UTC until a browser zone is available"),
    ).toBeVisible();
    await noTzPage.getByRole("button", { name: "Continue" }).click();
    await expect(noTzPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await noTzPage.goto(`${server.origin}/app/settings`);
    await expect(noTzPage.getByText("Zone in use: UTC.")).toBeVisible();
    await noTzPage.context().close();

    // 3. Choosing a fixed time zone keeps that zone even on a later sign-in from another zone.
    const fixedPage = await signIn("e2e-sub-fixed", "America/Los_Angeles");
    await expect(fixedPage.getByRole("heading", { name: "Choose your time zone" })).toBeVisible();
    await fixedPage.getByRole("radio", { name: "Fixed time zone" }).check();
    await expect(fixedPage.getByLabel("Timezone (IANA)")).toHaveValue("America/Los_Angeles");
    await fixedPage.getByRole("button", { name: "Continue" }).click();
    await expect(fixedPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await fixedPage.context().close();

    const laterFixed = await signIn("e2e-sub-fixed", "Asia/Tokyo");
    await expect(laterFixed.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(laterFixed.getByTestId("automatic-timezone-notice")).toHaveCount(0);
    await laterFixed.goto(`${server.origin}/app/settings`);
    await expect(laterFixed.getByRole("radio", { name: "Fixed time zone" })).toBeChecked();
    await expect(laterFixed.getByLabel("Timezone (IANA)")).toHaveValue("America/Los_Angeles");
    await laterFixed.context().close();
  });
});
