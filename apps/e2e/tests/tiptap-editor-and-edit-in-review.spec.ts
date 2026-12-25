import { Database } from "bun:sqlite";
import { join } from "node:path";
import { createTestPngBytes, createTestWavBytes } from "@openstudy/config/test-media-fixtures";
import { expect, type Locator, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone, pinSafeStudyDayRollover } from "./study-day-rollover";

function openServerSqliteReadonly(dataDir: string): Database {
  return new Database(join(dataDir, "openstudy.db"), { readonly: true });
}

/**
 * Replaces the whole content of a TipTap rich-text field the way a user does: select all, delete,
 * type. Playwright's `fill` on a contenteditable selects the DOM contents and inserts text through
 * a synthetic IME-style insert; on a field that holds a table, ProseMirror resolves that
 * non-deterministically (it replaced only the trailing paragraph, replaced only a header cell, or
 * emptied the document and dropped the text, which saved an empty Back).
 */
async function replaceRichTextField(field: Locator, text: string): Promise<void> {
  await field.click();
  await field.press("ControlOrMeta+a");
  await field.press("Backspace");
  await field.pressSequentially(text);
  await expect(field).toHaveText(text);
}

test.describe("TipTap WYSIWYG Note Editor, media paste/drop & Edit-in-Review E2E (#46)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("authors rich TipTap Notes with pasted/dropped media & Cloze shortcuts, edits live in Active Review (desktop drawer + mobile sheet), confirms Orphaned Cards, and restores via /app/trash TipTap editor", async ({
    browser,
  }) => {
    const password = "e2e-tiptap-editor-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "editor-learner@openstudy.test",
        "--name",
        "Editor Learner",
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
    await page.getByLabel("Email").fill("editor-learner@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(page);
    await pinSafeStudyDayRollover(context.request, server.origin);

    // 1. Open + Add Note, format with TipTap (Bold, Sup, Table, MathJax), paste PNG + drop WAV, toggle Raw HTML & save via Ctrl+Enter
    const sidebar = page.locator('aside[aria-label="Navigation sidebar"]');
    await sidebar.getByRole("button", { name: "Add Note" }).click();
    const noteDialog = page.getByRole("dialog", { name: "Add Note" });
    await expect(noteDialog).toBeVisible();

    const frontEditor = noteDialog.getByLabel("Front", { exact: true });
    const backEditor = noteDialog.getByLabel("Back", { exact: true });

    await frontEditor.click();
    await noteDialog.getByRole("button", { name: "Bold (Front)" }).click();
    await frontEditor.pressSequentially("Energy ");
    await noteDialog.getByRole("button", { name: "Bold (Front)" }).click();
    await frontEditor.pressSequentially("E=mc");
    await noteDialog.getByRole("button", { name: "Superscript (Front)" }).click();
    await frontEditor.pressSequentially("2");
    await noteDialog.getByRole("button", { name: "Superscript (Front)" }).click();
    await frontEditor.pressSequentially(" ");
    await noteDialog.getByRole("button", { name: "Inline MathJax (Front)" }).click();
    await frontEditor.pressSequentially("E=hf");

    // Paste PNG image -> uploads private Media Asset & renders inline via signed capability URL
    const pngBase64 = createTestPngBytes(6, 6).toString("base64");
    await frontEditor.evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const file = new File([bytes], "physics-diagram.png", { type: "image/png" });
      const dt = new DataTransfer();
      dt.items.add(file);
      el.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    }, pngBase64);

    const inlineImg = frontEditor.locator("img.openstudy-editor-image");
    await expect(inlineImg).toBeVisible();
    await expect(inlineImg).toHaveAttribute("data-canonical-src", /^openstudy-media:\/\//);
    await expect(inlineImg).toHaveAttribute("src", /\/api\/media\/.+\?.*sig=/);

    // Drag-and-drop WAV audio -> uploads Media Asset, inserts [sound:openstudy-media://...], renders AudioPlayerDock in live preview
    const wavBase64 = createTestWavBytes().toString("base64");
    await frontEditor.evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const file = new File([bytes], "energy.wav", { type: "audio/wav" });
      const dt = new DataTransfer();
      dt.items.add(file);
      el.dispatchEvent(
        new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }),
      );
    }, wavBase64);
    await expect(frontEditor.locator(".openstudy-sound-chip")).toBeVisible();
    await expect(noteDialog.getByTestId("audio-player-dock")).toBeVisible();

    // Live opaque-iframe preview renders signed image + formatted HTML
    const previewFrame = noteDialog.frameLocator("iframe");
    await expect(previewFrame.locator("#qa strong")).toContainText("Energy");
    await expect(previewFrame.locator("#qa sup")).toHaveText("2");
    await expect(previewFrame.locator("#qa img")).toBeVisible();
    const previewImgLoaded = await previewFrame
      .locator("#qa img")
      .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 6);
    expect(previewImgLoaded).toBe(true);

    // Add a table on Back
    await backEditor.click();
    await noteDialog.getByRole("button", { name: "Insert table (Back)" }).click();
    await backEditor.locator("th").first().click();
    await backEditor.pressSequentially("Quantity");

    // Toggle Raw HTML on Front via Ctrl+Shift+H, inject <script>, verify write-time sanitization on Ctrl+Enter save
    await frontEditor.click();
    await frontEditor.press("Control+Shift+H");
    const rawFront = noteDialog.locator(
      'textarea[data-editor-mode="raw-html"][data-field-name="Front"]',
    );
    await expect(rawFront).toBeVisible();
    const rawHtmlVal = await rawFront.inputValue();
    expect(rawHtmlVal).toContain("openstudy-media://");
    expect(rawHtmlVal).toContain("[sound:openstudy-media://");
    await rawFront.fill(`${rawHtmlVal}<script>window.__pwned=1</script>`);
    await rawFront.press("Control+Enter");
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("1 Card");

    // Verify SQLite persisted canonical openstudy-media:// URIs and stripped <script>
    const db1 = openServerSqliteReadonly(server.dataDir);
    const savedBasicNote = db1
      .query<{ id: string; fields_json: string }, []>(
        "SELECT id, fields_json FROM notes ORDER BY created_at DESC LIMIT 1",
      )
      .get();
    const mediaAssets = db1
      .query<{ id: string; mime_type: string }, []>(
        "SELECT id, mime_type FROM media_assets ORDER BY created_at ASC",
      )
      .all();
    db1.close();

    expect(mediaAssets).toHaveLength(2);
    expect(mediaAssets.map((a) => a.mime_type)).toEqual(["image/png", "audio/wav"]);
    expect(savedBasicNote?.fields_json).toContain("openstudy-media://");
    expect(savedBasicNote?.fields_json).toContain("[sound:openstudy-media://");
    expect(savedBasicNote?.fields_json).toContain("<table>");
    expect(savedBasicNote?.fields_json).not.toContain("<script>");

    // 2. Author a 2-ordinal Cloze Note using Ctrl+Shift+C (next) and Ctrl+Shift+Alt+C (same)
    await noteDialog.getByLabel("Note Type").selectOption({ label: "Cloze" });
    const clozeEditor = noteDialog.getByLabel("Text", { exact: true });
    await clozeEditor.fill("Oxygen and Nitrogen fill air");

    await clozeEditor.evaluate((el) => {
      const node = el.querySelector("p")?.firstChild;
      if (!node) return;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 6);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    });
    await clozeEditor.press("Control+Shift+C");
    await expect(clozeEditor.locator('[data-cloze-chip="c1"]')).toHaveCount(1);

    await clozeEditor.evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      while (current) {
        const idx = current.textContent?.indexOf("Nitrogen") ?? -1;
        if (idx !== -1) {
          const range = document.createRange();
          range.setStart(current, idx);
          range.setEnd(current, idx + 8);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          return;
        }
        current = walker.nextNode();
      }
    });
    await clozeEditor.press("Control+Shift+C");
    await expect(clozeEditor.locator('[data-cloze-chip="c2"]')).toHaveCount(1);
    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("2 cards");

    await noteDialog.getByRole("button", { name: "Add Note", exact: true }).click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("2 Cards");
    await noteDialog.getByRole("button", { name: "Done" }).click();
    await expect(noteDialog).toHaveCount(0);

    // 3. Enter Active Review: test E shortcut -> Edit-in-Review slide-over drawer -> live refresh in place (Front & Back)
    await page.getByRole("button", { name: /Study Default/i }).click();
    await expect(page).toHaveURL(/\/app\/study/);

    const studyFrame = page.locator("iframe").first().contentFrame();
    await expect(studyFrame.locator("#qa")).toContainText("Energy");

    // Press E -> slide-over drawer opens without resetting session
    await page.keyboard.press("e");
    const editDrawer = page.getByTestId("edit-note-drawer");
    await expect(editDrawer).toBeVisible();
    await expect(editDrawer.getByLabel("Front", { exact: true }).locator("img")).toHaveAttribute(
      "src",
      /\/api\/media\/.+\?.*sig=/,
    );

    // Edit Back while on Front, and update Front text -> live refreshes Front in place
    await editDrawer.getByLabel("Front", { exact: true }).fill("Updated Relativity E=mc^2");
    await replaceRichTextField(
      editDrawer.getByLabel("Back", { exact: true }),
      "Updated Mass-Energy Answer",
    );
    await editDrawer.getByRole("button", { name: "Save Note" }).click();

    await expect(editDrawer).toHaveCount(0);
    await expect(studyFrame.locator("#qa")).toContainText("Updated Relativity E=mc^2");

    // Reveal Back -> edit again while Back is revealed -> Back live-refreshes in place!
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(studyFrame.locator("#qa")).toContainText("Updated Mass-Energy Answer");

    await page.getByTestId("study-edit-note-button").click();
    await expect(editDrawer).toBeVisible();
    // The drawer is visible while it still shows "Loading Note..."; wait for the loaded Back
    // content (saved by the previous step) so the editor is mounted before replacing it.
    const backField = editDrawer.getByLabel("Back", { exact: true });
    await expect(backField).toContainText("Updated Mass-Energy Answer");
    await replaceRichTextField(backField, "Live Refreshed Back Answer");
    await editDrawer.getByRole("button", { name: "Save Note" }).click();
    await expect(editDrawer).toHaveCount(0);
    await expect(studyFrame.locator("#qa")).toContainText("Live Refreshed Back Answer");

    // Rate Good -> advances to Cloze 1 and populates Undo stack (proving session is preserved across Edit-in-Review!)
    await page.getByTestId("rate-button-3").click();
    await expect(studyFrame.locator("#qa .cloze")).toHaveText("[...]");
    await expect(studyFrame.locator("#qa")).toContainText("and Nitrogen fill air");
    await expect(page.getByTestId("study-undo-button")).toBeEnabled();

    // 4. Edit-in-Review removing active Cloze 1 -> Orphaned Card confirmation -> advances cleanly to Cloze 2 without resetting session!
    await page.keyboard.press("e");
    await expect(editDrawer).toBeVisible();
    const clozeField = editDrawer.getByLabel("Text", { exact: true });
    await expect(clozeField).toContainText("Nitrogen");
    await replaceRichTextField(clozeField, "Oxygen and {{c2::Nitrogen}} fill air");
    await editDrawer.getByRole("button", { name: "Save Note" }).click();

    const orphanDialog = editDrawer.getByTestId("orphan-confirmation-dialog");
    await expect(orphanDialog).toBeVisible();
    await expect(orphanDialog).toContainText("Cloze 1");
    await orphanDialog.getByRole("button", { name: "Confirm & move to Trash" }).click();

    await expect(editDrawer).toHaveCount(0);
    await expect(studyFrame.locator("#qa")).toContainText("Oxygen and [...] fill air");
    // Session Undo button stays enabled -> study session was NOT reset!
    await expect(page.getByTestId("study-undo-button")).toBeEnabled();

    // 5. Verify mobile full-screen sheet ergonomics on 390x844 viewport
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("study-edit-note-button").click();
    await expect(editDrawer).toBeVisible();
    const drawerBox = await editDrawer.boundingBox();
    expect(drawerBox?.width).toBeGreaterThanOrEqual(385);
    await editDrawer.getByRole("button", { name: "Cancel" }).click();
    await expect(editDrawer).toHaveCount(0);

    // 6. Restore Orphaned Card via /app/trash -> Edit Note to restore opens unified TipTap Note Editor!
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${server.origin}/app/trash`);
    await page.getByTestId("trash-tab-orphaned_cards").click();
    await page.getByRole("button", { name: "Edit Note to restore" }).click();

    const restoreDialog = page.getByRole("dialog", {
      name: "Edit Note to Restore Orphaned Card",
    });
    await expect(restoreDialog).toBeVisible();
    // Verify unified TipTap toolbar + live preview are active inside /app/trash restore dialog
    await expect(
      restoreDialog.getByRole("button", { name: "Cloze next ordinal (Text)" }),
    ).toBeVisible();
    await restoreDialog
      .getByLabel("Text", { exact: true })
      .fill("{{c1::Oxygen}} and {{c2::Nitrogen}} fill air");
    await expect(restoreDialog.getByTestId("preview-card-count")).toHaveText("2 cards");
    await restoreDialog.getByRole("button", { name: "Save Note" }).click();
    await expect(restoreDialog).toHaveCount(0);

    // Confirm c1 is active again in SQLite (trash_reason cleared, trashed_at NULL)
    const dbAfterRestore = openServerSqliteReadonly(server.dataDir);
    const c1Row = dbAfterRestore
      .query<{ trashed_at: number | null; trash_reason: string | null }, []>(
        "SELECT trashed_at, trash_reason FROM cards WHERE generation_key = 'c1'",
      )
      .get();
    dbAfterRestore.close();
    expect(c1Row?.trashed_at).toBeNull();
    expect(c1Row?.trash_reason).toBeNull();

    errorGuard.assertClean();
    await context.close();
  });
});
