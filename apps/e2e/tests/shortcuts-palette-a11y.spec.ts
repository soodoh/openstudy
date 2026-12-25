import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone, pinSafeStudyDayRollover } from "./study-day-rollover";

test.describe("Central Shortcut Registry, Cheat Sheet, Command Palette & WCAG 2.1 AA Study Accessibility E2E (#57)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("operates Global chords, ? Cheat Sheet, Cmd/Ctrl+K Command Palette, Decks/Browser/Note Editor shortcuts, full keyboard-only study inside opaque iframe (Type-in, hint: H, IO G, Set Due Date, Reset, Undo), ARIA live regions, and reduced-motion/high-contrast parity", async ({
    browser,
  }) => {
    const password = "e2e-shortcuts-a11y-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "keyboard-learner@openstudy.test",
        "--name",
        "Keyboard Learner",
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
    await expect(page).toHaveTitle("Sign in · OpenStudy");
    await page.getByLabel("Email").fill("keyboard-learner@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await expect(page).toHaveTitle("Choose your time zone · OpenStudy");
    await chooseTimezone(page);
    await expect(page).toHaveTitle("Decks · OpenStudy");

    // Keep Study Day rollover far away so intraday steps never roll over mid-test
    await pinSafeStudyDayRollover(context.request, server.origin);

    // Seed a Hint Note Type, a Deck ("KeyboardStudy"), a Type-in Note, a Hint Note, and an Image Occlusion Note
    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewBody = (await overviewRes.json()) as {
      overview: {
        noteTypes: Array<{ id: string; builtInKind: string | null; name: string }>;
        defaultDeckId: string;
      };
    };
    const typeInNoteType = overviewBody.overview.noteTypes.find(
      (nt) => nt.builtInKind === "basic_type_in",
    );
    const ioNoteType = overviewBody.overview.noteTypes.find(
      (nt) => nt.builtInKind === "image_occlusion",
    );
    expect(typeInNoteType).toBeTruthy();
    expect(ioNoteType).toBeTruthy();
    if (!typeInNoteType || !ioNoteType) return;

    const createDeckRes = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: { origin: server.origin },
      data: {
        name: "KeyboardStudy",
        parentDeckId: null,
        operationId: "e2e-57-deck-create",
      },
    });
    expect(createDeckRes.status()).toBe(201);
    const createdDeckBody = (await createDeckRes.json()) as {
      deckId: string;
    };
    const studyDeckId = createdDeckBody.deckId;

    // Create a custom Standard Note Type with {{hint:Hint}} on the Front
    const hintNtRes = await context.request.post(`${server.origin}/api/collection/note-types`, {
      headers: { origin: server.origin },
      data: {
        name: "Basic With Hint",
        kind: "standard",
        css: "",
        fields: [
          {
            id: "fld-front",
            name: "Front",
            kind: "rich_text",
            ordinal: 0,
            sticky: false,
            rtl: false,
            isSortField: true,
          },
          {
            id: "fld-hint",
            name: "Hint",
            kind: "rich_text",
            ordinal: 1,
            sticky: false,
            rtl: false,
          },
          {
            id: "fld-back",
            name: "Back",
            kind: "rich_text",
            ordinal: 2,
            sticky: false,
            rtl: false,
          },
        ],
        cardTemplates: [
          {
            id: "tpl-hint-1",
            name: "Card 1",
            ordinal: 0,
            frontTemplate: "{{Front}}<br>{{hint:Hint}}",
            backTemplate: "{{FrontSide}}<hr id=answer>{{Back}}",
            deckOverrideId: null,
          },
        ],
        operationId: "e2e-57-hint-nt",
      },
    });
    expect(hintNtRes.status()).toBe(201);
    const hintNtBody = (await hintNtRes.json()) as { noteTypeId: string };

    // 1) Type-in Note (order 0)
    const note1Res = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: typeInNoteType.id,
        deckId: studyDeckId,
        fields: { Front: "Chemical symbol for Gold", Back: "Au" },
        tags: ["chem"],
        operationId: "e2e-57-note-1",
      },
    });
    expect(note1Res.status()).toBe(201);

    // 2) Hint Note (order 1)
    const note2Res = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: hintNtBody.noteTypeId,
        deckId: studyDeckId,
        fields: {
          Front: "Largest planet in our solar system",
          Hint: "Named after the Roman king of gods",
          Back: "Jupiter",
        },
        tags: ["astro"],
        operationId: "e2e-57-note-2",
      },
    });
    expect(note2Res.status()).toBe(201);

    // 3) Upload PNG & create Image Occlusion Note (order 2)
    const uploadRes = await context.request.post(`${server.origin}/api/media`, {
      headers: { origin: server.origin },
      multipart: {
        file: {
          name: "cell-diagram.png",
          mimeType: "image/png",
          buffer: createTestPngBytes(320, 200),
        },
      },
    });
    expect(uploadRes.status()).toBe(201);
    const uploadBody = (await uploadRes.json()) as {
      mediaAsset: { id: string };
    };
    const ioPayload = JSON.stringify({
      imageAssetId: uploadBody.mediaAsset.id,
      naturalWidth: 320,
      naturalHeight: 200,
      revealMode: "hide-all-guess-one",
      shapes: [
        {
          id: "shp-1",
          groupId: "grp-1",
          kind: "rect",
          x: 0.1,
          y: 0.15,
          width: 0.25,
          height: 0.25,
        },
        {
          id: "shp-2",
          groupId: "grp-2",
          kind: "rect",
          x: 0.55,
          y: 0.2,
          width: 0.25,
          height: 0.25,
        },
      ],
    });
    const note3Res = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: ioNoteType.id,
        deckId: studyDeckId,
        fields: {
          Occlusion: ioPayload,
          Header: "Cell Organelles",
          Extra: "Nucleus and Ribosomes",
        },
        tags: ["bio"],
        operationId: "e2e-57-note-3",
      },
    });
    expect(note3Res.status()).toBe(201);

    // Reload /app so overview includes our new Deck and Notes
    await page.reload();
    await expect(page.getByRole("button", { name: /Study KeyboardStudy/i })).toBeVisible();

    // --- 1. ? Cheat Sheet modal & platform-aware keycaps ---
    // The server-rendered button above can show before React hydrates, and a `?` pressed before the
    // shortcut listener is attached is lost. Retry, pressing only while closed because `?` toggles.
    const cheatSheet = page.getByTestId("shortcut-cheat-sheet-dialog");
    await expect(async () => {
      if (!(await cheatSheet.isVisible())) await page.keyboard.press("?");
      await expect(cheatSheet).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(cheatSheet.getByTestId("shortcut-scope-global")).toBeVisible();
    await expect(cheatSheet.getByTestId("shortcut-scope-decks_and_browser")).toBeVisible();
    await expect(cheatSheet.getByTestId("shortcut-scope-active_review")).toBeVisible();
    await expect(cheatSheet.getByTestId("shortcut-scope-note_editor")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(cheatSheet).toHaveCount(0);

    // --- 2. Global Navigation Chords (g b -> Browser, g t -> Trash, g s -> Stats, g y -> Sync, g d -> Decks) ---
    await page.keyboard.press("g");
    await page.keyboard.press("b");
    await expect(page).toHaveURL(`${server.origin}/app/browser`);
    await expect(page).toHaveTitle("Browser · OpenStudy");

    // On Browser: test /, J/K/ArrowDown, X, Enter, Escape, and suppression inside search input
    const browserRows = page.locator('tr[data-testid^="browser-card-row-"]');
    await expect(browserRows.first()).toBeVisible();
    await page.keyboard.press("j");
    await expect(browserRows.nth(0)).toHaveAttribute("data-focused", "true");
    await page.keyboard.press("ArrowDown");
    await expect(browserRows.nth(1)).toHaveAttribute("data-focused", "true");
    await page.keyboard.press("k");
    await expect(browserRows.nth(0)).toHaveAttribute("data-focused", "true");
    await page.keyboard.press("x");
    await expect(page.getByTestId("browser-selected-count")).toHaveText("1 selected");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("browser-inspector-note-panel")).toBeVisible();

    // Focus search with /, type "gold" (single keys suppressed), Escape blurs & clears selection
    await page.keyboard.press("/");
    const browserSearch = page.getByTestId("browser-search-input");
    await expect(browserSearch).toBeFocused();
    await page.keyboard.type("gold");
    await expect(browserSearch).toHaveValue("gold");
    await page.keyboard.press("Escape");
    await expect(browserSearch).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("browser-selected-count")).toHaveCount(0);

    // Remaining Global chords
    await page.keyboard.press("g");
    await page.keyboard.press("t");
    await expect(page).toHaveURL(`${server.origin}/app/trash`);
    await expect(page).toHaveTitle("Trash · OpenStudy");

    await page.keyboard.press("g");
    await page.keyboard.press("s");
    await expect(page).toHaveURL(`${server.origin}/app/stats`);
    await expect(page).toHaveTitle("Stats · OpenStudy");

    await page.keyboard.press("g");
    await page.keyboard.press("y");
    await expect(page).toHaveURL(`${server.origin}/app/sync`);
    await expect(page).toHaveTitle("Sync Hub · OpenStudy");

    await page.keyboard.press("g");
    await page.keyboard.press("d");
    await expect(page).toHaveURL(`${server.origin}/app`);
    await expect(page).toHaveTitle("Decks · OpenStudy");

    // `a` (list.add_note) is route-scoped: DeckTree registers it only once the Decks route has mounted,
    // and `g d` updates the URL before that happens. Wait for the route's own content, not just the URL.
    await expect(page.getByRole("list", { name: "Deck hierarchy" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Study KeyboardStudy/i })).toBeVisible();

    // --- 3. Note Editor shortcuts via A (Add Note): Next Cloze, Same Cloze, Toggle Raw HTML, Cmd/Ctrl+Enter Save ---
    await page.keyboard.press("a");
    const addDialog = page.getByRole("dialog", { name: "Add Note" });
    await expect(addDialog).toBeVisible();
    await addDialog.getByLabel("Note Type").selectOption({ label: "Cloze" });
    await addDialog.getByLabel("Home Deck").selectOption({ label: "Default" });

    const clozeEditor = addDialog.locator('[data-field-name="Text"][data-editor-mode="wysiwyg"]');
    await clozeEditor.click();
    await page.keyboard.type("Water is H2O");
    // Select "H2O" (3 chars) and press Ctrl+Shift+C -> {{c1::H2O}}
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Control+Shift+C");
    await expect(clozeEditor).toContainText("{{c1::H2O}}");

    // Append " liquid" and wrap "liquid" in Same Cloze via Ctrl+Shift+Alt+C -> {{c1::liquid}}
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" liquid");
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Shift+ArrowLeft");
    }
    await page.keyboard.press("Control+Shift+Alt+C");
    await expect(clozeEditor).toContainText("{{c1::liquid}}");

    // Toggle Raw HTML with Ctrl+Shift+H and verify raw textarea appears and retains focus
    await page.keyboard.press("Control+Shift+H");
    const rawTextarea = addDialog.locator('textarea[data-field-name="Text"]');
    await expect(rawTextarea).toBeVisible();
    await expect(rawTextarea).toBeFocused();
    await expect(rawTextarea).toHaveValue(/\{\{c1::H2O\}\}/);

    // Save Note via Ctrl+Enter
    await page.keyboard.press("Control+Enter");
    await expect(addDialog.getByTestId("note-added-status")).toContainText("Added Note");
    await page.keyboard.press("Escape");
    await expect(addDialog).toHaveCount(0);

    // --- 4. Cmd/Ctrl+K Command Palette: Theme switch + Jump directly into KeyboardStudy Deck ---
    await page.keyboard.press("Control+k");
    const palette = page.getByTestId("command-palette-dialog");
    await expect(palette).toBeVisible();
    await palette.getByTestId("command-palette-input").fill("theme dark");
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    // Re-open Command Palette and jump to KeyboardStudy Deck
    await page.keyboard.press("Control+k");
    await palette.getByTestId("command-palette-input").fill("KeyboardStudy");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/app/study\\?deckId=${studyDeckId}`));
    await expect(page).toHaveTitle("Study KeyboardStudy · OpenStudy");

    // --- 5. Full Keyboard-Only Study Session inside Opaque Card Iframe ---
    const iframe = page.locator("iframe");
    const frame = page.frameLocator("iframe");
    const liveStatus = page.getByTestId("study-live-status");

    // Card 1: Type-in Card — #typeans auto-focused, single keys suppressed while typing, Enter submits, polite status announces diff & rating+interval
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("input#typeans")).toBeVisible();
    await frame.locator("input#typeans").click();
    await page.keyboard.type("Ag");
    await expect(frame.locator("input#typeans")).toHaveValue("Ag");
    await page.keyboard.press("Enter");

    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(liveStatus).toContainText("Type-in mismatch");
    await expect(frame.locator("code#typeans")).toBeVisible();
    await expect
      .poll(async () =>
        frame
          .locator("body")
          .evaluate(() =>
            Boolean(document.activeElement?.hasAttribute("data-openstudy-type-result")),
          ),
      )
      .toBe(true);

    // Rate Good with key "3" -> polite status announces rating + next interval, advances to Card 2 (Hint card)
    await page.keyboard.press("3");
    await expect(liveStatus).toContainText(/Rated Good\. Next interval:/);

    // Card 2: Hint Card — non-Type-in focuses #qa inside opaque iframe, H inside iframe reveals hint, Space reveals back, Tab traverses Again -> Hard -> Good -> Easy
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa")).toContainText("Largest planet");
    await expect(frame.locator("[data-openstudy-hint-content]")).toBeHidden();
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("qa");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Press H from inside the opaque iframe to reveal hint (must announce even after Card 1's rating announcement)
    await frame.locator("#qa").click({ position: { x: 4, y: 4 } });
    await expect(frame.locator("[data-openstudy-hint-content]")).toBeHidden();
    await frame.locator("#qa").press("h");
    await expect(frame.locator("[data-openstudy-hint-content]")).toBeVisible();
    await expect(frame.locator("[data-openstudy-hint-content]")).toContainText(
      "Roman king of gods",
    );
    await expect(liveStatus).toHaveText("Revealed Show Hint.");
    await liveStatus.evaluate((el) => {
      const state = window as unknown as { __postHintAnnouncements?: string[] };
      state.__postHintAnnouncements = [];
      const observer = new MutationObserver(() => {
        const text = el.textContent?.trim() ?? "";
        if (text) {
          state.__postHintAnnouncements?.push(text);
        }
      });
      observer.observe(el, { childList: true, subtree: true, characterData: true });
    });

    // Press Space from inside iframe to reveal back -> title updates to "Card back", focus moves to #answer inside iframe, Tab traverses 1->2->3->4
    await frame.locator("#qa").press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("#qa")).toContainText("Jupiter");
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("answer");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Opening and closing global ? Cheat Sheet on a revealed Card restores silent reading focus to #answer
    await page.keyboard.press("?");
    await expect(cheatSheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(cheatSheet).toHaveCount(0);
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("answer");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Opening and closing Card Info on a revealed Card restores focus to the answer without showing the iframe ring
    await page.keyboard.press("i");
    const infoDialog = page.getByRole("dialog", { name: "Card Info" });
    await expect(infoDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(infoDialog).toHaveCount(0);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("answer");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Opening Edit Note from the persistent header button returns focus to that button on Escape
    const headerEditBtn = page.getByTestId("study-edit-note-button");
    await headerEditBtn.click();
    const editDrawer = page.getByTestId("edit-note-drawer");
    await expect(editDrawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(editDrawer).toHaveCount(0);
    await expect(headerEditBtn).toBeFocused();

    // Opening Edit Note or Set Due Date from Card actions menu and closing restores focus to the answer
    await page.getByRole("button", { name: "Card actions" }).click();
    await page.getByRole("menuitem", { name: /Edit Note/i }).click();
    await expect(editDrawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(editDrawer).toHaveCount(0);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("answer");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    await page.getByRole("button", { name: "Card actions" }).click();
    await page.getByTestId("study-menu-set-due-date").click();
    const cancelDueDialog = page.getByTestId("set-due-date-dialog");
    await expect(cancelDueDialog).toBeVisible();
    await cancelDueDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(cancelDueDialog).toHaveCount(0);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("answer");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Tab to Again then Shift+Tab back into the Card restores the visible iframe focus ring
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "rate-button-1",
    );
    await page.keyboard.press("Shift+Tab");
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect(iframe).toHaveAttribute("data-frame-focused", "true");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "rate-button-1",
    );
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "rate-button-2",
    );
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "rate-button-3",
    );
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "rate-button-4",
    );

    // Set Due Date via Cmd/Ctrl+Shift+D from inside iframe -> confirm -> Undo via Cmd/Ctrl+Z
    await frame.locator("#qa").click({ position: { x: 4, y: 4 } });
    await frame.locator("#qa").press("Control+Shift+D");
    const dueDialog = page.getByTestId("set-due-date-dialog");
    await expect(dueDialog).toBeVisible();
    await dueDialog.getByTestId("set-due-date-input").fill("3");
    await dueDialog.getByTestId("set-due-date-confirm").click();
    await expect(dueDialog).toHaveCount(0);
    await expect(liveStatus).toContainText("Updated Card due date");

    // Undo Set Due Date via Ctrl+Z -> returns to Hint card
    await page.keyboard.press("Control+z");
    await expect(liveStatus).toContainText("Set Due Date undone.");
    await expect(page.getByTestId("study-toast")).not.toHaveAttribute("role", "status");
    await expect(frame.locator("#qa")).toContainText("Largest planet");

    // Reset Card via Cmd/Ctrl+Alt+N from inside iframe -> confirm -> Undo via Cmd/Ctrl+Z
    await frame.locator("#qa").click({ position: { x: 4, y: 4 } });
    await frame.locator("#qa").press("Control+Alt+n");
    const resetDialog = page.getByTestId("reset-cards-dialog");
    await expect(resetDialog).toBeVisible();
    await resetDialog.getByTestId("reset-cards-confirm").click();
    await expect(resetDialog).toHaveCount(0);
    await expect(liveStatus).toContainText("Reset Card to New");

    await page.keyboard.press("Control+z");
    await expect(liveStatus).toContainText("Reset Card undone.");

    // Reveal and rate Card 2 Easy (4) via keyboard -> advances to Card 3 (Image Occlusion)
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await page.keyboard.press("4");
    await expect(liveStatus).toContainText(/Rated Easy\./);

    // Earlier hint text must never be re-inserted into study-live-status on subsequent reveals, actions, or ratings
    const postHintAnnouncements = await page.evaluate(
      () =>
        (window as unknown as { __postHintAnnouncements?: string[] }).__postHintAnnouncements ?? [],
    );
    expect(
      postHintAnnouncements.filter((entry) => entry.includes("Show Hint")),
      `Observed post-hint announcements: ${JSON.stringify(postHintAnnouncements)}`,
    ).toEqual([]);

    // Card 3: Image Occlusion — reveal via Space, focus inside iframe, press G to toggle masks!
    await expect(frame.locator("[data-openstudy-io-stage]")).toHaveAttribute(
      "data-openstudy-io-side",
      "front",
    );
    await page.keyboard.press("Space");
    await expect(frame.locator("[data-openstudy-io-stage]")).toHaveAttribute(
      "data-openstudy-io-side",
      "back",
    );
    await frame.locator("[data-openstudy-io-stage]").click();
    await frame.locator("[data-openstudy-io-stage]").press("g");
    await expect(frame.locator("[data-openstudy-io-stage]")).toHaveAttribute(
      "data-openstudy-io-masks-toggled",
      "true",
    );

    // --- 6. Verify prefers-reduced-motion: reduce and prefers-contrast: more parity across host & opaque iframe ---
    await page.emulateMedia({ reducedMotion: "reduce", contrast: "more" });
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => {
          const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          const moreContrast = window.matchMedia("(prefers-contrast: more)").matches;
          const ioStage = document.querySelector(".openstudy-io-stage");
          const borderWidth = ioStage ? window.getComputedStyle(ioStage).borderTopWidth : "";
          const transitionDuration = ioStage
            ? Number.parseFloat(window.getComputedStyle(ioStage).transitionDuration)
            : -1;
          return { reducedMotion, moreContrast, borderWidth, transitionDuration };
        }),
      )
      .toEqual({
        reducedMotion: true,
        moreContrast: true,
        borderWidth: "2px",
        transitionDuration: 0.00001,
      });

    // Host chrome also observes prefers-reduced-motion & prefers-contrast parity
    const hostMediaParity = await page.evaluate(() => ({
      reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      moreContrast: window.matchMedia("(prefers-contrast: more)").matches,
      borderToken: window
        .getComputedStyle(document.documentElement)
        .getPropertyValue("--border")
        .trim(),
    }));
    expect(hostMediaParity.reducedMotion).toBe(true);
    expect(hostMediaParity.moreContrast).toBe(true);
    expect(hostMediaParity.borderToken).toMatch(/0\.62|62%/);

    // --- 7. Open Cmd/Ctrl+K Command Palette FROM INSIDE THE OPAQUE IFRAME, verify contextual study actions, and return to Decks ---
    await frame.locator("[data-openstudy-io-stage]").click();
    await frame.locator("[data-openstudy-io-stage]").press("Control+k");
    await expect(palette).toBeVisible();
    await expect(palette.getByTestId("command-palette-item-study.toggle-io-masks")).toBeVisible();
    await palette.getByTestId("command-palette-input").fill("Decks");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${server.origin}/app`);
    await expect(page).toHaveTitle("Decks · OpenStudy");

    errorGuard.assertClean();
    await context.close();
  });
});
