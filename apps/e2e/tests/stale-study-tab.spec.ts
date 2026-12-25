import { type Browser, expect, type Page, test } from "@playwright/test";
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
      overview: {
        defaultDeckId: string;
        studyDay: string;
        noteTypes: { id: string; builtInKind: string | null }[];
      };
    };
    const { defaultDeckId, studyDay, noteTypes } = overview.overview;
    const basic = noteTypes.find(({ builtInKind }) => builtInKind === "basic");
    if (!basic) {
      throw new Error("Basic Note Type not found");
    }
    const basicReversed = noteTypes.find(({ builtInKind }) => builtInKind === "basic_reversed");
    if (!basicReversed) {
      throw new Error("Basic (and reversed card) Note Type not found");
    }
    const cloze = noteTypes.find(({ builtInKind }) => builtInKind === "cloze");
    if (!cloze) {
      throw new Error("Cloze Note Type not found");
    }

    const activeContext = context;
    const createNote = async (
      id: string,
      front: string,
      back: string,
      tags: readonly string[] = [],
    ) => {
      const created = await activeContext.request.post(`${server.origin}/api/collection/notes`, {
        headers,
        data: {
          id,
          deckId: defaultDeckId,
          noteTypeId: basic.id,
          fields: { Front: front, Back: back },
          tags,
          operationId: `${id}-create`,
        },
      });
      expect(created.status()).toBe(201);
    };

    const createReversedNote = async (id: string, front: string, back: string) => {
      const created = await activeContext.request.post(`${server.origin}/api/collection/notes`, {
        headers,
        data: {
          id,
          deckId: defaultDeckId,
          noteTypeId: basicReversed.id,
          fields: { Front: front, Back: back },
          tags: [],
          operationId: `${id}-create`,
        },
      });
      expect(created.status()).toBe(201);
    };

    const createClozeNote = async (id: string, text: string, backExtra = "") => {
      const created = await activeContext.request.post(`${server.origin}/api/collection/notes`, {
        headers,
        data: {
          id,
          deckId: defaultDeckId,
          noteTypeId: cloze.id,
          fields: { Text: text, "Back Extra": backExtra },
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
      studyDay,
      createNote,
      createReversedNote,
      createClozeNote,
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

function addStudyDays(studyDay: string, days: number): string {
  const date = new Date(`${studyDay}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function gotoCaughtUpStudy(page: Page, url: string) {
  // ActiveStudyPage triggers a client mount GET /api/collection/overview whenever
  // session.status === "caught_up"; wait for it before mutating from another tab
  // so it cannot land after that mutation and silently update the page.
  const [initialOverview] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === "/api/collection/overview",
    ),
    page.goto(url),
  ]);
  expect(initialOverview.status()).toBe(200);
}

test("caught-up Deck Overview actions recover from stale revisions without reloading (#304)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("caught-up-note", "Buried question", "Buried answer");
    const cardId = await harness.getActiveCardId();
    const buried = await harness.context.request.post(`${harness.server.origin}/api/study/action`, {
      headers: harness.headers,
      data: {
        deckId: harness.defaultDeckId,
        cardId,
        action: "bury_card",
        operationId: "bury-for-caught-up",
      },
    });
    expect(buried.status()).toBe(200);

    const deckPatchStatuses: number[] = [];
    const unburyStatuses: number[] = [];
    harness.page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      if (pathname === `/api/collection/decks/${harness.defaultDeckId}`) {
        deckPatchStatuses.push(response.status());
      }
      if (pathname === `/api/collection/decks/${harness.defaultDeckId}/unbury`) {
        unburyStatuses.push(response.status());
      }
    });

    await gotoCaughtUpStudy(
      harness.page,
      `${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`,
    );
    await expect(harness.page.getByTestId("deck-overview-screen")).toBeVisible();
    await expect(harness.page.getByTestId("deck-overview-buried-count")).toHaveText("1");

    const toast = harness.page.getByTestId("study-toast");
    const limitsForm = harness.page.getByTestId("deck-overview-today-limits");
    const targetDate = addStudyDays(harness.studyDay, 30);

    // 1. Save today's limits hits 409, keeps typed value and shows plain-language error, then succeeds.
    await limitsForm.getByLabel("New cards today").fill("25");
    await harness.addNoteInSecondTab("Added before save limits", "Back");
    await limitsForm.getByRole("button", { name: "Save today's limits" }).click();
    const limitsAlert = limitsForm.getByRole("alert");
    await expect(limitsAlert).toBeVisible();
    await expect(limitsAlert).toContainText("Your Collection changed elsewhere.");
    await expect(limitsAlert).not.toContainText(/revision|\d/i);
    await expect(limitsForm.getByLabel("New cards today")).toHaveValue("25");
    await expect(harness.page.getByTestId("deck-overview-screen")).toBeVisible();

    await limitsForm.getByRole("button", { name: "Save today's limits" }).click();
    await expect(toast).toContainText("Updated today-only limits");

    // 2. Reset today's limits hits 409, shows plain-language error, then succeeds.
    await harness.addNoteInSecondTab("Added before clear limits", "Back");
    await limitsForm.getByRole("button", { name: "Reset today's limits" }).click();
    await expect(limitsAlert).toBeVisible();
    await expect(limitsAlert).toContainText("Your Collection changed elsewhere.");
    await expect(limitsAlert).not.toContainText(/revision|\d/i);

    await limitsForm.getByRole("button", { name: "Reset today's limits" }).click();
    await expect(toast).toContainText("Reset today-only daily limits.");

    // 3. Save Exam Deadline hits 409, keeps dialog open with values and plain-language error, then succeeds.
    await harness.page.getByTestId("deck-overview-manage-exam-deadline").click();
    const examDialog = harness.page.getByRole("dialog", { name: "Exam Deadline" });
    await examDialog.getByLabel("Target date").fill(targetDate);
    await examDialog.getByLabel("Lead-time margin (days)").fill("3");
    await harness.addNoteInSecondTab("Added before exam deadline", "Back");
    await examDialog.getByRole("button", { name: "Set Exam Deadline" }).click();
    const examError = examDialog.getByTestId("exam-deadline-dialog-error");
    await expect(examError).toBeVisible();
    await expect(examError).toContainText("Your Collection changed elsewhere.");
    await expect(examError).not.toContainText(/revision|\d/i);
    await expect(examDialog.getByLabel("Target date")).toHaveValue(targetDate);
    await expect(examDialog.getByLabel("Lead-time margin (days)")).toHaveValue("3");

    await examDialog.getByRole("button", { name: "Set Exam Deadline" }).click();
    await expect(examDialog).toHaveCount(0);
    await expect(toast).toContainText(`Saved Exam Deadline (${targetDate}).`);

    // 4. Unbury hits 409, shows plain-language info toast, then succeeds on retry.
    await harness.addNoteInSecondTab("Added before unbury", "Back");
    const unburyButton = harness.page.getByTestId("deck-overview-unbury-button");
    await unburyButton.click();
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).toContainText("Your Collection changed elsewhere.");
    await expect(toast).not.toContainText(/revision|\d/i);

    await unburyButton.click();
    await expect(toast).toContainText("Unburied 1 Card.");
    await expect(harness.page.getByTestId("deck-overview-buried-count")).toHaveText("0");

    expect(deckPatchStatuses).toEqual([409, 200, 409, 200, 409, 200]);
    expect(unburyStatuses).toEqual([409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("caught-up Filtered Deck Rebuild recovers from stale revisions without reloading (#304)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("fd-note", "Filtered question", "Filtered answer", ["fd-match"]);

    const createdFd = (await (
      await harness.context.request.post(`${harness.server.origin}/api/collection/filtered-decks`, {
        headers: harness.headers,
        data: {
          name: "Stale FD",
          filters: [{ search: "tag:fd-match", limit: 10, order: "order_added" }],
          reschedule: true,
          cramDelays: { againMinutes: 1, hardMinutes: 10, goodMinutes: 15 },
          buildNow: true,
          operationId: "create-stale-fd",
        },
      })
    ).json()) as { filteredDeckId: string; pulledCount: number };
    expect(createdFd.pulledCount).toBe(1);

    const fdSession = (await (
      await harness.context.request.get(
        `${harness.server.origin}/api/study/session?filteredDeckId=${encodeURIComponent(createdFd.filteredDeckId)}`,
      )
    ).json()) as { session: { card: { cardId: string } } };

    const buried = await harness.context.request.post(`${harness.server.origin}/api/study/action`, {
      headers: harness.headers,
      data: {
        filteredDeckId: createdFd.filteredDeckId,
        cardId: fdSession.session.card.cardId,
        action: "bury_card",
        operationId: "bury-fd-card",
      },
    });
    expect(buried.status()).toBe(200);

    const rebuildStatuses: number[] = [];
    harness.page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      if (pathname === `/api/collection/filtered-decks/${createdFd.filteredDeckId}/rebuild`) {
        rebuildStatuses.push(response.status());
      }
    });

    await gotoCaughtUpStudy(
      harness.page,
      `${harness.server.origin}/app/study?filteredDeckId=${encodeURIComponent(createdFd.filteredDeckId)}`,
    );
    await expect(harness.page.getByTestId("filtered-deck-caught-up")).toBeVisible();
    const toast = harness.page.getByTestId("study-toast");

    // Rebuild Filtered Deck hits 409, shows plain-language info toast, then succeeds on retry.
    await harness.addNoteInSecondTab("Unrelated before rebuild", "Back");
    await harness.page.getByTestId("filtered-deck-caught-up-rebuild").click();
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).toContainText("Your Collection changed elsewhere.");
    await expect(toast).not.toContainText(/revision|\d/i);

    await harness.page.getByTestId("filtered-deck-caught-up-rebuild").click();
    await expect(harness.page.getByTestId("filtered-deck-caught-up")).toBeVisible();
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).toContainText("Rebuilt Filtered Deck (");
    await expect(toast).not.toContainText("Your Collection changed elsewhere.");
    await expect.poll(() => rebuildStatuses).toEqual([409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("caught-up Filtered Deck Empty to Home Decks stays reachable for buried Cards and recovers from stale revisions (#310)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("fd-empty-note", "Filtered question", "Filtered answer", [
      "fd-empty-match",
    ]);

    const createdFd = (await (
      await harness.context.request.post(`${harness.server.origin}/api/collection/filtered-decks`, {
        headers: harness.headers,
        data: {
          name: "Empty FD",
          filters: [{ search: "tag:fd-empty-match", limit: 10, order: "order_added" }],
          reschedule: true,
          cramDelays: { againMinutes: 1, hardMinutes: 10, goodMinutes: 15 },
          buildNow: true,
          operationId: "create-empty-fd",
        },
      })
    ).json()) as { filteredDeckId: string; pulledCount: number };
    expect(createdFd.pulledCount).toBe(1);

    const fdSession = (await (
      await harness.context.request.get(
        `${harness.server.origin}/api/study/session?filteredDeckId=${encodeURIComponent(createdFd.filteredDeckId)}`,
      )
    ).json()) as { session: { card: { cardId: string } } };
    const cardId = fdSession.session.card.cardId;

    const buried = await harness.context.request.post(`${harness.server.origin}/api/study/action`, {
      headers: harness.headers,
      data: {
        filteredDeckId: createdFd.filteredDeckId,
        cardId,
        action: "bury_card",
        operationId: "bury-empty-fd-card",
      },
    });
    expect(buried.status()).toBe(200);

    const emptyStatuses: number[] = [];
    harness.page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      if (pathname === `/api/collection/filtered-decks/${createdFd.filteredDeckId}/empty`) {
        emptyStatuses.push(response.status());
      }
    });

    await gotoCaughtUpStudy(
      harness.page,
      `${harness.server.origin}/app/study?filteredDeckId=${encodeURIComponent(createdFd.filteredDeckId)}`,
    );
    await expect(harness.page.getByTestId("filtered-deck-caught-up")).toBeVisible();
    const emptyButton = harness.page.getByTestId("filtered-deck-caught-up-empty");
    await expect(emptyButton).toBeVisible();
    await expect(emptyButton).toHaveText("Empty to Home Decks");
    const toast = harness.page.getByTestId("study-toast");

    // Empty to Home Decks hits 409, shows plain-language info toast, keeps button visible, then succeeds on retry.
    await harness.addNoteInSecondTab("Unrelated before empty", "Back");
    await emptyButton.click();
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).toContainText("Your Collection changed elsewhere.");
    await expect(toast).not.toContainText(/revision|\d/i);
    await expect(emptyButton).toBeVisible();

    await emptyButton.click();
    await expect(harness.page.getByTestId("filtered-deck-caught-up")).toBeVisible();
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).toContainText("Returned 1 Card to Home Decks.");
    await expect(toast).not.toContainText("Your Collection changed elsewhere.");
    await expect(emptyButton).toHaveCount(0);
    await expect.poll(() => emptyStatuses).toEqual([409, 200]);

    const infoRes = await harness.context.request.get(
      `${harness.server.origin}/api/study/cards/${encodeURIComponent(cardId)}/info`,
    );
    expect(infoRes.status()).toBe(200);
    const infoJson = (await infoRes.json()) as {
      cardInfo: {
        scheduling: { filteredDeckId: string | null; buriedUntilDay: string | null };
      };
    };
    expect(infoJson.cardInfo.scheduling.filteredDeckId).toBeNull();
    expect(infoJson.cardInfo.scheduling.buriedUntilDay).not.toBeNull();

    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Edit-in-Review recovers from unrelated stale revisions and refuses overwriting concurrent Note changes (#304)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("edit-note", "Original question", "Original answer");

    const patchStatuses: number[] = [];
    harness.page.on("response", (response) => {
      if (
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === "/api/collection/notes/edit-note"
      ) {
        patchStatuses.push(response.status());
      }
    });

    await harness.page.goto(`${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Original question",
    );

    const openEditDrawer = async () => {
      await harness.page.getByRole("button", { name: "Card actions" }).click();
      await harness.page.getByRole("menuitem", { name: /Edit Note/i }).click();
      const drawer = harness.page.getByRole("dialog", { name: "Edit Note" });
      await expect(drawer.getByRole("textbox", { name: "Front", exact: true })).toBeVisible();
      return drawer;
    };

    // 1. Unrelated Collection change: refreshes revision, keeps draft, and retry succeeds without reopening.
    const drawer = await openEditDrawer();
    const frontInput = drawer.getByRole("textbox", { name: "Front", exact: true });
    await frontInput.fill("Updated question");
    await harness.addNoteInSecondTab("Added while editing", "Back");
    await drawer.getByRole("button", { name: "Save Note" }).click();

    const alert = drawer.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("Your Collection changed elsewhere.");
    await expect(alert).not.toContainText(/revision|\d/i);
    await expect(frontInput).toContainText("Updated question");

    await drawer.getByRole("button", { name: "Save Note" }).click();
    await expect(drawer).toHaveCount(0);
    await expect(harness.page.getByTestId("study-toast")).toContainText("Saved Note changes.");
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Updated question",
    );

    // 2. Concurrent edit to the same Note: refuses silent overwrite and preserves draft.
    const secondDrawer = await openEditDrawer();
    const secondFrontInput = secondDrawer.getByRole("textbox", { name: "Front", exact: true });
    await secondFrontInput.fill("Local draft edit");

    const externalEdit = await harness.context.request.patch(
      `${harness.server.origin}/api/collection/notes/edit-note`,
      {
        headers: harness.headers,
        data: {
          fields: { Front: "Other tab edit", Back: "Original answer" },
          tags: [],
          confirmOrphanCards: false,
          operationId: "other-tab-edit-note",
        },
      },
    );
    expect(externalEdit.status()).toBe(200);

    await secondDrawer.getByRole("button", { name: "Save Note" }).click();
    const secondAlert = secondDrawer.getByRole("alert");
    await expect(secondAlert).toBeVisible();
    await expect(secondAlert).toContainText("This Note changed elsewhere.");
    await expect(secondAlert).not.toContainText(/revision|\d/i);
    await expect(secondFrontInput).toContainText("Local draft edit");

    // Retrying still refuses to clobber the other tab's edit.
    await secondDrawer.getByRole("button", { name: "Save Note" }).click();
    await expect(secondAlert).toContainText("This Note changed elsewhere.");

    const serverDetail = (await (
      await harness.context.request.get(`${harness.server.origin}/api/collection/notes/edit-note`)
    ).json()) as { noteDetail: { note: { fields: { Front: string } } } };
    expect(serverDetail.noteDetail.note.fields.Front).toBe("Other tab edit");

    // 3. Same Note moved to Trash elsewhere: refuses to save and shows plain-language notice.
    const trashed = await harness.context.request.delete(
      `${harness.server.origin}/api/collection/notes/edit-note`,
      {
        headers: harness.headers,
        data: { operationId: "other-tab-trash-note" },
      },
    );
    expect(trashed.status()).toBe(200);

    await secondDrawer.getByRole("button", { name: "Save Note" }).click();
    await expect(secondAlert).toContainText("moved to Trash or removed elsewhere");
    await expect(secondAlert).not.toContainText(/revision|\d/i);

    expect(patchStatuses).toEqual([409, 200, 409, 409, 409]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Study Now clears a stale Unbury toast after another tab already unburied the Card (#304)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("unburied-elsewhere-note", "Unburied question", "Unburied answer");
    const cardId = await harness.getActiveCardId();
    const buried = await harness.context.request.post(`${harness.server.origin}/api/study/action`, {
      headers: harness.headers,
      data: {
        deckId: harness.defaultDeckId,
        cardId,
        action: "bury_card",
        operationId: "bury-before-other-tab-unbury",
      },
    });
    expect(buried.status()).toBe(200);

    await gotoCaughtUpStudy(
      harness.page,
      `${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`,
    );
    await expect(harness.page.getByTestId("deck-overview-screen")).toBeVisible();
    const unburyButton = harness.page.getByTestId("deck-overview-unbury-button");
    await expect(unburyButton).toBeVisible();

    // Another tab unburies the Card, advancing the Collection revision.
    const unburied = await harness.context.request.post(
      `${harness.server.origin}/api/collection/decks/${harness.defaultDeckId}/unbury`,
      {
        headers: harness.headers,
        data: { operationId: "other-tab-unbury" },
      },
    );
    expect(unburied.status()).toBe(200);

    await unburyButton.click();
    const toast = harness.page.getByTestId("study-toast");
    await expect(toast).toHaveAttribute("data-toast-tone", "info");
    await expect(toast).toContainText("Your Collection changed elsewhere.");
    await expect(unburyButton).toHaveCount(0);

    const studyNowButton = harness.page.getByTestId("deck-overview-study-now");
    await expect(studyNowButton).toBeVisible();
    await studyNowButton.click();
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Unburied question",
    );
    await expect(toast).toHaveCount(0);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Edit-in-Review closes Orphaned Card dialog and surfaces plain-language notice on stale revision (#304)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createClozeNote(
      "orphan-stale-note",
      "{{c1::Paris}} is the capital of {{c2::France}}",
    );

    const patchStatuses: number[] = [];
    harness.page.on("response", (response) => {
      if (
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === "/api/collection/notes/orphan-stale-note"
      ) {
        patchStatuses.push(response.status());
      }
    });

    await harness.page.goto(`${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "is the capital of France",
    );

    await harness.page.getByRole("button", { name: "Card actions" }).click();
    await harness.page.getByRole("menuitem", { name: /Edit Note/i }).click();
    const drawer = harness.page.getByRole("dialog", { name: "Edit Note" });
    const textInput = drawer.getByRole("textbox", { name: "Text", exact: true });
    await expect(textInput).toBeVisible();

    // Remove c1 to trigger ORPHAN_CONFIRMATION_REQUIRED.
    await textInput.fill("Paris is the capital of {{c2::France}}");
    await drawer.getByRole("button", { name: "Save Note" }).click();

    const orphanDialog = drawer.getByTestId("orphan-confirmation-dialog");
    await expect(orphanDialog).toBeVisible();
    await expect(orphanDialog).toContainText("Cloze 1");

    // Advance the Collection revision before confirming.
    await harness.addNoteInSecondTab("Added before orphan confirm", "Back");
    await orphanDialog.getByRole("button", { name: "Confirm & move to Trash" }).click();

    await expect(orphanDialog).toHaveCount(0);
    const alert = drawer.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("Your Collection changed elsewhere.");
    await expect(alert).not.toContainText(/revision|\d/i);
    await expect(textInput).toContainText("Paris is the capital of");

    // Retry recomputes fresh orphan impact against the updated revision and succeeds on confirm.
    await drawer.getByRole("button", { name: "Save Note" }).click();
    await expect(orphanDialog).toBeVisible();
    await orphanDialog.getByRole("button", { name: "Confirm & move to Trash" }).click();
    await expect(drawer).toHaveCount(0);
    await expect(harness.page.getByTestId("study-toast")).toContainText(
      "Orphaned Card moved to Trash",
    );
    expect(patchStatuses).toEqual([409, 409, 409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("caught-up Unbury is not reverted by a delayed mount overview response (#331)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("delayed-overview-note", "Delayed question", "Delayed answer");
    const cardId = await harness.getActiveCardId();
    const buried = await harness.context.request.post(`${harness.server.origin}/api/study/action`, {
      headers: harness.headers,
      data: {
        deckId: harness.defaultDeckId,
        cardId,
        action: "bury_card",
        operationId: "bury-for-delayed-overview",
      },
    });
    expect(buried.status()).toBe(200);

    let markOverviewFetched!: () => void;
    const overviewFetched = new Promise<void>((resolve) => {
      markOverviewFetched = resolve;
    });
    let releaseDelayedOverview!: () => void;
    const delayedOverviewReleased = new Promise<void>((resolve) => {
      releaseDelayedOverview = resolve;
    });
    let intercepted = false;
    let capturedOverviewRevision = -1;
    let capturedBuriedCount = -1;

    await harness.page.route("**/api/collection/overview", async (route) => {
      if (route.request().method() !== "GET" || intercepted) {
        await route.continue();
        return;
      }
      intercepted = true;
      const response = await route.fetch();
      const payload = (await response.json()) as {
        overview: {
          collection: { revision: number };
          decks: { id: string; buriedCount: number }[];
        };
      };
      capturedOverviewRevision = payload.overview.collection.revision;
      capturedBuriedCount =
        payload.overview.decks.find(({ id }) => id === harness.defaultDeckId)?.buriedCount ?? -1;
      markOverviewFetched();
      await delayedOverviewReleased;
      await route.fulfill({ response, body: JSON.stringify(payload) });
    });

    const delayedOverviewResponse = harness.page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === "/api/collection/overview",
    );

    await harness.page.goto(`${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`);
    await overviewFetched;
    expect(capturedBuriedCount).toBe(1);
    await expect(harness.page.getByTestId("deck-overview-screen")).toBeVisible();
    await expect(harness.page.getByTestId("deck-overview-buried-count")).toHaveText("1");

    const unburyResponsePromise = harness.page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/collection/decks/${harness.defaultDeckId}/unbury`,
    );
    await harness.page.getByTestId("deck-overview-unbury-button").click();
    const unburyResponse = await unburyResponsePromise;
    expect(unburyResponse.status()).toBe(200);
    const unburyBody = (await unburyResponse.json()) as {
      overview: { collection: { revision: number } };
    };
    const postUnburyRevision = unburyBody.overview.collection.revision;
    expect(postUnburyRevision).toBeGreaterThan(capturedOverviewRevision);

    await expect(harness.page.getByTestId("deck-overview-buried-count")).toHaveText("0");
    await expect(harness.page.getByTestId("deck-overview-study-now")).toBeVisible();
    await expect(harness.page.getByTestId("deck-overview-unbury-button")).toHaveCount(0);

    // Release the older pre-unbury mount response and allow React to process it.
    releaseDelayedOverview();
    expect((await delayedOverviewResponse).status()).toBe(200);
    await harness.page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    await expect(harness.page.getByTestId("deck-overview-buried-count")).toHaveText("0");
    await expect(harness.page.getByTestId("deck-overview-study-now")).toBeVisible();
    await expect(harness.page.getByTestId("deck-overview-unbury-button")).toHaveCount(0);

    // Confirm observedRevision did not regress to the delayed mount revision.
    const limitsForm = harness.page.getByTestId("deck-overview-today-limits");
    await limitsForm.getByLabel("New cards today").fill("25");
    const patchRequestPromise = harness.page.waitForRequest(
      (request) =>
        request.method() === "PATCH" &&
        new URL(request.url()).pathname === `/api/collection/decks/${harness.defaultDeckId}`,
    );
    const patchResponsePromise = harness.page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === `/api/collection/decks/${harness.defaultDeckId}`,
    );
    await limitsForm.getByRole("button", { name: "Save today's limits" }).click();
    const patchRequest = await patchRequestPromise;
    const patchResponse = await patchResponsePromise;
    expect((patchRequest.postDataJSON() as { baseRevision: number }).baseRevision).toBe(
      postUnburyRevision,
    );
    expect(patchResponse.status()).toBe(200);
    await expect(harness.page.getByTestId("study-toast")).toContainText(
      "Updated today-only limits",
    );

    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Custom Study launcher from caught-up /app/study recovers from stale revisions without reloading (#311)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("cs-note-1", "Custom Study question 1", "Answer 1", ["cs-tag"]);
    await harness.createNote("cs-note-2", "Custom Study question 2", "Answer 2", ["cs-tag"]);

    const setZeroLimits = async (opId: string) => {
      const res = await harness.context.request.patch(
        `${harness.server.origin}/api/collection/decks/${harness.defaultDeckId}`,
        {
          headers: harness.headers,
          data: {
            overrides: {
              todayDailyLimits: {
                studyDay: harness.studyDay,
                newPerDay: 0,
                reviewsPerDay: 0,
              },
            },
            operationId: opId,
          },
        },
      );
      expect(res.status()).toBe(200);
    };

    await setZeroLimits("cs-zero-limits-1");

    const deckPatchStatuses: number[] = [];
    const fdCreateStatuses: number[] = [];
    const fdPatchStatuses: number[] = [];
    harness.page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      const method = response.request().method();
      if (method === "PATCH" && pathname === `/api/collection/decks/${harness.defaultDeckId}`) {
        deckPatchStatuses.push(response.status());
      }
      if (method === "POST" && pathname === "/api/collection/filtered-decks") {
        fdCreateStatuses.push(response.status());
      }
      if (method === "PATCH" && pathname.startsWith("/api/collection/filtered-decks/")) {
        fdPatchStatuses.push(response.status());
      }
    });

    // 1. Increase today's limits from caught-up /app/study hits 409, refreshes, preserves input, then retries cleanly.
    await gotoCaughtUpStudy(
      harness.page,
      `${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`,
    );
    await expect(harness.page.getByTestId("deck-overview-screen")).toBeVisible();
    await harness.page.getByTestId("open-custom-study-button").click();
    const csDialog = harness.page.getByTestId("custom-study-dialog");
    await expect(csDialog).toBeVisible();
    await csDialog.getByTestId("custom-study-extra-new").fill("5");

    await harness.addNoteInSecondTab("Added before CS limits", "Back");
    await csDialog.getByTestId("custom-study-submit").click();
    const csAlert = csDialog.getByRole("alert");
    await expect(csAlert).toBeVisible();
    await expect(csAlert).toContainText("Your Collection changed elsewhere.");
    await expect(csAlert).not.toContainText(/revision|\d/i);
    await expect(csDialog.getByTestId("custom-study-extra-new")).toHaveValue("5");

    await csDialog.getByTestId("custom-study-submit").click();
    await expect(csDialog).toHaveCount(0);
    await expect(harness.page.frameLocator("iframe").locator("#qa")).toContainText(
      "Custom Study question 1",
    );

    // 2. Create Filtered Deck from caught-up /app/study hits 409, refreshes, preserves form, then retries cleanly.
    await setZeroLimits("cs-zero-limits-2");
    await gotoCaughtUpStudy(
      harness.page,
      `${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`,
    );
    await harness.page.getByTestId("open-custom-study-button").click();
    await expect(csDialog).toBeVisible();
    await csDialog.getByTestId("custom-study-preset-study_by_state_or_tag").click();
    await csDialog.getByTestId("custom-study-card-state").selectOption("all");
    await csDialog.getByTestId("custom-study-fd-name").fill("Stale Custom FD");

    await harness.addNoteInSecondTab("Added before CS create FD", "Back");
    await csDialog.getByTestId("custom-study-submit").click();
    await expect(csAlert).toBeVisible();
    await expect(csAlert).toContainText("Your Collection changed elsewhere.");
    await expect(csAlert).not.toContainText(/revision|\d/i);
    await expect(csDialog.getByTestId("custom-study-fd-name")).toHaveValue("Stale Custom FD");

    await csDialog.getByTestId("custom-study-submit").click();
    await expect(csDialog).toHaveCount(0);
    await expect(harness.page).toHaveURL(/\/app\/study\?filteredDeckId=/);

    // 3. Rebuild existing Filtered Deck from caught-up /app/study hits 409, refreshes, then retries cleanly.
    await gotoCaughtUpStudy(
      harness.page,
      `${harness.server.origin}/app/study?deckId=${harness.defaultDeckId}`,
    );
    await harness.page.getByTestId("open-custom-study-button").click();
    await expect(csDialog).toBeVisible();
    await csDialog.getByTestId("custom-study-preset-study_by_state_or_tag").click();
    await csDialog.getByTestId("custom-study-card-state").selectOption("all");
    const targetSelect = csDialog.getByTestId("custom-study-target-filtered-deck");
    await expect(targetSelect).toBeVisible();
    const existingFdOption = await targetSelect
      .locator("option", { hasText: "Rebuild existing: Stale Custom FD" })
      .getAttribute("value");
    expect(existingFdOption).toBeTruthy();
    await targetSelect.selectOption(existingFdOption ?? "");

    await harness.addNoteInSecondTab("Added before CS rebuild FD", "Back");
    await csDialog.getByTestId("custom-study-submit").click();
    await expect(csAlert).toBeVisible();
    await expect(csAlert).toContainText("Your Collection changed elsewhere.");
    await expect(csAlert).not.toContainText(/revision|\d/i);

    await csDialog.getByTestId("custom-study-submit").click();
    await expect(csDialog).toHaveCount(0);
    await expect(harness.page).toHaveURL(/\/app\/study\?filteredDeckId=/);

    expect(deckPatchStatuses).toEqual([409, 200]);
    expect(fdCreateStatuses).toEqual([409, 201]);
    expect(fdPatchStatuses).toEqual([409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Deck Overview route (/app/decks/$deckId) recovers from stale revisions without reloading (#311)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("deck-overview-note", "Deck overview buried Q", "Answer");
    const cardId = await harness.getActiveCardId();
    const buried = await harness.context.request.post(`${harness.server.origin}/api/study/action`, {
      headers: harness.headers,
      data: {
        deckId: harness.defaultDeckId,
        cardId,
        action: "bury_card",
        operationId: "bury-for-deck-overview-route",
      },
    });
    expect(buried.status()).toBe(200);

    const deckPatchStatuses: number[] = [];
    const unburyStatuses: number[] = [];
    harness.page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      const method = response.request().method();
      if (method === "PATCH" && pathname === `/api/collection/decks/${harness.defaultDeckId}`) {
        deckPatchStatuses.push(response.status());
      }
      if (
        method === "POST" &&
        pathname === `/api/collection/decks/${harness.defaultDeckId}/unbury`
      ) {
        unburyStatuses.push(response.status());
      }
    });

    await harness.page.goto(`${harness.server.origin}/app/decks/${harness.defaultDeckId}`);
    await expect(harness.page.getByTestId("deck-overview-screen")).toBeVisible();
    await expect(harness.page.getByTestId("deck-overview-buried-count")).toHaveText("1");

    const statusBanner = harness.page.getByTestId("deck-overview-status");
    const limitsForm = harness.page.getByTestId("deck-overview-today-limits");
    const targetDate = addStudyDays(harness.studyDay, 30);

    // 1. Save today's limits
    await limitsForm.getByLabel("New cards today").fill("25");
    await harness.addNoteInSecondTab("Deck route before save limits", "Back");
    await limitsForm.getByRole("button", { name: "Save today's limits" }).click();
    const limitsAlert = limitsForm.getByRole("alert");
    await expect(limitsAlert).toContainText("Your Collection changed elsewhere.");
    await expect(limitsAlert).not.toContainText(/revision|\d/i);
    await expect(limitsForm.getByLabel("New cards today")).toHaveValue("25");

    await limitsForm.getByRole("button", { name: "Save today's limits" }).click();
    await expect(statusBanner).toContainText("Updated today-only limits");

    // 2. Reset today's limits
    await harness.addNoteInSecondTab("Deck route before reset limits", "Back");
    await limitsForm.getByRole("button", { name: "Reset today's limits" }).click();
    await expect(limitsAlert).toContainText("Your Collection changed elsewhere.");
    await expect(limitsAlert).not.toContainText(/revision|\d/i);

    await limitsForm.getByRole("button", { name: "Reset today's limits" }).click();
    await expect(statusBanner).toContainText("Reset today-only daily limits.");

    // 3. Save Exam Deadline
    await harness.page.getByTestId("deck-overview-manage-exam-deadline").click();
    const examDialog = harness.page.getByRole("dialog", { name: "Exam Deadline" });
    await examDialog.getByLabel("Target date").fill(targetDate);
    await examDialog.getByLabel("Lead-time margin (days)").fill("3");
    await harness.addNoteInSecondTab("Deck route before exam deadline", "Back");
    await examDialog.getByRole("button", { name: "Set Exam Deadline" }).click();
    const examError = examDialog.getByTestId("exam-deadline-dialog-error");
    await expect(examError).toContainText("Your Collection changed elsewhere.");
    await expect(examError).not.toContainText(/revision|\d/i);
    await expect(examDialog.getByLabel("Target date")).toHaveValue(targetDate);

    await examDialog.getByRole("button", { name: "Set Exam Deadline" }).click();
    await expect(examDialog).toHaveCount(0);
    await expect(statusBanner).toContainText(`Saved Exam Deadline (${targetDate}).`);

    // 4. Unbury
    await harness.addNoteInSecondTab("Deck route before unbury", "Back");
    const unburyButton = harness.page.getByTestId("deck-overview-unbury-button");
    await unburyButton.click();
    await expect(statusBanner).toContainText("Your Collection changed elsewhere.");
    await expect(statusBanner).not.toContainText(/revision|\d/i);
    await expect(harness.page.getByTestId("deck-overview-error")).toHaveCount(0);
    await expect(unburyButton).toBeVisible();

    await unburyButton.click();
    await expect(statusBanner).toContainText("Unburied 1 Card.");
    await expect(harness.page.getByTestId("deck-overview-buried-count")).toHaveText("0");

    expect(deckPatchStatuses).toEqual([409, 200, 409, 200, 409, 200]);
    expect(unburyStatuses).toEqual([409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Decks index route (/app) Deck and Filtered Deck mutations recover from stale revisions (#311)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    // Create a subdeck under Default so "Apply preset to subdecks" is available.
    const subdeckRes = await harness.context.request.post(
      `${harness.server.origin}/api/collection/decks`,
      {
        headers: harness.headers,
        data: {
          name: "Subdeck",
          parentDeckId: harness.defaultDeckId,
          operationId: "create-index-subdeck",
        },
      },
    );
    expect(subdeckRes.status()).toBe(201);

    await harness.createNote("idx-buried-note", "Buried index Q", "Answer", ["idx-fd"]);
    const buriedCardId = await harness.getActiveCardId();
    const buried = await harness.context.request.post(`${harness.server.origin}/api/study/action`, {
      headers: harness.headers,
      data: {
        deckId: harness.defaultDeckId,
        cardId: buriedCardId,
        action: "bury_card",
        operationId: "bury-index-card",
      },
    });
    expect(buried.status()).toBe(200);
    await harness.createNote("idx-active-note", "Active index Q", "Answer", ["idx-fd"]);

    const deckPatchStatuses: number[] = [];
    const applyPresetStatuses: number[] = [];
    const unburyStatuses: number[] = [];
    const fdCreateStatuses: number[] = [];
    const fdPatchStatuses: number[] = [];
    const fdRebuildStatuses: number[] = [];
    const fdEmptyStatuses: number[] = [];
    const fdDeleteStatuses: number[] = [];

    harness.page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      const method = response.request().method();
      if (method === "PATCH" && pathname === `/api/collection/decks/${harness.defaultDeckId}`) {
        deckPatchStatuses.push(response.status());
      } else if (
        method === "POST" &&
        pathname === `/api/collection/decks/${harness.defaultDeckId}/apply-preset`
      ) {
        applyPresetStatuses.push(response.status());
      } else if (
        method === "POST" &&
        pathname === `/api/collection/decks/${harness.defaultDeckId}/unbury`
      ) {
        unburyStatuses.push(response.status());
      } else if (method === "POST" && pathname === "/api/collection/filtered-decks") {
        fdCreateStatuses.push(response.status());
      } else if (method === "PATCH" && pathname.startsWith("/api/collection/filtered-decks/")) {
        fdPatchStatuses.push(response.status());
      } else if (
        method === "POST" &&
        pathname.startsWith("/api/collection/filtered-decks/") &&
        pathname.endsWith("/rebuild")
      ) {
        fdRebuildStatuses.push(response.status());
      } else if (
        method === "POST" &&
        pathname.startsWith("/api/collection/filtered-decks/") &&
        pathname.endsWith("/empty")
      ) {
        fdEmptyStatuses.push(response.status());
      } else if (method === "DELETE" && pathname.startsWith("/api/collection/filtered-decks/")) {
        fdDeleteStatuses.push(response.status());
      }
    });

    await harness.page.goto(`${harness.server.origin}/app`);
    const defaultRow = harness.page.getByTestId(`deck-row-${harness.defaultDeckId}`);
    await expect(defaultRow).toBeVisible();
    const statusBanner = harness.page.getByRole("status").first();

    const openDefaultMenu = async () => {
      await defaultRow.getByRole("button", { name: "Actions for Default" }).click();
    };

    // 1. Apply preset to subdecks & Save Deck Preset overrides
    await openDefaultMenu();
    await harness.page.getByRole("menuitem", { name: "Preset & overrides" }).click();
    const overridesDialog = harness.page.getByRole("dialog", { name: "Deck Preset & Overrides" });
    await expect(overridesDialog).toBeVisible();

    await harness.addNoteInSecondTab("Index before apply preset", "Back");
    await overridesDialog.getByRole("button", { name: "Apply preset to subdecks" }).click();
    const overridesError = overridesDialog.getByTestId("deck-overrides-error");
    await expect(overridesError).toContainText("Your Collection changed elsewhere.");
    await expect(overridesError).not.toContainText(/revision|\d/i);

    await overridesDialog.getByRole("button", { name: "Apply preset to subdecks" }).click();
    await expect(overridesDialog.getByTestId("deck-overrides-status")).toContainText("Applied");

    await overridesDialog.getByLabel("Override duration").selectOption("permanent");
    await overridesDialog.getByLabel("New cards / day override").fill("15");
    await harness.addNoteInSecondTab("Index before save overrides", "Back");
    await overridesDialog.getByRole("button", { name: "Save Deck settings" }).click();
    await expect(overridesError).toContainText("Your Collection changed elsewhere.");
    await expect(overridesError).not.toContainText(/revision|\d/i);
    await expect(overridesDialog.getByLabel("New cards / day override")).toHaveValue("15");

    await overridesDialog.getByRole("button", { name: "Save Deck settings" }).click();
    await expect(overridesDialog).toHaveCount(0);
    await expect(statusBanner).toContainText("Updated Deck Preset & overrides.");

    // 2. Exam Deadline from /app
    const targetDate = addStudyDays(harness.studyDay, 21);
    await openDefaultMenu();
    await harness.page.getByRole("menuitem", { name: "Exam Deadline" }).click();
    const examDialog = harness.page.getByRole("dialog", { name: "Exam Deadline" });
    await examDialog.getByLabel("Target date").fill(targetDate);
    await harness.addNoteInSecondTab("Index before exam deadline", "Back");
    await examDialog.getByRole("button", { name: "Set Exam Deadline" }).click();
    const examError = examDialog.getByTestId("exam-deadline-dialog-error");
    await expect(examError).toContainText("Your Collection changed elsewhere.");
    await expect(examError).not.toContainText(/revision|\d/i);

    await examDialog.getByRole("button", { name: "Set Exam Deadline" }).click();
    await expect(examDialog).toHaveCount(0);
    await expect(statusBanner).toContainText(`Saved Exam Deadline (${targetDate}).`);

    // 3. Unbury Deck from /app
    await harness.addNoteInSecondTab("Index before unbury", "Back");
    await openDefaultMenu();
    await harness.page.getByRole("menuitem", { name: /Unbury/ }).click();
    await expect(statusBanner).toContainText("Your Collection changed elsewhere.");
    await expect(statusBanner).not.toContainText(/revision|\d/i);

    await openDefaultMenu();
    await harness.page.getByRole("menuitem", { name: /Unbury/ }).click();
    await expect(statusBanner).toContainText("Unburied 1 Card.");

    // 4. Create, Edit, Rebuild, Empty, and Delete Filtered Deck on /app
    await harness.page.getByTestId("new-filtered-deck-button").click();
    const fdDialog = harness.page.getByTestId("filtered-deck-builder-dialog");
    await fdDialog.getByTestId("filtered-deck-name-input").fill("Index Stale FD");
    await fdDialog.getByTestId("filtered-deck-filter-0-search").fill("tag:idx-fd");
    await harness.addNoteInSecondTab("Index before create FD", "Back");
    await fdDialog.getByTestId("filtered-deck-submit").click();
    const fdDialogAlert = fdDialog.getByRole("alert");
    await expect(fdDialogAlert).toContainText("Your Collection changed elsewhere.");
    await expect(fdDialogAlert).not.toContainText(/revision|\d/i);
    await expect(fdDialog.getByTestId("filtered-deck-name-input")).toHaveValue("Index Stale FD");

    await fdDialog.getByTestId("filtered-deck-submit").click();
    await expect(fdDialog).toHaveCount(0);
    const fdRow = harness.page.locator('[data-testid^="filtered-deck-row-"]').first();
    await expect(fdRow).toContainText("Index Stale FD");

    // Edit Filtered Deck
    await fdRow.locator('[data-testid^="filtered-deck-edit-"]').click();
    await expect(fdDialog).toBeVisible();
    await fdDialog.getByTestId("filtered-deck-name-input").fill("Index Stale FD Edited");
    await harness.addNoteInSecondTab("Index before edit FD", "Back");
    await fdDialog.getByTestId("filtered-deck-submit").click();
    await expect(fdDialogAlert).toContainText("Your Collection changed elsewhere.");
    await expect(fdDialogAlert).not.toContainText(/revision|\d/i);
    await expect(fdDialog.getByTestId("filtered-deck-name-input")).toHaveValue(
      "Index Stale FD Edited",
    );

    await fdDialog.getByTestId("filtered-deck-submit").click();
    await expect(fdDialog).toHaveCount(0);
    await expect(fdRow).toContainText("Index Stale FD Edited");

    // Rebuild Filtered Deck
    await harness.addNoteInSecondTab("Index before rebuild FD", "Back");
    await fdRow.locator('[data-testid^="filtered-deck-rebuild-"]').click();
    await expect(statusBanner).toContainText("Your Collection changed elsewhere.");
    await expect(statusBanner).not.toContainText(/revision|\d/i);

    await fdRow.locator('[data-testid^="filtered-deck-rebuild-"]').click();
    await expect(statusBanner).toContainText("Rebuilt Filtered Deck");

    // Empty Filtered Deck
    await harness.addNoteInSecondTab("Index before empty FD", "Back");
    await fdRow.locator('[data-testid^="filtered-deck-empty-"]').click();
    await expect(statusBanner).toContainText("Your Collection changed elsewhere.");
    await expect(statusBanner).not.toContainText(/revision|\d/i);

    await fdRow.locator('[data-testid^="filtered-deck-empty-"]').click();
    await expect(statusBanner).toContainText("Emptied Filtered Deck");

    // Delete Filtered Deck
    await fdRow.locator('[data-testid^="filtered-deck-delete-"]').click();
    await harness.addNoteInSecondTab("Index before delete FD", "Back");
    await harness.page.getByTestId("confirm-delete-filtered-deck-button").click();
    await expect(statusBanner).toContainText("Your Collection changed elsewhere.");
    await expect(statusBanner).not.toContainText(/revision|\d/i);
    await expect(fdRow).toBeVisible();

    await fdRow.locator('[data-testid^="filtered-deck-delete-"]').click();
    await harness.page.getByTestId("confirm-delete-filtered-deck-button").click();
    await expect(statusBanner).toContainText("Deleted Filtered Deck");
    await expect(harness.page.getByTestId("filtered-decks-empty")).toBeVisible();

    expect(applyPresetStatuses).toEqual([409, 200]);
    expect(deckPatchStatuses).toEqual([409, 200, 409, 200]);
    expect(unburyStatuses).toEqual([409, 200]);
    expect(fdCreateStatuses).toEqual([409, 201]);
    expect(fdPatchStatuses).toEqual([409, 200]);
    expect(fdRebuildStatuses).toEqual([409, 200]);
    expect(fdEmptyStatuses).toEqual([409, 200]);
    expect(fdDeleteStatuses).toEqual([409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Browser route (/app/browser) Note edit, bulk actions, and Save as Filtered Deck recover from stale revisions (#311)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("browser-note", "Browser original", "Browser answer", ["b-tag"]);
    await harness.createNote("browser-bulk-note", "Bulk target", "Bulk answer", ["b-tag"]);
    await harness.createReversedNote("browser-convert-note", "Convert front", "Convert back");

    const browserRes = (await (
      await harness.context.request.get(
        `${harness.server.origin}/api/collection/browser?mode=cards`,
      )
    ).json()) as {
      browser: { cards: readonly { cardId: string; noteId: string }[] };
    };
    const editCardId = browserRes.browser.cards.find((c) => c.noteId === "browser-note")?.cardId;
    const bulkCardId = browserRes.browser.cards.find(
      (c) => c.noteId === "browser-bulk-note",
    )?.cardId;
    expect(editCardId).toBeTruthy();
    expect(bulkCardId).toBeTruthy();

    const notePatchStatuses: number[] = [];
    const bulkStatuses: number[] = [];
    const fdCreateStatuses: number[] = [];
    harness.page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      const method = response.request().method();
      if (method === "PATCH" && pathname === "/api/collection/notes/browser-note") {
        notePatchStatuses.push(response.status());
      } else if (method === "POST" && pathname === "/api/collection/browser/bulk") {
        bulkStatuses.push(response.status());
      } else if (method === "POST" && pathname === "/api/collection/filtered-decks") {
        fdCreateStatuses.push(response.status());
      }
    });

    await harness.page.goto(`${harness.server.origin}/app/browser`);
    const editRow = harness.page.getByTestId(`browser-card-row-${editCardId}`);
    await expect(editRow).toBeVisible();
    await editRow.click();

    const notePanel = harness.page.getByTestId("browser-inspector-note-panel");
    const frontInput = notePanel.getByRole("textbox", { name: "Front", exact: true });
    await expect(frontInput).toBeVisible();

    // 1. Unrelated Collection change: keeps NoteEditor mounted with draft intact and retries cleanly.
    await frontInput.fill("Browser local draft");
    await harness.addNoteInSecondTab("Browser unrelated note", "Back");
    await notePanel.getByRole("button", { name: "Save Note" }).click();

    const noteAlert = notePanel.getByRole("alert");
    await expect(noteAlert).toContainText("Your Collection changed elsewhere.");
    await expect(noteAlert).not.toContainText(/revision|\d/i);
    await expect(frontInput).toContainText("Browser local draft");

    await notePanel.getByRole("button", { name: "Save Note" }).click();
    await expect(harness.page.getByTestId("browser-inspector-save-status")).toHaveText(
      "Saved Note changes.",
    );

    // 2. Concurrent edit to the same Note: refuses silent overwrite, preserves draft, and reopen reloads latest.
    await frontInput.fill("Conflicting browser draft");
    const externalEdit = await harness.context.request.patch(
      `${harness.server.origin}/api/collection/notes/browser-note`,
      {
        headers: harness.headers,
        data: {
          fields: { Front: "Other tab browser edit", Back: "Browser answer" },
          tags: ["b-tag"],
          confirmOrphanCards: false,
          operationId: "other-tab-browser-edit",
        },
      },
    );
    expect(externalEdit.status()).toBe(200);

    await notePanel.getByRole("button", { name: "Save Note" }).click();
    await expect(noteAlert).toContainText("This Note changed elsewhere.");
    await expect(noteAlert).not.toContainText(/revision|\d/i);
    await expect(frontInput).toContainText("Conflicting browser draft");

    // Retrying still refuses to overwrite the other tab's edit.
    await notePanel.getByRole("button", { name: "Save Note" }).click();
    await expect(noteAlert).toContainText("This Note changed elsewhere.");
    const serverDetail = (await (
      await harness.context.request.get(
        `${harness.server.origin}/api/collection/notes/browser-note`,
      )
    ).json()) as { noteDetail: { note: { fields: { Front: string } } } };
    expect(serverDetail.noteDetail.note.fields.Front).toBe("Other tab browser edit");

    // Hiding and reopening via the desktop layout toggle also reloads the latest version.
    await harness.page.getByTestId("browser-inspector-layout-hide").click();
    await harness.page.getByTestId("browser-inspector-layout-right").click();
    await expect(frontInput).toContainText("Other tab browser edit");

    // 3. Same Note moved to Trash elsewhere: refuses save and preserves draft.
    await frontInput.fill("Draft before browser trash");
    const trashed = await harness.context.request.delete(
      `${harness.server.origin}/api/collection/notes/browser-note`,
      {
        headers: harness.headers,
        data: { operationId: "other-tab-browser-trash" },
      },
    );
    expect(trashed.status()).toBe(200);

    await notePanel.getByRole("button", { name: "Save Note" }).click();
    await expect(noteAlert).toContainText("moved to Trash or removed elsewhere");
    await expect(noteAlert).not.toContainText(/revision|\d/i);
    await expect(frontInput).toContainText("Draft before browser trash");

    // 4. Bulk action recovers from stale revision and succeeds on retry.
    await harness.page.getByTestId(`browser-select-row-${bulkCardId}`).check();
    await harness.addNoteInSecondTab("Browser before bulk", "Back");
    await harness.page.getByTestId("bulk-desktop-suspend").click();
    const browserToast = harness.page.getByTestId("browser-toast");
    await expect(browserToast).toContainText("Your Collection changed elsewhere.");
    await expect(browserToast).not.toContainText(/revision|\d/i);

    await harness.page.getByTestId("bulk-desktop-suspend").click();
    await expect(browserToast).toContainText(/Suspended|Updated/i);

    // 4b. Change Note Type bulk dialog preserves non-default target, custom mapping, and orphan confirmation across 409 refresh.
    await harness.page.getByTestId("browser-mode-notes").click();
    await harness.page.getByTestId("browser-select-row-browser-convert-note").check();
    await harness.page.getByTestId("bulk-desktop-change-note-type").click();
    const changeNtDialog = harness.page.getByTestId("change-note-type-dialog");
    await expect(changeNtDialog).toBeVisible();
    const targetSelect = changeNtDialog.getByTestId("change-note-type-target-select");
    const nonDefaultTarget = await targetSelect
      .locator("option", { hasText: "Basic (type in the answer)" })
      .getAttribute("value");
    expect(nonDefaultTarget).toBeTruthy();
    await targetSelect.selectOption(nonDefaultTarget ?? "");
    const firstFieldMap = changeNtDialog
      .locator('[data-testid^="change-note-type-field-map-"]')
      .first();
    await firstFieldMap.selectOption("Back");
    const confirmOrphans = changeNtDialog.getByTestId("change-note-type-confirm-orphans");
    await expect(confirmOrphans).toBeVisible();
    await confirmOrphans.check();
    const submitChangeNt = changeNtDialog.getByTestId("change-note-type-submit");
    await expect(submitChangeNt).toBeEnabled();

    await harness.addNoteInSecondTab("Browser before change note type", "Back");
    await submitChangeNt.click();
    const changeNtAlert = changeNtDialog.getByRole("alert").last();
    await expect(changeNtAlert).toContainText("Your Collection changed elsewhere.");
    await expect(changeNtAlert).not.toContainText(/revision|\d/i);
    await expect(targetSelect).toHaveValue(nonDefaultTarget ?? "");
    await expect(firstFieldMap).toHaveValue("Back");
    await expect(confirmOrphans).toBeChecked();
    await expect(submitChangeNt).toBeEnabled();

    await submitChangeNt.click();
    await expect(changeNtDialog).toHaveCount(0);
    await expect(browserToast).toContainText(/Changed Note Type/i);

    // 5. Save as Filtered Deck recovers from stale revision, preserves dialog name, and succeeds on retry.
    await harness.page.getByTestId("browser-save-filtered-deck").click();
    const fdDialog = harness.page.getByTestId("filtered-deck-builder-dialog");
    await fdDialog.getByTestId("filtered-deck-name-input").fill("Browser Stale FD");
    await harness.addNoteInSecondTab("Browser before save FD", "Back");
    await fdDialog.getByTestId("filtered-deck-submit").click();
    const fdAlert = fdDialog.getByRole("alert");
    await expect(fdAlert).toContainText("Your Collection changed elsewhere.");
    await expect(fdAlert).not.toContainText(/revision|\d/i);
    await expect(fdDialog.getByTestId("filtered-deck-name-input")).toHaveValue("Browser Stale FD");

    await fdDialog.getByTestId("filtered-deck-submit").click();
    await expect(fdDialog).toHaveCount(0);
    await expect(harness.page.getByTestId("browser-saved-filtered-deck-banner")).toContainText(
      "Browser Stale FD",
    );

    expect(notePatchStatuses).toEqual([409, 200, 409, 409, 409]);
    expect(bulkStatuses).toEqual([409, 200, 409, 200]);
    expect(fdCreateStatuses).toEqual([409, 201]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Trash route (/app/trash) Restore, Purge, and Edit Orphaned Note recover from stale revisions (#311)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("trash-restore-note", "Restore me", "Answer");
    await harness.createNote("trash-purge-note", "Purge me", "Answer");
    await harness.createClozeNote("trash-orphan-note", "{{c1::Alpha}} and {{c2::Beta}}");
    await harness.createClozeNote("trash-orphan-conflict", "{{c1::Gamma}} and {{c2::Delta}}");

    const trashNote = async (id: string) => {
      const res = await harness.context.request.delete(
        `${harness.server.origin}/api/collection/notes/${id}`,
        { headers: harness.headers, data: { operationId: `trash-${id}` } },
      );
      expect(res.status()).toBe(200);
    };
    await trashNote("trash-restore-note");
    await trashNote("trash-purge-note");

    const orphanCloze1 = async (id: string, text: string) => {
      const res = await harness.context.request.patch(
        `${harness.server.origin}/api/collection/notes/${id}`,
        {
          headers: harness.headers,
          data: {
            fields: { Text: text, "Back Extra": "" },
            tags: [],
            confirmOrphanCards: true,
            operationId: `orphan-${id}`,
          },
        },
      );
      expect(res.status()).toBe(200);
    };
    await orphanCloze1("trash-orphan-note", "Alpha and {{c2::Beta}}");
    await orphanCloze1("trash-orphan-conflict", "Gamma and {{c2::Delta}}");

    const restoreStatuses: number[] = [];
    const purgeStatuses: number[] = [];
    const orphanPatchStatuses: number[] = [];
    const conflictPatchStatuses: number[] = [];
    harness.page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      const method = response.request().method();
      if (method === "POST" && pathname === "/api/collection/trash/restore") {
        restoreStatuses.push(response.status());
      } else if (method === "POST" && pathname === "/api/collection/trash/purge") {
        purgeStatuses.push(response.status());
      } else if (method === "PATCH" && pathname === "/api/collection/notes/trash-orphan-note") {
        orphanPatchStatuses.push(response.status());
      } else if (method === "PATCH" && pathname === "/api/collection/notes/trash-orphan-conflict") {
        conflictPatchStatuses.push(response.status());
      }
    });

    await harness.page.goto(`${harness.server.origin}/app/trash`);
    const trashStatus = harness.page.getByTestId("trash-status");

    // 1. Direct Restore hits 409, refreshes Trash without unhandled rejection, then succeeds on retry.
    const restoreRow = harness.page.getByTestId("trash-item-note-trash-restore-note");
    await expect(restoreRow).toBeVisible();
    await harness.addNoteInSecondTab("Trash before restore", "Back");
    await restoreRow.getByRole("button", { name: "Restore" }).click();
    await expect(trashStatus).toContainText("Your Collection changed elsewhere.");
    await expect(trashStatus).not.toContainText(/revision|\d/i);
    await expect(harness.page.getByTestId("trash-error")).toHaveCount(0);
    await expect(restoreRow).toBeVisible();

    await restoreRow.getByRole("button", { name: "Restore" }).click();
    await expect(trashStatus).toContainText("Restored 1 item from Trash.");
    await expect(restoreRow).toHaveCount(0);

    // 2. Permanent Purge dialog hits 409, keeps confirmation modal open with plain-language alert, then succeeds.
    const purgeRow = harness.page.getByTestId("trash-item-note-trash-purge-note");
    await expect(purgeRow).toBeVisible();
    await purgeRow.getByRole("button", { name: "Delete permanently" }).click();
    const purgeDialog = harness.page.getByRole("dialog", { name: "Delete Permanently" });
    await expect(purgeDialog).toBeVisible();

    await harness.addNoteInSecondTab("Trash before purge", "Back");
    await purgeDialog.getByRole("button", { name: "Delete permanently" }).click();
    const purgeAlert = purgeDialog.getByRole("alert");
    await expect(purgeAlert).toContainText("Your Collection changed elsewhere.");
    await expect(purgeAlert).not.toContainText(/revision|\d/i);

    await purgeDialog.getByRole("button", { name: "Delete permanently" }).click();
    await expect(purgeDialog).toHaveCount(0);
    await expect(purgeRow).toHaveCount(0);

    // 3. Edit Orphaned Note (unrelated change): refreshes revision, keeps draft, then succeeds on retry.
    await harness.page.getByTestId("trash-tab-orphaned_cards").click();
    const orphanRow = harness.page
      .locator('[data-testid^="trash-item-orphaned_card-"]', { hasText: "Alpha" })
      .first();
    await expect(orphanRow).toBeVisible();
    await orphanRow.getByRole("button", { name: "Edit Note to restore" }).click();

    const editDialog = harness.page.getByRole("dialog", {
      name: "Edit Note to Restore Orphaned Card",
    });
    const textInput = editDialog.getByRole("textbox", { name: "Text", exact: true });
    await expect(textInput).toBeVisible();
    await textInput.fill("{{c1::Alpha}} and {{c2::Beta}}");

    await harness.addNoteInSecondTab("Trash before orphan save", "Back");
    await editDialog.getByRole("button", { name: "Save Note" }).click();
    const editAlert = editDialog.getByRole("alert");
    await expect(editAlert).toContainText("Your Collection changed elsewhere.");
    await expect(editAlert).not.toContainText(/revision|\d/i);
    await expect(textInput).toContainText("{{c1::Alpha}} and {{c2::Beta}}");

    await editDialog.getByRole("button", { name: "Save Note" }).click();
    await expect(editDialog).toHaveCount(0);
    await expect(trashStatus).toContainText("Updated Note.");
    await expect(orphanRow).toHaveCount(0);

    // 4. Edit Orphaned Note (concurrent edit to same Note): refuses silent overwrite and keeps draft.
    const conflictRow = harness.page
      .locator('[data-testid^="trash-item-orphaned_card-"]', { hasText: "Gamma" })
      .first();
    await expect(conflictRow).toBeVisible();
    await conflictRow.getByRole("button", { name: "Edit Note to restore" }).click();
    await expect(editDialog).toBeVisible();
    await textInput.fill("{{c1::Local Gamma}} and {{c2::Delta}}");

    const externalOrphanEdit = await harness.context.request.patch(
      `${harness.server.origin}/api/collection/notes/trash-orphan-conflict`,
      {
        headers: harness.headers,
        data: {
          fields: { Text: "Other tab Gamma and {{c2::Delta}}", "Back Extra": "" },
          tags: [],
          confirmOrphanCards: false,
          operationId: "other-tab-orphan-edit",
        },
      },
    );
    expect(externalOrphanEdit.status()).toBe(200);

    await editDialog.getByRole("button", { name: "Save Note" }).click();
    await expect(editAlert).toContainText("This Note changed elsewhere.");
    await expect(editAlert).not.toContainText(/revision|\d/i);
    await expect(textInput).toContainText("{{c1::Local Gamma}}");

    await editDialog.getByRole("button", { name: "Save Note" }).click();
    await expect(editAlert).toContainText("This Note changed elsewhere.");

    expect(restoreStatuses).toEqual([409, 200]);
    expect(purgeStatuses).toEqual([409, 200]);
    expect(orphanPatchStatuses).toEqual([409, 200]);
    expect(conflictPatchStatuses).toEqual([409, 409]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Browser bulk dialogs clear orphan confirmation on preview failure, close when 409 prunes selection, and preserve Tags popover draft (#311)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createReversedNote("orphan-err-note", "Rev Front", "Rev Back");
    await harness.createClozeNote("fr-orphan-err-note", "{{c1::Alpha}} and {{c2::Beta}}");
    await harness.createNote("pruned-sel-note", "Pruned question", "Pruned answer");
    await harness.createNote("tags-draft-note", "Tags question", "Tags answer");

    const browserRes = (await (
      await harness.context.request.get(
        `${harness.server.origin}/api/collection/browser?mode=cards`,
      )
    ).json()) as {
      browser: { cards: readonly { cardId: string; noteId: string }[] };
    };
    const prunedCardId = browserRes.browser.cards.find(
      (c) => c.noteId === "pruned-sel-note",
    )?.cardId;
    const tagsCardId = browserRes.browser.cards.find((c) => c.noteId === "tags-draft-note")?.cardId;
    expect(prunedCardId).toBeTruthy();
    expect(tagsCardId).toBeTruthy();

    const bulkStatuses: number[] = [];
    harness.page.on("response", (response) => {
      if (
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/collection/browser/bulk"
      ) {
        bulkStatuses.push(response.status());
      }
    });

    await harness.page.goto(`${harness.server.origin}/app/browser`);

    // 1. Change Note Type: preview refresh failure after 409 clears orphan confirmation and disables Submit.
    await harness.page.getByTestId("browser-mode-notes").click();
    await harness.page.getByTestId("browser-select-row-orphan-err-note").check();
    await harness.page.getByTestId("bulk-desktop-change-note-type").click();
    const changeNtDialog = harness.page.getByTestId("change-note-type-dialog");
    await expect(changeNtDialog).toBeVisible();
    const confirmNtOrphans = changeNtDialog.getByTestId("change-note-type-confirm-orphans");
    await expect(confirmNtOrphans).toBeVisible();
    await confirmNtOrphans.check();
    const submitNt = changeNtDialog.getByTestId("change-note-type-submit");
    await expect(submitNt).toBeEnabled();

    const failChangeNtPreviewRoute = async (route: Parameters<Parameters<Page["route"]>[1]>[0]) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Transient preview error." }),
      });
    };
    await harness.page.route(
      "**/api/collection/browser/change-note-type-preview",
      failChangeNtPreviewRoute,
    );

    await harness.addNoteInSecondTab("Unrelated before NT preview fail", "Back");
    await submitNt.click();
    await expect(changeNtDialog).toContainText("Transient preview error.");
    await expect(confirmNtOrphans).toHaveCount(0);
    await expect(submitNt).toBeDisabled();
    await harness.page.unroute(
      "**/api/collection/browser/change-note-type-preview",
      failChangeNtPreviewRoute,
    );
    await changeNtDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(changeNtDialog).toHaveCount(0);

    // 2. Find & Replace: preview refresh failure after 409 clears orphan confirmation and disables Submit.
    await harness.page.getByTestId("bulk-clear-selection").click();
    await harness.page.getByTestId("browser-select-row-fr-orphan-err-note").check();
    await harness.page.getByTestId("bulk-desktop-find-replace").click();
    const frDialog = harness.page.getByTestId("find-replace-dialog");
    await expect(frDialog).toBeVisible();
    await frDialog.getByTestId("find-replace-find-input").fill("{{c1::Alpha}}");
    await frDialog.getByTestId("find-replace-replace-input").fill("Alpha");
    const confirmFrOrphans = frDialog.getByTestId("find-replace-confirm-orphans");
    await expect(confirmFrOrphans).toBeVisible();
    await confirmFrOrphans.check();
    const submitFr = frDialog.getByTestId("find-replace-submit");
    await expect(submitFr).toBeEnabled();

    const failFrPreviewRoute = async (route: Parameters<Parameters<Page["route"]>[1]>[0]) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Transient find-replace preview error." }),
      });
    };
    await harness.page.route("**/api/collection/browser/find-replace-preview", failFrPreviewRoute);

    await harness.addNoteInSecondTab("Unrelated before FR preview fail", "Back");
    await submitFr.click();
    await expect(frDialog).toContainText("Transient find-replace preview error.");
    await expect(confirmFrOrphans).toHaveCount(0);
    await expect(submitFr).toBeDisabled();
    await harness.page.unroute(
      "**/api/collection/browser/find-replace-preview",
      failFrPreviewRoute,
    );
    await frDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(frDialog).toHaveCount(0);

    // 3. Bulk dialog closes cleanly when a 409 refresh prunes all selected rows (no 400 retry possible).
    await harness.page.getByTestId("browser-mode-cards").click();
    await harness.page.getByTestId(`browser-select-row-${prunedCardId}`).check();
    await harness.page.getByTestId("bulk-desktop-set-due-date").click();
    const dueDialog = harness.page.getByTestId("set-due-date-dialog");
    await expect(dueDialog).toBeVisible();

    const trashed = await harness.context.request.delete(
      `${harness.server.origin}/api/collection/notes/pruned-sel-note`,
      { headers: harness.headers, data: { operationId: "trash-pruned-sel-note" } },
    );
    expect(trashed.status()).toBe(200);

    await dueDialog.getByTestId("set-due-date-confirm").click();
    await expect(dueDialog).toHaveCount(0);
    const browserToast = harness.page.getByTestId("browser-toast");
    await expect(browserToast).toContainText("no longer available");
    await expect(browserToast).not.toContainText(/revision|\d/i);

    // 4. Tags popover preserves typed draft on 409 and succeeds on immediate retry.
    await harness.page.getByTestId(`browser-select-row-${tagsCardId}`).check();
    await harness.page.getByTestId("bulk-desktop-tags").click();
    const tagsPanel = harness.page.getByTestId("bulk-tags-panel");
    await expect(tagsPanel).toBeVisible();
    await tagsPanel.getByTestId("bulk-add-tags-input").fill("retry-tag");

    await harness.addNoteInSecondTab("Unrelated before bulk tags", "Back");
    await tagsPanel.getByTestId("bulk-tags-apply").click();
    await expect(browserToast).toContainText("Your Collection changed elsewhere.");
    await expect(tagsPanel).toBeVisible();
    await expect(tagsPanel.getByTestId("bulk-add-tags-input")).toHaveValue("retry-tag");

    await tagsPanel.getByTestId("bulk-tags-apply").click();
    await expect(tagsPanel).toHaveCount(0);
    await expect(browserToast).toContainText(/Updated Tags/i);

    // Confirm zero 400 validation errors were ever triggered.
    expect(bulkStatuses).toEqual([409, 409, 409, 409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Browser Inspector ignores late async saves after switching Notes and reloads after mobile Escape (#311)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createNote("switch-note-a", "Switch Note A", "Answer A");
    await harness.createNote("switch-note-b", "Switch Note B", "Answer B");

    const browserRes = (await (
      await harness.context.request.get(
        `${harness.server.origin}/api/collection/browser?mode=cards`,
      )
    ).json()) as {
      browser: { cards: readonly { cardId: string; noteId: string }[] };
    };
    const cardAId = browserRes.browser.cards.find((c) => c.noteId === "switch-note-a")?.cardId;
    const cardBId = browserRes.browser.cards.find((c) => c.noteId === "switch-note-b")?.cardId;
    expect(cardAId).toBeTruthy();
    expect(cardBId).toBeTruthy();

    await harness.page.goto(`${harness.server.origin}/app/browser`);
    const rowA = harness.page.getByTestId(`browser-card-row-${cardAId}`);
    const rowB = harness.page.getByTestId(`browser-card-row-${cardBId}`);
    await expect(rowA).toBeVisible();
    await rowA.click();

    const notePanel = harness.page.getByTestId("browser-inspector-note-panel");
    const frontInput = notePanel.getByRole("textbox", { name: "Front", exact: true });
    await expect(frontInput).toContainText("Switch Note A");

    // 1. Late 409 recovery response for Note A must not clobber Note B after switching rows.
    await frontInput.fill("Edited Note A");
    await harness.addNoteInSecondTab("Advance rev before async switch", "Back");

    let markRecoveryGetStarted!: () => void;
    const recoveryGetStarted = new Promise<void>((resolve) => {
      markRecoveryGetStarted = resolve;
    });
    let releaseRecoveryGet!: () => void;
    const recoveryGetReleased = new Promise<void>((resolve) => {
      releaseRecoveryGet = resolve;
    });
    let interceptedRecoveryGet = false;

    await harness.page.route("**/api/collection/notes/switch-note-a", async (route) => {
      if (route.request().method() === "GET" && !interceptedRecoveryGet) {
        interceptedRecoveryGet = true;
        const response = await route.fetch();
        const body = await response.text();
        markRecoveryGetStarted();
        await recoveryGetReleased;
        await route.fulfill({ response, body });
        return;
      }
      await route.continue();
    });

    await notePanel.getByRole("button", { name: "Save Note" }).click();
    await recoveryGetStarted;

    // Switch to Note B while Note A's 409 recovery GET is still in flight.
    await rowB.click();
    await expect(frontInput).toContainText("Switch Note B");

    // Release Note A's delayed recovery response and confirm Note B stays loaded.
    releaseRecoveryGet();
    await harness.page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(frontInput).toContainText("Switch Note B");
    await expect(harness.page.getByTestId("browser-inspector-save-status")).toHaveCount(0);

    // 2. Mobile viewport: pressing Escape closes conflicted Inspector and reopening reloads latest Note.
    await harness.page.setViewportSize({ width: 390, height: 844 });
    await harness.page.goto(`${harness.server.origin}/app/browser`);
    const mobileRowB = harness.page.getByTestId(`browser-card-row-${cardBId}`);
    await expect(mobileRowB).toBeVisible();
    await mobileRowB.click();

    const inspector = harness.page.getByTestId("browser-inspector");
    await expect(inspector).toHaveAttribute("data-mobile-open", "true");
    const mobileNotePanel = harness.page.getByTestId("browser-inspector-note-panel");
    const mobileFront = mobileNotePanel.getByRole("textbox", { name: "Front", exact: true });
    await expect(mobileFront).toContainText("Switch Note B");

    await mobileFront.fill("Mobile local draft");
    const externalEdit = await harness.context.request.patch(
      `${harness.server.origin}/api/collection/notes/switch-note-b`,
      {
        headers: harness.headers,
        data: {
          fields: { Front: "Mobile other tab edit", Back: "Answer B" },
          tags: [],
          confirmOrphanCards: false,
          operationId: "mobile-other-tab-edit",
        },
      },
    );
    expect(externalEdit.status()).toBe(200);

    await mobileNotePanel.getByRole("button", { name: "Save Note" }).click();
    await expect(mobileNotePanel.getByRole("alert")).toContainText("This Note changed elsewhere.");

    await harness.page.keyboard.press("Escape");
    await expect(inspector).toHaveCount(0);

    // Reopening the same Note reloads the latest server version.
    await mobileRowB.click();
    await expect(inspector).toHaveAttribute("data-mobile-open", "true");
    await expect(mobileFront).toContainText("Mobile other tab edit");

    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Deck Presets route (/app/deck-presets) create, clone, update, reschedule, and delete recover from stale revisions (#348)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    // Rate one Note so a desired-retention change produces eligible Cards to reschedule.
    await harness.createNote("preset-resched-note", "Preset question", "Preset answer");
    const cardId = await harness.getActiveCardId();
    const rated = await harness.context.request.post(`${harness.server.origin}/api/study/rate`, {
      headers: harness.headers,
      data: {
        deckId: harness.defaultDeckId,
        cardId,
        rating: 4,
        durationMs: 1000,
        operationId: "preset-resched-rate-1",
      },
    });
    expect(rated.status()).toBe(201);

    const createStatuses: number[] = [];
    const patchStatuses: number[] = [];
    const deleteStatuses: number[] = [];
    const rescheduleStatuses: number[] = [];
    harness.page.on("response", (response) => {
      const method = response.request().method();
      const pathname = new URL(response.url()).pathname;
      if (method === "POST" && pathname === "/api/collection/deck-presets") {
        createStatuses.push(response.status());
      } else if (method === "PATCH" && pathname.startsWith("/api/collection/deck-presets/")) {
        patchStatuses.push(response.status());
      } else if (method === "DELETE" && pathname.startsWith("/api/collection/deck-presets/")) {
        deleteStatuses.push(response.status());
      } else if (
        method === "POST" &&
        pathname.startsWith("/api/collection/deck-presets/") &&
        pathname.endsWith("/reschedule")
      ) {
        rescheduleStatuses.push(response.status());
      }
    });

    await harness.page.goto(`${harness.server.origin}/app/deck-presets`);
    const nameInput = harness.page.getByLabel("Preset name");
    await expect(nameInput).toBeVisible();

    // 1. Update preset hits 409, keeps edits and error banner visible, then succeeds on retry.
    const retentionInput = harness.page.getByLabel("Desired retention (0.70–0.99)");
    await retentionInput.fill("0.75");
    await harness.addNoteInSecondTab("Preset before update", "Back");
    await harness.page.getByRole("button", { name: "Save Preset" }).click();

    const errorBanner = harness.page.getByTestId("deck-presets-error");
    await expect(errorBanner).toContainText("Your Collection changed elsewhere.");
    await expect(errorBanner).not.toContainText(/revision|\d/i);
    await expect(retentionInput).toHaveValue("0.75");

    await harness.page.getByRole("button", { name: "Save Preset" }).click();
    await expect(harness.page.getByTestId("deck-presets-status")).toContainText(
      "Saved Deck Preset",
    );

    // 2. Reschedule Cards hits 409 inside dialog, keeps dialog open, then succeeds on retry.
    await harness.page.getByRole("button", { name: "Reschedule cards..." }).click();
    const reschedDialog = harness.page.getByRole("dialog", { name: /Reschedule Cards/i });
    const affectedCount = Number(
      await reschedDialog.getByTestId("reschedule-affected-count").textContent(),
    );
    expect(affectedCount).toBeGreaterThan(0);
    await harness.addNoteInSecondTab("Preset before reschedule", "Back");
    const applyReschedButton = reschedDialog.getByRole("button", {
      name: /^Reschedule \d+ Cards?$/,
    });
    await applyReschedButton.click();

    const reschedAlert = reschedDialog.getByRole("alert");
    await expect(reschedAlert).toContainText("Your Collection changed elsewhere.");
    await expect(reschedAlert).not.toContainText(/revision|\d/i);

    await applyReschedButton.click();
    await expect(reschedDialog).toHaveCount(0);
    await expect(harness.page.getByTestId("deck-presets-status")).toContainText("Rescheduled");

    // 3. Create preset dialog hits 409, keeps dialog open with name and alert, then succeeds.
    await harness.page.getByRole("button", { name: "New Preset" }).click();
    const createDialog = harness.page.getByRole("dialog", { name: "Create Deck Preset" });
    await createDialog.getByLabel("Preset name").fill("Stale Exam Preset");
    await harness.addNoteInSecondTab("Preset before create", "Back");
    await createDialog.getByRole("button", { name: "Create Preset" }).click();

    const createAlert = createDialog.getByRole("alert");
    await expect(createAlert).toContainText("Your Collection changed elsewhere.");
    await expect(createAlert).not.toContainText(/revision|\d/i);
    await expect(createDialog.getByLabel("Preset name")).toHaveValue("Stale Exam Preset");

    await createDialog.getByRole("button", { name: "Create Preset" }).click();
    await expect(createDialog).toHaveCount(0);
    await expect(harness.page.getByTestId("deck-presets-status")).toContainText(
      'Created Deck Preset "Stale Exam Preset".',
    );

    // 4. Clone preset hits 409 outside dialogs, keeps error banner visible, then succeeds.
    await harness.addNoteInSecondTab("Preset before clone", "Back");
    await harness.page.getByRole("button", { name: "Clone" }).click();
    await expect(errorBanner).toContainText("Your Collection changed elsewhere.");
    await expect(errorBanner).not.toContainText(/revision|\d/i);

    await harness.page.getByRole("button", { name: "Clone" }).click();
    await expect(harness.page.getByTestId("deck-presets-status")).toContainText(
      'Cloned Deck Preset as "Stale Exam Preset (Copy)".',
    );

    // 5. Delete preset dialog hits 409, keeps dialog open with alert, then succeeds on retry.
    await harness.page.getByRole("button", { name: "Delete" }).click();
    const deleteDialog = harness.page.getByRole("dialog", { name: "Delete Deck Preset" });
    await harness.addNoteInSecondTab("Preset before delete", "Back");
    await deleteDialog.getByRole("button", { name: "Delete Preset" }).click();

    const deleteAlert = deleteDialog.getByRole("alert");
    await expect(deleteAlert).toContainText("Your Collection changed elsewhere.");
    await expect(deleteAlert).not.toContainText(/revision|\d/i);

    await deleteDialog.getByRole("button", { name: "Delete Preset" }).click();
    await expect(deleteDialog).toHaveCount(0);
    await expect(harness.page.getByTestId("deck-presets-status")).toContainText(
      'Deleted Deck Preset "Stale Exam Preset (Copy)".',
    );

    expect(patchStatuses).toEqual([409, 200]);
    expect(rescheduleStatuses).toEqual([409, 200]);
    expect(createStatuses).toEqual([409, 201, 409, 201]);
    expect(deleteStatuses).toEqual([409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Note Types route (/app/note-types) update, orphan confirmation, and delete recover from stale revisions (#348)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    await harness.createReversedNote("nt-orphan-note", "Reversed front", "Reversed back");

    const patchStatuses: number[] = [];
    const deleteStatuses: number[] = [];
    harness.page.on("response", (response) => {
      const method = response.request().method();
      const pathname = new URL(response.url()).pathname;
      if (method === "PATCH" && pathname.startsWith("/api/collection/note-types/")) {
        patchStatuses.push(response.status());
      } else if (method === "DELETE" && pathname.startsWith("/api/collection/note-types/")) {
        deleteStatuses.push(response.status());
      }
    });

    await harness.page.goto(`${harness.server.origin}/app/note-types`);
    const nameInput = harness.page.getByTestId("note-type-name-input");
    await expect(nameInput).toBeVisible();

    // 1. Update Note Type hits 409, keeps unsaved form edits and shows plain-language error, then succeeds.
    await harness.page
      .getByTestId("note-type-list")
      .getByRole("button", { name: /Basic \(and reversed card\)/ })
      .click();
    await expect(nameInput).toHaveValue("Basic (and reversed card)");
    await nameInput.fill("Basic Reversed Edited");
    await harness.addNoteInSecondTab("NT before update", "Back");
    await harness.page.getByTestId("save-note-type-button").click();

    const errorBanner = harness.page.getByTestId("note-type-error");
    await expect(errorBanner).toContainText("Your Collection changed elsewhere.");
    await expect(errorBanner).not.toContainText(/revision|\d/i);
    await expect(nameInput).toHaveValue("Basic Reversed Edited");

    await harness.page.getByTestId("save-note-type-button").click();
    await expect(harness.page.getByTestId("note-type-status")).toContainText(
      'Saved changes to "Basic Reversed Edited".',
    );

    // 2. Orphan confirmation path preserves ORPHAN_CONFIRMATION_REQUIRED and recovers from 409.
    await harness.page.getByTestId("template-tab-1").click();
    await harness.page.getByTestId("remove-template-button").click();
    await harness.page.getByTestId("save-note-type-button").click();

    const orphanModal = harness.page.getByTestId("orphan-confirmation-modal");
    await expect(orphanModal).toBeVisible();
    await harness.addNoteInSecondTab("NT before confirm orphan", "Back");
    await harness.page.getByTestId("confirm-orphan-save-button").click();

    await expect(orphanModal).toHaveCount(0);
    await expect(errorBanner).toContainText("Your Collection changed elsewhere.");
    await expect(errorBanner).not.toContainText(/revision|\d/i);

    await harness.page.getByTestId("save-note-type-button").click();
    await expect(orphanModal).toBeVisible();
    await harness.page.getByTestId("confirm-orphan-save-button").click();
    await expect(orphanModal).toHaveCount(0);
    await expect(harness.page.getByTestId("note-type-status")).toContainText(
      "moved Orphaned Cards to Trash",
    );

    // 3. Create unreferenced Note Type, then Delete hits 409, shows error, and succeeds on retry.
    await harness.page.getByTestId("create-note-type-button").click();
    const createDialog = harness.page.getByTestId("create-note-type-dialog");
    await createDialog.getByTestId("new-note-type-name-input").fill("Disposable Note Type");
    await createDialog.getByTestId("confirm-create-note-type-button").click();
    await expect(createDialog).toHaveCount(0);
    await expect(nameInput).toHaveValue("Disposable Note Type");

    await harness.page.getByTestId("delete-note-type-button").click();
    await harness.addNoteInSecondTab("NT before delete", "Back");
    await harness.page.getByTestId("confirm-delete-note-type-button").click();

    await expect(errorBanner).toContainText("Your Collection changed elsewhere.");
    await expect(errorBanner).not.toContainText(/revision|\d/i);

    await harness.page.getByTestId("delete-note-type-button").click();
    await harness.page.getByTestId("confirm-delete-note-type-button").click();
    await expect(harness.page.getByTestId("note-type-status")).toContainText(
      'Deleted Note Type "Disposable Note Type".',
    );

    // 1st PATCH: 409, 2nd: 200, 3rd: 409 (ORPHAN_CONFIRMATION_REQUIRED), 4th: 409 (STALE),
    // 5th: 409 (ORPHAN_CONFIRMATION_REQUIRED), 6th: 200.
    expect(patchStatuses).toEqual([409, 200, 409, 409, 409, 200]);
    expect(deleteStatuses).toEqual([409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});

test("Settings route (/app/settings) Study Day, Study Preferences, and Cleanup recover from stale revisions (#348)", async ({
  browser,
}) => {
  const harness = await startSignedInStudyHarness(browser);
  try {
    const preferencePatchStatuses: number[] = [];
    harness.page.on("response", (response) => {
      if (
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === "/api/collection/preferences"
      ) {
        preferencePatchStatuses.push(response.status());
      }
    });

    await harness.page.goto(`${harness.server.origin}/app/settings`);
    await expect(harness.page.getByRole("heading", { name: "Settings" })).toBeVisible();

    // 1. Study Preferences toggle hits 409, shows plain-language error, then succeeds on retry.
    const timerSwitch = harness.page.getByTestId("study-pref-show-review-timer");
    await harness.addNoteInSecondTab("Settings before study prefs", "Back");
    await timerSwitch.click();

    const studyPrefsError = harness.page.getByTestId("study-preferences-error");
    await expect(studyPrefsError).toContainText("Your Collection changed elsewhere.");
    await expect(studyPrefsError).not.toContainText(/revision|\d/i);

    await timerSwitch.click();
    await expect(harness.page.getByTestId("study-preferences-status")).toContainText(
      "Study preferences saved.",
    );

    // 2. Study Day settings hits 409, preserves selected rollover hour, then succeeds on retry.
    const rolloverSelect = harness.page.getByLabel("Next Study Day starts at");
    const nextRollover = (await rolloverSelect.inputValue()) === "9" ? "10" : "9";
    await rolloverSelect.selectOption(nextRollover);
    await harness.addNoteInSecondTab("Settings before study day", "Back");
    await harness.page.getByRole("button", { name: "Save Study Day settings" }).click();

    const studyDayError = harness.page.getByTestId("study-day-settings-error");
    await expect(studyDayError).toContainText("Your Collection changed elsewhere.");
    await expect(studyDayError).not.toContainText(/revision|\d/i);
    await expect(rolloverSelect).toHaveValue(nextRollover);

    await harness.page.getByRole("button", { name: "Save Study Day settings" }).click();
    await expect(harness.page.getByTestId("study-day-settings-status")).toContainText(
      "Study Day settings saved",
    );

    // 3. Cleanup settings hits 409, preserves all edited values, then succeeds on retry.
    const retentionInput = harness.page.getByLabel(/Trash auto-purge retention/i);
    const graceInput = harness.page.getByLabel(/Unused Media Asset upload grace window/i);
    const cleanupHourSelect = harness.page.getByLabel(/Daily unused Media Asset cleanup hour/i);
    await retentionInput.fill("14");
    await graceInput.fill("48");
    await cleanupHourSelect.selectOption("3");
    await harness.addNoteInSecondTab("Settings before cleanup", "Back");
    await harness.page.getByRole("button", { name: "Save cleanup settings" }).click();

    const cleanupError = harness.page.getByTestId("cleanup-settings-error");
    await expect(cleanupError).toContainText("Your Collection changed elsewhere.");
    await expect(cleanupError).not.toContainText(/revision|\d/i);
    await expect(retentionInput).toHaveValue("14");
    await expect(graceInput).toHaveValue("48");
    await expect(cleanupHourSelect).toHaveValue("3");

    await harness.page.getByRole("button", { name: "Save cleanup settings" }).click();
    await expect(harness.page.getByTestId("cleanup-settings-status")).toContainText(
      "Cleanup preferences saved.",
    );

    expect(preferencePatchStatuses).toEqual([409, 200, 409, 200, 409, 200]);
    harness.guard.assertClean();
  } finally {
    await harness.stop();
  }
});
