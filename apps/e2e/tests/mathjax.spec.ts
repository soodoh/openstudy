import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

test.describe("Self-hosted offline MathJax SVG + mhchem with lazy MessageChannel delivery (#48)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("skips MathJax on non-math currency cards, lazy-loads self-hosted Blob for MathJax + Cloze cards in Light/Dark mode, and makes zero external requests", async ({
    browser,
  }) => {
    const password = "e2e-mathjax-offline-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "math-learner@openstudy.test",
        "--name",
        "Math Learner",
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
      colorScheme: "light",
    });

    // 1. Verify self-hosted static MathJax bundle is served directly by Nitro Bun server
    const assetHead = await context.request.get(`${server.origin}/mathjax/tex-svg-full.js`);
    expect(assetHead.status()).toBe(200);
    expect(assetHead.headers()["content-type"] ?? "").toContain("javascript");
    const assetBody = await assetHead.text();
    expect(assetBody).toContain("MathJax");
    expect(assetBody).toContain("mhchem");

    const page = await context.newPage();
    const errorGuard = attachPageErrorGuard(page);

    const externalRequests: string[] = [];
    const mathjaxRequests: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      if (url.includes("/mathjax/")) {
        mathjaxRequests.push(url);
      }
      if (
        !url.startsWith(server.origin) &&
        !url.startsWith("about:") &&
        !url.startsWith("blob:") &&
        !url.startsWith("data:")
      ) {
        externalRequests.push(url);
      }
    });

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("math-learner@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await pinSafeStudyDayRollover(context.request, server.origin);

    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      overview: {
        defaultDeckId: string;
        noteTypes: Array<{ id: string; name: string; kind: string; builtInKind: string | null }>;
      };
    };
    const basicNoteType = overviewJson.overview.noteTypes.find((nt) => nt.builtInKind === "basic");
    expect(basicNoteType).toBeDefined();

    // 2. Create a non-math Basic Note with currency strings ($5, $10, $$100) and study it
    const createPlainRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: basicNoteType?.id,
        deckId: overviewJson.overview.defaultDeckId,
        fields: {
          Front: "Tickets cost $5 and $10 (VIP $$100).",
          Back: "Total budget: $115.",
        },
        tags: ["currency"],
      },
    });
    expect(createPlainRes.status()).toBe(201);

    await page.goto(`${server.origin}/app/study?deckId=${overviewJson.overview.defaultDeckId}`);
    const studyIframe = page.locator("iframe");
    const studyFrame = page.frameLocator("iframe");

    await expect(studyIframe).toHaveAttribute("title", "Card front");
    await expect(studyFrame.locator("#qa")).toContainText("Tickets cost $5 and $10 (VIP $$100).");
    await expect(studyFrame.locator("script[data-openstudy-mathjax]")).toHaveCount(0);
    expect(
      await studyFrame
        .locator("body")
        .evaluate(() => typeof (window as unknown as { MathJax?: unknown }).MathJax),
    ).toBe("undefined");

    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(studyIframe).toHaveAttribute("title", "Card back");
    await expect(studyFrame.locator("#qa")).toContainText("Total budget: $115.");
    await expect(studyFrame.locator("script[data-openstudy-mathjax]")).toHaveCount(0);

    // Non-math card MUST NOT fetch MathJax at all
    expect(mathjaxRequests).toEqual([]);

    await page.getByTestId("rate-button-4").click();
    await expect(page.getByText("All caught up")).toBeVisible();

    // 3. Author a Cloze Note with inline, display mhchem, AMS align, Cloze-inside-MathJax, and currency
    await page.goto(`${server.origin}/app`);
    const sidebar = page.locator('aside[aria-label="Navigation sidebar"]');
    await sidebar.getByRole("button", { name: "Add Note" }).click();
    const noteDialog = page.getByRole("dialog", { name: "Add Note" });
    await expect(noteDialog).toBeVisible();

    await noteDialog.getByLabel("Note Type").selectOption({ label: "Cloze" });
    await noteDialog
      .getByLabel("Text", { exact: true })
      .fill(
        [
          "Fraction \\(\\frac{1}{{{c1::\\sqrt{2}::denom}}}\\) costs $5 and $10 (or $$100).",
          "Chemistry: \\[\\ce{2H_{2} + O_{2} -> {{c2::2H_{2}O::water}}}\\] and \\(\\ce{A <=> B}\\).",
          "AMS: \\begin{align} E &= mc^2 \\\\ v &= \\begin{pmatrix} 1 \\\\ 2 \\\\ 3 \\\\ 4 \\end{pmatrix} \\end{align}",
        ].join("<br>"),
      );
    await noteDialog.getByLabel("Back Extra", { exact: true }).fill("Offline MathJax + mhchem");

    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("2 cards");

    // Live preview inside Add Note dialog renders SVGs via same-origin self-hosted Blob transfer
    const previewFrame = noteDialog.frameLocator("iframe");
    await expect(previewFrame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });
    await expect(previewFrame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(4);
    await expect(previewFrame.locator("#qa")).toContainText("costs $5 and $10 (or $$100).");

    await noteDialog.getByRole("button", { name: "Add Note", exact: true }).click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("2 Cards");
    await noteDialog.getByRole("button", { name: "Done" }).click();
    await expect(noteDialog).toHaveCount(0);

    // 4. Study the Cloze MathJax card in Active Review (Light mode)
    await page.getByRole("button", { name: /Study Default/i }).click();
    await expect(page).toHaveURL(
      `${server.origin}/app/study?deckId=${overviewJson.overview.defaultDeckId}`,
    );

    await expect(studyIframe).toHaveAttribute("title", "Card front");
    await expect(studyFrame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });

    // Script inside opaque iframe uses a blob:null/... URL minted from MessageChannel Blob transfer
    const blobSrc = await studyFrame.locator("script[data-openstudy-mathjax]").getAttribute("src");
    expect(blobSrc?.startsWith("blob:null/")).toBe(true);

    // Front renders all 4 SVGs, hides active c1 answer (\sqrt{2}), preserves currency
    const studySvgs = studyFrame.locator('#qa mjx-container[jax="SVG"] > svg');
    await expect(studySvgs).toHaveCount(4);
    const frontHtml = await studyFrame.locator("#qa").innerHTML();
    expect(frontHtml).not.toContain("sqrt");
    await expect(studyFrame.locator("#qa")).toContainText("costs $5 and $10 (or $$100).");

    const lightSvgColor = await studySvgs
      .first()
      .evaluate((svg) => window.getComputedStyle(svg).color);

    // ResizeObserver updated iframe height to fit multi-line AMS matrix + display reaction
    await expect
      .poll(async () => Number(await studyIframe.getAttribute("data-content-height")))
      .toBeGreaterThan(220);

    // Reveal Back inside same iframe: reveals \sqrt{2} SVG without re-injecting MathJax script
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(studyIframe).toHaveAttribute("title", "Card back");
    await expect(studyFrame.locator("script[data-openstudy-mathjax]")).toHaveCount(1);
    await expect(studySvgs).toHaveCount(4);
    await expect(studyFrame.locator("#qa")).toContainText("Offline MathJax + mhchem");

    // 5. Switch to Dark mode in Settings and verify MathJax SVG inherits Dark currentColor
    await page.goto(`${server.origin}/app/settings`);
    await page.getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    await page.goto(`${server.origin}/app/study?deckId=${overviewJson.overview.defaultDeckId}`);
    await expect(studyFrame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });
    await expect(studyFrame.locator("body.card")).toHaveClass(/\bnightMode\b/);
    await expect(studySvgs).toHaveCount(4);

    const darkSvgColor = await studySvgs
      .first()
      .evaluate((svg) => window.getComputedStyle(svg).color);
    expect(darkSvgColor).not.toBe(lightSvgColor);

    // Verify self-hosted MathJax was fetched from our own server origin and ZERO third-party requests occurred
    expect(mathjaxRequests.length).toBeGreaterThanOrEqual(1);
    for (const url of mathjaxRequests) {
      expect(url.startsWith(`${server.origin}/mathjax/tex-svg-full.js`)).toBe(true);
    }
    expect(externalRequests).toEqual([]);

    errorGuard.assertClean();
    await context.close();
  });
});
