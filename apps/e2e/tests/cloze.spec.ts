import { Database } from "bun:sqlite";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

function openServerSqliteReadonly(dataDir: string): Database {
  return new Database(join(dataDir, "openstudy.db"), { readonly: true });
}

test.describe("Cloze Note Type seeding, authoring, preview & Active Review E2E (#44)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("authors a nested/multi-ordinal Cloze Note with live multi-card preview, enforces zero-cloze validation, and studies Cloze + type:cloze: Cards in Active Review", async ({
    browser,
  }) => {
    const password = "e2e-cloze-vertical-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "cloze-learner@openstudy.test",
        "--name",
        "Cloze Learner",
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

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("cloze-learner@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(`${server.origin}/app`);
    await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();

    // 1. Verify Cloze built-in Note Type is seeded and API rejects zero-cloze Note creation (422)
    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      overview: {
        collection: { id: string };
        defaultDeckId: string;
        noteTypes: Array<{ id: string; name: string; kind: string; builtInKind: string | null }>;
      };
    };
    const clozeNoteType = overviewJson.overview.noteTypes.find(
      (nt) => nt.builtInKind === "cloze" && nt.kind === "cloze",
    );
    expect(clozeNoteType).toBeDefined();
    expect(clozeNoteType?.name).toBe("Cloze");

    const zeroClozeApi = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: clozeNoteType?.id,
        deckId: overviewJson.overview.defaultDeckId,
        fields: { Text: "Plain sentence without clozes", "Back Extra": "" },
        tags: [],
      },
    });
    expect(zeroClozeApi.status()).toBe(422);

    // 2. Open + Add Note, select Cloze, author a nested + multi-ordinal Cloze Note, and inspect all 3 live previews
    const sidebar = page.locator('aside[aria-label="Navigation sidebar"]');
    await sidebar.getByRole("button", { name: "Add Note" }).click();
    const noteDialog = page.getByRole("dialog", { name: "Add Note" });
    await expect(noteDialog).toBeVisible();

    await noteDialog.getByLabel("Note Type").selectOption({ label: "Cloze" });
    const submitBtn = noteDialog.getByRole("button", { name: "Add Note", exact: true });

    await noteDialog.getByLabel("Text", { exact: true }).fill("No cloze syntax yet");
    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("0 cards");
    await expect(submitBtn).toBeDisabled();

    await noteDialog
      .getByLabel("Text", { exact: true })
      .fill("{{c1::The {{c2::mitochondria::organelle}} produces {{c1,3::ATP}}::cell energy}}");
    await noteDialog.getByLabel("Back Extra", { exact: true }).fill("Cellular respiration");
    await noteDialog.getByLabel("Add tag").fill("science::biology");
    await noteDialog.getByRole("button", { name: "Add tag" }).click();

    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("3 cards");
    await expect(submitBtn).toBeEnabled();

    const previewFrame = noteDialog.frameLocator("iframe");
    // Cloze 1 Front: outer c1 hides everything under [cell energy]
    await expect(previewFrame.locator("#qa .cloze")).toHaveText("[cell energy]");
    await expect(previewFrame.locator("#qa")).not.toContainText("mitochondria");
    await expect(previewFrame.locator("#qa")).not.toContainText("ATP");

    // Cloze 1 Back: reveals full outer span + Back Extra
    await noteDialog.getByRole("button", { name: "Back", exact: true }).click();
    await expect(previewFrame.locator("#qa .cloze")).toContainText("The mitochondria produces ATP");
    await expect(previewFrame.locator("#qa")).toContainText("Cellular respiration");

    // Cloze 2 Front: reveals outer text, masks inner [organelle]
    await noteDialog.getByRole("button", { name: "Cloze 2" }).click();
    await expect(previewFrame.locator("#qa")).toContainText("The [organelle] produces ATP");
    await expect(previewFrame.locator("#qa")).not.toContainText("mitochondria");

    // Cloze 3 Front/Back: multi-card c1,3 masks ATP on Front and highlights ATP on Back
    await noteDialog.getByRole("button", { name: "Cloze 3" }).click();
    await expect(previewFrame.locator("#qa")).toContainText("The mitochondria produces [...]");
    await expect(previewFrame.locator("#qa")).not.toContainText("ATP");
    await noteDialog.getByRole("button", { name: "Back", exact: true }).click();
    await expect(previewFrame.locator("#qa .cloze")).toHaveText("ATP");

    // Save Cloze Note -> generates 3 Cards
    await submitBtn.click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("3 Cards");
    await noteDialog.getByRole("button", { name: "Done" }).click();
    await expect(noteDialog).toHaveCount(0);

    // Verify stable generation keys c1, c2, c3 in SQLite
    const db1 = openServerSqliteReadonly(server.dataDir);
    const clozeCards = db1
      .query<{ id: string; generation_key: string }, []>(
        "SELECT id, generation_key FROM cards ORDER BY generation_key ASC",
      )
      .all();
    db1.close();
    expect(clozeCards.map((c) => c.generation_key)).toEqual(["c1", "c2", "c3"]);

    // 3. Verify front study API strictly omits active cloze answer prior to reveal
    const frontSessionApi = await context.request.get(
      `${server.origin}/api/study/session?deckId=${overviewJson.overview.defaultDeckId}`,
    );
    expect(frontSessionApi.status()).toBe(200);
    const frontSessionText = await frontSessionApi.text();
    expect(frontSessionText).toContain("[cell energy]");
    expect(frontSessionText).not.toContain("mitochondria");
    expect(frontSessionText).not.toContain("ATP");

    // 4. Study Cloze 1 in distraction-free Active Review, inspect Card Info, and rate Easy
    await page.getByRole("button", { name: /Study Default/i }).click();
    await expect(page).toHaveURL(
      `${server.origin}/app/study?deckId=${overviewJson.overview.defaultDeckId}`,
    );

    const studyIframe = page.locator("iframe");
    const studyFrame = page.frameLocator("iframe");
    await expect(studyIframe).toHaveAttribute("title", "Card front");
    await expect(studyFrame.locator("#qa .cloze")).toHaveText("[cell energy]");
    await expect(studyFrame.locator("#qa")).not.toContainText("mitochondria");

    // Open Card Info via "I" -> shows Note Type "Cloze" and Card Template "Cloze 1"
    await page.keyboard.press("i");
    const infoDialog = page.getByRole("dialog", { name: "Card Info" });
    await expect(infoDialog).toBeVisible();
    await expect(infoDialog.getByTestId("card-info-note-type")).toHaveText("Cloze");
    await expect(infoDialog.getByTestId("card-info-template")).toHaveText("Cloze 1");
    await page.keyboard.press("Escape");
    await expect(infoDialog).toHaveCount(0);

    // Reveal Back and rate Easy (4) -> buries sibling c2 and c3 for today
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(studyIframe).toHaveAttribute("title", "Card back");
    await expect(studyFrame.locator("#qa .cloze")).toContainText("The mitochondria produces ATP");
    await expect(studyFrame.locator("#qa")).toContainText("Cellular respiration");
    await page.getByTestId("rate-button-4").click();
    await expect(page.getByText("All caught up")).toBeVisible();

    // 5. Create a custom type:cloze: Note Type and study typed Cloze grading end-to-end
    const createTypedNtRes = await context.request.post(
      `${server.origin}/api/collection/commands`,
      {
        headers: { origin: server.origin },
        data: {
          schemaVersion: 1,
          operationId: "e2e-create-typed-cloze-nt",
          collectionId: overviewJson.overview.collection.id,
          command: {
            type: "note_type.create",
            payload: {
              id: "nt-e2e-typed-cloze",
              name: "Cloze (type in)",
              kind: "cloze",
              builtInKind: null,
              css: ".card { font-size: 18px; } .cloze { font-weight: 700; color: #2563eb; }",
              fields: [
                {
                  id: "f-e2e-tc-text",
                  name: "Text",
                  kind: "cloze_text",
                  ordinal: 0,
                  sticky: false,
                  rtl: false,
                  isSortField: true,
                },
                {
                  id: "f-e2e-tc-extra",
                  name: "Back Extra",
                  kind: "rich_text",
                  ordinal: 1,
                  sticky: false,
                  rtl: false,
                },
              ],
              cardTemplates: [
                {
                  id: "tpl-e2e-tc",
                  name: "Typed Cloze",
                  ordinal: 0,
                  frontTemplate: "{{cloze:Text}}\n{{type:ci:nc:cloze:Text}}",
                  backTemplate: "{{cloze:Text}}<br>\n{{type:ci:nc:cloze:Text}}<br>\n{{Back Extra}}",
                  deckOverrideId: null,
                },
              ],
            },
          },
        },
      },
    );
    expect(createTypedNtRes.status()).toBe(200);

    // Return to Decks, reload so overview picks up the new Note Type, and author a typed Cloze Note
    await page.goto(`${server.origin}/app`);
    await sidebar.getByRole("button", { name: "Add Note" }).click();
    const typedDialog = page.getByRole("dialog", { name: "Add Note" });
    await typedDialog.getByLabel("Note Type").selectOption({ label: "Cloze (type in)" });
    await typedDialog.getByLabel("Text", { exact: true }).fill("Order a {{c1::Café::coffee}}");
    await typedDialog.getByLabel("Back Extra", { exact: true }).fill("Diacritic-folded");
    await typedDialog.getByRole("button", { name: "Add Note", exact: true }).click();
    await expect(typedDialog.getByTestId("note-added-status")).toContainText("1 Card");
    await typedDialog.getByRole("button", { name: "Done" }).click();

    // Study typed Cloze Card -> verify front hides "Café", submit misspelled "Cafi", verify diff, rate Good
    await page.getByRole("button", { name: /Study Default/i }).click();
    await expect(studyIframe).toHaveAttribute("title", "Card front");
    await expect(studyFrame.locator("#qa .cloze")).toHaveText("[coffee]");
    await expect(studyFrame.locator("input#typeans")).toBeVisible();
    const typedFrontHtml = await studyFrame.locator("body").innerHTML();
    expect(typedFrontHtml).not.toContain("Café");

    await studyFrame.locator("input#typeans").fill("Cafi");
    await page.getByRole("button", { name: "Submit Answer" }).click();

    await expect(studyIframe).toHaveAttribute("title", "Card back");
    await expect(studyFrame.locator("#qa .cloze")).toHaveText("Café");
    await expect(studyFrame.locator("code#typeans .typeGood").first()).toHaveText("Caf");
    await expect(studyFrame.locator("code#typeans .typeBad").first()).toHaveText("i");
    await expect(studyFrame.locator("code#typeans .typeMissed").last()).toHaveText("é");

    await page.getByTestId("rate-button-4").click();
    await expect(page.getByText("All caught up")).toBeVisible();

    // Verify Attempt and Reviews persisted in SQLite
    const dbFinal = openServerSqliteReadonly(server.dataDir);
    try {
      const attempts = dbFinal
        .query<{ submitted_answer: string }, []>("SELECT submitted_answer FROM attempts")
        .all();
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.submitted_answer).toBe("Cafi");

      const reviews = dbFinal.query<{ id: string }, []>("SELECT id FROM reviews").all();
      expect(reviews).toHaveLength(2);
    } finally {
      dbFinal.close();
    }

    errorGuard.assertClean();
    await context.close();
  });
});
