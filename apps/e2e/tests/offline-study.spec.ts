import { expect } from "@playwright/test";
import deckOnlyStudyUsage from "./fixtures/study-usage-deck-only.json";
import {
  addOfflineNote,
  downloadOfflineCollection,
  holdNextOfflineRequest,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

test.use({ ignoreHTTPSErrors: true });

const syncPath = "/api/collection/sync";
/** `MAX_PENDING_CHANGES` in `@openstudy/domain`, which this package does not depend on. */
const maxPendingChanges = 400;

test("can Undo after a lost rating response and a second interrupted reconnect", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  await signInOfflineUser(context.request, origin, offlineAdmin);
  const { deckId, cardId } = await addOfflineNote(context.request, origin, "Offline Study Deck");
  const other = await addOfflineNote(context.request, origin, "Previously verified Deck");
  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  const otherStudyUrl = `${origin}/app/study?deckId=${other.deckId}&offline=1`;
  await page.goto(otherStudyUrl);
  await page.getByRole("button", { name: "Show Answer" }).click();
  await page.getByRole("button", { name: /^Again/ }).click();
  await expect(page.getByText("0 New · 1 Learning · 0 Due")).toBeVisible();
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  await context.setOffline(false);
  const verified = page.getByRole("region", { name: "Verified on Instance" });
  await expect(verified.getByText("Rate Card: Again")).toBeVisible();
  await context.setOffline(true);
  await page.goto(`${origin}/app/decks/${deckId}`);
  await page.getByRole("link", { name: "Study Deck offline" }).click();
  const frame = page.frameLocator("iframe");
  await expect(frame.getByText("Cold-open Note")).toBeVisible();
  await expect(frame.getByText("A searchable answer")).toHaveCount(0);
  await page.getByRole("button", { name: "Show Answer" }).click();
  await expect(frame.getByText("A searchable answer")).toBeVisible();
  await page.getByRole("button", { name: /^Easy/ }).click();
  await expect(page.getByText("1 not yet verified", { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByText("All caught up", { exact: false }).first()).toBeVisible();
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  await expect(page.getByText("Rate Card: Easy")).toBeVisible();

  {
    await using rating = await holdNextOfflineRequest(
      page,
      syncPath,
      (request) => {
        if (request.method() !== "POST") return false;
        const { command } = request.postDataJSON();
        return command.type === "review.offline_rate" && command.payload.cardId === cardId;
      },
      "offline rating upload",
    );
    await context.setOffline(false);
    await rating.commitAndDropResponse();
  }
  const interrupted = Promise.withResolvers<void>();
  await page.route(/\/api\/collection\/(sync|snapshot)$/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.abort();
    interrupted.resolve();
  });
  await page.getByRole("button", { name: "Sync now" }).click();
  await interrupted.promise;
  await context.setOffline(true);
  await page.goto(`${origin}/app/study?deckId=${deckId}&offline=1`);
  const study = page.getByRole("region", { name: "Offline Deck study" });
  await page.getByRole("button", { name: "Undo last Review" }).click();
  await expect(study.getByText("1 New · 0 Learning · 0 Due")).toBeVisible();
  await page.reload();
  await expect(study.getByText("1 New · 0 Learning · 0 Due")).toBeVisible();
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  await page.unroute(/\/api\/collection\/(sync|snapshot)$/);
  await using recovery = await holdNextOfflineRequest(
    page,
    "/api/collection/snapshot",
    (request) => request.method() === "POST",
    "rating receipt recovery",
  );
  await context.setOffline(false);
  await recovery.waitForRequest();
  const otherTab = await context.newPage();
  await otherTab.goto(otherStudyUrl);
  await otherTab.getByRole("button", { name: "Undo last Review" }).click();
  await expect(otherTab.getByText("1 New · 0 Learning · 0 Due")).toBeVisible();
  recovery.release();
  await expect(verified.getByText("Undo Review", { exact: true })).toHaveCount(2);
  await expect(verified.getByText("Rate Card: Easy")).toBeVisible();
  await expect(verified.getByText(/Instance due:/)).toHaveCount(2);
  const snapshot = await context.request.get(`${origin}/api/collection/snapshot`);
  expect((await snapshot.json()).cards).toContainEqual(
    expect.objectContaining({ id: cardId, scheduling: expect.objectContaining({ reps: 0 }) }),
  );
});

test("undoes a queued Review offline across reload and syncs after a lost rating response", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const { deckId, cardId, noteId } = await addOfflineNote(api, origin, "Offline Undo");
  const snapshot = async () => (await api.get(`${origin}/api/collection/snapshot`)).json();
  const initial = await snapshot();
  const cloze = initial.noteTypes.find(
    ({ builtInKind }: { builtInKind: string }) => builtInKind === "cloze",
  );
  expect(cloze).toBeDefined();
  const response = await postOfflineRequest(api, origin, "/api/collection/notes", {
    noteTypeId: cloze.id,
    deckId,
    fields: { Text: "{{c1::First sister}} and {{c2::Second sister}}", "Back Extra": "" },
    tags: [],
  });
  expect(response.ok()).toBe(true);
  const before = await snapshot();
  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  await page.goto(`${origin}/app/decks/${deckId}`);
  await page.getByRole("link", { name: "Study Deck offline" }).click();
  const study = page.getByRole("region", { name: "Offline Deck study" });
  await expect(study.getByText("3 New · 0 Learning · 0 Due")).toBeVisible();
  const frame = page.frameLocator("iframe");
  // New Cards come in creation order: the Basic Card, then the first Cloze sibling, whose
  // rating buries the other sibling for today.
  await expect(frame.getByText("Cold-open Note")).toBeVisible();
  await page.getByRole("button", { name: "Show Answer" }).click();
  await page.getByRole("button", { name: /^Easy/ }).click();
  await expect(page.getByRole("link", { name: "Sync Hub, 1 Pending Change" })).toBeVisible();
  await expect(study.getByText("2 New · 0 Learning · 0 Due")).toBeVisible();
  await expect(frame.getByText("Second sister")).toBeVisible();
  await page.getByRole("button", { name: "Show Answer" }).click();
  await expect(frame.getByText("First sister")).toBeVisible();
  await page.getByRole("button", { name: /^Easy/ }).click();
  await expect(page.getByRole("link", { name: "Sync Hub, 2 Pending Changes" })).toBeVisible();
  await expect(study.getByRole("alert")).toHaveCount(0);
  await expect(study.getByText("All caught up")).toBeVisible();
  await page.getByRole("button", { name: "Undo last Review" }).click();
  await expect(study.getByText("2 New · 0 Learning · 0 Due")).toBeVisible();
  await page.reload();
  await expect(study.getByText("2 New · 0 Learning · 0 Due")).toBeVisible();
  await page.getByRole("link", { name: "Back to Deck" }).click();
  await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
  for (const [index, value] of ["First edit", "Dependent edit"].entries()) {
    await page.getByRole("button", { name: "Edit Back offline" }).click();
    await page.getByRole("textbox", { name: "Back", exact: true }).fill(value);
    await page.getByRole("button", { name: "Save on device" }).click();
    await expect(
      page.getByRole("link", { name: `Sync Hub, ${4 + index} Pending Changes` }),
    ).toBeVisible();
  }
  await page.getByRole("link", { name: "Browser" }).click();
  await page.getByRole("button", { name: "Add Note offline" }).click();
  await page.getByLabel("Note Type", { exact: true }).selectOption({ label: "Basic" });
  await page.getByLabel("Front", { exact: true }).fill("Created before recovery");
  await page.getByLabel("Back", { exact: true }).fill("Original answer");
  await page.getByRole("button", { name: "Add Note", exact: true }).click();
  await page.locator("summary").filter({ hasText: "Created before recovery" }).click();
  await page.getByRole("button", { name: "Edit Back offline" }).click();
  await page.getByRole("textbox", { name: "Back", exact: true }).fill("Edited after creation");
  await page.getByRole("button", { name: "Save on device" }).click();
  await expect(page.getByRole("link", { name: /Sync Hub, 7 Pending Changes/ })).toBeVisible();
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  {
    await using rating = await holdNextOfflineRequest(
      page,
      syncPath,
      (request) => {
        if (request.method() !== "POST") return false;
        const { command } = request.postDataJSON();
        return (
          command.type === "review.offline_rate" &&
          command.payload.targetDeckId === deckId &&
          command.payload.cardId !== cardId
        );
      },
      "Cloze Card rating upload",
    );
    await context.setOffline(false);
    await rating.commitAndDropResponse();
  }
  const interrupted = Promise.withResolvers<void>();
  await page.route("**/api/collection/sync", async (route) => {
    // Let the canonical pull through, but interrupt before any retry or Undo can write.
    if (route.request().method() !== "POST") return route.fallback();
    await route.abort();
    interrupted.resolve();
  });
  const recovered = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url() === `${origin}/api/collection/snapshot`,
  );
  await page.getByRole("button", { name: "Sync now" }).click();
  expect((await recovered).ok()).toBe(true);
  await interrupted.promise;
  await context.setOffline(true);
  await page.goto(`${origin}/app/study?deckId=${deckId}&offline=1`);
  await expect(study.getByText("2 New · 0 Learning · 0 Due")).toBeVisible();
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  await page.unroute("**/api/collection/sync");
  await context.setOffline(false);
  const verified = page.getByRole("region", { name: "Verified on Instance" });
  await expect(verified.getByText("Undo Review", { exact: true })).toBeVisible();
  await expect(verified.getByText("Edit Back", { exact: true })).toHaveCount(3);
  const after = await snapshot();
  expect(after.notes).toContainEqual(
    expect.objectContaining({
      fields: expect.objectContaining({
        Front: expect.stringContaining("Created before recovery"),
        Back: "Edited after creation",
      }),
    }),
  );
  expect(after.notes).toContainEqual(
    expect.objectContaining({
      id: noteId,
      fields: expect.objectContaining({ Back: "Dependent edit" }),
    }),
  );
  const siblingSchedules = (value: typeof before) =>
    value.cards
      .filter(
        (card: { id: string; deckId: string }) => card.id !== cardId && card.deckId === deckId,
      )
      .map((card: { scheduling: object }) => card.scheduling);
  expect(siblingSchedules(after)).toEqual(siblingSchedules(before));
});

