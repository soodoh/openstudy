import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";

/**
 * Answer the time zone choice a new OIDC User or local Admin gets at their first sign-in. Fixed
 * UTC by default, so a spec's Study Days don't depend on the machine that runs it. Pass
 * `{ automatic: true }` to keep the preselected Automatic option. A spec that calls
 * `pinSafeStudyDayRollover` first and then opens a page never sees the choice.
 */
export async function chooseTimezone(
  page: Page,
  timezone = "UTC",
  options?: { readonly automatic?: boolean },
): Promise<void> {
  await expect(page.getByRole("heading", { name: "Choose your time zone" })).toBeVisible();
  if (!options?.automatic) {
    await page.getByRole("radio", { name: "Fixed time zone" }).check();
    await page.getByLabel("Timezone (IANA)").fill(timezone);
  }
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Choose your time zone" })).toHaveCount(0);
}

/**
 * A rollover hour whose next occurrence is at least 11 hours from now (UTC), so a Good rating's
 * 10-minute learning step never crosses into the next Study Day and turns into an interday
 * DayLearn Card.
 */
function safeStudyDayRolloverHour(): number {
  return (new Date().getUTCHours() + 12) % 24;
}

/**
 * Pin the signed-in Collection to fixed UTC with a Study Day rollover far from the current time.
 * Call it per test, before seeding or studying anything, because worker-scoped Collections are
 * shared and other tests change their rollover. Offline specs never call it: the offline fixture's
 * auto `studyDayRolloverHour` fixture pins `offlineAdmin`'s Collection before every test.
 * Returns the pinned hour for specs that also seed it through a create or seed payload.
 */
export async function pinSafeStudyDayRollover(
  request: APIRequestContext,
  origin: string,
): Promise<number> {
  const dayRolloverHour = safeStudyDayRolloverHour();
  const response = await request.patch(`${origin}/api/collection/preferences`, {
    headers: { origin },
    data: {
      timezone: "UTC",
      timezoneAutomatic: false,
      dayRolloverHour,
      operationId: `e2e-pin-rollover-${crypto.randomUUID()}`,
    },
  });
  expect(response.status(), "PATCH /api/collection/preferences").toBe(200);
  return dayRolloverHour;
}
