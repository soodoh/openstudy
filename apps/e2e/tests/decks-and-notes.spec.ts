import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { chooseTimezone } from "./study-day-rollover";

test.describe("Hierarchical Deck tree & Standard Note authoring E2E (#39)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("manages nested Decks with cycle prevention & rolled-up counts, and authors Standard Notes with live sandboxed preview", async ({
    browser,
  }) => {
    // 1. Bootstrap local Admin & sign in
    const password = "e2e-decks-notes-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "learner@openstudy.test",
        "--name",
        "Study Learner",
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

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("learner@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(page);
    await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /Study Default/i })).toBeVisible();

    // 2. Create top-level Deck "Languages", subdeck "Japanese", nested subdeck "Vocab", and sibling "Science"
    await page.getByRole("button", { name: "New Deck" }).click();
    let dialog = page.getByRole("dialog", { name: "Create Deck" });
    await dialog.getByLabel("Deck name").fill("Languages");
    await dialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study Languages/i })).toBeVisible();

    await page.getByRole("button", { name: "Actions for Languages" }).click();
    await page.getByRole("menuitem", { name: "Create subdeck" }).click();
    dialog = page.getByRole("dialog", { name: "Create Subdeck" });
    await dialog.getByLabel("Deck name").fill("Japanese");
    await dialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study Japanese/i })).toBeVisible();

    await page.getByRole("button", { name: "Actions for Japanese" }).click();
    await page.getByRole("menuitem", { name: "Create subdeck" }).click();
    dialog = page.getByRole("dialog", { name: "Create Subdeck" });
    await dialog.getByLabel("Deck name").fill("Vocab");
    await dialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study Vocab/i })).toBeVisible();

    await page.getByRole("button", { name: "New Deck" }).click();
    dialog = page.getByRole("dialog", { name: "Create Deck" });
    await dialog.getByLabel("Deck name").fill("Science");
    await dialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study Science/i })).toBeVisible();

    // 3. Rename Vocab -> Core Vocab
    await page.getByRole("button", { name: "Actions for Vocab" }).click();
    await page.getByRole("menuitem", { name: "Rename deck" }).click();
    const renameDialog = page.getByRole("dialog", { name: "Rename Deck" });
    await renameDialog.getByLabel("Deck name").fill("Core Vocab");
    await renameDialog.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByRole("button", { name: /Study Core Vocab/i })).toBeVisible();

    // 4. Verify cycle prevention in Move Deck dialog AND at the API layer
    await page.getByRole("button", { name: "Actions for Languages" }).click();
    await page.getByRole("menuitem", { name: "Move deck" }).click();
    const moveDialog = page.getByRole("dialog", { name: "Move Deck" });
    const moveOptions = await moveDialog
      .getByLabel("Parent Deck")
      .locator("option")
      .allTextContents();
    expect(moveOptions).toContain("Top level (no parent)");
    expect(moveOptions).toContain("Science");
    expect(moveOptions.some((text) => text.includes("Japanese"))).toBe(false);
    expect(moveOptions.some((text) => text.includes("Core Vocab"))).toBe(false);
    await moveDialog.getByRole("button", { name: "Cancel" }).click();

    // Fetch overview to verify API rejects cycle move & zero-card Note creation cleanly
    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewPayload = (await overviewRes.json()) as {
      overview: {
        decks: Array<{ id: string; name: string; path: string }>;
        noteTypes: Array<{ id: string; builtInKind: string | null }>;
      };
    };
    const langDeck = overviewPayload.overview.decks.find((d) => d.name === "Languages");
    const vocabDeck = overviewPayload.overview.decks.find((d) => d.name === "Core Vocab");
    const basicNoteType = overviewPayload.overview.noteTypes.find(
      (nt) => nt.builtInKind === "basic",
    );
    expect(langDeck).toBeDefined();
    expect(vocabDeck).toBeDefined();
    expect(basicNoteType).toBeDefined();

    const apiCycleMove = await context.request.patch(
      `${server.origin}/api/collection/decks/${langDeck?.id}`,
      {
        data: { parentDeckId: vocabDeck?.id },
        headers: { origin: server.origin },
      },
    );
    expect(apiCycleMove.status()).toBe(422);

    const apiZeroCardNote = await context.request.post(`${server.origin}/api/collection/notes`, {
      data: {
        noteTypeId: basicNoteType?.id,
        deckId: vocabDeck?.id,
        fields: { Front: "<script>alert(1)</script>", Back: "Back only" },
        tags: [],
      },
      headers: { origin: server.origin },
    });
    expect(apiZeroCardNote.status()).toBe(422);

    // 5. Open + Add Note from AppShell, test live opaque-iframe preview, sanitization, sticky field, :: tags, duplicate warning, and all 4 Standard Note Types
    const sidebar = page.locator('aside[aria-label="Navigation sidebar"]');
    await sidebar.getByRole("button", { name: "Add Note" }).click();
    const noteDialog = page.getByRole("dialog", { name: "Add Note" });
    await expect(noteDialog).toBeVisible();

    const submitNoteBtn = noteDialog.getByRole("button", { name: "Add Note", exact: true });

    // Zero cards initially -> Add Note submit button disabled
    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("0 cards");
    await expect(submitNoteBtn).toBeDisabled();

    // Select target Home Deck = Languages::Japanese::Core Vocab
    await noteDialog
      .getByLabel("Home Deck")
      .selectOption({ label: "Languages::Japanese::Core Vocab" });

    // 5a. Basic Note with Raw HTML disallowed <script> + hierarchical :: tag + sticky Back field
    await noteDialog.getByRole("button", { name: "Sticky Back" }).click();
    await noteDialog.getByRole("button", { name: "Raw HTML (Front)" }).click();
    await noteDialog
      .getByLabel("Front", { exact: true })
      .fill("<b>Capital of Japan</b><script>window.__xss=1</script>");
    await noteDialog.getByLabel("Back", { exact: true }).fill("Tokyo");
    await noteDialog.getByLabel("Add tag").fill("languages::japanese::n5");
    await noteDialog.getByRole("button", { name: "Add tag" }).click();

    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("1 card");
    const previewIframe = noteDialog.locator("iframe");
    await expect(previewIframe).toHaveAttribute("sandbox", "allow-scripts");
    const previewFrame = noteDialog.frameLocator("iframe");
    await expect(previewFrame.locator("#qa")).toContainText("Capital of Japan");
    await expect(previewFrame.locator("#qa script")).toHaveCount(0);

    // Flip live preview to Back
    await noteDialog.getByRole("button", { name: "Back", exact: true }).click();
    await expect(previewIframe).toHaveAttribute("title", "Card back");
    await expect(previewFrame.locator("#qa")).toContainText("Tokyo");

    // Save Note 1 (1 card) -> non-sticky Front resets, sticky Back stays "Tokyo"
    await submitNoteBtn.click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("1 Card");
    await expect(noteDialog.getByLabel("Front", { exact: true })).toHaveValue("");
    await expect(noteDialog.getByLabel("Back", { exact: true })).toContainText("Tokyo");

    // Toggle Front back to WYSIWYG mode for remaining notes
    await noteDialog.getByRole("button", { name: "Raw HTML (Front)" }).click();

    // 5b. Advisory duplicate warning on sort field MUST NOT block save (adds 1 more Basic card -> total 2)
    await noteDialog.getByLabel("Front", { exact: true }).fill("capital of japan");
    await expect(noteDialog.getByTestId("duplicate-warning")).toBeVisible();
    await expect(submitNoteBtn).toBeEnabled();
    await submitNoteBtn.click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("1 Card");

    // Turn off sticky Back for remaining notes
    await noteDialog.getByRole("button", { name: "Sticky Back" }).click();

    // 5c. Basic (and reversed card) -> 2 cards (total 4)
    await noteDialog.getByLabel("Note Type").selectOption({ label: "Basic (and reversed card)" });
    await noteDialog.getByLabel("Front", { exact: true }).fill("犬");
    await noteDialog.getByLabel("Back", { exact: true }).fill("dog");
    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("2 cards");
    await submitNoteBtn.click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("2 Cards");

    // 5d. Basic (optional reversed card) without Add Reverse -> 1 card (total 5)
    await noteDialog
      .getByLabel("Note Type")
      .selectOption({ label: "Basic (optional reversed card)" });
    await noteDialog.getByLabel("Front", { exact: true }).fill("猫");
    await noteDialog.getByLabel("Back", { exact: true }).fill("cat");
    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("1 card");
    await submitNoteBtn.click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("1 Card");

    // 5e. Basic (optional reversed card) WITH Add Reverse -> 2 cards (total 7)
    await noteDialog.getByLabel("Front", { exact: true }).fill("鳥");
    await noteDialog.getByLabel("Back", { exact: true }).fill("bird");
    await noteDialog.getByLabel("Add Reverse", { exact: true }).fill("yes");
    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("2 cards");
    await submitNoteBtn.click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("2 Cards");

    // 5f. Basic (type in the answer) -> 1 card (total 8)
    await noteDialog.getByLabel("Note Type").selectOption({ label: "Basic (type in the answer)" });
    await noteDialog.getByLabel("Front", { exact: true }).fill("Capital of France");
    await noteDialog.getByLabel("Back", { exact: true }).fill("Paris");
    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("1 card");
    await expect(previewFrame.locator("input#typeans")).toBeVisible();
    await submitNoteBtn.click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("1 Card");

    // Close Add Note dialog
    await noteDialog.getByRole("button", { name: "Done" }).click();
    await expect(noteDialog).toHaveCount(0);

    // 6. Verify rolled-up subtree New count = 8 across Core Vocab, Japanese, and Languages (expanded AND collapsed)
    const langRow = page.getByTestId(`deck-row-${langDeck?.id}`);
    const vocabRow = page.getByTestId(`deck-row-${vocabDeck?.id}`);
    await expect(vocabRow.getByTestId("deck-count-new")).toHaveText("8");
    await expect(langRow.getByTestId("deck-count-new")).toHaveText("8");

    // Collapse Languages -> children hidden, rolled-up New count stays 8
    await page.getByRole("button", { name: "Collapse Languages" }).click();
    await expect(vocabRow).toHaveCount(0);
    await expect(langRow.getByTestId("deck-count-new")).toHaveText("8");

    // Expand Languages -> move Core Vocab under Science -> rolled-up counts move from Languages to Science!
    await page.getByRole("button", { name: "Expand Languages" }).click();
    await page.getByRole("button", { name: "Actions for Core Vocab" }).click();
    await page.getByRole("menuitem", { name: "Move deck" }).click();
    const moveVocabDialog = page.getByRole("dialog", { name: "Move Deck" });
    await moveVocabDialog.getByLabel("Parent Deck").selectOption({ label: "Science" });
    await moveVocabDialog.getByRole("button", { name: "Move Deck" }).click();

    const scienceDeck = overviewPayload.overview.decks.find((d) => d.name === "Science");
    const scienceRow = page.getByTestId(`deck-row-${scienceDeck?.id}`);
    await expect(scienceRow.getByTestId("deck-count-new")).toHaveText("8");
    await expect(langRow.getByTestId("deck-count-new")).toHaveText("0");

    // 7. Full page reload confirms persistence of Deck hierarchy, Notes, Cards, and rolled-up counts
    await page.reload();
    await expect(
      page.getByTestId(`deck-row-${scienceDeck?.id}`).getByTestId("deck-count-new"),
    ).toHaveText("8");
    await expect(page.getByTestId(`deck-row-${vocabDeck?.id}`)).toHaveAttribute(
      "data-deck-path",
      "Science::Core Vocab",
    );

    // 8. Clicking a Deck navigates cleanly to the /app/study?deckId=... hook point for #40
    await page.getByRole("button", { name: /Study Core Vocab/i }).click();
    await expect(page).toHaveURL(`${server.origin}/app/study?deckId=${vocabDeck?.id}`);
    await expect(page.getByRole("heading", { name: "Science::Core Vocab" })).toBeVisible();

    await context.close();
  });
});