const verifiedUndoScenarios = {
  reconnect: "undoes a verified Review offline and safely retries a lost Undo response",
  race: "keeps a verified Review's Undo visible when another device rates first",
  pulled: "keeps an incompatible Undo visible when newer work was already pulled",
};
for (const [scenario, title] of Object.entries(verifiedUndoScenarios)) {
  test(title, async ({ context, browser, httpsServer: { origin }, offlineAdmin }) => {
    const writer = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      await signInOfflineUser(context.request, origin, offlineAdmin);
      await signInOfflineUser(writer.request, origin, offlineAdmin);
      const { deckId, cardId } = await addOfflineNote(context.request, origin, "Verified Undo");
      const page = await context.newPage();
      const snapshot = async () =>
        (await writer.request.get(`${origin}/api/collection/snapshot`)).json();
      const scheduling = async () =>
        (await snapshot()).cards.find(({ id }: { id: string }) => id === cardId).scheduling;
      const before = await scheduling();
      await page.goto(`${origin}/app/sync`);
      await downloadOfflineCollection(page);
      const studyUrl = `${origin}/app/study?deckId=${deckId}&offline=1`;
      await context.setOffline(true);
      await page.goto(studyUrl);
      const study = page.getByRole("region", { name: "Offline Deck study" });
      await page.getByRole("button", { name: "Show Answer" }).click();
      await page.getByRole("button", { name: /^Again/ }).click();
      await expect(study.getByText("0 New · 1 Learning · 0 Due")).toBeVisible();
      await page.getByRole("link", { name: /Sync Hub/ }).click();
      await context.setOffline(false);
      const verified = page.getByRole("region", { name: "Verified on Instance" });
      await expect(verified.getByText("Rate Card: Again")).toBeVisible();
      expect(await scheduling()).toMatchObject({ reps: 1 });
      async function rateOnOtherDevice() {
        const competing = await postOfflineRequest(writer.request, origin, "/api/study/rate", {
          deckId,
          cardId,
          rating: 4,
          durationMs: 100,
          studyEarly: true,
        });
        expect(competing.status()).toBe(201);
        const newer = await scheduling();
        expect(newer).toMatchObject({ reps: 2 });
        return newer;
      }
      if (scenario === "pulled") {
        const newer = await rateOnOtherDevice();
        const pulled = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            response.url().includes("/api/collection/sync?"),
        );
        await page.getByRole("button", { name: "Sync now" }).click();
        expect((await pulled).ok()).toBe(true);
        await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
        await context.setOffline(true);
        await page.goto(studyUrl);
        await expect(study.getByText("All caught up")).toBeVisible();
        await page.getByRole("button", { name: "Undo last Review" }).click();
        await expect(study.getByText("All caught up")).toBeVisible();
        await page.getByRole("link", { name: /Sync Hub/ }).click();
        const conflicts = page.getByRole("region", { name: "Needs resolution" });
        await expect(conflicts.getByText("Undo Review", { exact: true })).toBeVisible();
        expect(await scheduling()).toEqual(newer);
        return;
      }
      await context.setOffline(true);
      await page.goto(studyUrl);
      await page.getByRole("button", { name: "Undo last Review" }).click();
      await expect(study.getByText("1 New · 0 Learning · 0 Due")).toBeVisible();
      await page.reload();
      await expect(study.getByText("1 New · 0 Learning · 0 Due")).toBeVisible();
      await page.getByRole("link", { name: /Sync Hub/ }).click();
      if (scenario === "race") {
        const newer = await rateOnOtherDevice();
        await context.setOffline(false);
        const conflicts = page.getByRole("region", { name: "Needs resolution" });
        await expect(conflicts.getByText("Undo Review", { exact: true })).toBeVisible();
        await expect(conflicts.getByText(/newer work/)).toBeVisible();
        expect(await scheduling()).toEqual(newer);
        await conflicts.getByRole("button", { name: "Dismiss Undo" }).click();
        await expect(conflicts.getByText("Undo Review", { exact: true })).toHaveCount(0);
      } else {
        await using undo = await holdNextOfflineRequest(
          page,
          syncPath,
          (request) =>
            request.method() === "POST" &&
            request.postDataJSON().command.type === "review.offline_undo",
          "offline Review Undo upload",
        );
        await context.setOffline(false);
        const body = (await undo.commitAndDropResponse()).postData();
        const retry = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" && response.request().postData() === body,
        );
        await page.getByRole("button", { name: "Sync now" }).click();
        expect(await (await retry).json()).toMatchObject({ receipt: { replayed: true } });
        await expect(verified.getByText("Undo Review", { exact: true })).toBeVisible();
        expect(await scheduling()).toEqual(before);
      }
    } finally {
      await writer.close();
    }
  });
}

