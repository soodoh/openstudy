import { type Browser, expect, test } from "@playwright/test";
import { startHttpsOpenStudyServer } from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

async function startSignedInStudyHarness(browser: Browser) {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  let context: Awaited<ReturnType<Browser["newContext"]>> | null = null;
  try {
    const password = "e2e-stale-study-tab-password-001";
    const email = "stale@openstudy.test";
    const admin = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        email,
        "--name",
        "Stale Tab Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    if (admin.exitCode !== 0) {
      throw new Error(admin.stderr.toString());
    }

    context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    const guard = attachPageErrorGuard(page);
    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await pinSafeStudyDayRollover(context.request, server.origin);

    const headers = { origin: server.origin };
    const overview = (await (
      await context.request.get(`${server.origin}/api/collection/overview`)
    ).json()) as {
      overview: { defaultDeckId: string; noteTypes: { id: string; builtInKind: string | null }[] };
    };
    const { defaultDeckId, noteTypes } = overview.overview;
    const basic = noteTypes.find(({ builtInKind }) => builtInKind === "basic");
    if (!basic) {
      throw new Error("Basic Note Type not found");
    }

    const activeContext = context;
    const createNote = async (id: string, front: string, back: string) => {
      const created = await activeContext.request.post(`${server.origin}/api/collection/notes`, {
        headers,
        data: {
          id,
          deckId: defaultDeckId,
          noteTypeId: basic.id,
          fields: { Front: front, Back: back },
          tags: [],
          operationId: `${id}-create`,
        },
      });
      expect(created.status()).toBe(201);
    };

    const getActiveCardId = async () => {
      const session = (await (
        await activeContext.request.get(
          `${server.origin}/api/study/session?deckId=${defaultDeckId}`,
        )
      ).json()) as { session: { card: { cardId: string } } };
      return session.session.card.cardId;
    };

    const addNoteInSecondTab = async (front: string, back: string) => {
      const secondTab = await activeContext.newPage();
      const secondGuard = attachPageErrorGuard(secondTab);
      await secondTab.goto(`${server.origin}/app`);
      await secondTab.getByRole("button", { name: "Add Note" }).first().click();
      const addDialog = secondTab.getByRole("dialog", { name: "Add Note" });
      await addDialog.getByRole("textbox", { name: "Front", exact: true }).fill(front);
      await addDialog.getByRole("textbox", { name: "Back", exact: true }).fill(back);
      await addDialog.getByRole("button", { name: "Add Note", exact: true }).click();
      await expect(addDialog.getByTestId("note-added-status")).toContainText("Added Note");
      secondGuard.assertClean();
      await secondTab.close();
    };

    return {
      server,
      context: activeContext,
      page,
      guard,
      headers,
      defaultDeckId,
      createNote,
      getActiveCardId,
      addNoteInSecondTab,
      stop: async () => {
        await activeContext.close();
        await server.stop();
      },
    };
  } catch (error) {
    if (context) {
      await context.close();
    }
    await server.stop();
    throw error;
  }
}

