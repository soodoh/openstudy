import { type Browser, expect, test } from "@playwright/test";
import { startHttpsOpenStudyServer } from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

async function startSignedInStudyHarness(browser: Browser) {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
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
    await server.stop();
    throw new Error(admin.stderr.toString());
  }

  const context = await browser.newContext({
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
    await context.close();
    await server.stop();
    throw new Error("Basic Note Type not found");
  }

  const createNote = async (id: string, front: string, back: string) => {
    const created = await context.request.post(`${server.origin}/api/collection/notes`, {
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

  return {
    server,
    context,
    page,
    guard,
    headers,
    defaultDeckId,
    createNote,
    stop: async () => {
      await context.close();
      await server.stop();
    },
  };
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
    const session = (await (
      await harness.context.request.get(
        `${harness.server.origin}/api/study/session?deckId=${harness.defaultDeckId}`,
      )
    ).json()) as { session: { card: { cardId: string } } };
    const answered = await harness.context.request.post(`${harness.server.origin}/api/study/rate`, {
      headers: harness.headers,
      data: {
        deckId: harness.defaultDeckId,
        cardId: session.session.card.cardId,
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