test("uses downloaded daily usage and keeps learning steps available after the new limit is reached", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const { deckId, cardId } = await addOfflineNote(api, origin, "Limited offline Deck");
  const { deckId: unrelated } = await addOfflineNote(api, origin, "Unrelated Deck");
  const before = await (await api.get(`${origin}/api/collection/snapshot`)).json();
  const noteTypeId = before.noteTypes.find(
    ({ builtInKind }: { builtInKind: string }) => builtInKind === "basic",
  ).id;
  const deck = await api.patch(`${origin}/api/collection/decks/${deckId}`, {
    headers: { origin },
    data: { overrides: { dailyLimits: { newPerDay: 2, reviewsPerDay: 200 } } },
  });
  expect(deck.ok()).toBe(true);
  const onlineRating = await postOfflineRequest(api, origin, "/api/study/rate", {
    deckId,
    cardId,
    rating: 4,
    durationMs: 100,
  });
  expect(onlineRating.status()).toBe(201);
  for (const Front of ["Available introduction", "Beyond the daily limit"]) {
    const note = await postOfflineRequest(api, origin, "/api/collection/notes", {
      noteTypeId,
      deckId,
      fields: { Front, Back: "Answer" },
      tags: [],
    });
    expect(note.status()).toBe(201);
  }
  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  await page.goto(`${origin}/app/decks/${deckId}`);
  await page.getByRole("link", { name: "Study Deck offline" }).click();
  const study = page.getByRole("region", { name: "Offline Deck study" });
  await expect(study.getByText("1 New · 0 Learning · 0 Due")).toBeVisible();
  await page.getByRole("button", { name: "Show Answer" }).click();
  await page.getByRole("button", { name: /^Again/ }).click();
  await expect(study.getByText("0 New · 1 Learning · 0 Due")).toBeVisible();
  await page.reload();
  await expect(study.getByText("0 New · 1 Learning · 0 Due")).toBeVisible();
  await page.getByRole("button", { name: "Show Answer" }).click();
  await page.getByRole("button", { name: /^Easy/ }).click();
  await expect(study.getByText("All caught up")).toBeVisible();
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  // Deck rename has no incremental delta, forcing a reseed before the first upload.
  const rename = await api.patch(`${origin}/api/collection/decks/${unrelated}`, {
    headers: { origin },
    data: { name: "Renamed elsewhere" },
  });
  expect(rename.ok()).toBe(true);
  await context.setOffline(false);
  const verified = page.getByRole("region", { name: "Verified on Instance" });
  await expect(verified.getByText("Rate Card: Again")).toBeVisible();
  await expect(verified.getByText("Rate Card: Easy")).toBeVisible();
});

