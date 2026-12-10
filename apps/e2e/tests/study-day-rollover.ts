import type { APIRequestContext } from "@playwright/test";
import { expect } from "@playwright/test";

/**
 * A rollover hour whose next occurrence is at least 11 hours from `now` (UTC), so a Good rating's
 * 10-minute learning step never crosses into the next Study Day and turns into an interday
 * DayLearn Card.
 */
export function safeStudyDayRolloverHour(now: Date = new Date()): number {
  return (now.getUTCHours() + 12) % 24;
}

/**
 * Pin the signed-in Collection to UTC with a Study Day rollover far from the current time. Call it
 * per test, before seeding or studying anything (and, offline, before downloading the Collection),
 * because worker-scoped Collections are shared and other tests change their rollover.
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
      dayRolloverHour,
      operationId: `e2e-pin-rollover-${crypto.randomUUID()}`,
    },
  });
  expect(response.status(), "PATCH /api/collection/preferences").toBe(200);
  return dayRolloverHour;
}
