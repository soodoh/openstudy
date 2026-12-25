import { expect, request as playwrightRequest, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone } from "./study-day-rollover";

test.describe("Public API tracer: GET /api/v1/decks/{id} (#104)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("a Bearer PAT reads a Deck, sessions and PATs stay separate, and use is shown on API Tokens", async ({
    browser,
  }) => {
    const password = "e2e-public-api-password-001";
    const bootstrap = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "api-user@openstudy.test",
        "--name",
        "API User",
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
    await page.getByLabel("Email").fill("api-user@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(page);

    const sessionHeaders = { origin: server.origin, "content-type": "application/json" };
    const createdDeck = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: sessionHeaders,
      data: { id: "deck-api-biology", name: "API Biology" },
    });
    expect(createdDeck.status()).toBe(201);
    const createdToken = await context.request.post(`${server.origin}/api/personal-access-tokens`, {
      headers: sessionHeaders,
      data: { label: "Deck reader", scopes: ["decks:read"] },
    });
    expect(createdToken.status()).toBe(201);
    const { secret } = (await createdToken.json()) as { secret: string };

    // The browser session alone never authenticates /api/v1.
    const cookieOnly = await context.request.get(`${server.origin}/api/v1/decks/deck-api-biology`);
    expect(cookieOnly.status()).toBe(401);
    expect(cookieOnly.headers()["content-type"]).toBe("application/problem+json");

    const api = await playwrightRequest.newContext({
      baseURL: server.origin,
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: { authorization: `Bearer ${secret}` },
    });
    try {
      const deck = await api.get("/api/v1/decks/deck-api-biology");
      expect(deck.status()).toBe(200);
      expect(deck.headers().etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
      expect(await deck.json()).toMatchObject({
        id: "deck-api-biology",
        name: "API Biology",
        parentDeckId: null,
        isDefault: false,
      });

      const missing = await api.get("/api/v1/decks/deck-does-not-exist");
      expect(missing.status()).toBe(404);
      expect(missing.headers()["content-type"]).toBe("application/problem+json");
      expect(await missing.json()).toMatchObject({ status: 404, code: "not_found" });

      // A PAT never reaches session, admin, or PAT management routes.
      for (const path of ["/api/session", "/api/admin/users", "/api/personal-access-tokens"]) {
        const response = await api.get(path);
        expect(response.status()).toBe(401);
        expect(await response.text()).not.toContain(secret);
      }
    } finally {
      await api.dispose();
    }

    await page.goto(`${server.origin}/app/tokens`);
    const row = page.getByTestId("pat-row-Deck reader");
    await expect(row.getByTestId("pat-status")).toHaveText("Active");
    await expect(row.getByTestId("pat-last-used")).not.toHaveText("Never");

    errorGuard.assertClean();
    await context.close();
  });

  test("the running app serves the OpenAPI 3.1 document without credentials (#105)", async () => {
    const anonymous = await playwrightRequest.newContext({
      baseURL: server.origin,
      ignoreHTTPSErrors: true,
    });
    try {
      const response = await anonymous.get("/api/v1/openapi.json");
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toBe("application/json; charset=utf-8");
      const document = await response.json();
      expect(document).toMatchObject({ openapi: "3.1.0", info: { version: "1.0.0" } });
      expect(document.paths["/decks/{id}"].get.operationId).toBe("getDeck");
    } finally {
      await anonymous.dispose();
    }
  });
});