test("releases usage for a Note moved to Trash on this device", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const { deckId, cardId } = await addOfflineNote(api, origin, "Again after Trash");
  const before = await (await api.get(`${origin}/api/collection/snapshot`)).json();
  const noteTypeId = before.noteTypes.find(
    ({ builtInKind }: { builtInKind: string }) => builtInKind === "basic",
  ).id;
  const limited = await api.patch(`${origin}/api/collection/decks/${deckId}`, {
    headers: { origin },
    data: { overrides: { dailyLimits: { newPerDay: 1, reviewsPerDay: 200 } } },
  });
  expect(limited.ok()).toBe(true);
  const online = await postOfflineRequest(api, origin, "/api/study/rate", {
    deckId,
    cardId,
    rating: 4,
    durationMs: 100,
  });
  expect(online.status()).toBe(201);
  const remaining = await postOfflineRequest(api, origin, "/api/collection/notes", {
    noteTypeId,
    deckId,
    fields: { Front: "Still available", Back: "Answer" },
    tags: [],
  });
  expect(remaining.status()).toBe(201);
  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  await page.goto(`${origin}/app/decks/${deckId}`);
  await page.getByRole("link", { name: "Study Deck offline" }).click();
  await expect(page.getByText("All caught up")).toBeVisible();
  await page.getByRole("link", { name: "Back to Deck" }).click();
  await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
  await page.getByRole("button", { name: "Move Note to Trash offline" }).click();
  await page.getByRole("button", { name: "Save on device" }).click();
  await expect(page.getByText("1 not yet verified", { exact: false })).toBeVisible();
  await page.getByRole("link", { name: "Study Deck offline" }).click();
  await expect(page.frameLocator("iframe").getByText("Still available")).toBeVisible();
});

