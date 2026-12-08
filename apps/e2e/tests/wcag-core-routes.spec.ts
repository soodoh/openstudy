import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { expectNoA11yViolations } from "./a11y-audit";

const EMAIL = "a11y-learner@openstudy.test";
const PASSWORD = "e2e-wcag-core-routes-password-001";

const THEMES = ["light", "dark"] as const;
const VIEWPORTS = {
  desktop: { viewport: { width: 1280, height: 900 } },
  mobile: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
} as const;

async function newAuditContext(
  browser: Browser,
  theme: (typeof THEMES)[number],
  viewport: keyof typeof VIEWPORTS,
): Promise<BrowserContext> {
  // The default theme preference is "system", so colorScheme drives the resolved theme.
  return browser.newContext({
    ignoreHTTPSErrors: true,
    colorScheme: theme,
    reducedMotion: "reduce",
    ...VIEWPORTS[viewport],
  });
}

async function signIn(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/sign-in`);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${origin}/app`);
}

test.describe("WCAG 2.1 AA automated audit of core study routes (#137)", () => {
  let server: ManagedHttpsOpenStudyServer;
  let deckId: string;

  test.beforeAll(async ({ browser }) => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
    const bootstrap = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        EMAIL,
        "--name",
        "Audit Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${PASSWORD}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrap.exitCode).toBe(0);

    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    await signIn(page, server.origin);
    const headers = { origin: server.origin };

    // Keep the Study Day rollover far away so the seeded new Card stays due for every test.
    const safeRolloverHour = (new Date().getUTCHours() + 12) % 24;
    const prefs = await context.request.patch(`${server.origin}/api/collection/preferences`, {
      headers,
      data: { dayRolloverHour: safeRolloverHour, operationId: "e2e-137-rollover" },
    });
    expect(prefs.status()).toBe(200);

    const overview = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overview.status()).toBe(200);
    const { overview: collection } = (await overview.json()) as {
      overview: { noteTypes: Array<{ id: string; builtInKind: string | null }> };
    };
    const basic = collection.noteTypes.find((noteType) => noteType.builtInKind === "basic");
    expect(basic).toBeTruthy();

    const deck = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers,
      data: { name: "Audit Deck", parentDeckId: null, operationId: "e2e-137-deck" },
    });
    expect(deck.status()).toBe(201);
    ({ deckId } = (await deck.json()) as { deckId: string });

    const note = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers,
      data: {
        noteTypeId: basic?.id,
        deckId,
        fields: { Front: "Capital of <b>Japan</b>", Back: "Tokyo" },
        tags: ["geography"],
        operationId: "e2e-137-note",
      },
    });
    expect(note.status()).toBe(201);
    await context.close();
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  for (const theme of THEMES) {
    for (const viewport of Object.keys(VIEWPORTS) as Array<keyof typeof VIEWPORTS>) {
      test(`sign-in, Decks, active study and Note editor pass in ${theme} theme at ${viewport} viewport`, async ({
        browser,
      }) => {
        const context = await newAuditContext(browser, theme, viewport);
        const page = await context.newPage();
        const where = `${theme}/${viewport}`;

        await page.goto(`${server.origin}/sign-in`);
        await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
        await expectNoA11yViolations(page, { label: `sign-in (${where})` });

        await signIn(page, server.origin);
        await expect(page.getByRole("button", { name: "Study Audit Deck" })).toBeVisible();
        await expectNoA11yViolations(page, { label: `Deck list (${where})` });

        await page.goto(`${server.origin}/app/decks/${deckId}`);
        await expect(page.getByTestId("deck-overview-study-now")).toBeVisible();
        await expectNoA11yViolations(page, { label: `Deck overview (${where})` });

        await page.getByRole("button", { name: "Add Note", exact: true }).click();
        const noteEditor = page.getByRole("dialog", { name: "Add Note" });
        await expect(noteEditor).toBeVisible();
        await noteEditor.getByLabel("Front", { exact: true }).fill("Capital of France");
        await noteEditor.getByLabel("Back", { exact: true }).fill("Paris");
        await expect(noteEditor.getByTestId("preview-card-count")).toHaveText("1 card");
        await expect(noteEditor.frameLocator("iframe").locator("#qa")).toContainText(
          "Capital of France",
        );
        await expectNoA11yViolations(page, { label: `Note editor (${where})` });
        await page.keyboard.press("Escape");
        await expect(noteEditor).toHaveCount(0);

        await page.getByTestId("deck-overview-study-now").click();
        const stage = page.frameLocator("iframe");
        await expect(stage.locator("#qa")).toContainText("Capital of Japan");
        await expect(page.getByTestId("study-reveal-button")).toBeVisible();
        await expectNoA11yViolations(page, { label: `active study question (${where})` });

        await page.getByTestId("study-reveal-button").click();
        await expect(stage.locator("#qa")).toContainText("Tokyo");
        await expect(page.getByTestId("rate-button-3")).toBeVisible();
        await expectNoA11yViolations(page, { label: `active study answer (${where})` });
        await context.close();
      });
    }
  }
});
