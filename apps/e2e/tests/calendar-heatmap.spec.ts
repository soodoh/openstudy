import { Database } from "bun:sqlite";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startHttpsOpenStudyServer } from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone } from "./study-day-rollover";

test("Calendar Heatmap follows the current Study Day and shows past years and day details (#72)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  try {
    const email = "heatmap@openstudy.test";
    const password = "e2e-calendar-heatmap-password";
    const admin = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        email,
        "--name",
        "Heatmap Learner",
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
      viewport: { width: 375, height: 667 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const pageGuard = attachPageErrorGuard(page);
    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(page);
    const response = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(response.ok()).toBe(true);
    const { overview } = (await response.json()) as {
      overview: { collection: { id: string }; studyDay: string };
    };
    const year = Number(overview.studyDay.slice(0, 4));
    const pastDay = `${year - 1}-12-31`;
    using sqlite = new Database(join(server.dataDir, "openstudy.db"), { readwrite: true });
    sqlite
      .query(`
      insert into reviews (id, collection_id, reviewed_at, study_day, kind, rating, duration_ms)
      values ('today', ?1, ?2, ?3, 'learn', 3, 3000),
             ('past-cram', ?1, ?2, ?4, 'cram', 3, 4000),
             ('past-review', ?1, ?2, ?4, 'review', 2, 2000)
    `)
      .run(overview.collection.id, Date.now(), overview.studyDay, pastDay);

    await page.goto(`${server.origin}/app/stats`);
    const heatmap = page.getByRole("region", { name: "Calendar Heatmap" });
    const yearLabel = heatmap.getByLabel("Heatmap year");
    const nextYear = heatmap.getByRole("button", { name: "Next year" });
    await expect(yearLabel).toHaveText(String(year));
    await expect(nextYear).toBeDisabled();
    const today = heatmap.getByRole("button", { name: overview.studyDay, exact: true });
    await today.tap();
    const dayDetails = heatmap.locator("[aria-live=polite]");
    await expect(dayDetails).toContainText("1 Review · 3 s");

    const previousYear = heatmap.getByRole("button", { name: "Previous year" });
    const tooltip = heatmap.getByRole("tooltip");
    await expect(tooltip).toBeHidden();
    await previousYear.focus();
    await today.hover();
    await expect(tooltip).toHaveText("1 Review · 3 s");
    const dayBox = await today.boundingBox();
    const tooltipBox = await tooltip.boundingBox();
    if (!dayBox || !tooltipBox) throw new Error("Expected a visible day and its tooltip");
    await page.mouse.move(dayBox.x + dayBox.width / 2, tooltipBox.y + tooltipBox.height / 2, {
      steps: 8,
    });
    await expect(tooltip).toHaveText("1 Review · 3 s");
    await expect(previousYear).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
    await today.hover();
    await expect(tooltip).toHaveText("1 Review · 3 s");
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
    await page.mouse.move(dayBox.x + dayBox.width / 2 + 1, dayBox.y + dayBox.height / 2);
    await expect(tooltip).toBeHidden();
    await yearLabel.hover();
    await today.hover();
    await expect(tooltip).toHaveText("1 Review · 3 s");
    await yearLabel.hover();
    await expect(tooltip).toBeHidden();
    await page.keyboard.press("Tab");
    await expect(today).toBeFocused();
    await expect(tooltip).toHaveText("1 Review · 3 s");
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();

    await previousYear.click();
    await expect(yearLabel).toHaveText(String(year - 1));
    const january = heatmap.getByRole("button", { name: `${year - 1}-01-01`, exact: true });
    await january.tap();
    await expect(dayDetails).toContainText("0 Reviews · 0 s");
    const december = heatmap.getByRole("button", { name: pastDay, exact: true });
    await december.hover();
    await expect(dayDetails).toContainText("2 Reviews · 6 s");
    await expect(tooltip).toHaveText("2 Reviews · 6 s");
    await december.press("ArrowUp");
    const december30 = heatmap.getByRole("button", { name: `${year - 1}-12-30`, exact: true });
    await expect(december30).toBeFocused();
    await expect(dayDetails).toContainText("0 Reviews · 0 s");
    await expect(december30).toHaveAccessibleDescription("0 Reviews · 0 s");
    await expect(tooltip).toHaveText("0 Reviews · 0 s");

    await january.tap();
    await nextYear.focus();
    await page.keyboard.press("Tab");
    await expect(january).toBeFocused();
    const januaryX = await january.evaluate((day) => day.getBoundingClientRect().x);
    let dayAcrossEdge: string | undefined;
    for (let week = 1; week <= 20; week++) {
      await page.keyboard.press("ArrowRight");
      if ((await january.evaluate((day) => day.getBoundingClientRect().x)) !== januaryX) {
        dayAcrossEdge = new Date(Date.UTC(year - 1, 0, 1 + week * 7)).toISOString().slice(0, 10);
        break;
      }
    }
    if (!dayAcrossEdge) throw new Error("Expected arrow navigation to scroll the mobile heatmap");
    const focusedDay = heatmap.getByRole("button", { name: dayAcrossEdge, exact: true });
    await expect(focusedDay).toBeFocused();
    // Wait for the browser's scroll event, not just the synchronous focus event.
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(focusedDay).toHaveAccessibleDescription("0 Reviews · 0 s");
    await expect(tooltip).toHaveText("0 Reviews · 0 s");
    const focusedBox = await focusedDay.boundingBox();
    const scrolledTooltipBox = await tooltip.boundingBox();
    if (!focusedBox || !scrolledTooltipBox)
      throw new Error("Expected a focused day and its tooltip");
    const focusedCenter = focusedBox.x + focusedBox.width / 2;
    expect(focusedCenter).toBeGreaterThanOrEqual(scrolledTooltipBox.x);
    expect(focusedCenter).toBeLessThanOrEqual(scrolledTooltipBox.x + scrolledTooltipBox.width);

    await expect(page.getByTestId("stats-total-reviews")).toHaveText("1");
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);

    await nextYear.click();
    await expect(yearLabel).toHaveText(String(year));
    await expect(nextYear).toBeDisabled();
    pageGuard.assertClean();
    await context.close();
  } finally {
    await server.stop();
  }
});