test("an independent Tag conflict does not block a rating on the same Note", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const { deckId, noteId } = await addOfflineNote(api, origin, "Independent Rating");
  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  await page.goto(`${origin}/app/decks/${deckId}`);
  await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
  await page.getByRole("button", { name: "Edit Tags offline" }).click();
  await page.getByRole("textbox", { name: "Tags", exact: true }).fill("device::tag");
  await page.getByRole("button", { name: "Save on device" }).click();
  await expect(page.getByText("1 not yet verified", { exact: false })).toBeVisible();
  for (const tags of [[], ["offline::example"]]) {
    const remote = await api.patch(`${origin}/api/collection/notes/${noteId}`, {
      headers: { origin },
      data: { tags },
    });
    expect(remote.ok()).toBe(true);
  }
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  await context.setOffline(false);
  const conflicts = page.getByRole("region", { name: "Needs resolution" });
  await expect(conflicts.getByText(/Edit Tags/)).toBeVisible();
  await context.setOffline(true);
  await page.goto(`${origin}/app/decks/${deckId}`);
  await page.getByRole("link", { name: "Study Deck offline" }).click();
  await page.getByRole("button", { name: "Show Answer" }).click();
  await page.getByRole("button", { name: /^Easy/ }).click();
  await expect(page.getByText("All caught up")).toBeVisible();
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  await context.setOffline(false);
  await expect(
    page.getByRole("region", { name: "Verified on Instance" }).getByText("Rate Card: Easy"),
  ).toBeVisible();
  await expect(conflicts.getByText(/Edit Tags/)).toBeVisible();
});

