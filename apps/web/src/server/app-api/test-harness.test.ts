import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createAppApiHarnessTracker } from "./test-harness";

const tracker = createAppApiHarnessTracker("openstudy-app-api-harness-test-");

afterEach(() => {
  setSystemTime();
  tracker.cleanup();
});

async function readOverview(
  harness: Awaited<ReturnType<typeof tracker.start>>,
  cookie: string,
): Promise<{
  timezoneAwaitingChoice: boolean;
  collection: { timezone: string; dayRolloverHour: number };
}> {
  const response = await harness.call("GET", "/api/collection/overview", { cookie });
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    overview: {
      timezoneAwaitingChoice: boolean;
      collection: { timezone: string; dayRolloverHour: number };
    };
  };
  return body.overview;
}

describe("test harness dayRolloverHour", () => {
  test("seedUser defaults dayRolloverHour 12 hours from the current UTC hour", async () => {
    const harness = await tracker.start();

    setSystemTime(new Date("2026-06-15T03:55:00.000Z"));
    const morningUserId = await harness.seedUser();
    const morningOverview = harness.actAs(morningUserId).collection.getCollectionOverview();
    if (!morningOverview.ok) throw new Error(morningOverview.error);
    expect(morningOverview.data.timezoneAwaitingChoice).toBe(false);
    expect(morningOverview.data.collection).toMatchObject({
      timezone: "UTC",
      dayRolloverHour: 15,
    });

    setSystemTime(new Date("2026-06-15T23:55:00.000Z"));
    const lateUserId = await harness.seedUser({ choseTimezone: false });
    const lateOverview = harness.actAs(lateUserId).collection.getCollectionOverview();
    if (!lateOverview.ok) throw new Error(lateOverview.error);
    expect(lateOverview.data.timezoneAwaitingChoice).toBe(true);
    expect(lateOverview.data.collection).toMatchObject({
      timezone: "UTC",
      dayRolloverHour: 11,
    });
  });

  test("seedUser honors an explicit dayRolloverHour override", async () => {
    const harness = await tracker.start();
    setSystemTime(new Date("2026-06-15T03:55:00.000Z"));

    const midnightUserId = await harness.seedUser({ dayRolloverHour: 0 });
    const midnightOverview = harness.actAs(midnightUserId).collection.getCollectionOverview();
    if (!midnightOverview.ok) throw new Error(midnightOverview.error);
    expect(midnightOverview.data.collection.dayRolloverHour).toBe(0);

    const fourAmUserId = await harness.seedUser({ dayRolloverHour: 4 });
    const fourAmOverview = harness.actAs(fourAmUserId).collection.getCollectionOverview();
    if (!fourAmOverview.ok) throw new Error(fourAmOverview.error);
    expect(fourAmOverview.data.collection.dayRolloverHour).toBe(4);
  });

  test("signedInUser defaults dayRolloverHour 12 hours from the current UTC hour and honors overrides", async () => {
    const harness = await tracker.start();
    setSystemTime(new Date("2026-06-15T03:55:00.000Z"));

    const defaultUser = await harness.signedInUser();
    expect((await readOverview(harness, defaultUser.cookie)).collection).toMatchObject({
      timezone: "UTC",
      dayRolloverHour: 15,
    });

    const overrideUser = await harness.signedInUser({ dayRolloverHour: 0 });
    expect((await readOverview(harness, overrideUser.cookie)).collection).toMatchObject({
      timezone: "UTC",
      dayRolloverHour: 0,
    });
  });
});
