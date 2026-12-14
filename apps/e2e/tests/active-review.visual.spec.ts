import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import {
  pinVisualClock,
  type VisualReadyOptions,
  waitForAnimationFrames,
  waitForVisualReady,
} from "@openstudy/config/visual";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

interface SeededStudyDecks {
  readonly typeInDeckId: string;
  readonly mathJaxDeckId: string;
  readonly imageOcclusionDeckId: string;
  readonly ioImageAssetId: string;
}

async function clearPointerAndFocus(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    window.scrollTo(0, 0);
  });

  const iframes = page.locator('iframe[sandbox="allow-scripts"]');
  const count = await iframes.count();
  for (let i = 0; i < count; i += 1) {
    const iframe = iframes.nth(i);
    if (await iframe.isVisible()) {
      await iframe
        .contentFrame()
        .locator("html")
        .evaluate(() => {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        });
    }
  }
}

async function prepareForScreenshot(page: Page, options: VisualReadyOptions): Promise<void> {
  await waitForVisualReady(page, options);
  await clearPointerAndFocus(page);
  await waitForAnimationFrames(page, 2);
}

test.describe("Full-stack /app/study Active Review and Card Sandbox visual regression", () => {
  test.describe.configure({ mode: "default" });

  let server: ManagedHttpsOpenStudyServer;
  let signedInState: StorageState;
  let seeded: SeededStudyDecks;

  test.beforeAll(async ({ browser }) => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
    const email = "visual-study@openstudy.test";
    const password = "e2e-visual-active-review-password-001";

    const bootstrap = Bun.spawnSync(
      [
        process.execPath,
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        email,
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
    expect(bootstrap.exitCode, bootstrap.stderr.toString()).toBe(0);

    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);

    await pinSafeStudyDayRollover(context.request, server.origin);

    const headers = { origin: server.origin };

    // Cap maximumInterval to 2 days (< 2.5d fuzz threshold) so Easy interval previews are
    // strictly deterministic (2d) across fresh SQLite databases regardless of random Card UUIDs.
    const presetsRes = await context.request.get(`${server.origin}/api/collection/deck-presets`);
    expect(presetsRes.status()).toBe(200);
    const { presets, defaultPresetId } = (await presetsRes.json()) as {
      presets: Array<{ id: string; config: Record<string, unknown> }>;
      defaultPresetId: string;
    };
    const defaultPreset = presets.find((preset) => preset.id === defaultPresetId);
    if (!defaultPreset) {
      throw new Error("Expected default Deck Preset");
    }
    const patchPresetRes = await context.request.patch(
      `${server.origin}/api/collection/deck-presets/${defaultPreset.id}`,
      {
        headers,
        data: {
          config: {
            ...defaultPreset.config,
            maximumInterval: 2,
          },
        },
      },
    );
    expect(patchPresetRes.status()).toBe(200);

    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const { overview } = (await overviewRes.json()) as {
      overview: {
        noteTypes: Array<{ id: string; builtInKind: string | null }>;
      };
    };

    const typeInNt = overview.noteTypes.find((nt) => nt.builtInKind === "basic_type_in");
    const clozeNt = overview.noteTypes.find((nt) => nt.builtInKind === "cloze");
    const ioNt = overview.noteTypes.find((nt) => nt.builtInKind === "image_occlusion");
    if (!typeInNt || !clozeNt || !ioNt) {
      throw new Error("Expected built-in Type-in, Cloze, and Image Occlusion Note Types");
    }

    const createDeck = async (name: string): Promise<string> => {
      const res = await context.request.post(`${server.origin}/api/collection/decks`, {
        headers,
        data: { name, parentDeckId: null },
      });
      expect(res.status()).toBe(201);
      return ((await res.json()) as { deckId: string }).deckId;
    };

    const typeInDeckId = await createDeck("Biology");
    const mathJaxDeckId = await createDeck("STEM");
    const imageOcclusionDeckId = await createDeck("Anatomy");

    const createNote = async (input: {
      noteTypeId: string;
      deckId: string;
      fields: Record<string, string>;
      tags: string[];
    }): Promise<void> => {
      const res = await context.request.post(`${server.origin}/api/collection/notes`, {
        headers,
        data: input,
      });
      expect(res.status()).toBe(201);
    };

    // 1. Type-in Note for Active Review Front/Back + Answer Buttons + diff grading
    await createNote({
      noteTypeId: typeInNt.id,
      deckId: typeInDeckId,
      fields: {
        Front: "Process by which green plants convert sunlight into chemical energy",
        Back: "Photosynthesis",
      },
      tags: ["science::biology"],
    });

    // 2. Cloze + MathJax Note (inline, display, mhchem, AMS align, Cloze-in-MathJax, currency)
    await createNote({
      noteTypeId: clozeNt.id,
      deckId: mathJaxDeckId,
      fields: {
        Text: [
          "Inline &amp; Cloze-in-MathJax: \\(E = mc^2\\) and \\(\\frac{1}{{{c1::\\sqrt{2}::denom}}}\\) (cost $5 or $$100).",
          "Display integral: \\[\\int_0^1 \\frac{x^2}{1 + x^2}\\,dx = 1 - \\frac{\\pi}{4}\\]",
          "Chemistry (mhchem): \\(\\ce{2H2 + O2 -> 2H2O}\\) and \\(\\ce{CO2 + H2O <=> H2CO3}\\).",
          "AMS align: \\begin{align} f(x) &= \\frac{1}{\\sqrt{2\\pi\\sigma^2}} \\\\ x &= {{c1::\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}::roots}} \\end{align}",
        ].join("<br>"),
        "Back Extra": "Self-hosted MathJax SVG + mhchem: \\(\\ce{NH3 + H2O <=> NH4+ + OH-}\\)",
      },
      tags: ["stem::math", "stem::chemistry"],
    });

    // 3. Image Occlusion Note with uploaded deterministic base PNG Media Asset
    const basePng = createTestPngBytes(800, 500);
    const uploadRes = await context.request.post(`${server.origin}/api/media`, {
      headers,
      multipart: {
        file: {
          name: "thoracic-diagram.png",
          mimeType: "image/png",
          buffer: basePng,
        },
      },
    });
    expect(uploadRes.status()).toBe(201);
    const { mediaAsset } = (await uploadRes.json()) as {
      mediaAsset: { id: string };
    };

    const ioPayload = {
      imageAssetId: mediaAsset.id,
      naturalWidth: 800,
      naturalHeight: 500,
      revealMode: "hide-all-guess-one",
      shapes: [
        {
          id: "e2e-target-rect",
          groupId: "grp-aorta",
          kind: "rect",
          x: 0.08,
          y: 0.14,
          width: 0.27,
          height: 0.22,
          label: "Aortic Arch",
        },
        {
          id: "e2e-target-ellipse",
          groupId: "grp-aorta",
          kind: "ellipse",
          cx: 0.5,
          cy: 0.5,
          rx: 0.14,
          ry: 0.12,
          label: "Left Ventricle",
        },
        {
          id: "e2e-sibling-polygon",
          groupId: "grp-vena",
          kind: "polygon",
          points: [
            { x: 0.7, y: 0.18 },
            { x: 0.91, y: 0.24 },
            { x: 0.82, y: 0.48 },
          ],
          label: "Vena Cava",
        },
        {
          id: "e2e-sibling-rect",
          groupId: "grp-pulmonary",
          kind: "rect",
          x: 0.65,
          y: 0.64,
          width: 0.26,
          height: 0.2,
          label: "Pulmonary Vein",
        },
      ],
    };

    await createNote({
      noteTypeId: ioNt.id,
      deckId: imageOcclusionDeckId,
      fields: {
        Occlusion: JSON.stringify(ioPayload),
        Header: "Identify the highlighted systemic circulation structures",
        "Back Extra": "The left ventricle pumps oxygenated blood into the aortic arch.",
        Comments: "Non-target Occlusion Groups remain masked on Back.",
      },
      tags: ["medicine::anatomy"],
    });

    signedInState = await context.storageState();
    await context.close();

    seeded = {
      typeInDeckId,
      mathJaxDeckId,
      imageOcclusionDeckId,
      ioImageAssetId: mediaAsset.id,
    };
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("renders full-stack /app/study Type-in Front, graded Back diff, and Answer Buttons bar in Light and Dark themes", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: signedInState,
      viewport: { width: 1280, height: 860 },
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
      colorScheme: "light",
    });
    const page = await context.newPage();
    const guard = attachPageErrorGuard(page);

    try {
      await pinVisualClock(page);
      await page.goto(`${server.origin}/app/study?deckId=${seeded.typeInDeckId}`);

      const iframe = page.getByTestId("study-card-stage-landmark").locator("iframe");
      const frame = page.getByTestId("study-card-stage-landmark").frameLocator("iframe");

      await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
      await expect(iframe).toHaveAttribute("title", "Card front");
      await expect(frame.locator("input#typeans")).toBeVisible();
      await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);
      await expect(page.getByRole("button", { name: "Submit Answer" })).toBeVisible();

      await prepareForScreenshot(page, {
        cardSandbox: { expectSide: "front", expectMathJax: false },
      });
      await expect(page).toHaveScreenshot("app-study-type-in-front-light.png");

      await frame.locator("input#typeans").fill("Photoxynthesi");
      await page.getByRole("button", { name: "Submit Answer" }).click();

      await expect(iframe).toHaveAttribute("title", "Card back");
      await expect(frame.locator("hr#answer")).toBeVisible();
      await expect(frame.locator("code#typeans .typeGood").first()).toBeVisible();
      await expect(frame.locator("code#typeans .typeBad").first()).toBeVisible();
      await expect(frame.locator("code#typeans .typeMissed").first()).toBeVisible();
      await expect(page.getByTestId("rate-interval-1")).toHaveText("1m");
      await expect(page.getByTestId("rate-interval-2")).toHaveText("6m");
      await expect(page.getByTestId("rate-interval-3")).toHaveText("10m");
      await expect(page.getByTestId("rate-interval-4")).toHaveText("2d");

      await prepareForScreenshot(page, {
        cardSandbox: { expectSide: "back", expectMathJax: false },
      });
      await expect(page).toHaveScreenshot("app-study-type-in-back-light.png");

      await page.emulateMedia({ colorScheme: "dark" });
      await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
      await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

      await prepareForScreenshot(page, {
        cardSandbox: { expectSide: "back", expectMathJax: false },
      });
      await expect(page).toHaveScreenshot("app-study-type-in-back-dark.png");

      guard.assertClean();
    } finally {
      await context.close();
    }
  });

  test("renders full-stack /app/study self-hosted MathJax + mhchem + AMS + Cloze-in-MathJax in Dark theme", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: signedInState,
      viewport: { width: 1280, height: 1020 },
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
      colorScheme: "dark",
    });
    const page = await context.newPage();
    const guard = attachPageErrorGuard(page);

    try {
      await pinVisualClock(page);
      await page.goto(`${server.origin}/app/study?deckId=${seeded.mathJaxDeckId}`);

      const iframe = page.getByTestId("study-card-stage-landmark").locator("iframe");
      const frame = page.getByTestId("study-card-stage-landmark").frameLocator("iframe");
      const svgs = frame.locator('#qa mjx-container[jax="SVG"] > svg');

      await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
      await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
      await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);
      await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
        timeout: 15_000,
      });
      await expect(svgs).toHaveCount(6);
      const blobSrc = await frame.locator("script[data-openstudy-mathjax]").getAttribute("src");
      expect(blobSrc?.startsWith("blob:null/")).toBe(true);
      await waitForVisualReady(page, {
        cardSandbox: { expectSide: "front", expectMathJax: true },
      });
      const frontHeight = Number(await iframe.getAttribute("data-content-height"));
      expect(frontHeight).toBeGreaterThan(220);

      await page.getByRole("button", { name: "Show Answer" }).click();
      await expect(iframe).toHaveAttribute("title", "Card back");
      await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
        timeout: 15_000,
      });
      await expect(svgs).toHaveCount(7);

      await prepareForScreenshot(page, {
        cardSandbox: { expectSide: "back", expectMathJax: true },
      });
      const backHeight = Number(await iframe.getAttribute("data-content-height"));
      expect(backHeight).toBeGreaterThan(frontHeight);
      await expect(page).toHaveScreenshot("app-study-mathjax-back-dark.png");

      guard.assertClean();
    } finally {
      await context.close();
    }
  });

  test("renders full-stack /app/study Image Occlusion Front and revealed Back overlays over signed Media Asset diagram", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: signedInState,
      viewport: { width: 1280, height: 960 },
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
      colorScheme: "light",
    });
    const page = await context.newPage();
    const guard = attachPageErrorGuard(page);

    try {
      await pinVisualClock(page);
      await page.goto(`${server.origin}/app/study?deckId=${seeded.imageOcclusionDeckId}`);

      const iframe = page.getByTestId("study-card-stage-landmark").locator("iframe");
      const frame = page.getByTestId("study-card-stage-landmark").frameLocator("iframe");
      const stage = frame.locator("[data-openstudy-io-stage]");
      const baseImg = frame.locator("[data-openstudy-io-image]");

      await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
      await expect(stage).toHaveAttribute("data-openstudy-io-side", "front");
      await expect(stage).toHaveAttribute("data-openstudy-io-asset-id", seeded.ioImageAssetId);
      await expect(baseImg).toBeVisible();
      await expect(frame.locator('[data-io-role="target"][data-io-visible="true"]')).toHaveCount(2);
      await expect(frame.locator('[data-io-role="sibling"][data-io-visible="true"]')).toHaveCount(
        2,
      );

      await prepareForScreenshot(page, {
        cardSandbox: { expectSide: "front", expectMathJax: false },
      });
      await expect(page).toHaveScreenshot("app-study-image-occlusion-front.png");

      await page.getByRole("button", { name: "Show Answer" }).click();
      await expect(stage).toHaveAttribute("data-openstudy-io-side", "back");
      await expect(frame.locator('[data-io-role="target"][data-io-visible="false"]')).toHaveCount(
        2,
      );
      await expect(frame.locator('[data-io-role="sibling"][data-io-visible="true"]')).toHaveCount(
        2,
      );
      await expect(frame.locator(".io-extra")).toContainText("aortic arch");

      await prepareForScreenshot(page, {
        cardSandbox: { expectSide: "back", expectMathJax: false },
      });
      await expect(page).toHaveScreenshot("app-study-image-occlusion-back.png");

      guard.assertClean();
    } finally {
      await context.close();
    }
  });
});
