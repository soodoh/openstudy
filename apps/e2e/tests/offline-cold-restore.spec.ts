import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, type Request } from "@playwright/test";
import type { ManagedHttpsOpenStudyServer } from "../scripts/https-e2e-harness";
import {
  addOfflineNote,
  downloadOfflineCollection,
  holdNextOfflineRequest,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

const syncPath = "/api/collection/sync";
const snapshotPath = "/api/collection/snapshot";
const sessionPath = "/api/session";

// A cold restore replaces the worker's whole data volume and ends every session, so this test
// runs on its own server instead of rewinding the Collection under other tests.
test.use({ ignoreHTTPSErrors: true, offlineServerGroup: "cold-restore" });

function runAdmin({ adminScriptPath, dataDir }: ManagedHttpsOpenStudyServer, ...args: string[]) {
  const result = Bun.spawnSync([process.execPath, adminScriptPath, ...args], {
    env: { OPENSTUDY_DATA_DIR: dataDir },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return result.stdout.toString();
}

async function rateOffline(page: Page, origin: string, deckId: string) {
  await page.goto(`${origin}/app/study?deckId=${deckId}&offline=1`);
  await page.getByRole("button", { name: "Show Answer" }).click();
  await page.getByRole("button", { name: /^Good/ }).click();
  await expect(
    page.getByRole("region", { name: "Offline Deck study" }).getByText("0 New · 1 Learning"),
  ).toBeVisible();
}

test("a returning browser reseeds after a cold restore without losing or repeating Pending Changes", async ({
  context: device,
  browser,
  httpsServer: server,
  offlineAdmin,
}) => {
  const { origin } = server;
  const backup = mkdtempSync(join(tmpdir(), "openstudy-cold-backup-"));
  const writer = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await signInOfflineUser(device.request, origin, offlineAdmin);
    await pinSafeStudyDayRollover(device.request, origin);
    const acknowledged = await addOfflineNote(device.request, origin, "Acknowledged before backup");
    const queued = await addOfflineNote(device.request, origin, "Queued offline");
    const edited = await addOfflineNote(device.request, origin, "Edited offline");
    const page = await device.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);

    await device.setOffline(true);
    await rateOffline(page, origin, acknowledged.deckId);
    await rateOffline(page, origin, queued.deckId);
    await page.goto(`${origin}/app/decks/${edited.deckId}`);
    await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
    await page.getByRole("button", { name: "Edit Back offline" }).click();
    await page.getByRole("textbox", { name: "Back", exact: true }).fill("Saved before the restore");
    await page.getByRole("button", { name: "Save on device" }).click();
    await expect(page.getByText("3 not yet verified", { exact: false })).toBeVisible();

    // The first rating reaches the Instance, but the device never learns that it was accepted.
    {
      await using upload = await holdNextOfflineRequest(
        page,
        syncPath,
        (request) =>
          request.method() === "POST" &&
          request.postDataJSON().command.payload.cardId === acknowledged.cardId,
        "upload of the first offline rating",
      );
      await device.setOffline(false);
      await upload.commitAndDropResponse();
    }
    await device.setOffline(true);

    // Cold backup: stop the Instance and copy the whole data volume.
    await server.restart(() => cpSync(server.dataDir, backup, { recursive: true }));

    // Work the Instance acknowledges after the backup is lost by the restore.
    await signInOfflineUser(writer.request, origin, offlineAdmin);
    const snapshot = async () => (await writer.request.get(`${origin}${snapshotPath}`)).json();
    const later = await postOfflineRequest(writer.request, origin, "/api/study/rate", {
      deckId: acknowledged.deckId,
      cardId: acknowledged.cardId,
      rating: 4,
      durationMs: 100,
      studyEarly: true,
    });
    expect(later.status()).toBe(201);
    const scheduling = (rows: { cards: { id: string; scheduling: object }[] }, id: string) =>
      rows.cards.find((card) => card.id === id)?.scheduling;
    expect(scheduling(await snapshot(), acknowledged.cardId)).toMatchObject({ reps: 2 });

    // Restore the backup and prepare it before traffic reopens.
    await server.restart(() => {
      rmSync(server.dataDir, { recursive: true, force: true });
      cpSync(backup, server.dataDir, { recursive: true });
      expect(runAdmin(server, "restore-prep")).toContain("Ended 1 browser sessions");
      expect(runAdmin(server, "restore-prep", "--complete")).toContain("Restore hold lifted");
    });

    expect((await device.request.get(`${origin}${sessionPath}`)).status()).toBe(401);
    expect((await writer.request.get(`${origin}${sessionPath}`)).status()).toBe(401);

    await page.goto(`${origin}/app`);
    const reseedRequest = Promise.withResolvers<Request>();
    const releaseReseed = Promise.withResolvers<void>();
    await device.route(`**${snapshotPath}`, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      reseedRequest.resolve(route.request());
      await releaseReseed.promise;
      return route.fallback();
    });
    let uploads = 0;
    device.on("request", (request) => {
      if (request.url() === `${origin}${syncPath}` && request.method() === "POST") uploads++;
    });
    await device.setOffline(false);
    await expect(
      page.getByRole("status").filter({ hasText: "Your session expired" }),
    ).toBeVisible();
    await expect(page.getByText("3 not yet verified", { exact: false })).toBeVisible();

    const signInPage = device.waitForEvent("page");
    await page.getByRole("link", { name: "Sign in as the same User" }).click();
    const signIn = await signInPage;
    await signIn.getByLabel("Email").fill(offlineAdmin.email);
    await signIn.getByLabel("Password").fill(offlineAdmin.password);
    await signIn.getByRole("button", { name: "Sign in" }).click();
    await expect(signIn).toHaveURL(new RegExp(`^${origin}/app`));

    // The fresh session reseeds the replica; every Pending Change is still queued for recovery.
    const { pending } = (await reseedRequest.promise).postDataJSON() as {
      pending: { command: { type: string; payload: { cardId?: string; id: string } } }[];
    };
    expect(pending.map(({ command }) => command.payload.cardId ?? command.payload.id)).toEqual([
      acknowledged.cardId,
      queued.cardId,
      edited.noteId,
    ]);
    expect(uploads).toBe(0);
    await expect(page.getByRole("link", { name: "Sync Hub, 3 Pending Changes" })).toBeVisible();
    releaseReseed.resolve();
    expect((await (await reseedRequest.promise).response())?.status()).toBe(200);
    await page.getByRole("link", { name: /Sync Hub/ }).click();

    const verified = page.getByRole("region", { name: "Verified on Instance" });
    const held = page.getByRole("region", { name: "Held / Queued on device" });
    await expect(verified.getByRole("listitem").filter({ hasText: "Rate Card: Good" })).toHaveCount(
      2,
    );
    await expect(held.getByText("Edit Back")).toBeVisible();
    await expect(held.getByText("The Instance was restored from a backup")).toBeVisible();
    await expect(held.getByText("Saved before the restore")).toBeVisible();
    await expect(page.getByText("1 not yet verified", { exact: false })).toBeVisible();
    expect(uploads).toBe(1);

    // The surviving receipt deduplicated the first rating, the lost one replayed once, and the
    // Note edit whose safety cannot be established was not applied.
    await signInOfflineUser(writer.request, origin, offlineAdmin);
    const restored = await snapshot();
    expect(scheduling(restored, acknowledged.cardId)).toMatchObject({ reps: 1 });
    expect(scheduling(restored, queued.cardId)).toMatchObject({ reps: 1 });
    expect(restored.notes.find(({ id }: { id: string }) => id === edited.noteId).fields.Back).toBe(
      "A searchable answer",
    );
  } finally {
    await writer.close();
    rmSync(backup, { recursive: true, force: true });
  }
});