test("refreshes an older Deck usage baseline without replacing the offline replica", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const userId = await signInOfflineUser(context.request, origin, offlineAdmin);
  const { deckId } = await addOfflineNote(context.request, origin, "Older baseline");
  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  const { revision, studyDay } = await page.evaluate(
    ({ owner, studyUsage }) =>
      new Promise<{ revision: number; studyDay: string }>((resolve, reject) => {
        const request = indexedDB.open("openstudy-offline");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction("collection", "readwrite");
          const store = transaction.objectStore("collection");
          const key = [owner, "snapshot"];
          const read = store.get(key);
          read.onsuccess = () => {
            const stored = read.result;
            store.put(
              { ...stored, studyUsage: { ...studyUsage, studyDay: stored.studyUsage.studyDay } },
              key,
            );
          };
          transaction.onerror = () => {
            db.close();
            reject(transaction.error);
          };
          transaction.oncomplete = () => {
            db.close();
            const stored = read.result;
            resolve({ revision: stored.cursor.revision, studyDay: stored.studyUsage.studyDay });
          };
        };
      }),
    { owner: userId, studyUsage: deckOnlyStudyUsage },
  );
  let snapshotRequests = 0;
  page.on("request", (request) => {
    if (request.url() === `${origin}/api/collection/snapshot`) snapshotRequests += 1;
  });
  const study = `${origin}/app/study?deckId=${deckId}&offline=1`;
  await page.goto(study);
  await expect(page.getByText(/Reconnect and refresh your offline Collection/)).toBeVisible();
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  await context.setOffline(false);
  const refreshed = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" && response.url().includes("/api/collection/sync?"),
  );
  await page.getByRole("button", { name: "Sync now" }).click();
  const pull = await refreshed;
  expect(pull.ok()).toBe(true);
  expect(await pull.json()).toMatchObject({
    kind: "changes",
    from: { revision },
    cursor: { revision },
    studyUsage: { studyDay },
  });
  await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
  await context.setOffline(true);
  await page.goto(study);
  await expect(page.frameLocator("iframe").getByText("Cold-open Note")).toBeVisible();
  expect(snapshotRequests).toBe(0);
});

test("holds a Leech rating that used an unaccepted full Note edit", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const { deckId, cardId, noteId } = await addOfflineNote(api, origin, "Leech review");
  const snapshot = async () => (await api.get(`${origin}/api/collection/snapshot`)).json();
  const initial = await snapshot();
  const preset = initial.deckPresets.find(({ isDefault }: { isDefault: boolean }) => isDefault);
  const presetUpdate = await api.patch(`${origin}/api/collection/deck-presets/${preset.id}`, {
    headers: { origin },
    data: { config: { ...preset.config, leechThreshold: 1 } },
  });
  expect(presetUpdate.ok()).toBe(true);
  expect(
    (
      await postOfflineRequest(api, origin, "/api/study/rate", {
        deckId,
        cardId,
        rating: 4,
        durationMs: 100,
      })
    ).status(),
  ).toBe(201);
  const dueToday = await postOfflineRequest(api, origin, "/api/collection/browser/bulk", {
    action: "set_due_date",
    cardIds: [cardId],
    minOffsetDays: 0,
    maxOffsetDays: 0,
    updateInterval: false,
  });
  expect(dueToday.ok()).toBe(true);
  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  await page.goto(`${origin}/app/decks/${deckId}`);
  await page.locator("summary").filter({ hasText: "Cold-open Note" }).click();
  await page.getByRole("button", { name: "Edit Note offline" }).click();
  await page.getByLabel("Add tag", { exact: true }).fill("leech");
  await page.getByRole("button", { name: "Save Note", exact: true }).click();
  await expect(page.getByText("1 not yet verified", { exact: false })).toBeVisible();
  await page.getByRole("link", { name: "Study Deck offline" }).click();
  await page.getByRole("button", { name: "Show Answer" }).click();
  await page.getByRole("button", { name: /^Again/ }).click();
  await expect(page.getByText("2 not yet verified", { exact: false })).toBeVisible();
  const remote = await api.patch(`${origin}/api/collection/notes/${noteId}`, {
    headers: { origin },
    data: { fields: { Front: "Changed elsewhere", Back: "A searchable answer" } },
  });
  expect(remote.ok()).toBe(true);
  await page.getByRole("link", { name: /Sync Hub/ }).click();
  await context.setOffline(false);
  await expect(
    page.getByRole("region", { name: "Needs resolution" }).getByText(/Edit Note and Cards/),
  ).toBeVisible();
  const held = page.getByRole("region", { name: "Held / Queued on device" });
  await expect(held.getByText("Rate Card: Again")).toBeVisible();
  await expect(
    held.getByText("Waiting for a required Pending Change to be verified."),
  ).toBeVisible();
  const canonical = await snapshot();
  expect(canonical.cards).toContainEqual(
    expect.objectContaining({
      id: cardId,
      scheduling: expect.objectContaining({ reps: 1, lapses: 0 }),
    }),
  );
});

