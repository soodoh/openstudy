import { Database } from "bun:sqlite";
import { join, resolve } from "node:path";
import { waitForVisualReady } from "@openstudy/config/visual";
import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

const FIXED_HEATMAP_YEAR = 2024;
const STATS_VISUAL_STYLE_PATH = resolve(import.meta.dir, "stats-analytics.visual.css");

type ContextCookies = Awaited<ReturnType<BrowserContext["cookies"]>>;

interface StatsVisualHarness {
  readonly server: ManagedHttpsOpenStudyServer;
  readonly emptyCookies: ContextCookies;
  readonly populatedCookies: ContextCookies;
}

interface OverviewPayload {
  readonly overview: {
    readonly collection: { readonly id: string };
    readonly studyDay: string;
    readonly noteTypes: readonly { readonly id: string; readonly builtInKind: string | null }[];
  };
}

function addStudyDaysOffset(studyDay: string, offsetDays: number): string {
  return new Date(Date.parse(studyDay) + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

interface SeededFSRSCardSpec {
  readonly id: string;
  readonly deckId: "science" | "biology" | "history";
  readonly state: "learning" | "relearning" | "review";
  readonly dueOffset: number;
  readonly intradayDue: boolean;
  readonly scheduledDays: number | null;
  readonly stability: number;
  readonly difficulty: number;
  readonly elapsedOffset: number;
}

const ACTIVE_FSRS_CARDS: readonly SeededFSRSCardSpec[] = [
  // Day 0 (Today): stacked Overdue (2) + Learning (2) + Young (1) + Mature (1) = 6 Cards
  {
    id: "bio-overdue-1",
    deckId: "biology",
    state: "review",
    dueOffset: -3,
    intradayDue: false,
    scheduledDays: 5,
    stability: 6.5,
    difficulty: 6.2,
    elapsedOffset: 8,
  },
  {
    id: "sci-overdue-2",
    deckId: "science",
    state: "review",
    dueOffset: -1,
    intradayDue: false,
    scheduledDays: 25,
    stability: 26,
    difficulty: 5.4,
    elapsedOffset: 26,
  },
  {
    id: "bio-learn-today",
    deckId: "biology",
    state: "learning",
    dueOffset: 0,
    intradayDue: true,
    scheduledDays: null,
    stability: 0.6,
    difficulty: 9.2,
    elapsedOffset: 0,
  },
  {
    id: "hist-relearn-today",
    deckId: "history",
    state: "relearning",
    dueOffset: 0,
    intradayDue: true,
    scheduledDays: null,
    stability: 2.4,
    difficulty: 8.6,
    elapsedOffset: 0,
  },
  {
    id: "sci-young-today",
    deckId: "science",
    state: "review",
    dueOffset: 0,
    intradayDue: false,
    scheduledDays: 5,
    stability: 5.2,
    difficulty: 4.5,
    elapsedOffset: 5,
  },
  {
    id: "hist-mature-today",
    deckId: "history",
    state: "review",
    dueOffset: 0,
    intradayDue: false,
    scheduledDays: 25,
    stability: 34,
    difficulty: 3.2,
    elapsedOffset: 25,
  },
  // Day 2: DayLearn (1 Learning) + Young (2)
  {
    id: "bio-daylearn-d2",
    deckId: "biology",
    state: "learning",
    dueOffset: 2,
    intradayDue: false,
    scheduledDays: null,
    stability: 1.8,
    difficulty: 6.8,
    elapsedOffset: 0,
  },
  {
    id: "sci-young-d2",
    deckId: "science",
    state: "review",
    dueOffset: 2,
    intradayDue: false,
    scheduledDays: 4,
    stability: 4.2,
    difficulty: 5.1,
    elapsedOffset: 2,
  },
  {
    id: "bio-young-d2",
    deckId: "biology",
    state: "review",
    dueOffset: 2,
    intradayDue: false,
    scheduledDays: 10,
    stability: 8.5,
    difficulty: 4.8,
    elapsedOffset: 8,
  },
  // Day 5: Young (1) + Mature (1)
  {
    id: "hist-young-d5",
    deckId: "history",
    state: "review",
    dueOffset: 5,
    intradayDue: false,
    scheduledDays: 10,
    stability: 11,
    difficulty: 5.9,
    elapsedOffset: 5,
  },
  {
    id: "hist-mature-d5",
    deckId: "history",
    state: "review",
    dueOffset: 5,
    intradayDue: false,
    scheduledDays: 25,
    stability: 28,
    difficulty: 3.8,
    elapsedOffset: 20,
  },
  // Day 9: Young (1) + Mature (2)
  {
    id: "bio-young-d9",
    deckId: "biology",
    state: "review",
    dueOffset: 9,
    intradayDue: false,
    scheduledDays: 10,
    stability: 14,
    difficulty: 4.1,
    elapsedOffset: 1,
  },
  {
    id: "sci-mature-d9",
    deckId: "science",
    state: "review",
    dueOffset: 9,
    intradayDue: false,
    scheduledDays: 40,
    stability: 45,
    difficulty: 2.6,
    elapsedOffset: 31,
  },
  {
    id: "hist-mature-d9",
    deckId: "history",
    state: "review",
    dueOffset: 9,
    intradayDue: false,
    scheduledDays: 50,
    stability: 58,
    difficulty: 2.2,
    elapsedOffset: 41,
  },
  // Day 12 (aligned under Science Exam Deadline marker): Young (1) + Mature (2)
  {
    id: "sci-young-d12",
    deckId: "science",
    state: "review",
    dueOffset: 12,
    intradayDue: false,
    scheduledDays: 20,
    stability: 16,
    difficulty: 5.5,
    elapsedOffset: 8,
  },
  {
    id: "bio-mature-d12",
    deckId: "biology",
    state: "review",
    dueOffset: 12,
    intradayDue: false,
    scheduledDays: 50,
    stability: 72,
    difficulty: 3.4,
    elapsedOffset: 38,
  },
  {
    id: "sci-mature-d12b",
    deckId: "science",
    state: "review",
    dueOffset: 12,
    intradayDue: false,
    scheduledDays: 100,
    stability: 120,
    difficulty: 1.9,
    elapsedOffset: 88,
  },
  // Day 18: Young (1) + Mature (1)
  {
    id: "hist-young-d18",
    deckId: "history",
    state: "review",
    dueOffset: 18,
    intradayDue: false,
    scheduledDays: 20,
    stability: 22,
    difficulty: 6.5,
    elapsedOffset: 2,
  },
  {
    id: "bio-mature-d18",
    deckId: "biology",
    state: "review",
    dueOffset: 18,
    intradayDue: false,
    scheduledDays: 100,
    stability: 95,
    difficulty: 4.4,
    elapsedOffset: 82,
  },
  // Day 25 (aligned under History Exam Deadline marker): Mature (2)
  {
    id: "hist-mature-d25a",
    deckId: "history",
    state: "review",
    dueOffset: 25,
    intradayDue: false,
    scheduledDays: 100,
    stability: 180,
    difficulty: 2.9,
    elapsedOffset: 75,
  },
  {
    id: "hist-mature-d25b",
    deckId: "history",
    state: "review",
    dueOffset: 25,
    intradayDue: false,
    scheduledDays: 200,
    stability: 410,
    difficulty: 1.5,
    elapsedOffset: 175,
  },
  // Day 29: Mature (1)
  {
    id: "sci-mature-d29",
    deckId: "science",
    state: "review",
    dueOffset: 29,
    intradayDue: false,
    scheduledDays: 200,
    stability: 380,
    difficulty: 7.3,
    elapsedOffset: 171,
  },
];

// 20 active Study Days in 2024 yielding exact quartiles q1=1 (5 days), q2=3 (5 days),
// q3=6 (5 days), level-4=10 (5 days), a 7-day longest streak (2024-03-04..2024-03-10),
// and 100 eligible 2024 Reviews across 366 leap-year days (dailyAverage = 100 / 366 ≈ 0.27).
const HEATMAP_2024_ACTIVITY: readonly {
  readonly studyDay: string;
  readonly learnCount: number;
  readonly cramCount?: number;
}[] = [
  { studyDay: "2024-01-01", learnCount: 2, cramCount: 1 },
  { studyDay: "2024-01-17", learnCount: 1 },
  { studyDay: "2024-01-25", learnCount: 6 },
  { studyDay: "2024-02-06", learnCount: 10 },
  { studyDay: "2024-02-14", learnCount: 0, cramCount: 1 },
  { studyDay: "2024-02-22", learnCount: 3 },
  { studyDay: "2024-03-04", learnCount: 1 },
  { studyDay: "2024-03-05", learnCount: 3 },
  { studyDay: "2024-03-06", learnCount: 6 },
  { studyDay: "2024-03-07", learnCount: 10 },
  { studyDay: "2024-03-08", learnCount: 6 },
  { studyDay: "2024-03-09", learnCount: 3 },
  { studyDay: "2024-03-10", learnCount: 1 },
  { studyDay: "2024-04-11", learnCount: 10 },
  { studyDay: "2024-05-08", learnCount: 6 },
  { studyDay: "2024-05-23", learnCount: 1 },
  { studyDay: "2024-06-12", learnCount: 10 },
  { studyDay: "2024-07-04", learnCount: 3 },
  { studyDay: "2024-08-15", learnCount: 6 },
  // 2024-09-19 gets 6 learn Reviews here + 4 interday review-kind Reviews below = 10 total.
  { studyDay: "2024-09-19", learnCount: 6 },
];

async function seedPopulatedAnalyticsCollection(
  server: ManagedHttpsOpenStudyServer,
  request: APIRequestContext,
): Promise<void> {
  const headers = { origin: server.origin };
  const api = `${server.origin}/api/collection`;
  await pinSafeStudyDayRollover(request, server.origin);

  const overviewRes = await request.get(`${api}/overview`);
  expect(overviewRes.status()).toBe(200);
  const { overview } = (await overviewRes.json()) as OverviewPayload;
  const today = overview.studyDay;
  const basic = overview.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("Expected built-in Basic Note Type");

  for (const deck of [
    { id: "science", name: "Science" },
    { id: "biology", name: "Biology", parentDeckId: "science" },
    { id: "history", name: "History" },
  ]) {
    const created = await request.post(`${api}/decks`, {
      headers,
      data: { ...deck, operationId: `stats-visual-deck-${deck.id}` },
    });
    expect(created.status()).toBe(201);
  }

  for (const [deckId, offsetDays, leadTimeDays] of [
    ["science", 12, 2],
    ["history", 25, 3],
  ] as const) {
    const patched = await request.patch(`${api}/decks/${deckId}`, {
      headers,
      data: {
        overrides: {
          examDeadline: {
            targetDate: addStudyDaysOffset(today, offsetDays),
            leadTimeDays,
          },
        },
        operationId: `stats-visual-deadline-${deckId}`,
      },
    });
    expect(patched.status()).toBe(200);
  }

  const allNotes: readonly { readonly id: string; readonly deckId: string }[] = [
    { id: "sci-new-1", deckId: "science" },
    { id: "bio-new-1", deckId: "biology" },
    { id: "hist-new-1", deckId: "history" },
    { id: "hist-migrated-d15", deckId: "history" },
    { id: "sci-suspended", deckId: "science" },
    ...ACTIVE_FSRS_CARDS.map(({ id, deckId }) => ({ id, deckId })),
  ];

  for (const note of allNotes) {
    const created = await request.post(`${api}/notes`, {
      headers,
      data: {
        id: note.id,
        deckId: note.deckId,
        noteTypeId: basic.id,
        fields: { Front: `Prompt ${note.id}`, Back: `Answer ${note.id}` },
        tags: [note.deckId],
        operationId: `stats-visual-note-${note.id}`,
      },
    });
    expect(created.status()).toBe(201);
  }

  const nowMs = Date.now();
  using sqlite = new Database(join(server.dataDir, "openstudy.db"), { readwrite: true });

  // Card awaiting FSRS initialization (scheduled review state without stability/difficulty)
  sqlite
    .query(
      `update cards
       set state = 'review', scheduled_days = 10, due_day = ?1, due_at = null
       where note_id = 'hist-migrated-d15'`,
    )
    .run(addStudyDaysOffset(today, 15));

  // Suspended FSRS Card (excluded when "Include suspended" is unchecked and from Future Due)
  sqlite
    .query(
      `update cards
       set state = 'review',
           scheduled_days = 50,
           due_day = ?1,
           due_at = null,
           stability = 50,
           difficulty = 9.4,
           last_review_study_day = ?2,
           suspended = 1
       where note_id = 'sci-suspended'`,
    )
    .run(addStudyDaysOffset(today, 10), addStudyDaysOffset(today, -10));

  const updateFsrsCard = sqlite.query(
    `update cards
     set state = ?1,
         due_at = ?2,
         due_day = ?3,
         scheduled_days = ?4,
         stability = ?5,
         difficulty = ?6,
         last_review_study_day = ?7,
         reps = 3
     where note_id = ?8`,
  );

  for (const card of ACTIVE_FSRS_CARDS) {
    updateFsrsCard.run(
      card.state,
      card.intradayDue ? nowMs + 600_000 : null,
      card.intradayDue ? null : addStudyDaysOffset(today, card.dueOffset),
      card.scheduledDays,
      card.stability,
      card.difficulty,
      addStudyDaysOffset(today, -card.elapsedOffset),
      card.id,
    );
  }

  const anchorCard = sqlite
    .query<{ id: string }, []>("select id from cards where note_id = 'bio-overdue-1'")
    .get();
  if (!anchorCard) throw new Error("Expected generated anchor Card");

  const insertReview = sqlite.query(
    `insert into reviews (
       id,
       collection_id,
       card_id,
       detached_card_id,
       reviewed_at,
       study_day,
       kind,
       rating,
       duration_ms,
       scheduled_days_before,
       elapsed_days,
       undone_at
     ) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
  );

  let reviewSeq = 0;
  const addReview = (row: {
    studyDay: string;
    kind: "learn" | "review" | "relearn" | "cram" | "manual";
    rating: number | null;
    durationMs?: number;
    cardId?: string | null;
    detachedCardId?: string | null;
    scheduledDaysBefore?: number | null;
    elapsedDays?: number | null;
    undoneAt?: number | null;
  }) => {
    reviewSeq += 1;
    insertReview.run(
      `stats-visual-rev-${reviewSeq}`,
      overview.collection.id,
      row.cardId === undefined ? anchorCard.id : row.cardId,
      row.detachedCardId ?? null,
      nowMs,
      row.studyDay,
      row.kind,
      row.rating,
      row.durationMs ?? 4_000,
      row.scheduledDaysBefore ?? null,
      row.elapsedDays ?? null,
      row.undoneAt ?? null,
    );
  };

  // 1. Fixed 2024 Calendar Heatmap activity + excluded undone/manual rows in 2024
  for (const entry of HEATMAP_2024_ACTIVITY) {
    for (let i = 0; i < entry.learnCount; i += 1) {
      addReview({ studyDay: entry.studyDay, kind: "learn", rating: 3, durationMs: 4_000 });
    }
    for (let i = 0; i < (entry.cramCount ?? 0); i += 1) {
      addReview({ studyDay: entry.studyDay, kind: "cram", rating: 3, durationMs: 4_000 });
    }
  }
  addReview({
    studyDay: "2024-01-02",
    kind: "review",
    rating: 1,
    scheduledDaysBefore: 10,
    elapsedDays: 10,
    undoneAt: nowMs,
  });
  addReview({
    studyDay: "2024-01-03",
    kind: "manual",
    rating: null,
    durationMs: 0,
  });

  // 4 interday review-kind rows on 2024-09-19 (All time True Retention only; brings 2024-09-19 to 10)
  addReview({
    studyDay: "2024-09-19",
    kind: "review",
    rating: 3,
    scheduledDaysBefore: 7,
    elapsedDays: 7,
  });
  addReview({
    studyDay: "2024-09-19",
    kind: "review",
    rating: 1,
    scheduledDaysBefore: 7,
    elapsedDays: 7,
  });
  addReview({
    studyDay: "2024-09-19",
    kind: "review",
    rating: 3,
    scheduledDaysBefore: 50,
    elapsedDays: 50,
  });
  addReview({
    studyDay: "2024-09-19",
    kind: "review",
    rating: 4,
    scheduledDaysBefore: 50,
    elapsedDays: 50,
  });

  // 2. Relative True Retention windows + 3-day Current Streak (today, today-1, today-2)
  // Today: Young 3/4 (75%), Mature 1/2 (50%, including 1 detached fail), Total 4/6 (66.7%)
  for (const rating of [2, 3, 4]) {
    addReview({ studyDay: today, kind: "review", rating, scheduledDaysBefore: 5, elapsedDays: 5 });
  }
  addReview({ studyDay: today, kind: "review", rating: 1, scheduledDaysBefore: 8, elapsedDays: 8 });
  addReview({
    studyDay: today,
    kind: "review",
    rating: 3,
    scheduledDaysBefore: 30,
    elapsedDays: 30,
  });
  addReview({
    studyDay: today,
    kind: "review",
    rating: 1,
    cardId: null,
    detachedCardId: "deleted-mature-card",
    scheduledDaysBefore: 45,
    elapsedDays: null,
  });
  // Today exclusions for True Retention: cram, undone review, and same-day repeat (elapsedDays = 0)
  addReview({ studyDay: today, kind: "cram", rating: 3 });
  addReview({
    studyDay: today,
    kind: "review",
    rating: 1,
    scheduledDaysBefore: 10,
    elapsedDays: 10,
    undoneAt: nowMs,
  });
  addReview({
    studyDay: today,
    kind: "review",
    rating: 1,
    scheduledDaysBefore: 4,
    elapsedDays: 0,
  });

  // Offset -1 and -2 (7d cumulative: Young 6/7 = 85.7%, Mature 4/5 = 80%, Total 10/12 = 83.3%)
  const dayMinus1 = addStudyDaysOffset(today, -1);
  const dayMinus2 = addStudyDaysOffset(today, -2);
  for (let i = 0; i < 2; i += 1) {
    addReview({
      studyDay: dayMinus1,
      kind: "review",
      rating: 3,
      scheduledDaysBefore: 10,
      elapsedDays: 10,
    });
    addReview({
      studyDay: dayMinus1,
      kind: "review",
      rating: 4,
      scheduledDaysBefore: 25,
      elapsedDays: 25,
    });
  }
  addReview({
    studyDay: dayMinus2,
    kind: "review",
    rating: 2,
    scheduledDaysBefore: 12,
    elapsedDays: 12,
  });
  addReview({
    studyDay: dayMinus2,
    kind: "review",
    rating: 3,
    scheduledDaysBefore: 60,
    elapsedDays: 60,
  });

  // Offset -15 (30d cumulative: Young 8/10 = 80%, Mature 7/8 = 87.5%, Total 15/18 = 83.3%)
  const dayMinus15 = addStudyDaysOffset(today, -15);
  for (let i = 0; i < 2; i += 1) {
    addReview({
      studyDay: dayMinus15,
      kind: "review",
      rating: 3,
      scheduledDaysBefore: 14,
      elapsedDays: 14,
    });
  }
  addReview({
    studyDay: dayMinus15,
    kind: "review",
    rating: 1,
    scheduledDaysBefore: 6,
    elapsedDays: 6,
  });
  for (let i = 0; i < 3; i += 1) {
    addReview({
      studyDay: dayMinus15,
      kind: "review",
      rating: 3,
      scheduledDaysBefore: 40,
      elapsedDays: 40,
    });
  }

  // Offset -120 (365d cumulative: Young 12/14 = 85.7%, Mature 9/12 = 75%, Total 21/26 = 80.8%)
  const dayMinus120 = addStudyDaysOffset(today, -120);
  for (let i = 0; i < 4; i += 1) {
    addReview({
      studyDay: dayMinus120,
      kind: "review",
      rating: 3,
      scheduledDaysBefore: 15,
      elapsedDays: 15,
    });
  }
  for (let i = 0; i < 2; i += 1) {
    addReview({
      studyDay: dayMinus120,
      kind: "review",
      rating: 4,
      scheduledDaysBefore: 90,
      elapsedDays: 90,
    });
    addReview({
      studyDay: dayMinus120,
      kind: "review",
      rating: 1,
      scheduledDaysBefore: 35,
      elapsedDays: 35,
    });
  }
}

async function startStatsVisualHarness(browser: Browser): Promise<StatsVisualHarness> {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  const adminEmail = "empty-stats-visual@openstudy.test";
  const adminPassword = "e2e-empty-stats-visual-password-001";

  const bootstrap = Bun.spawnSync(
    [
      process.execPath,
      server.adminScriptPath,
      "create-local-admin",
      "--email",
      adminEmail,
      "--name",
      "Empty Stats Learner",
      "--password-stdin",
    ],
    {
      env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
      stdin: Buffer.from(`${adminPassword}\n`),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  expect(bootstrap.exitCode, bootstrap.stderr.toString()).toBe(0);

  // 1. Sign in as the empty Collection User, invite the populated User, then keep empty Collection clean.
  const emptyContext = await browser.newContext({ ignoreHTTPSErrors: true });
  const emptyPage = await emptyContext.newPage();
  await emptyPage.goto(`${server.origin}/sign-in`);
  await emptyPage.getByLabel("Email").fill(adminEmail);
  await emptyPage.getByLabel("Password").fill(adminPassword);
  await emptyPage.getByRole("button", { name: "Sign in" }).click();
  await expect(emptyPage).toHaveURL(`${server.origin}/app`);
  await pinSafeStudyDayRollover(emptyContext.request, server.origin);

  const inviteRes = await emptyContext.request.post(`${server.origin}/api/invitations`, {
    headers: { origin: server.origin },
    data: { email: "populated-stats-visual@openstudy.test", expiresInHours: 24 },
  });
  expect(inviteRes.status()).toBe(201);
  const { invitation } = (await inviteRes.json()) as {
    invitation: { invitePath: string };
  };
  const emptyCookies = await emptyContext.cookies(server.origin);
  await emptyContext.close();

  // 2. Redeem invitation to create an isolated User + Collection for the populated dataset.
  const populatedContext = await browser.newContext({ ignoreHTTPSErrors: true });
  const populatedPage = await populatedContext.newPage();
  await populatedPage.goto(`${server.origin}${invitation.invitePath}`);
  await populatedPage.getByLabel("Display name").fill("Populated Stats Learner");
  await populatedPage
    .getByLabel("Password (minimum 12 characters)")
    .fill("e2e-populated-stats-visual-password-001");
  await populatedPage
    .getByLabel("Confirm password")
    .fill("e2e-populated-stats-visual-password-001");
  await populatedPage.getByRole("button", { name: "Set password & sign in" }).click();
  await expect(populatedPage).toHaveURL(`${server.origin}/app`);

  await seedPopulatedAnalyticsCollection(server, populatedContext.request);
  const populatedCookies = await populatedContext.cookies(server.origin);
  await populatedContext.close();

  return { server, emptyCookies, populatedCookies };
}

async function assertPopulatedStatsSemantics(page: Page): Promise<void> {
  const heatmap = page.getByRole("region", { name: "Calendar Heatmap" });
  await expect(heatmap.getByLabel("Heatmap year")).toHaveText(String(FIXED_HEATMAP_YEAR));
  await expect(heatmap.locator("[aria-live=polite]")).toHaveText("2024-01-01 · 3 Reviews · 12 s");
  await expect(heatmap).toContainText("3 days");
  await expect(heatmap).toContainText("7 days");
  await expect(heatmap).toContainText("0.27");

  const fsrs = page.getByRole("region", { name: "FSRS Memory Distributions" });
  await expect(fsrs.getByRole("status")).toHaveText("22 Cards with initialized memory");
  await expect(fsrs.getByText("1 Card awaiting FSRS initialization")).toBeVisible();
  await expect(fsrs.getByText("24 days", { exact: true })).toBeVisible();
  await expect(fsrs.getByText("70.01 days", { exact: true })).toBeVisible();
  await expect(fsrs.getByText("4.81", { exact: true })).toBeVisible();
  await expect(fsrs.getByText("94.1%", { exact: true })).toBeVisible();
  await expect(fsrs.getByText("20.69", { exact: true })).toBeVisible();

  const futureDue = page.getByRole("region", { name: "Future Due Forecast" });
  await expect(futureDue.getByText("Scale: 0–6 Cards per day")).toBeVisible();
  await expect(futureDue.getByRole("img", { name: "Today: 2 Overdue", exact: true })).toBeVisible();
  await expect(
    futureDue.getByRole("img", { name: "Today: 2 Learning", exact: true }),
  ).toBeVisible();
  await expect(futureDue.getByRole("img", { name: "Today: 1 Young", exact: true })).toBeVisible();
  await expect(futureDue.getByRole("img", { name: "Today: 1 Mature", exact: true })).toBeVisible();
  await expect(futureDue.getByRole("img", { name: /^Exam Deadline: Science \(/ })).toBeVisible();
  await expect(futureDue.getByRole("img", { name: /^Exam Deadline: History \(/ })).toBeVisible();
  await expect(futureDue.getByText("12 Study Days remaining")).toBeVisible();
  await expect(futureDue.getByText("25 Study Days remaining")).toBeVisible();
  await expect(futureDue.getByText("1.38 reviews/day", { exact: true })).toBeVisible();

  const retention = page.getByRole("region", { name: "True Retention" });
  await expect(retention.getByText("Desired retention: 90%")).toBeVisible();
  const rowFor = (windowLabel: string) =>
    retention
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name: windowLabel, exact: true }) });
  await expect(rowFor("Today").getByRole("cell")).toHaveText([
    /75%\s*3 \/ 4/,
    /50%\s*1 \/ 2/,
    /66\.7%\s*4 \/ 6/,
  ]);
  await expect(rowFor("7d").getByRole("cell")).toHaveText([
    /85\.7%\s*6 \/ 7/,
    /80%\s*4 \/ 5/,
    /83\.3%\s*10 \/ 12/,
  ]);
  await expect(rowFor("30d").getByRole("cell")).toHaveText([
    /80%\s*8 \/ 10/,
    /87\.5%\s*7 \/ 8/,
    /83\.3%\s*15 \/ 18/,
  ]);
  await expect(rowFor("365d").getByRole("cell")).toHaveText([
    /85\.7%\s*12 \/ 14/,
    /75%\s*9 \/ 12/,
    /80\.8%\s*21 \/ 26/,
  ]);
  await expect(rowFor("All time").getByRole("cell")).toHaveText([
    /81\.3%\s*13 \/ 16/,
    /78\.6%\s*11 \/ 14/,
    /80%\s*24 \/ 30/,
  ]);
}

async function snapshotStatsPanels(
  page: Page,
  suffix: "empty" | "populated-light" | "populated-dark",
): Promise<void> {
  // Keep the pointer away from main-content regions so scrolling never triggers heatmap hover tooltips.
  await page.mouse.move(0, 0);
  await waitForVisualReady(page, { waitForCardIframes: false });

  const heatmap = page.getByRole("region", { name: "Calendar Heatmap" });
  await expect(heatmap).toHaveScreenshot(`calendar-heatmap-${suffix}.png`);

  const futureDue = page.getByRole("region", { name: "Future Due Forecast" });
  await expect(futureDue).toHaveScreenshot(`future-due-${suffix}.png`, {
    mask: [futureDue.locator("time")],
    stylePath: STATS_VISUAL_STYLE_PATH,
  });

  const retention = page.getByRole("region", { name: "True Retention" });
  await expect(retention).toHaveScreenshot(`true-retention-${suffix}.png`);

  const fsrs = page.getByRole("region", { name: "FSRS Memory Distributions" });
  await expect(fsrs).toHaveScreenshot(`fsrs-distributions-${suffix}.png`);
}

test.describe("Statistics and Analytics visual regression (#246)", () => {
  test.use({ ignoreHTTPSErrors: true });

  let harness: StatsVisualHarness;

  test.beforeAll(async ({ browser }) => {
    harness = await startStatsVisualHarness(browser);
  });

  test.afterAll(async () => {
    await harness?.server.stop();
  });

  test("snapshots empty states across Calendar Heatmap, Future Due, True Retention, and FSRS Distributions", async ({
    context,
    page,
  }) => {
    const guard = attachPageErrorGuard(page);
    await context.addCookies(harness.emptyCookies);

    const response = await page.goto(
      `${harness.server.origin}/app/stats?heatmapYear=${FIXED_HEATMAP_YEAR}`,
    );
    expect(response?.status()).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(page.getByRole("heading", { level: 1, name: "Stats", exact: true })).toBeVisible();

    const heatmap = page.getByRole("region", { name: "Calendar Heatmap" });
    await expect(heatmap.getByLabel("Heatmap year")).toHaveText(String(FIXED_HEATMAP_YEAR));
    await expect(heatmap.locator("[aria-live=polite]")).toHaveText("2024-01-01 · 0 Reviews · 0 s");

    const futureDue = page.getByRole("region", { name: "Future Due Forecast" });
    await expect(futureDue.getByText("No Cards due in this horizon.")).toBeVisible();
    await expect(futureDue.getByText("0 reviews/day", { exact: true })).toBeVisible();

    const retention = page.getByRole("region", { name: "True Retention" });
    await expect(retention.getByText("Desired retention")).toHaveCount(0);

    const fsrs = page.getByRole("region", { name: "FSRS Memory Distributions" });
    await expect(fsrs.getByRole("status")).toHaveText("0 Cards with initialized memory");
    await expect(
      fsrs.getByText("No Cards with initialized FSRS memory in this scope."),
    ).toBeVisible();

    await snapshotStatsPanels(page, "empty");
    guard.assertClean();
  });

  test("snapshots populated analytics visualizations in Light theme", async ({ context, page }) => {
    const guard = attachPageErrorGuard(page);
    await context.addCookies(harness.populatedCookies);

    const response = await page.goto(
      `${harness.server.origin}/app/stats?heatmapYear=${FIXED_HEATMAP_YEAR}`,
    );
    expect(response?.status()).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(page.getByRole("heading", { level: 1, name: "Stats", exact: true })).toBeVisible();

    await assertPopulatedStatsSemantics(page);
    await snapshotStatsPanels(page, "populated-light");

    // Verify masked <time> bounding boxes remain width-invariant across narrow and wide dates.
    const styleHandle = await page.addStyleTag({ path: STATS_VISUAL_STYLE_PATH });
    const dateWidths = await page
      .getByRole("region", { name: "Future Due Forecast" })
      .locator("time")
      .first()
      .evaluate((el) => {
        const originalText = el.textContent;
        el.textContent = "2027-11-11";
        const narrowWidth = el.getBoundingClientRect().width;
        el.textContent = "2028-08-28";
        const wideWidth = el.getBoundingClientRect().width;
        el.textContent = originalText;
        return { narrowWidth, wideWidth };
      });
    await styleHandle.evaluate((el) => el.parentNode?.removeChild(el));
    expect(dateWidths.narrowWidth).toBe(dateWidths.wideWidth);
    guard.assertClean();
  });

  test.describe("Dark theme", () => {
    test.use({ colorScheme: "dark" });

    test("snapshots populated analytics visualizations in Dark theme", async ({
      context,
      page,
    }) => {
      const guard = attachPageErrorGuard(page);
      await context.addCookies(harness.populatedCookies);

      const response = await page.goto(
        `${harness.server.origin}/app/stats?heatmapYear=${FIXED_HEATMAP_YEAR}`,
      );
      expect(response?.status()).toBe(200);
      await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      await expect(
        page.getByRole("heading", { level: 1, name: "Stats", exact: true }),
      ).toBeVisible();

      await assertPopulatedStatsSemantics(page);
      await snapshotStatsPanels(page, "populated-dark");
      guard.assertClean();
    });
  });
});
