import { type APIRequestContext, expect } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

test.use({ ignoreHTTPSErrors: true });

interface SnapshotRows {
  collection: { timezone: string; dayRolloverHour: number };
  decks: Array<{ id: string; presetId: string; overrides: Record<string, unknown> }>;
  deckPresets: Array<{
    id: string;
    name: string;
    isDefault: boolean;
    config: { newPerDay: number; easyDays: Record<string, number> };
  }>;
}

async function readSnapshot(api: APIRequestContext, origin: string): Promise<SnapshotRows> {
  const response = await api.get(`${origin}/api/collection/snapshot`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as SnapshotRows;
}

test("changes Deck Presets and study settings offline, then reconciles a conflicting edit", async ({
  context: device,
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const writer = await browser.newContext({ ignoreHTTPSErrors: true });
  const suffix = crypto.randomUUID().slice(0, 8);
  const sharedName = `Shared ${suffix}`;
  const localName = `Offline ${suffix}`;
  let restore: SnapshotRows["collection"] | undefined;
  try {
    await signInOfflineUser(device.request, origin, offlineAdmin);
    await signInOfflineUser(writer.request, origin, offlineAdmin);
    // Earlier tests on this worker pin the shared Collection, so pick a target that differs from it.
    const pinned = await pinSafeStudyDayRollover(device.request, origin);
    const target = pinned === 6 ? 7 : 6;
    const { deckId } = await addOfflineNote(writer.request, origin, `Settings ${suffix}`);
    const initial = await readSnapshot(writer.request, origin);
    restore = initial.collection;
    const defaults = initial.deckPresets.find(({ isDefault }) => isDefault)?.config;
    const created = await postOfflineRequest(
      writer.request,
      origin,
      "/api/collection/deck-presets",
      {
        name: sharedName,
        config: { ...defaults, newPerDay: 20 },
      },
    );
    expect(created.status()).toBe(201);
    const { presetId: sharedId } = (await created.json()) as { presetId: string };

    const page = await device.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await device.setOffline(true);

    // Edit an existing Deck Preset's daily limit and Easy Days, then create another one.
    await page.goto(`${origin}/app/deck-presets`);
    await page.getByTestId(`preset-item-${sharedId}`).click();
    await page.getByLabel("New cards / day", { exact: true }).fill("4");
    await page.getByLabel("Sunday Easy Day load").selectOption("minimum");
    await page.getByRole("button", { name: "Save Preset" }).click();
    await expect(page.getByTestId("deck-presets-status")).toContainText(`Saved Deck Preset`);
    await expect(page.getByRole("button", { name: "Reschedule cards" })).toHaveCount(0);
    await page.getByRole("button", { name: "New Preset" }).click();
    const createDialog = page.getByRole("dialog", { name: "Create Deck Preset" });
    await createDialog.getByLabel("Preset name").fill(localName);
    await createDialog.getByRole("button", { name: "Create Preset" }).click();
    await expect(page.getByTestId("deck-presets-status")).toContainText(localName);

    // Assign the new Preset with a today-only limit.
    await page.goto(`${origin}/app/decks/${deckId}`);
    await page.getByRole("button", { name: "Deck Preset & overrides" }).click();
    const overrides = page.getByRole("dialog", { name: /Deck Preset & Overrides/i });
    await overrides.getByLabel("Deck Preset", { exact: true }).selectOption({ label: localName });
    await overrides.getByLabel("Override duration").selectOption("today");
    await overrides.getByLabel("New cards / day override").fill("2");
    await overrides.getByRole("button", { name: "Save Deck settings" }).click();
    await expect(overrides).toHaveCount(0);

    // Change the Study Day rollover.
    await page.goto(`${origin}/app/settings`);
    await page.getByLabel("Next Study Day starts at").selectOption(String(target));
    await page.getByRole("button", { name: "Save Study Day settings" }).click();
    await expect(page.getByTestId("study-day-settings-status")).toBeVisible();

    // Everything survives an offline reload.
    await page.reload();
    await expect(page.getByLabel("Next Study Day starts at")).toHaveValue(String(target));
    await expect(page.getByText("4 not yet verified", { exact: false }).first()).toBeVisible();
    await page.goto(`${origin}/app/deck-presets`);
    await page.getByTestId(`preset-item-${sharedId}`).click();
    await expect(page.getByLabel("New cards / day", { exact: true })).toHaveValue("4");
    await expect(page.getByRole("button", { name: new RegExp(localName) })).toBeVisible();
    await page.goto(`${origin}/app/decks/${deckId}`);
    await page.getByRole("button", { name: "Deck Preset & overrides" }).click();
    await expect(
      page.getByLabel("Deck Preset", { exact: true }).locator("option:checked"),
    ).toHaveText(localName);

    // Another device edits the same Deck Preset field before this one reconnects.
    const concurrent = await writer.request.patch(
      `${origin}/api/collection/deck-presets/${sharedId}`,
      { headers: { origin }, data: { config: { ...defaults, newPerDay: 9 } } },
    );
    expect(concurrent.ok()).toBe(true);

    await device.setOffline(false);
    await page.goto(`${origin}/app/sync`);
    await page.getByRole("button", { name: "Sync now" }).click();
    const conflicts = page.getByRole("region", { name: "Needs resolution" });
    const verified = page.getByRole("region", { name: "Verified on Instance" });
    await expect(conflicts.getByText("Edit Deck Preset")).toBeVisible();
    await expect(conflicts.getByText("newPerDay: 4")).toBeVisible();
    await expect(conflicts.getByText("newPerDay: 9")).toBeVisible();
    for (const label of ["Create Deck Preset", "Change Deck settings", "Change Study Day settings"])
      await expect(verified.getByText(label)).toBeVisible();

    let canonical = await readSnapshot(writer.request, origin);
    const local = canonical.deckPresets.find(({ name }) => name === localName);
    expect(canonical.collection.dayRolloverHour).toBe(target);
    expect(canonical.decks.find(({ id }) => id === deckId)).toMatchObject({
      presetId: local?.id,
      overrides: { todayDailyLimits: { newPerDay: 2 } },
    });
    expect(canonical.deckPresets.find(({ id }) => id === sharedId)?.config).toMatchObject({
      newPerDay: 9,
      easyDays: { sun: defaults?.easyDays.sun },
    });

    // The attempted settings were kept, so they can still be applied deliberately.
    await conflicts.getByRole("button", { name: "Apply mine" }).click();
    await expect(conflicts.getByText("No conflicts")).toBeVisible();
    await expect(verified.getByText("Edit Deck Preset")).toBeVisible();
    canonical = await readSnapshot(writer.request, origin);
    expect(canonical.deckPresets.find(({ id }) => id === sharedId)?.config).toMatchObject({
      newPerDay: 4,
      easyDays: { sun: 0 },
    });
  } finally {
    if (restore)
      await writer.request.patch(`${origin}/api/collection/preferences`, {
        headers: { origin },
        data: restore,
      });
    await writer.close();
  }
});
