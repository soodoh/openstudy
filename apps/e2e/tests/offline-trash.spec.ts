import { type APIRequestContext, expect } from "@playwright/test";
import {
  addOfflineNote,
  downloadOfflineCollection,
  offlineNoteById,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

test.use({ ignoreHTTPSErrors: true });

interface TrashState {
  readonly id: string;
  readonly trashedAt: number | null;
}

async function canonicalTrash(api: APIRequestContext, origin: string) {
  const response = await api.get(`${origin}/api/collection/snapshot`);
  expect(response.ok()).toBe(true);
  const snapshot = (await response.json()) as {
    cursor: { collectionId: string; revision: number };
    decks: TrashState[];
    notes: TrashState[];
    cards: TrashState[];
  };
  const state = (rows: TrashState[], id: string) => {
    const row = rows.find((entry) => entry.id === id);
    return row ? (row.trashedAt === null ? "active" : "trashed") : "purged";
  };
  return {
    cursor: snapshot.cursor,
    deck: (id: string) => state(snapshot.decks, id),
    note: (id: string) => state(snapshot.notes, id),
    card: (id: string) => state(snapshot.cards, id),
  };
}

test("an offline Deck delete survives reload, restores from Trash, and syncs once", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const title = "Offline Trash Round Trip";
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const { deckId, noteId, cardId } = await addOfflineNote(api, origin, title);
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);

  await context.setOffline(true);
  await page.goto(`${origin}/app`);
  await page.getByRole("button", { name: `Move ${title} to Trash offline` }).click();
  await expect(page.getByRole("link", { name: title, exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: title, exact: true })).toHaveCount(0);

  await page
    .getByRole("navigation", { name: "Offline navigation" })
    .getByRole("link", {
      name: "Trash",
    })
    .click();
  const deckItem = page.getByTestId(`trash-item-deck-${deckId}`);
  await expect(deckItem).toContainText("1 Card in Deck");
  // The Deck's only Card took its Note with it, as on the Instance.
  await expect(page.getByTestId(`trash-item-note-${noteId}`)).toBeVisible();
  await expect(page.getByRole("button", { name: /Delete permanently|Empty Trash/ })).toHaveCount(0);
  await expect(page.getByText("Permanently deleting items requires a connection")).toBeVisible();
  await deckItem.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByTestId("trash-status")).toContainText("Restored 1 item from Trash");
  await page.reload();
  // Other tests in this worker share the Collection and may leave their own items in Trash.
  await expect(page.getByRole("region", { name: "Trash" })).toBeVisible();
  await expect(deckItem).toHaveCount(0);
  await expect(page.getByTestId(`trash-item-note-${noteId}`)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sync Hub, 2 Pending Changes" })).toBeVisible();
  await page.goto(`${origin}/app/browser`);
  await expect(offlineNoteById(page, noteId).locator(`[data-card-id="${cardId}"]`)).toHaveCount(1);

  const uploads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url() === `${origin}/api/collection/sync`)
      uploads.push(request.url());
  });
  await context.setOffline(false);
  await page.goto(`${origin}/app/sync`);
  const verified = page.getByRole("region", { name: "Verified on Instance" });
  await expect(verified).toContainText("Move Deck to Trash", { timeout: 10_000 });
  await expect(verified).toContainText("Restore Deck");
  await expect(page.getByRole("region", { name: "Needs resolution" })).toContainText(
    "No conflicts",
  );
  expect(uploads).toHaveLength(2);
  const canonical = await canonicalTrash(api, origin);
  expect([canonical.deck(deckId), canonical.note(noteId), canonical.card(cardId)]).toEqual([
    "active",
    "active",
    "active",
  ]);
});

test("a restore racing an Instance purge stays in Sync Hub without recreating the Note", async ({
  context,
  page,
  httpsServer: { origin },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const { noteId, cardId } = await addOfflineNote(api, origin, "Offline Restore Purge Race");
  const { cursor } = await canonicalTrash(api, origin);
  const trashed = await postOfflineRequest(api, origin, "/api/collection/commands", {
    schemaVersion: 1,
    operationId: `trash-before-race-${noteId}`,
    collectionId: cursor.collectionId,
    baseRevision: cursor.revision,
    command: { type: "note.trash", payload: { id: noteId } },
  });
  expect(trashed.status()).toBe(200);
  await page.goto(`${origin}/app/sync`);
  await downloadOfflineCollection(page);

  await context.setOffline(true);
  await page.goto(`${origin}/app/trash`);
  const noteItem = page.getByTestId(`trash-item-note-${noteId}`);
  await noteItem.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByTestId("trash-status")).toContainText("Restored 1 item from Trash");
  await page.goto(`${origin}/app/browser`);
  await expect(offlineNoteById(page, noteId)).toHaveCount(1);

  // Another device permanently deletes the Note before this one reconnects.
  const purge = await postOfflineRequest(api, origin, "/api/collection/trash/purge", {
    noteIds: [noteId],
  });
  expect(purge.status()).toBe(200);

  await context.setOffline(false);
  await page.goto(`${origin}/app/sync`);
  const conflicts = page.getByRole("region", { name: "Needs resolution" });
  const attempt = conflicts.getByRole("listitem").filter({ hasText: "Restore Note" });
  await expect(attempt).toContainText("This Note was permanently deleted on the Instance.", {
    timeout: 10_000,
  });
  await expect(attempt).toContainText("Restore this Note and its Cards from Trash.");
  await expect(attempt).toContainText("It will not be recreated.");
  await expect(attempt.getByRole("button", { name: "Apply mine" })).toHaveCount(0);
  let canonical = await canonicalTrash(api, origin);
  expect([canonical.note(noteId), canonical.card(cardId)]).toEqual(["purged", "purged"]);

  await page.goto(`${origin}/app/browser?offline=1`);
  await expect(page.getByRole("heading", { name: "Browser" })).toBeVisible();
  await expect(offlineNoteById(page, noteId)).toHaveCount(0);
  await page.goto(`${origin}/app/sync`);
  await attempt.getByRole("button", { name: "Keep Instance" }).click();
  await expect(conflicts).toContainText("No conflicts");
  canonical = await canonicalTrash(api, origin);
  expect(canonical.note(noteId)).toBe("purged");
});
