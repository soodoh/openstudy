import { expect, test } from "@playwright/test";
import { startHttpsOpenStudyServer } from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

test("a study tab whose Card was answered elsewhere shows a notice and the next session (#155)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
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
    expect(admin.exitCode, admin.stderr.toString()).toBe(0);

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
    if (!basic) throw new Error("Basic Note Type not found");
    const created = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers,
      data: {
        id: "stale-note",
        deckId: defaultDeckId,
        noteTypeId: basic.id,
        fields: { Front: "Stale question", Back: "Stale answer" },
        tags: [],
        operationId: "stale-note-create",
      },
    });
    expect(created.status()).toBe(201);

    await page.goto(`${server.origin}/app/study?deckId=${defaultDeckId}`);
    await expect(page.frameLocator("iframe").locator("#qa")).toContainText("Stale question");

    // Another tab answers the same Card first.
    const session = (await (
      await context.request.get(`${server.origin}/api/study/session?deckId=${defaultDeckId}`)
    ).json()) as { session: { card: { cardId: string } } };
    const answered = await context.request.post(`${server.origin}/api/study/rate`, {
      headers,
      data: {
        deckId: defaultDeckId,
        cardId: session.session.card.cardId,
        rating: 4,
        durationMs: 1000,
        operationId: "other-tab-rating",
      },
    });
    expect(answered.status()).toBe(201);

    // The first tab still shows the Card. Rating it is refused, with a notice, not an error.
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByTestId("rate-button-3").click();
    await expect(page.getByTestId("study-toast")).toContainText("This card is no longer due.");
    await expect(page.getByText("All caught up")).toBeVisible();
    await expect(page.getByTestId("study-toast")).not.toContainText("Could not record Review.");
    guard.assertClean();
  } finally {
    await server.stop();
  }
});
