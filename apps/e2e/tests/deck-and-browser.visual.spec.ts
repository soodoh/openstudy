import { pinVisualClock, waitForVisualReady } from "@openstudy/config/visual";
import { type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

interface SeededIds {
  readonly languagesDeckId: string;
  readonly japaneseDeckId: string;
  readonly vocabDeckId: string;
  readonly kanjiDeckId: string;
  readonly spanishDeckId: string;
  readonly scienceDeckId: string;
  readonly biologyDeckId: string;
  readonly mitoCardId: string;
  readonly chloroCard2Id: string;
}

async function clearPointerAndFocus(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
}

async function expectAlignedCountColumns(rows: readonly Locator[]): Promise<void> {
  expect(rows.length).toBeGreaterThanOrEqual(4);
  const firstRow = rows[0];
  if (!firstRow) {
    throw new Error("Expected at least one Deck row");
  }

  const refNew = await firstRow.getByTestId("deck-count-new").boundingBox();
  const refLearn = await firstRow.getByTestId("deck-count-learn").boundingBox();
  const refDue = await firstRow.getByTestId("deck-count-due").boundingBox();
  expect(refNew).not.toBeNull();
  expect(refLearn).not.toBeNull();
  expect(refDue).not.toBeNull();

  const refNewRight = Math.round((refNew?.x ?? 0) + (refNew?.width ?? 0));
  const refLearnRight = Math.round((refLearn?.x ?? 0) + (refLearn?.width ?? 0));
  const refDueRight = Math.round((refDue?.x ?? 0) + (refDue?.width ?? 0));

  for (const row of rows.slice(1)) {
    const newBox = await row.getByTestId("deck-count-new").boundingBox();
    const learnBox = await row.getByTestId("deck-count-learn").boundingBox();
    const dueBox = await row.getByTestId("deck-count-due").boundingBox();
    expect(
      Math.abs(Math.round((newBox?.x ?? 0) + (newBox?.width ?? 0)) - refNewRight),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(Math.round((learnBox?.x ?? 0) + (learnBox?.width ?? 0)) - refLearnRight),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(Math.round((dueBox?.x ?? 0) + (dueBox?.width ?? 0)) - refDueRight),
    ).toBeLessThanOrEqual(1);
  }
}

test.describe("Full-stack /app Deck Hierarchy and /app/browser 3-pane visual regression", () => {
  let server: ManagedHttpsOpenStudyServer;
  let signedInState: StorageState;
  let seeded: SeededIds;

  test.beforeAll(async ({ browser }) => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
    const email = "visual-learner@openstudy.test";
    const password = "e2e-visual-deck-browser-password-001";

    const bootstrap = Bun.spawnSync(
      [
        process.execPath,
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        email,
        "--name",
        "Study Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrap.exitCode, bootstrap.stderr.toString()).toBe(0);

    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);

    await pinSafeStudyDayRollover(context.request, server.origin);

    const headers = { origin: server.origin };
    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const { overview } = (await overviewRes.json()) as {
      overview: {
        noteTypes: Array<{ id: string; builtInKind: string | null }>;
      };
    };

    const basicNt = overview.noteTypes.find((nt) => nt.builtInKind === "basic");
    const reversedNt = overview.noteTypes.find((nt) => nt.builtInKind === "basic_reversed");
    const clozeNt = overview.noteTypes.find((nt) => nt.builtInKind === "cloze");
    if (!basicNt || !reversedNt || !clozeNt) {
      throw new Error("Expected built-in Basic, Basic Reversed, and Cloze Note Types");
    }

    const createDeck = async (name: string, parentDeckId: string | null): Promise<string> => {
      const res = await context.request.post(`${server.origin}/api/collection/decks`, {
        headers,
        data: { name, parentDeckId },
      });
      expect(res.status()).toBe(201);
      return ((await res.json()) as { deckId: string }).deckId;
    };

    const languagesDeckId = await createDeck("Languages", null);
    const japaneseDeckId = await createDeck("Japanese", languagesDeckId);
    const vocabDeckId = await createDeck("Core Vocab", japaneseDeckId);
    const kanjiDeckId = await createDeck("Kanji", japaneseDeckId);
    const spanishDeckId = await createDeck("Spanish", languagesDeckId);
    const grammarDeckId = await createDeck("Grammar", spanishDeckId);
    const scienceDeckId = await createDeck("Science", null);
    const biologyDeckId = await createDeck("Biology", scienceDeckId);

    const createNote = async (input: {
      noteTypeId: string;
      deckId: string;
      fields: Record<string, string>;
      tags: string[];
    }): Promise<string[]> => {
      const res = await context.request.post(`${server.origin}/api/collection/notes`, {
        headers,
        data: input,
      });
      expect(res.status()).toBe(201);
      const body = (await res.json()) as {
        note: { generatedCards: Array<{ id: string }> };
      };
      return body.note.generatedCards.map((c) => c.id);
    };

    // 1. Core Vocab: 1 Due Review Card + 2 New Cards
    const [vocabDueCardId = ""] = await createNote({
      noteTypeId: basicNt.id,
      deckId: vocabDeckId,
      fields: { Front: "食べる (taberu)", Back: "To eat" },
      tags: ["languages::japanese", "vocab::n5"],
    });
    await createNote({
      noteTypeId: basicNt.id,
      deckId: vocabDeckId,
      fields: { Front: "飲む (nomu)", Back: "To drink" },
      tags: ["languages::japanese", "vocab::n5"],
    });
    await createNote({
      noteTypeId: basicNt.id,
      deckId: vocabDeckId,
      fields: { Front: "読む (yomu)", Back: "To read" },
      tags: ["languages::japanese", "vocab::n5"],
    });

    // 2. Kanji: 1 Learning Card (rated Good -> 10m step, strictly inside 20m learn-ahead)
    const [kanjiLearnCardId = ""] = await createNote({
      noteTypeId: basicNt.id,
      deckId: kanjiDeckId,
      fields: { Front: "日 (nichi / hi)", Back: "Sun, day" },
      tags: ["languages::japanese", "kanji::n5"],
    });
    const rateRes = await context.request.post(`${server.origin}/api/study/rate`, {
      headers,
      data: {
        deckId: kanjiDeckId,
        cardId: kanjiLearnCardId,
        rating: 3,
        durationMs: 1800,
      },
    });
    expect(rateRes.status()).toBe(201);

    // 3. Spanish::Grammar: 2 New Cards (rolled up when Spanish is collapsed)
    await createNote({
      noteTypeId: basicNt.id,
      deckId: grammarDeckId,
      fields: { Front: "Ser vs. Estar", Back: "Essence vs. state or location" },
      tags: ["languages::spanish"],
    });
    await createNote({
      noteTypeId: basicNt.id,
      deckId: grammarDeckId,
      fields: { Front: "Por vs. Para", Back: "Cause/means vs. purpose/destination" },
      tags: ["languages::spanish"],
    });

    // 4. Science::Biology: deterministic Notes, Cards, and Tags for /app and /app/browser
    const [mitoCardId = ""] = await createNote({
      noteTypeId: basicNt.id,
      deckId: biologyDeckId,
      fields: {
        Front: "<b>Mitochondria</b>",
        Back: "Powerhouse generating <b>ATP</b> via cellular respiration",
      },
      tags: ["science::biology", "exam"],
    });

    const [, chloroCard2Id = ""] = await createNote({
      noteTypeId: reversedNt.id,
      deckId: biologyDeckId,
      fields: {
        Front: "Chloroplast",
        Back: "Organelle driving photosynthesis",
      },
      tags: ["science::plants", "exam"],
    });

    await createNote({
      noteTypeId: clozeNt.id,
      deckId: biologyDeckId,
      fields: {
        Text: "{{c1::ATP synthase}} drives {{c2::oxidative phosphorylation}}",
        "Back Extra": "Inner mitochondrial membrane",
      },
      tags: ["science::biology", "exam"],
    });

    const [membraneDueCardId = ""] = await createNote({
      noteTypeId: basicNt.id,
      deckId: biologyDeckId,
      fields: {
        Front: "Phospholipid Bilayer",
        Back: "Semi-permeable cell membrane barrier",
      },
      tags: ["science::biology"],
    });

    // Schedule due Review Cards (offset 0 -> due today) and suspended 14d Review Card
    const dueTodayRes = await context.request.post(`${server.origin}/api/collection/browser/bulk`, {
      headers,
      data: {
        action: "set_due_date",
        cardIds: [vocabDueCardId, membraneDueCardId],
        minOffsetDays: 0,
        maxOffsetDays: 0,
        updateInterval: true,
      },
    });
    expect(dueTodayRes.status()).toBe(200);

    const due14Res = await context.request.post(`${server.origin}/api/collection/browser/bulk`, {
      headers,
      data: {
        action: "set_due_date",
        cardIds: [chloroCard2Id],
        minOffsetDays: 14,
        maxOffsetDays: 14,
        updateInterval: true,
      },
    });
    expect(due14Res.status()).toBe(200);

    const suspendRes = await context.request.post(`${server.origin}/api/collection/browser/bulk`, {
      headers,
      data: {
        action: "set_card_state",
        cardIds: [chloroCard2Id],
        stateAction: "suspend",
      },
    });
    expect(suspendRes.status()).toBe(200);

    signedInState = await context.storageState();
    await context.close();

    seeded = {
      languagesDeckId,
      japaneseDeckId,
      vocabDeckId,
      kanjiDeckId,
      spanishDeckId,
      scienceDeckId,
      biologyDeckId,
      mitoCardId,
      chloroCard2Id,
    };
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("renders full-stack /app nested Deck hierarchy inside AppShell with aligned New/Learn/Due count columns", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: signedInState,
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
      colorScheme: "light",
    });
    const page = await context.newPage();
    const guard = attachPageErrorGuard(page);

    try {
      await pinVisualClock(page);
      await page.goto(`${server.origin}/app`);

      await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();

      // Collapse Spanish subdeck so expanded 3-level nesting and collapsed rollup render side by side
      await page.getByRole("button", { name: "Collapse Spanish" }).click();

      const langRow = page.getByTestId(`deck-row-${seeded.languagesDeckId}`);
      const jpRow = page.getByTestId(`deck-row-${seeded.japaneseDeckId}`);
      const vocabRow = page.getByTestId(`deck-row-${seeded.vocabDeckId}`);
      const kanjiRow = page.getByTestId(`deck-row-${seeded.kanjiDeckId}`);
      const spanishRow = page.getByTestId(`deck-row-${seeded.spanishDeckId}`);
      const scienceRow = page.getByTestId(`deck-row-${seeded.scienceDeckId}`);
      const biologyRow = page.getByTestId(`deck-row-${seeded.biologyDeckId}`);

      await expect(langRow.getByTestId("deck-count-new")).toHaveText("4");
      await expect(langRow.getByTestId("deck-count-learn")).toHaveText("1");
      await expect(langRow.getByTestId("deck-count-due")).toHaveText("1");

      await expect(spanishRow.getByTestId("deck-count-new")).toHaveText("2");
      await expect(scienceRow.getByTestId("deck-count-new")).toHaveText("4");
      await expect(scienceRow.getByTestId("deck-count-due")).toHaveText("1");

      await expectAlignedCountColumns([
        langRow,
        jpRow,
        vocabRow,
        kanjiRow,
        spanishRow,
        scienceRow,
        biologyRow,
      ]);

      await clearPointerAndFocus(page);
      await waitForVisualReady(page, { waitForCardIframes: false });

      await expect(page).toHaveScreenshot("app-deck-hierarchy.png");
      guard.assertClean();
    } finally {
      await context.close();
    }
  });

  test("renders full-stack /app/browser 3-pane layout with Filter Chips, seeded table rows, and Inspector opaque-iframe Card preview", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: signedInState,
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
      colorScheme: "light",
    });
    const page = await context.newPage();
    const guard = attachPageErrorGuard(page);

    try {
      await pinVisualClock(page);
      await page.goto(`${server.origin}/app/browser`);

      await expect(page.getByRole("heading", { name: "Browser", exact: true })).toBeVisible();
      await expect(page.getByTestId("browser-result-count")).toHaveText("12 Cards");

      // Filter via Sidebar Deck + Tag -> populates structured search query & active Filter Chips
      await page.getByTestId(`browser-sidebar-deck-${seeded.scienceDeckId}`).click();
      await page.getByTestId("browser-sidebar-tag-exam").click();

      await expect(page.getByTestId("browser-filter-chip-deck:Science")).toBeVisible();
      await expect(page.getByTestId("browser-filter-chip-tag:exam")).toBeVisible();
      await expect(page.getByTestId("browser-result-count")).toHaveText("5 Cards of 12");

      // Verify zero wall-clock YYYY-MM-DD timestamps appear in any filtered table row
      await expect(page.getByTestId(`browser-card-row-${seeded.mitoCardId}`)).toBeVisible();
      const visibleRowTexts = await page
        .locator('[data-testid^="browser-card-row-"]')
        .allTextContents();
      expect(visibleRowTexts).toHaveLength(5);
      for (const rowText of visibleRowTexts) {
        expect(rowText).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b/);
      }
      await expect(page.getByTestId(`browser-card-row-${seeded.chloroCard2Id}`)).toContainText(
        "Suspended",
      );
      await expect(page.getByTestId(`browser-card-row-${seeded.chloroCard2Id}`)).toContainText(
        "14d / 14.0d",
      );

      // Select Mitochondria row via Sort Field cell so table stays at scrollLeft = 0
      await page.getByTestId(`browser-card-row-${seeded.mitoCardId}`).locator("td").nth(1).click();
      await page
        .getByTestId("browser-filter-sidebar")
        .locator("> div")
        .evaluate((el) => {
          el.scrollTop = 0;
        });
      const inspector = page.getByTestId("browser-inspector");
      await expect(inspector.getByTestId("browser-inspector-note-panel")).toBeVisible();

      const previewSection = inspector.getByRole("region", { name: "Live Card preview" });
      await expect(previewSection).toBeVisible();
      await previewSection.getByRole("button", { name: "Back", exact: true }).click();

      const frame = previewSection.frameLocator("iframe");
      await expect(frame.locator("#qa")).toContainText("Mitochondria");
      await expect(frame.locator("#qa")).toContainText("Powerhouse generating ATP");

      await clearPointerAndFocus(page);
      await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });

      await expect(page).toHaveScreenshot("app-card-browser-inspector.png");
      guard.assertClean();
    } finally {
      await context.close();
    }
  });
});