test("a study tab whose Card was answered elsewhere shows a notice and the next session (#155)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("stale-note", "Stale question", "Stale answer");

    await harness.page.goto(`${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Stale question",
    );

    // Another tab answers the same Card first.
    const cardId = await harness.getActiveCardId();
    const answered = await harness.context.request.post(`${harness.server.origin}/api/study/rate`, {
      headers: harness.headers,
      data: {
        deckId: harness.defaultDeckId,
        cardId,
        rating: 4,
        durationMs: 1000,
        operationId: "other-tab-rating",
      },
    });
    expect(answered.status()).toBe(201);

    // The first tab still shows the Card. Rating it is refused, with a notice, not an error.
    await harness.page.getByRole("button", { name: "Show Answer" }).click();
    await harness.page.getByTestId("rate-button-3").click();
    await expect(harness.page.getByTestId("study-toast")).toContainText(
      "This card is no longer due.",
    );
    await expect(harness.page.getByText("All caught up")).toBeVisible();
    await expect(harness.page.getByTestId("study-toast")).not.toContainText(
      "Could not record Review.",
    );
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("rating recovers without reloading when another tab changes the Collection after reveal (#276)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("first-note", "First question", "First answer");
    const firstCardId = await harness.getActiveCardId();

    await harness.page.goto(`${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "First question",
    );
    await harness.page.getByRole("button", { name: "Show Answer" }).click();
    await expect(harness.page.getByTestId("rate-button-3")).toBeVisible();

    // A second tab adds a Note after the first tab revealed the Card, advancing the revision.
    await harness.addNoteInSecondTab("Second tab question", "Second tab answer");

    // First attempt hits STALE_BASE_REVISION, refreshes session and reveal, and shows plain text.
    const rateStatuses: number[] = [];
    harness.page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/study/rate") {
        rateStatuses.push(response.status());
      }
    });
    await harness.page.getByTestId("rate-button-3").click();
    const toast = harness.page.getByTestId("study-toast");
    await expect(toast).toBeVisible();
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).not.toContainText(/revision|\d/i);

    // Retrying without reloading succeeds and records exactly one Review for the first Card.
    await expect(harness.page.getByTestId("rate-button-3")).toBeEnabled();
    await harness.page.getByTestId("rate-button-3").click();
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Second tab question",
    );
    expect(rateStatuses).toEqual([409, 201]);

    const cardInfo = (await (
      await harness.context.request.get(
        `${harness.server.origin}/api/study/cards/${encodeURIComponent(firstCardId)}/info`,
      )
    ).json()) as { cardInfo: { reviews: readonly unknown[] } };
    expect(cardInfo.cardInfo.reviews).toHaveLength(1);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("rating a Card answered after reveal still shows no longer due without duplicate Review (#276)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("race-note", "Race question", "Race answer");
    const cardId = await harness.getActiveCardId();

    await harness.page.goto(`${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText("Race question");
    await harness.page.getByRole("button", { name: "Show Answer" }).click();
    await expect(harness.page.getByTestId("rate-button-3")).toBeVisible();

    // Another tab answers this same Card AFTER the first tab revealed it, so rate sends a stale baseRevision.
    const answered = await harness.context.request.post(`${harness.server.origin}/api/study/rate`, {
      headers: harness.headers,
      data: {
        deckId: harness.defaultDeckId,
        cardId,
        rating: 4,
        durationMs: 1000,
        operationId: "other-tab-after-reveal",
      },
    });
    expect(answered.status()).toBe(201);

    const rateStatuses: number[] = [];
    harness.page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/study/rate") {
        rateStatuses.push(response.status());
      }
    });
    await harness.page.getByTestId("rate-button-3").click();
    const toast = harness.page.getByTestId("study-toast");
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).toContainText("This card is no longer due.");
    await expect(harness.page.getByText("All caught up")).toBeVisible();
    expect(rateStatuses).toEqual([409]);

    const cardInfo = (await (
      await harness.context.request.get(
        `${harness.server.origin}/api/study/cards/${encodeURIComponent(cardId)}/info`,
      )
    ).json()) as { cardInfo: { reviews: readonly unknown[] } };
    expect(cardInfo.cardInfo.reviews).toHaveLength(1);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Bury, Suspend, and Undo recover from a stale revision without reloading (#276)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("bury-note", "Bury question", "Bury answer");
    await harness.createNote("suspend-note", "Suspend question", "Suspend answer");

    const actionStatuses: number[] = [];
    const undoStatuses: number[] = [];
    harness.page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      if (pathname === "/api/study/action") actionStatuses.push(response.status());
      if (pathname === "/api/study/undo") undoStatuses.push(response.status());
    });

    await harness.page.goto(`${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText("Bury question");
    await harness.page.getByRole("button", { name: "Show Answer" }).click();

    const toast = harness.page.getByTestId("study-toast");
    const runCardMenuAction = async (label: string) => {
      await harness.page.getByRole("button", { name: "Card actions" }).click();
      await harness.page.getByRole("menuitem", { name: label }).click();
    };

    // 1. Bury Card hits STALE_BASE_REVISION, recovers, then succeeds on retry.
    await harness.addNoteInSecondTab("Added before bury", "Back");
    await runCardMenuAction("Bury Card");
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).not.toContainText(/revision|\d/i);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText("Bury question");

    await runCardMenuAction("Bury Card");
    await expect(toast).toContainText("Buried Card until tomorrow.");
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Suspend question",
    );

    // 2. Undo hits STALE_BASE_REVISION, keeps its undo stack entry, then succeeds on retry.
    await harness.addNoteInSecondTab("Added before undo", "Back");
    const undoButton = harness.page.getByTestId("study-undo-button");
    await expect(undoButton).toBeEnabled();
    await undoButton.click();
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).not.toContainText(/revision|\d/i);
    await expect(undoButton).toBeEnabled();

    await undoButton.click();
    await expect(toast).toContainText("Bury Card undone.");
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText("Bury question");

    // 3. Suspend Card hits STALE_BASE_REVISION, recovers, then succeeds on retry.
    await harness.addNoteInSecondTab("Added before suspend", "Back");
    await runCardMenuAction("Suspend Card");
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).not.toContainText(/revision|\d/i);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText("Bury question");

    await runCardMenuAction("Suspend Card");
    await expect(toast).toContainText("Suspended Card.");
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Suspend question",
    );

    expect(actionStatuses).toEqual([409, 200, 409, 200]);
    expect(undoStatuses).toEqual([409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("rating a revealed learn-ahead Card recovers when a Note added in another tab preempts the queue (#276)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("learn-ahead-note", "Learn-ahead question", "Learn-ahead answer");
    const cardId = await harness.getActiveCardId();

    await harness.page.goto(`${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Learn-ahead question",
    );

    // Rate the sole New Card Good so it enters learn_ahead (10m step under default preset).
    await harness.page.getByRole("button", { name: "Show Answer" }).click();
    await harness.page.getByTestId("rate-button-3").click();
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Learn-ahead question",
    );
    await harness.page.getByRole("button", { name: "Show Answer" }).click();
    await expect(harness.page.getByTestId("rate-button-3")).toBeVisible();

    // Second tab adds a new Note, whose Card sorts ahead of learn_ahead in buildStudyQueue.
    await harness.addNoteInSecondTab("Preempting new question", "Preempting answer");

    const rateStatuses: number[] = [];
    harness.page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/study/rate") {
        rateStatuses.push(response.status());
      }
    });

    await harness.page.getByTestId("rate-button-3").click();
    const toast = harness.page.getByTestId("study-toast");
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).not.toContainText("This card is no longer due.");
    await expect(toast).not.toContainText(/revision|\d/i);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Learn-ahead question",
    );

    // Retrying rates the learn-ahead Card (not the preempting Note) and records one new Review.
    await expect(harness.page.getByTestId("rate-button-3")).toBeEnabled();
    await harness.page.getByTestId("rate-button-3").click();
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Preempting new question",
    );
    expect(rateStatuses).toEqual([409, 201]);

    const cardInfo = (await (
      await harness.context.request.get(
        `${harness.server.origin}/api/study/cards/${encodeURIComponent(cardId)}/info`,
      )
    ).json()) as { cardInfo: { reviews: readonly unknown[] } };
    expect(cardInfo.cardInfo.reviews).toHaveLength(2);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});
