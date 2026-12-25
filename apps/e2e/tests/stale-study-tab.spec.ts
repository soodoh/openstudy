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
