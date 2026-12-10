import { expect, type Page } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  holdNextOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

test.use({ ignoreHTTPSErrors: true });

// The worker's Collection is shared, so exact totals use this test's own Decks and the
// Collection total is compared with the Instance's online Today Summary.

function metric(page: Page, label: string) {
  return page
    .getByRole("region", { name: "Today Summary" })
    .locator("div")
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator("dd");
}

async function rateOffline(page: Page, origin: string, deckId: string, rating: RegExp) {
  await page.goto(`${origin}/app/study?deckId=${deckId}&offline=1`);
  await page.getByRole("button", { name: "Show Answer" }).click();
  await page.getByRole("button", { name: rating }).click();
  await expect(page.getByText("not yet verified", { exact: false })).toBeVisible();
}

test("shows Today Summary offline without double-counting queued, undone, or replayed Reviews", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  await signInOfflineUser(context.request, origin, offlineAdmin);
  await pinSafeStudyDayRollover(context.request, origin);
  const verifiedDeck = await addOfflineNote(context.request, origin, "Today Summary Verified");
  const queuedDeck = await addOfflineNote(context.request, origin, "Today Summary Queued");
  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);

  // A rating verified by the Instance arrives in the replica's baseline.
  await context.setOffline(true);
  await rateOffline(page, origin, verifiedDeck.deckId, /^Good/);
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  await context.setOffline(false);
  const verified = page.getByRole("region", { name: "Verified on Instance" });
  await expect(verified.getByText("Rate Card: Good")).toBeVisible();

  await context.setOffline(true);
  await rateOffline(page, origin, queuedDeck.deckId, /^Easy/);
  await page.getByRole("link", { name: "Stats", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Stats", exact: true })).toBeVisible();
  const historyStats = page.getByRole("region", { name: "Review history stats" });
  await expect(historyStats).toContainText("available online only");
  await expect(historyStats).not.toContainText("Today Summary");
  await expect(page.getByLabel("Stats scope").locator("option", { hasText: "Search" })).toHaveCount(
    0,
  );
  await page.getByLabel("Stats scope").selectOption(`deck:${queuedDeck.deckId}`);
  await expect(page).toHaveURL(new RegExp(`/app/stats\\?deckId=${queuedDeck.deckId}`));
  await expect(page.getByTestId("stats-total-reviews")).toHaveText("1");
  await expect(metric(page, "New Cards studied")).toHaveText("1");
  await expect(page.getByTestId("stats-scheduled-pass-rate")).toHaveText("100%");
  await page.reload();
  await expect(page.getByTestId("stats-total-reviews")).toHaveText("1");
  await page.goto(`${origin}/app/stats?deckId=${verifiedDeck.deckId}&offline=1`);
  await expect(page.getByTestId("stats-total-reviews")).toHaveText("1");

  // Undo of the verified rating leaves the baseline before its Undo reaches the Instance.
  await page.goto(`${origin}/app/study?deckId=${verifiedDeck.deckId}&offline=1`);
  await page.getByRole("button", { name: "Undo last Review" }).click();
  await expect(page.getByText("1 New · 0 Learning · 0 Due")).toBeVisible();
  await page.goto(`${origin}/app/stats?deckId=${verifiedDeck.deckId}&offline=1`);
  await expect(page.getByTestId("stats-total-reviews")).toHaveText("0");
  await expect(page.getByText("No Reviews in this scope today.")).toBeVisible();

  // The queued rating commits, but its response is lost; the retry replays its receipt.
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  {
    await using rating = await holdNextOfflineRequest(
      page,
      "/api/collection/sync",
      (request) => {
        if (request.method() !== "POST") return false;
        const { command } = request.postDataJSON();
        return (
          command.type === "review.offline_rate" && command.payload.cardId === queuedDeck.cardId
        );
      },
      "queued rating upload",
    );
    await context.setOffline(false);
    await rating.commitAndDropResponse();
  }
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(verified.getByText("Rate Card: Easy")).toBeVisible();
  await expect(verified.getByText("Undo Review", { exact: true })).toBeVisible();

  const expected = { [queuedDeck.deckId]: "1", [verifiedDeck.deckId]: "0" };
  for (const [deckId, total] of Object.entries(expected)) {
    await page.goto(`${origin}/app/stats?deckId=${deckId}&offline=1`);
    await expect(page.getByTestId("stats-total-reviews")).toHaveText(total);
    await page.goto(`${origin}/app/stats?deckId=${deckId}`);
    await expect(page.getByTestId("stats-total-reviews")).toHaveText(total);
  }
  await page.goto(`${origin}/app/stats`);
  const onlineTotal = await page.getByTestId("stats-total-reviews").textContent();
  await page.goto(`${origin}/app/stats?offline=1`);
  await expect(page.getByTestId("stats-total-reviews")).toHaveText(onlineTotal ?? "");
});
