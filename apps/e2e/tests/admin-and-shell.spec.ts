import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone } from "./study-day-rollover";

test.describe("Instance Admin management, adaptive App Shell & 3-way no-flash theming E2E", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("bootstrap -> sign-in -> Admin invite/revoke/role/disable/re-enable -> non-admin 403 -> adaptive desktop/mobile shell -> no-flash 3-way theme switcher", async ({
    browser,
  }) => {
    // 1. Host-only CLI bootstraps initial local Instance Admin
    const adminPassword = "e2e-admin-shell-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "admin@openstudy.test",
        "--name",
        "Instance Admin",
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

    // 2. Admin signs in on desktop viewport and lands in the adaptive App Shell
    const adminContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 800 },
    });
    const adminPage = await adminContext.newPage();
    const adminGuard = attachPageErrorGuard(adminPage);
    await adminPage.goto(`${server.origin}/sign-in`);
    await adminPage.getByLabel("Email").fill("admin@openstudy.test");
    await adminPage.getByLabel("Password").fill(adminPassword);
    await adminPage.getByRole("button", { name: "Sign in" }).click();

    await expect(adminPage).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(adminPage);
    await expect(adminPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(adminPage.getByRole("button", { name: /Study Default/i })).toBeVisible();

    // Verify collapsible desktop sidebar links & footer User menu
    const sidebar = adminPage.locator('aside[aria-label="Navigation sidebar"]');
    await expect(sidebar).toBeVisible();
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(sidebar).toHaveAttribute("data-collapsed", "true");
    await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(sidebar).toHaveAttribute("data-collapsed", "false");

    await sidebar.getByRole("button", { name: /User menu for Instance Admin/i }).click();
    await adminPage.getByRole("menuitem", { name: "Admin" }).click();
    await expect(adminPage).toHaveURL(`${server.origin}/app/admin`);
    await expect(adminPage.getByRole("heading", { name: "Instance Admin" })).toBeVisible();

    // 3. Last active Admin is strictly protected in both UI and API
    const adminRow = adminPage.getByTestId("admin-user-row-admin@openstudy.test");
    await expect(adminRow.getByRole("button", { name: "Demote" })).toBeDisabled();
    await expect(adminRow.getByRole("button", { name: "Disable" })).toBeDisabled();

    const adminSessionJson = (await (
      await adminContext.request.get(`${server.origin}/api/session`)
    ).json()) as { user: { id: string } };
    const adminUserId = adminSessionJson.user.id;

    const apiDemoteSelf = await adminContext.request.patch(
      `${server.origin}/api/admin/users/${adminUserId}/role`,
      {
        data: { role: "user" },
        headers: { origin: server.origin },
      },
    );
    expect(apiDemoteSelf.status()).toBe(409);

    const apiDisableSelf = await adminContext.request.patch(
      `${server.origin}/api/admin/users/${adminUserId}/status`,
      {
        data: { disabled: true },
        headers: { origin: server.origin },
      },
    );
    expect(apiDisableSelf.status()).toBe(409);

    // 4. Admin generates and revokes a single-use invitation via UI, then generates an active invite
    await adminPage.getByLabel("Invitee email").fill("revoked@openstudy.test");
    await adminPage.getByRole("button", { name: "Generate invitation" }).click();
    const revokedInviteUrl = await adminPage.getByTestId("generated-invite-url").inputValue();
    expect(revokedInviteUrl).toContain("/invite/");

    const revokedRow = adminPage.getByTestId("admin-invite-row-revoked@openstudy.test");
    await revokedRow.getByRole("button", { name: "Revoke" }).click();
    await expect(adminPage.getByTestId("invite-status-revoked@openstudy.test")).toHaveText(
      /revoked/i,
    );

    // Revoked invitation link is rejected
    const revokedCheckContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const revokedCheckPage = await revokedCheckContext.newPage();
    await revokedCheckPage.goto(revokedInviteUrl);
    await expect(revokedCheckPage.getByRole("alert")).toContainText("revoked");
    await revokedCheckContext.close();

    // Generate active invitation for learner
    await adminPage.getByLabel("Invitee email").fill("learner@openstudy.test");
    await adminPage.getByRole("button", { name: "Generate invitation" }).click();
    const learnerInviteUrl = await adminPage.getByTestId("generated-invite-url").inputValue();
    expect(learnerInviteUrl).toContain("/invite/");

    // 5. Learner redeems invitation in a separate browser context
    const learnerPassword = "e2e-learner-password-002";
    const learnerContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 800 },
    });
    const learnerPage = await learnerContext.newPage();
    await learnerPage.goto(learnerInviteUrl);
    await learnerPage.getByLabel("Display name").fill("Learner One");
    await learnerPage.getByLabel("Password (minimum 12 characters)").fill(learnerPassword);
    await learnerPage.getByLabel("Confirm password").fill(learnerPassword);
    await learnerPage.getByRole("button", { name: "Set password & sign in" }).click();
    await expect(learnerPage).toHaveURL(`${server.origin}/app`);
    await expect(learnerPage.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();

    const learnerSessionBefore = (await (
      await learnerContext.request.get(`${server.origin}/api/session`)
    ).json()) as { user: { id: string } };
    const learnerUserId = learnerSessionBefore.user.id;
    const oldLearnerCookies = await learnerContext.cookies(server.origin);

    // 6. Non-admin Learner CANNOT see Admin menu controls and receives 403 on Admin route & endpoints
    await learnerPage.getByRole("button", { name: /User menu for Learner One/i }).click();
    await expect(learnerPage.getByRole("menuitem", { name: "Settings" })).toBeVisible();
    await expect(learnerPage.getByRole("menuitem", { name: "Admin" })).toHaveCount(0);

    const adminRouteResponse = await learnerPage.goto(`${server.origin}/app/admin`);
    expect(adminRouteResponse?.status()).toBe(403);
    await expect(
      learnerPage.getByRole("heading", { name: "Instance Admin access required" }),
    ).toBeVisible();
    await expect(learnerPage.getByRole("button", { name: "Generate invitation" })).toHaveCount(0);

    const learnerUsersApi = await learnerContext.request.get(`${server.origin}/api/admin/users`);
    expect(learnerUsersApi.status()).toBe(403);
    const learnerInvitesApi = await learnerContext.request.get(
      `${server.origin}/api/admin/invitations`,
    );
    expect(learnerInvitesApi.status()).toBe(403);
    const learnerPromoteApi = await learnerContext.request.patch(
      `${server.origin}/api/admin/users/${learnerUserId}/role`,
      {
        data: { role: "admin" },
        headers: { origin: server.origin },
      },
    );
    expect(learnerPromoteApi.status()).toBe(403);

    // 7. Admin promotes Learner -> demotes Learner -> disables Learner
    await adminPage.reload();
    const learnerRow = adminPage.getByTestId("admin-user-row-learner@openstudy.test");
    await learnerRow.getByRole("button", { name: "Promote to Admin" }).click();
    await expect(adminPage.getByTestId("user-role-learner@openstudy.test")).toHaveText("Admin");
    // The server-rendered Admin page (Invitation expiry dates included) hydrates cleanly.
    adminGuard.assertClean();
    // With 2 active Admins, original Admin's Demote button unlocks
    await expect(adminRow.getByRole("button", { name: "Demote" })).toBeEnabled();

    await learnerRow.getByRole("button", { name: "Demote" }).click();
    await expect(adminPage.getByTestId("user-role-learner@openstudy.test")).toHaveText("User");
    await expect(adminRow.getByRole("button", { name: "Demote" })).toBeDisabled();

    // Disable Learner -> immediately revokes active browser session
    await learnerRow.getByRole("button", { name: "Disable" }).click();
    await expect(adminPage.getByTestId("user-status-learner@openstudy.test")).toHaveText(
      "Disabled",
    );

    const revokedSessionRes = await learnerContext.request.get(`${server.origin}/api/session`);
    expect(revokedSessionRes.status()).toBe(401);
    await learnerPage.goto(`${server.origin}/app`);
    await expect(learnerPage).toHaveURL(`${server.origin}/sign-in`);

    // Disabled Learner is blocked from signing in again
    await learnerPage.getByLabel("Email").fill("learner@openstudy.test");
    await learnerPage.getByLabel("Password").fill(learnerPassword);
    await learnerPage.getByRole("button", { name: "Sign in" }).click();
    await expect(learnerPage.getByRole("alert")).toContainText("disabled");

    // 8. Admin re-enables Learner -> old revoked session cookie STILL fails; fresh sign-in succeeds
    await learnerRow.getByRole("button", { name: "Re-enable" }).click();
    await expect(adminPage.getByTestId("user-status-learner@openstudy.test")).toHaveText("Active");

    const staleCookieContext = await browser.newContext({ ignoreHTTPSErrors: true });
    await staleCookieContext.addCookies(oldLearnerCookies);
    const staleRes = await staleCookieContext.request.get(`${server.origin}/api/session`);
    expect(staleRes.status()).toBe(401);
    await staleCookieContext.close();

    // Fresh sign-in succeeds with exact same immutable User ID
    await learnerPage.getByRole("button", { name: "Sign in" }).click();
    await expect(learnerPage).toHaveURL(`${server.origin}/app`);
    const freshSessionJson = (await (
      await learnerContext.request.get(`${server.origin}/api/session`)
    ).json()) as { user: { id: string } };
    expect(freshSessionJson.user.id).toBe(learnerUserId);

    // 9. Verify 3-way no-flash SSR/hydration theme switcher on /app/settings
    await learnerPage.goto(`${server.origin}/app/settings`);
    await expect(learnerPage.getByRole("radio", { name: "System" })).toBeChecked();
    await learnerPage.getByRole("radio", { name: "Dark" }).click();
    await expect(learnerPage.locator("html")).toHaveClass(/\bdark\b/);

    // Verify no-flash SSR: record whether .dark is already present on DOMContentLoaded (before React hydration)
    const pageErrors: Error[] = [];
    learnerPage.on("pageerror", (err) => pageErrors.push(err));
    await learnerPage.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        (window as unknown as Record<string, unknown>).__hadDarkAtDomReady =
          document.documentElement.classList.contains("dark");
      });
    });
    await learnerPage.reload();
    const hadDarkAtDomReady = await learnerPage.evaluate(
      () => (window as unknown as Record<string, unknown>).__hadDarkAtDomReady,
    );
    expect(hadDarkAtDomReady).toBe(true);
    await expect(learnerPage.locator("html")).toHaveClass(/\bdark\b/);
    await expect(learnerPage.getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(pageErrors).toEqual([]);

    // 10. Verify mobile 4-tab bottom bar with >=44x44px hit targets & role-gated User hub
    await learnerPage.setViewportSize({ width: 390, height: 844 });
    await learnerPage.goto(`${server.origin}/app`);
    const mobileNav = learnerPage.getByRole("navigation", { name: "Mobile navigation" });
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav.getByRole("link", { name: "Decks" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    for (const tabLabel of ["Decks", "Study", "Sync Hub", "User"]) {
      const box = await mobileNav.getByRole("link", { name: tabLabel }).boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    await mobileNav.getByRole("link", { name: "User" }).click();
    await expect(learnerPage).toHaveURL(`${server.origin}/app/user`);
    await expect(learnerPage.getByRole("link", { name: "Admin" })).toHaveCount(0);

    await learnerContext.close();
    await adminContext.close();
  });
});
