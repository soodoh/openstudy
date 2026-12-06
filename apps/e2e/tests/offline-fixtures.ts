import { test as base, expect, type Page } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";

interface OfflineFixtures {
  readonly httpsServer: ManagedHttpsOpenStudyServer;
  readonly offlineAdmin: { readonly email: string; readonly password: string };
}

export const test = base.extend<object, OfflineFixtures>({
  httpsServer: [
    async ({ browserName }, use) => {
      if (browserName !== "chromium")
        throw new Error("The HTTPS worker fixture requires Chromium.");
      const server = await startHttpsOpenStudyServer({ mode: "local" });
      try {
        await use(server);
      } finally {
        await server.stop();
      }
    },
    { scope: "worker" },
  ],
  offlineAdmin: [
    async ({ httpsServer }, use) => {
      const email = "offline-admin@openstudy.test";
      const password = crypto.randomUUID();
      const result = Bun.spawnSync(
        [
          process.execPath,
          httpsServer.adminScriptPath,
          "create-local-admin",
          "--email",
          email,
          "--password-stdin",
        ],
        {
          env: { OPENSTUDY_DATA_DIR: httpsServer.dataDir },
          stdin: Buffer.from(`${password}\n`),
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      await use({ email, password });
    },
    { scope: "worker" },
  ],
  launchOptions: async ({ httpsServer, launchOptions }, use) => {
    // Context-level ignoreHTTPSErrors does not cover worker script installation.
    // Pin only the disposable test server certificate, not every HTTPS connection.
    await use({
      ...launchOptions,
      args: [
        ...(launchOptions.args ?? []),
        `--ignore-certificate-errors-spki-list=${httpsServer.tlsSpkiHash}`,
      ],
    });
  },
});

export async function downloadOfflineCollection(page: Page): Promise<void> {
  const ready = page.getByRole("status").filter({ hasText: /^Ready offline$/ });
  const failed = page.getByRole("alert").filter({ hasText: /^Offline setup did not finish\./ });
  await page.getByRole("button", { name: "Download Collection" }).click();
  await expect(ready.or(failed)).toBeVisible();
  if (await failed.isVisible()) {
    throw new Error((await failed.textContent()) ?? "Offline setup did not finish.");
  }
}
