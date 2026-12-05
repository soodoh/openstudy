import { Database } from "bun:sqlite";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

function addStudyDaysSimple(studyDay: string, delta: number): string {
  const ms = Date.parse(`${studyDay}T00:00:00Z`) + delta * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

test.describe("Exam Deadlines, Deck Overview / Congratulations, Unbury & Smart Mobile Study Tab E2E (#53)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("manages subdeck-inheriting Exam Deadlines, Upcoming strip, capToDeadline scheduling, Deck Overview, subtree Unbury, and smart mobile Study tab routing", async ({
    browser,
  }) => {
    const password = "e2e-exam-deadlines-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "exam@openstudy.test",
        "--name",
        "Exam Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrapProc.exitCode).toBe(0);

    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    const errorGuard = attachPageErrorGuard(page);

    try {
      // 1. Sign in
      await page.goto(`${server.origin}/sign-in`);
      await page.getByLabel("Email").fill("exam@openstudy.test");
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);

      // Keep rollover ~12h away so tests never straddle rollover
      const safeRolloverHour = (new Date().getUTCHours() + 12) % 24;
      const prefRes = await context.request.patch(`${server.origin}/api/collection/preferences`, {
        headers: { origin: server.origin },
        data: { dayRolloverHour: safeRolloverHour, operationId: "e2e-exam-rollover" },
      });
      expect(prefRes.status()).toBe(200);

      // Initially no Exam Deadlines -> Upcoming Exam Deadlines strip MUST be hidden
      await page.reload();
      await expect(page.getByTestId("upcoming-exam-deadlines-strip")).toHaveCount(0);

      // 2. Clicking a 0-due Deck (Default) opens Deck Overview / Congratulations screen
      await page.getByRole("button", { name: /Study Default/i }).click();
      await expect(page).toHaveURL(/\/app\/decks\//);
      await expect(page.getByTestId("deck-overview-screen")).toBeVisible();
      await expect(page.getByText("All caught up")).toBeVisible();
      await expect(page.getByTestId("deck-overview-count-new")).toHaveText("0");
      await expect(page.getByTestId("deck-overview-study-now")).toHaveCount(0);
      await page.getByRole("button", { name: "Back to Decks" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);

      // 3. Create parent Deck "Medicine" and subdeck "Neurology"
      await page.getByRole("button", { name: "New Deck" }).click();
      let dialog = page.getByRole("dialog", { name: "Create Deck" });
      await dialog.getByLabel("Deck name").fill("Medicine");
      await dialog.getByRole("button", { name: "Create Deck" }).click();
      await expect(page.getByRole("button", { name: /Study Medicine/i })).toBeVisible();

      await page.getByRole("button", { name: "Actions for Medicine" }).click();
      await page.getByRole("menuitem", { name: "Create subdeck" }).click();
      dialog = page.getByRole("dialog", { name: "Create Subdeck" });
      await dialog.getByLabel("Deck name").fill("Neurology");
      await dialog.getByRole("button", { name: "Create Deck" }).click();
      await expect(page.getByRole("button", { name: /Study Neurology/i })).toBeVisible();

      // Fetch overview IDs & current Study Day
      const ovRes1 = await context.request.get(`${server.origin}/api/collection/overview`);
      expect(ovRes1.status()).toBe(200);
      const ov1 = (await ovRes1.json()) as {
        overview: {
          collection: { id: string };
          studyDay: string;
          decks: Array<{ id: string; name: string }>;
          noteTypes: Array<{ id: string; builtInKind: string | null }>;
        };
      };
      const studyDay = ov1.overview.studyDay;
      const medDeck = ov1.overview.decks.find((d) => d.name === "Medicine");
      const neuroDeck = ov1.overview.decks.find((d) => d.name === "Neurology");
      const basicType = ov1.overview.noteTypes.find((nt) => nt.builtInKind === "basic");
      expect(medDeck).toBeDefined();
      expect(neuroDeck).toBeDefined();
      expect(basicType).toBeDefined();

      // Add 10 New Notes into Medicine::Neurology so backlog = 10, then set permanent newPerDay = 1 on Medicine
      for (let i = 1; i <= 10; i += 1) {
        const res = await context.request.post(`${server.origin}/api/collection/notes`, {
          headers: { origin: server.origin },
          data: {
            noteTypeId: basicType?.id,
            deckId: neuroDeck?.id,
            fields: { Front: `Neuro Q${i}`, Back: `Neuro A${i}` },
            tags: [],
            operationId: `e2e-exam-note-${i}`,
          },
        });
        expect(res.status()).toBe(201);
      }

      // Set permanent newPerDay = 1 on Medicine via Preset & overrides dialog
      await page.reload();
      await page.getByRole("button", { name: "Actions for Medicine" }).click();
      await page.getByRole("menuitem", { name: "Preset & overrides" }).click();
      const overridesDialog = page.getByRole("dialog", { name: /Deck Preset & Overrides/i });
      await overridesDialog.getByLabel("Override duration").selectOption("permanent");
      await overridesDialog.getByLabel("New cards / day override").fill("1");
      await overridesDialog.getByRole("button", { name: "Save Deck settings" }).click();
      await expect(overridesDialog).toHaveCount(0);

      // 4. Attach Exam Deadline to Medicine (+6 days, lead 1 -> paceDays = 5; 10 new / 5d = 2/day > 1/day limit -> LOW WARNING!)
      const medTargetDate = addStudyDaysSimple(studyDay, 6);
      const medMarginDate = addStudyDaysSimple(studyDay, 5);
      await page.getByRole("button", { name: "Actions for Medicine" }).click();
      await page.getByRole("menuitem", { name: "Exam Deadline" }).click();
      const examDialog = page.getByRole("dialog", { name: "Exam Deadline" });
      await examDialog.getByLabel("Target date").fill(medTargetDate);
      await examDialog.getByLabel("Lead-time margin (days)").fill("1");
      await examDialog.getByRole("button", { name: "Set Exam Deadline" }).click();
      await expect(examDialog).toHaveCount(0);

      // Verify Upcoming Exam Deadlines strip renders with accurate countdown, backlog, pace, and low-newPerDay warning
      await expect(page.getByTestId("upcoming-exam-deadlines-strip")).toBeVisible();
      await expect(page.getByTestId(`exam-deadline-countdown-${medDeck?.id}`)).toHaveText(
        "6d left",
      );
      await expect(page.getByTestId(`exam-deadline-backlog-${medDeck?.id}`)).toContainText(
        "10 Due + New",
      );
      await expect(page.getByTestId(`exam-deadline-pace-${medDeck?.id}`)).toContainText("2/day");
      await expect(page.getByTestId(`exam-deadline-low-new-warning-${medDeck?.id}`)).toContainText(
        "Low new/day limit (1/day < 2/day needed)",
      );

      // Collapsible strip toggles smoothly
      await page.getByTestId("exam-deadlines-strip-toggle").click();
      await expect(page.getByTestId("upcoming-exam-deadlines-list")).toHaveCount(0);
      await page.getByTestId("exam-deadlines-strip-toggle").click();
      await expect(page.getByTestId("upcoming-exam-deadlines-list")).toBeVisible();

      // Inline Exam Deadline pills appear on Medicine AND inherited on Neurology
      await expect(page.getByTestId(`deck-exam-pill-${medDeck?.id}`)).toContainText("6d left");
      await expect(page.getByTestId(`deck-exam-pill-${neuroDeck?.id}`)).toContainText(
        "6d left (inherited)",
      );

      // Verify existing permanent dailyLimits override on Medicine was preserved when Exam Deadline was saved!
      const ovAfterExam = (await (
        await context.request.get(`${server.origin}/api/collection/overview`)
      ).json()) as {
        overview: { decks: Array<{ id: string; overrides: Record<string, unknown> }> };
      };
      const medAfterExam = ovAfterExam.overview.decks.find((d) => d.id === medDeck?.id);
      expect(medAfterExam?.overrides).toEqual({
        dailyLimits: { newPerDay: 1, studyDay: null },
        examDeadline: { targetDate: medTargetDate, leadTimeDays: 1 },
      });

      // 5. Override Neurology's Exam Deadline to +3 days, verify own pill + strip card, then revert to inherited
      const neuroOverrideDate = addStudyDaysSimple(studyDay, 3);
      await page.getByRole("button", { name: "Actions for Neurology" }).click();
      await page.getByRole("menuitem", { name: "Exam Deadline" }).click();
      const neuroDialog = page.getByRole("dialog", { name: "Exam Deadline" });
      await expect(neuroDialog.getByTestId("exam-deadline-inheritance-banner")).toContainText(
        "Inherited Exam Deadline",
      );
      await neuroDialog.getByLabel("Target date").fill(neuroOverrideDate);
      await neuroDialog.getByLabel("Lead-time margin (days)").fill("1");
      await neuroDialog.getByRole("button", { name: "Override for this subdeck" }).click();
      await expect(neuroDialog).toHaveCount(0);

      await expect(page.getByTestId(`deck-exam-pill-${neuroDeck?.id}`)).toHaveText("3d left");
      await expect(page.getByTestId(`exam-deadline-card-${neuroDeck?.id}`)).toBeVisible();

      // Revert Neurology override back to inherited
      await page.getByRole("button", { name: "Actions for Neurology" }).click();
      await page.getByRole("menuitem", { name: "Exam Deadline" }).click();
      const revertDialog = page.getByRole("dialog", { name: "Exam Deadline" });
      await expect(revertDialog.getByTestId("exam-deadline-inheritance-banner")).toContainText(
        "Overriding ancestor deadline",
      );
      await revertDialog.getByRole("button", { name: "Revert to inherited" }).click();
      await expect(page.getByTestId(`deck-exam-pill-${neuroDeck?.id}`)).toContainText(
        "6d left (inherited)",
      );

      // 6. Verify rating previews & committed Review honor capToDeadline (<= medMarginDate)
      // Launch study directly from the Upcoming Exam Deadlines strip Study CTA!
      await page.getByTestId(`exam-deadline-study-${medDeck?.id}`).click();
      await expect(page).toHaveURL(new RegExp(`/app/study\\?deckId=${medDeck?.id}`));
      await page.getByRole("button", { name: /Show Answer/i }).click();
      await page.getByRole("button", { name: /Easy/i }).click();
      // Since Medicine has newPerDay = 1, finishing 1 card transitions to Deck Overview / Congratulations!
      await expect(page.getByTestId("deck-overview-screen")).toBeVisible();
      await expect(page.getByText("All caught up")).toBeVisible();

      // Verify in SQLite that the graduated review card's due_day is strictly <= medMarginDate (capToDeadline)
      const roDb = new Database(join(server.dataDir, "openstudy.db"), { readonly: true });
      const graduatedRow = roDb
        .query<{ due_day: string | null; stability: number | null; state: string }, []>(
          `SELECT due_day, stability, state FROM cards WHERE state = 'review' LIMIT 1`,
        )
        .get();
      roDb.close();
      expect(graduatedRow).toBeDefined();
      expect(graduatedRow?.due_day).not.toBeNull();
      expect((graduatedRow?.due_day ?? "") <= medMarginDate).toBe(true);
      expect(graduatedRow?.stability).toBeGreaterThan(0);

      // 7. On Deck Overview / Congratulations screen: raise today-only limit to 5 new/day -> Study Now appears!
      await page.getByLabel("New cards today").fill("5");
      await page.getByRole("button", { name: "Save today's limits" }).click();
      await expect(page.getByTestId("deck-overview-study-now")).toBeVisible();

      // Click Study Now -> bury the active card via Card actions -> return to Decks home -> open Deck Overview -> Unbury!
      await page.getByTestId("deck-overview-study-now").click();
      await expect(page.getByRole("button", { name: /Show Answer/i })).toBeVisible();
      await page.getByRole("button", { name: "Card actions" }).click();
      await page.getByRole("menuitem", { name: /Bury Card/i }).click();

      // Exit to Decks home, open Deck Overview via menu, verify buriedCount = 1, and Unbury
      await page.getByRole("button", { name: "Exit study" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      await page.getByRole("button", { name: "Actions for Medicine" }).click();
      await expect(page.getByRole("menuitem", { name: /Unbury/i })).toBeVisible();
      await page.getByRole("menuitem", { name: "Deck Overview" }).click();
      await expect(page).toHaveURL(`${server.origin}/app/decks/${medDeck?.id}`);
      await expect(page.getByTestId("deck-overview-buried-count")).toHaveText("1");
      await page.getByTestId("deck-overview-unbury-button").click();
      await expect(page.getByTestId("deck-overview-buried-count")).toHaveText("0");
      await expect(page.getByTestId("deck-overview-status")).toContainText("Unburied 1 Card");

      // Remove Medicine's Exam Deadline from Deck Overview -> strip hides on Decks home
      await page.getByTestId("deck-overview-manage-exam-deadline").click();
      const removeDialog = page.getByRole("dialog", { name: "Exam Deadline" });
      await removeDialog.getByRole("button", { name: "Remove Exam Deadline" }).click();
      await page.getByRole("button", { name: "Back to Decks" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      await expect(page.getByTestId("upcoming-exam-deadlines-strip")).toHaveCount(0);

      // 8. Smart mobile Study tab routing:
      // Clear Medicine's due cards by setting today-only newPerDay = 0, then create Alpha & Beta with 1 due card each
      await context.request.patch(`${server.origin}/api/collection/decks/${medDeck?.id}`, {
        headers: { origin: server.origin },
        data: {
          overrides: { dailyLimits: { newPerDay: 0, reviewsPerDay: 0, studyDay } },
          operationId: "e2e-zero-med",
        },
      });

      const createAlpha = await context.request.post(`${server.origin}/api/collection/decks`, {
        headers: { origin: server.origin },
        data: { id: "deck-mobile-alpha", name: "Alpha", operationId: "e2e-alpha-deck" },
      });
      const createBeta = await context.request.post(`${server.origin}/api/collection/decks`, {
        headers: { origin: server.origin },
        data: { id: "deck-mobile-beta", name: "Beta", operationId: "e2e-beta-deck" },
      });
      expect(createAlpha.status()).toBe(201);
      expect(createBeta.status()).toBe(201);

      await context.request.post(`${server.origin}/api/collection/notes`, {
        headers: { origin: server.origin },
        data: {
          noteTypeId: basicType?.id,
          deckId: "deck-mobile-alpha",
          fields: { Front: "Alpha Mobile Q", Back: "Alpha Mobile A" },
          tags: [],
          operationId: "e2e-mobile-alpha-note",
        },
      });
      await context.request.post(`${server.origin}/api/collection/notes`, {
        headers: { origin: server.origin },
        data: {
          noteTypeId: basicType?.id,
          deckId: "deck-mobile-beta",
          fields: { Front: "Beta Mobile Q", Back: "Beta Mobile A" },
          tags: [],
          operationId: "e2e-mobile-beta-note",
        },
      });

      // Switch to mobile viewport (390x844)
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${server.origin}/app`);

      // Enter Beta explicitly so Beta is recorded as last active Deck, then return to Decks
      await page.getByRole("button", { name: /Study Beta/i }).click();
      await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();
      await page.getByRole("button", { name: "Exit study" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);

      // Tap mobile Study tab -> MUST resume Beta (last active due Deck) rather than Alpha!
      const mobileNav = page.getByRole("navigation", { name: "Mobile navigation" });
      await mobileNav.getByRole("link", { name: "Study" }).click();
      await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();

      // Finish Beta's only card -> exit to Decks -> tap mobile Study tab -> MUST fall back to first due Deck (Alpha)!
      await page.getByRole("button", { name: /Show Answer/i }).click();
      await page.getByRole("button", { name: /Easy/i }).click();
      await expect(page.getByText("All caught up")).toBeVisible();
      await page.getByRole("button", { name: "Back to Decks" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);

      await mobileNav.getByRole("link", { name: "Study" }).click();
      await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();

      // Finish Alpha's only card -> exit to Decks -> tap mobile Study tab -> MUST render Collection-wide "All caught up" screen!
      await page.getByRole("button", { name: /Show Answer/i }).click();
      await page.getByRole("button", { name: /Easy/i }).click();
      await expect(page.getByText("All caught up")).toBeVisible();
      await page.getByRole("button", { name: "Back to Decks" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);

      await mobileNav.getByRole("link", { name: "Study" }).click();
      await expect(page.getByTestId("all-caught-up-screen")).toBeVisible();
      await expect(page.getByRole("heading", { name: "All caught up" })).toBeVisible();
      await page.getByRole("button", { name: "Back to Decks" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);

      errorGuard.assertClean();
    } finally {
      await context.close();
    }
  });
});
