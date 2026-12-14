import { pinVisualClock, waitForVisualReady } from "@openstudy/config/visual";
import { expect, type Locator, type Page, test } from "@playwright/test";

async function clearPointerAndFocus(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
}

async function expectAlignedCountColumns(rows: readonly Locator[]): Promise<void> {
  expect(rows.length).toBeGreaterThanOrEqual(3);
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

test.describe("Deck Hierarchy, Exam Deadlines, and Deck Overview visual regression", () => {
  test("renders multi-level nested Deck tree indentation, expand/collapse states, aligned count columns, and Exam Deadline badges in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1060 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/deck-hierarchy-overview-visual/DeckHierarchyVisual");

    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");

    // Collapse Spanish subdeck so both expanded and collapsed chevron controls + rolled-up counts appear together
    await component.getByRole("button", { name: "Collapse Spanish" }).click();
    await expect(component.getByTestId("deck-row-d-es-grammar")).toHaveCount(0);

    // Verify 3-level nesting depths and Upcoming Exam Deadlines strip + inline badges
    const defaultRow = component.getByTestId("deck-row-d-default");
    const langRow = component.getByTestId("deck-row-d-lang");
    const jpRow = component.getByTestId("deck-row-d-jp");
    const vocabRow = component.getByTestId("deck-row-d-jp-vocab");
    const kanjiRow = component.getByTestId("deck-row-d-jp-kanji");
    const spanishRow = component.getByTestId("deck-row-d-es");
    const medRow = component.getByTestId("deck-row-d-med");
    const neuroRow = component.getByTestId("deck-row-d-neuro");

    await expect(defaultRow).toHaveAttribute("data-deck-depth", "0");
    await expect(jpRow).toHaveAttribute("data-deck-depth", "1");
    await expect(vocabRow).toHaveAttribute("data-deck-depth", "2");

    await expect(component.getByTestId("upcoming-exam-deadlines-strip")).toBeVisible();
    await expect(component.getByTestId("exam-deadline-low-new-warning-d-med")).toContainText(
      "Low new/day limit (5/day < 7/day needed)",
    );
    await expect(component.getByTestId("deck-exam-pill-d-med")).toContainText("10d left");
    await expect(component.getByTestId("deck-exam-pill-d-neuro")).toContainText(
      "10d left (inherited)",
    );

    await expectAlignedCountColumns([
      defaultRow,
      langRow,
      jpRow,
      vocabRow,
      kanjiRow,
      spanishRow,
      medRow,
      neuroRow,
    ]);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("deck-hierarchy-exam-deadlines-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("deck-hierarchy-exam-deadlines-dark.png");
  });

  test("renders Deck Overview screen in active-due and caught-up states in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 960 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/deck-hierarchy-overview-visual/DeckOverviewVisual", {
      caughtUp: false,
    });

    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(component.getByTestId("deck-overview-study-now")).toBeVisible();
    await expect(component.getByTestId("deck-overview-count-new")).toHaveText("5");
    await expect(component.getByTestId("deck-overview-count-learn")).toHaveText("2");
    await expect(component.getByTestId("deck-overview-count-due")).toHaveText("8");
    await expect(component.getByTestId("deck-overview-buried-count")).toHaveText("3");
    await expect(component.getByTestId("deck-overview-low-new-warning")).toBeVisible();

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("deck-overview-due-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("deck-overview-due-dark.png");

    // Caught-up Deck Overview state (0 due, emerald check hero, Study Now hidden)
    await page.emulateMedia({ colorScheme: "light" });
    await component.update({ caughtUp: true });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(component.getByText("All caught up")).toBeVisible();
    await expect(component.getByTestId("deck-overview-study-now")).toHaveCount(0);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("deck-overview-caught-up-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("deck-overview-caught-up-dark.png");
  });

  test("renders Collection-wide AllCaughtUpScreen in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/deck-hierarchy-overview-visual/AllCaughtUpVisual");

    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(component.getByRole("heading", { name: "All caught up" })).toBeVisible();
    await expect(component.getByText(/42 total Cards/i)).toBeVisible();
    await expect(component.getByText(/2 Cards are buried/i)).toBeVisible();

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("all-caught-up-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("all-caught-up-dark.png");
  });
});