test("holds a rating when another device reviewed the Card first", async ({
  context,
  browser,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const writer = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await signInOfflineUser(context.request, origin, offlineAdmin);
    await signInOfflineUser(writer.request, origin, offlineAdmin);
    const { deckId, cardId } = await addOfflineNote(
      writer.request,
      origin,
      "Competing Review Deck",
    );
    const page = await context.newPage();
    await page.goto(`${origin}/app/sync`);
    await downloadOfflineCollection(page);
    await context.setOffline(true);
    await page.goto(`${origin}/app/decks/${deckId}`);
    await page.getByRole("link", { name: "Study Deck offline" }).click();
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByRole("button", { name: /^Good/ }).click();
    await expect(page.getByText("1 not yet verified", { exact: false })).toBeVisible();
    const competing = await postOfflineRequest(writer.request, origin, "/api/study/rate", {
      deckId,
      cardId,
      rating: 4,
      durationMs: 100,
    });
    expect(competing.status()).toBe(201);
    await page.getByRole("link", { name: /Sync Hub/ }).click();
    await context.setOffline(false);
    const conflicts = page.getByRole("region", { name: "Needs resolution" });
    await expect(conflicts.getByText("Rate Card: Good")).toBeVisible();
    await expect(conflicts.getByText(/Scheduling State changed/)).toBeVisible();
    await conflicts.getByRole("button", { name: "Dismiss rating" }).click();
    await expect(conflicts.getByText("Rate Card: Good")).toHaveCount(0);
    const snapshot = await writer.request.get(`${origin}/api/collection/snapshot`);
    expect((await snapshot.json()).cards).toContainEqual(
      expect.objectContaining({ id: cardId, scheduling: expect.objectContaining({ reps: 1 }) }),
    );
  } finally {
    await writer.close();
  }
});

test("a rating refused by a full queue names the limit and says reconnecting clears it", async ({
  context,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const userId = await signInOfflineUser(context.request, origin, offlineAdmin);
  const rated = await addOfflineNote(context.request, origin, "Rated before the limit");
  const { deckId } = await addOfflineNote(context.request, origin, "Refused at the limit");
  const page = await context.newPage();
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);
  await context.setOffline(true);
  await page.goto(`${origin}/app/study?deckId=${rated.deckId}&offline=1`);
  await page.getByRole("button", { name: "Show Answer" }).click();
  await page.getByRole("button", { name: /^Easy/ }).click();
  await expect(page.getByText("1 not yet verified", { exact: false })).toBeVisible();
  // Fill the saved queue with held copies of that rating.
  await page.evaluate(
    ({ owner, limit }) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("openstudy-offline");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction("collection", "readwrite");
          const store = transaction.objectStore("collection");
          const key = [owner, "pending-note-edit"];
          const read = store.get(key);
          read.onsuccess = () => {
            const [entry] = read.result.pending;
            const pending = Array.from({ length: limit }, (_, index) => ({
              ...entry,
              id: `held-${index}`,
              edit: { ...entry.edit, operationId: `held-${index}` },
              problem: { kind: "held", message: "Held for this test." },
            }));
            store.put({ ...read.result, pending }, key);
          };
          transaction.onerror = () => reject(transaction.error);
          transaction.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    { owner: userId, limit: maxPendingChanges },
  );
  await page.goto(`${origin}/app/study?deckId=${deckId}&offline=1`);
  const study = page.getByRole("region", { name: "Offline Deck study" });
  await study.getByRole("button", { name: "Show Answer" }).click();
  await study.getByRole("button", { name: /^Easy/ }).click();
  await expect(study.getByRole("alert")).toHaveText(
    `Not saved. This device can hold up to ${maxPendingChanges} Pending Changes. Reconnect to sync them and clear the queue, or resolve held ones in Sync Hub, then try again.`,
  );
  // The Card stays, so the User can rate it after reconnecting.
  await expect(study.getByRole("button", { name: /^Easy/ })).toBeEnabled();
});
