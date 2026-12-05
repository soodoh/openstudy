import { expect, test } from "@playwright/test";

test.describe("Exam Deadlines strip, Dialog, Deck Overview & All caught up (#53)", () => {
  test("renders collapsible Upcoming Exam Deadlines strip, low-newPerDay warning, inherited subdeck pills, override/revert dialog, and menu Unbury", async ({
    mount,
  }) => {
    const component = await mount("components/exam-deadlines-and-overview/ExamDeadlinesDeckTree");

    // 1. Upcoming Exam Deadlines strip is visible with accurate countdown, backlog, pace, and low-newPerDay warning
    const strip = component.getByTestId("upcoming-exam-deadlines-strip");
    await expect(strip).toBeVisible();
    await expect(component.getByTestId("exam-deadline-countdown-d-med")).toHaveText("10d left");
    await expect(component.getByTestId("exam-deadline-backlog-d-med")).toContainText(
      "72 Due + New",
    );
    await expect(component.getByTestId("exam-deadline-pace-d-med")).toContainText("8/day");
    await expect(component.getByTestId("exam-deadline-low-new-warning-d-med")).toContainText(
      "Low new/day limit (5/day < 7/day needed)",
    );

    // Collapsible toggle hides & re-expands the deadline cards
    await component.getByTestId("exam-deadlines-strip-toggle").click();
    await expect(component.getByTestId("upcoming-exam-deadlines-list")).toHaveCount(0);
    await component.getByTestId("exam-deadlines-strip-toggle").click();
    await expect(component.getByTestId("upcoming-exam-deadlines-list")).toBeVisible();

    // Direct Study CTA fires study callback
    await component.getByTestId("exam-deadline-study-d-med").click();
    await expect(component.getByTestId("story-last-action")).toHaveText("study:d-med");

    // 2. Deck tree shows inline pills on both owning parent and inheriting subdeck
    await expect(component.getByTestId("deck-exam-pill-d-med")).toContainText("10d left");
    await expect(component.getByTestId("deck-exam-pill-d-neuro")).toContainText(
      "10d left (inherited)",
    );

    // 3. Open Exam Deadline dialog on child Neurology -> shows inherited status -> override to 2026-06-05
    await component.getByRole("button", { name: "Actions for Neurology" }).click();
    await component.getByRole("menuitem", { name: "Exam Deadline" }).click();
    const neuroDialog = component.getByRole("dialog", { name: "Exam Deadline" });
    await expect(neuroDialog.getByTestId("exam-deadline-inheritance-banner")).toContainText(
      "Inherited Exam Deadline",
    );
    await neuroDialog.getByLabel("Target date").fill("2026-06-05");
    await neuroDialog.getByLabel("Lead-time margin (days)").fill("1");
    await neuroDialog.getByRole("button", { name: "Override for this subdeck" }).click();
    await expect(neuroDialog).toHaveCount(0);

    // Neurology pill is no longer inherited and appears as its own card in the Upcoming strip
    await expect(component.getByTestId("deck-exam-pill-d-neuro")).toHaveText("4d left");
    await expect(component.getByTestId("exam-deadline-card-d-neuro")).toBeVisible();

    // Revert Neurology override back to inherited
    await component.getByRole("button", { name: "Actions for Neurology" }).click();
    await component.getByRole("menuitem", { name: "Exam Deadline" }).click();
    const revertDialog = component.getByRole("dialog", { name: "Exam Deadline" });
    await expect(revertDialog.getByTestId("exam-deadline-inheritance-banner")).toContainText(
      "Overriding ancestor deadline",
    );
    await revertDialog.getByRole("button", { name: "Revert to inherited" }).click();
    await expect(component.getByTestId("deck-exam-pill-d-neuro")).toContainText("(inherited)");

    // 4. Remove Medicine's deadline -> strip hides completely when zero active future deadlines exist
    await component.getByRole("button", { name: "Actions for Medicine" }).click();
    await component.getByRole("menuitem", { name: "Exam Deadline" }).click();
    const medDialog = component.getByRole("dialog", { name: "Exam Deadline" });
    await medDialog.getByRole("button", { name: "Remove Exam Deadline" }).click();
    await expect(component.getByTestId("upcoming-exam-deadlines-strip")).toHaveCount(0);

    // 5. Subtree Unbury and Deck Overview items work directly from Deck overflow menu
    await component.getByRole("button", { name: "Actions for Medicine" }).click();
    await component.getByRole("menuitem", { name: /Unbury/i }).click();
    await expect(component.getByTestId("story-last-action")).toHaveText("unbury:d-med");

    await component.getByRole("button", { name: "Actions for Medicine" }).click();
    await expect(component.getByRole("menuitem", { name: /Unbury/i })).toHaveCount(0);
    await component.getByRole("menuitem", { name: "Deck Overview" }).click();
    await expect(component.getByTestId("story-last-action")).toHaveText("overview:d-med");
  });

  test("DeckOverviewScreen displays 0-due congratulations, unburies Cards to enable Study Now, edits today-only limits, and manages Exam Deadline", async ({
    mount,
  }) => {
    const component = await mount("components/exam-deadlines-and-overview/InteractiveDeckOverview");

    // Initially 0 due -> shows All caught up, Study Now absent, 3 buried cards
    await expect(component.getByText("All caught up")).toBeVisible();
    await expect(component.getByTestId("deck-overview-study-now")).toHaveCount(0);
    await expect(component.getByTestId("deck-overview-buried-count")).toHaveText("3");

    // Click Unbury 3 Cards -> buried becomes 0, New becomes 3, Study Now appears!
    await component.getByTestId("deck-overview-unbury-button").click();
    await expect(component.getByTestId("deck-overview-buried-count")).toHaveText("0");
    await expect(component.getByTestId("deck-overview-count-new")).toHaveText("3");
    await expect(component.getByTestId("deck-overview-study-now")).toBeVisible();

    // Update today-only daily limits
    await component.getByLabel("New cards today").fill("25");
    await component.getByLabel("Reviews today").fill("150");
    await component.getByRole("button", { name: "Save today's limits" }).click();
    await expect(component.getByTestId("overview-last-action")).toHaveText("limits:25:150");

    // Click Study Now
    await component.getByTestId("deck-overview-study-now").click();
    await expect(component.getByTestId("overview-last-action")).toHaveText("study-now");
  });

  test("AllCaughtUpScreen renders Collection-wide caught-up view with Back to Decks and Custom Study slot", async ({
    mount,
  }) => {
    const component = await mount("components/exam-deadlines-and-overview/AllCaughtUpView");

    await expect(component.getByRole("heading", { name: "All caught up" })).toBeVisible();
    await expect(component.getByText(/42 total Cards/i)).toBeVisible();
    await expect(component.getByText(/2 Cards are buried/i)).toBeVisible();

    await component.getByRole("button", { name: "Custom Study" }).click();
    await expect(component.getByTestId("caught-up-last-action")).toHaveText("custom-study");

    await component.getByRole("button", { name: "Back to Decks" }).click();
    await expect(component.getByTestId("caught-up-last-action")).toHaveText("back-to-decks");
  });
});
