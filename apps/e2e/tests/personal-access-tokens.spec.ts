import { Database } from "bun:sqlite";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone } from "./study-day-rollover";

test.describe("PAT management on the API Tokens page (#103)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("creates a scoped PAT whose secret is shown once, lists it, rejects Bearer management, and revokes it", async ({
    browser,
  }) => {
    const password = "e2e-pat-management-password-001";
    const bootstrap = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "pat-user@openstudy.test",
        "--name",
        "PAT User",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrap.exitCode).toBe(0);

    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    const errorGuard = attachPageErrorGuard(page);

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("pat-user@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(page);

    await page.goto(`${server.origin}/app/tokens`);
    await expect(page.getByRole("heading", { name: "API Tokens" })).toBeVisible();
    await expect(page.getByText("You have no PATs yet.")).toBeVisible();

    // Note Types are read-only: no Write or Delete scope is offered.
    await expect(page.getByRole("checkbox", { name: "Note Types: Read" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Note Types: Write" })).toHaveCount(0);
    await expect(page.getByLabel("Expires in (days)")).toHaveValue("90");

    await page.getByLabel("Label").fill("Vocabulary sync");
    await page.getByRole("checkbox", { name: "Notes: Write" }).check();
    await page.getByRole("checkbox", { name: "Decks: Read" }).check();
    await page.getByRole("button", { name: "Create PAT" }).click();

    const secretLocator = page.getByTestId("pat-secret");
    await expect(secretLocator).toHaveText(/^osp_[A-Za-z0-9_-]{43}$/);
    const secret = (await secretLocator.textContent()) ?? "";
    await expect(page.getByText("This secret is shown only once.", { exact: false })).toBeVisible();

    const row = page.getByTestId("pat-row-Vocabulary sync");
    await expect(row.getByTestId("pat-status")).toHaveText("Active");
    await expect(row.getByText("decks:read notes:write")).toBeVisible();
    await expect(row.getByTestId("pat-last-used")).toHaveText("Never");

    // Only a verifier is persisted.
    const sqlite = new Database(join(server.dataDir, "openstudy.db"), { readonly: true });
    try {
      const stored = sqlite
        .query<{ secret_hash: string }, []>("SELECT secret_hash FROM personal_access_token")
        .all();
      expect(stored).toHaveLength(1);
      expect(stored[0]?.secret_hash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      sqlite.close();
    }

    // After a reload the secret is gone for good.
    await page.reload();
    await expect(page.getByTestId("pat-row-Vocabulary sync")).toBeVisible();
    await expect(page.getByTestId("pat-secret")).toHaveCount(0);
    expect(await page.content()).not.toContain(secret);

    // A PAT cannot manage PATs, even alongside the browser session.
    const bearerList = await context.request.get(`${server.origin}/api/personal-access-tokens`, {
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(bearerList.status()).toBe(401);
    expect(await bearerList.text()).not.toContain(secret);

    // Revoking needs confirmation and is permanent.
    await row.getByRole("button", { name: "Revoke" }).click();
    await expect(row.getByText("This cannot be undone.")).toBeVisible();
    await row.getByRole("button", { name: "Revoke permanently" }).click();
    await expect(row.getByTestId("pat-status")).toHaveText("Revoked");
    await expect(row.getByRole("button", { name: /Revoke/ })).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId("pat-row-Vocabulary sync").getByTestId("pat-status")).toHaveText(
      "Revoked",
    );

    errorGuard.assertClean();
    await context.close();
  });
});
