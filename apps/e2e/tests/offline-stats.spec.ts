import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page } from "@playwright/test";
import {
  downloadOfflineCollection,
  postOfflineRequest,
  signInOfflineUser,
  test,
} from "./offline-fixtures";

test.use({ ignoreHTTPSErrors: true });

const panels = ["Card Counts", "Future Due Forecast", "FSRS Memory Distributions"] as const;

function shiftDay(studyDay: string, days: number) {
  const date = new Date(`${studyDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function seedStatsDecks(api: APIRequestContext, origin: string, dataDir: string) {
  const response = await api.get(`${origin}/api/collection/overview`);
  expect(response.ok()).toBe(true);
  const { overview } = (await response.json()) as {
    overview: { studyDay: string; noteTypes: { id: string; builtInKind: string | null }[] };
  };
  const basic = overview.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("Basic Note Type not seeded");
  async function addDeck(name: string, parentDeckId: string | null) {
    const deck = await postOfflineRequest(api, origin, "/api/collection/decks", {
      name,
      parentDeckId,
    });
    expect(deck.status()).toBe(201);
    return ((await deck.json()) as { deckId: string }).deckId;
  }
  const parentId = await addDeck("Offline Stats", null);
  const childId = await addDeck("Offline Stats Child", parentId);
  const cardIds: Record<string, string> = {};
  for (const [name, deckId] of [
    ["new", childId],
    ["mature", childId],
    ["relearning", childId],
    ["overdue", parentId],
    ["suspended", parentId],
    ["buried", parentId],
  ] as const) {
    const note = await postOfflineRequest(api, origin, "/api/collection/notes", {
      noteTypeId: basic.id,
      deckId,
      fields: { Front: `Stats ${name}`, Back: name },
      tags: [],
    });
    expect(note.status()).toBe(201);
    const result = (await note.json()) as { note: { generatedCards: { id: string }[] } };
    const id = result.note.generatedCards[0]?.id;
    if (!id) throw new Error("Card not generated");
    cardIds[name] = id;
  }

  const today = overview.studyDay;
  using sqlite = new Database(join(dataDir, "openstudy.db"), { readwrite: true });
  const schedule = sqlite.query(`update cards set state = ?2, scheduled_days = ?3, stability = ?4,
    difficulty = ?5, last_review_study_day = ?6, due_day = ?7, due_at = ?8, suspended = ?9,
    buried_until_day = ?10, bury_kind = ?11 where id = ?1`);
  const day = (offset: number) => shiftDay(today, offset);
  const card = (name: string) => {
    const id = cardIds[name];
    if (!id) throw new Error(`Missing Card ${name}`);
    return id;
  };
  schedule.run(card("mature"), "review", 30, 40, 4, day(-5), day(3), null, 0, null, null);
  schedule.run(card("overdue"), "review", 5, 6, 6, day(-8), day(-2), null, 0, null, null);
  const dueAt = Date.now() + 3_600_000;
  schedule.run(card("relearning"), "relearning", 0, 2, 8, today, null, dueAt, 0, null, null);
  schedule.run(card("suspended"), "review", 10, 20, 5, day(-9), day(1), null, 1, null, null);
  schedule.run(card("buried"), "review", 3, 3, 3, day(-3), today, null, 0, today, "manual");
  return { parentId, childId };
}

async function panelText(page: Page) {
  const text: string[] = [];
  for (const name of panels) {
    const panel = page.getByRole("region", { name, exact: true });
    await expect(panel).toBeVisible();
    text.push((await panel.textContent()) ?? "");
  }
  return text;
}

function statsRow(page: Page, label: string) {
  return page
    .getByRole("region", { name: "Card Counts", exact: true })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: label, exact: true }) })
    .getByRole("cell")
    .first();
}

test("shows Card Counts, Future Due, and FSRS distributions offline like the Instance (#98)", async ({
  context,
  httpsServer: { origin, dataDir },
  offlineAdmin,
}) => {
  const api = context.request;
  await signInOfflineUser(api, origin, offlineAdmin);
  const { parentId, childId } = await seedStatsDecks(api, origin, dataDir);
  const page = await context.newPage();
  const scopes = [
    `/app/stats?deckId=${parentId}`,
    `/app/stats?deckId=${parentId}&includeSuspended=true`,
    "/app/stats",
  ];
  const online = new Map<string, string[]>();
  for (const path of scopes) {
    await page.goto(`${origin}${path}`);
    online.set(path, await panelText(page));
  }
  await page.goto(`${origin}/app/sync`);
  // The Sync Hub pulls once the download creates a replica generation. "Ready offline" can show
  // before that pull is sent, so wait for its response (armed before Download) and keep it out of
  // the Stats and Study request check below.
  const postDownloadPull = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/collection/sync" &&
      response.request().method() === "GET",
  );
  await Promise.all([postDownloadPull, downloadOfflineCollection(page)]);

  const statsRequests: string[] = [];
  context.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/_serverFn") || pathname.startsWith("/api/collection/")) {
      statsRequests.push(pathname);
    }
  });
  await context.setOffline(true);
  for (const path of scopes) {
    await page.goto(`${origin}${path}${path.includes("?") ? "&" : "?"}offline=1`);
    await expect(page.getByRole("heading", { name: "Stats", level: 1 })).toBeVisible();
    expect(await panelText(page), path).toEqual(online.get(path));
  }

  const deckStats = `${origin}/app/stats?deckId=${parentId}&offline=1`;
  await page.goto(deckStats);
  await page.reload();
  // Hand-calculated for the six seeded Cards in the Deck subtree.
  await expect(statsRow(page, "Suspended")).toHaveText("1");
  await expect(statsRow(page, "Buried")).toHaveText("1");
  await expect(statsRow(page, "New")).toHaveText("1");
  await expect(statsRow(page, "Learning")).toHaveText("1");
  await expect(statsRow(page, "Young")).toHaveText("1");
  await expect(statsRow(page, "Mature")).toHaveText("1");
  await expect(page.getByRole("region", { name: "Review history stats" })).toContainText(
    "available online only",
  );

  const study = await context.newPage();
  await study.goto(`${origin}/app/study?deckId=${childId}&offline=1`);
  await study.getByRole("button", { name: "Show Answer" }).click();
  await study.getByRole("button", { name: /^Good/ }).click();
  // The open Stats page follows the local rating without reloading or asking the Instance.
  await expect(statsRow(page, "New")).toHaveText("0");
  await expect(statsRow(page, "Learning")).toHaveText("2");
  expect(statsRequests).toEqual([]);
});
