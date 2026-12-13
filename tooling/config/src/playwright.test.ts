import { describe, expect, test } from "bun:test";
import {
  createE2EPlaywrightConfig,
  createE2EVisualPlaywrightConfig,
  createStoryGalleryPlaywrightConfig,
  createStoryGalleryVisualPlaywrightConfig,
  resolvePlaywrightServerSettings,
  resolvePlaywrightWorkers,
  VISUAL_SNAPSHOT_PATH_TEMPLATE,
  VISUAL_TEST_MATCH,
} from "./playwright";

describe("shared Playwright config helpers", () => {
  test("creates a story gallery config with Chromium for every story and Firefox/WebKit for @cross-browser stories", () => {
    const config = createStoryGalleryPlaywrightConfig({
      port: 4173,
      webServerCommand: "bunx --bun vite --port 4173 --strictPort",
    });

    expect(config.testDir).toBe("./tests");
    expect(config.projects?.map(({ name, use }) => [name, use?.defaultBrowserType])).toEqual([
      ["components", "chromium"],
      ["components-firefox", "firefox"],
      ["components-webkit", "webkit"],
    ]);
    expect(config.projects?.[0]?.grep).toBeUndefined();
    for (const project of config.projects ?? []) {
      expect(project.use?.baseURL).toBe("http://127.0.0.1:4173/playwright/gallery/index.html");
      expect(project.use?.serviceWorkers).toBe("block");
      expect(project.testIgnore).toEqual(VISUAL_TEST_MATCH);
    }
    const crossBrowserGrep = config.projects?.[1]?.grep as RegExp;
    expect(crossBrowserGrep.test("renders offline media @cross-browser")).toBe(true);
    expect(crossBrowserGrep.test("renders offline media")).toBe(false);
    expect(config.webServer).toMatchObject({
      command: "bunx --bun vite --port 4173 --strictPort",
      url: "http://127.0.0.1:4173/playwright/gallery/index.html",
      reuseExistingServer: false,
    });
  });

  test("probes and boots the built E2E server on the same overridden port", () => {
    const config = createE2EPlaywrightConfig({
      ...resolvePlaywrightServerSettings("PLAYWRIGHT_E2E_PORT", 4100, {
        PLAYWRIGHT_E2E_PORT: "14100",
      }),
      webServerCommand: "bun ../web/.output/server/index.mjs",
      readyPath: "/health/ready",
      env: { HOST: "127.0.0.1" },
    });

    expect(config.testDir).toBe("./tests");
    expect(config.projects).toHaveLength(1);
    expect(config.projects?.[0]?.name).toBe("chromium");
    expect(config.projects?.[0]?.testIgnore).toEqual(VISUAL_TEST_MATCH);
    expect(config.use?.baseURL).toBe("http://127.0.0.1:14100");
    expect(config.webServer).toMatchObject({
      command: "bun ../web/.output/server/index.mjs",
      url: "http://127.0.0.1:14100/health/ready",
      env: { HOST: "127.0.0.1", PORT: "14100" },
      reuseExistingServer: false,
    });
  });

  test("uses the gallery's own override and requires a local opt-in to reuse a server", () => {
    const env = {
      PLAYWRIGHT_E2E_PORT: "14100",
      PLAYWRIGHT_GALLERY_PORT: "14173",
      PLAYWRIGHT_REUSE_SERVER: "1",
    };
    expect(resolvePlaywrightServerSettings("PLAYWRIGHT_GALLERY_PORT", 4173, {})).toEqual({
      port: 4173,
      reuseExistingServer: false,
    });
    const config = createStoryGalleryPlaywrightConfig({
      ...resolvePlaywrightServerSettings("PLAYWRIGHT_GALLERY_PORT", 4173, env),
      webServerCommand: "bunx --bun vite --port 14173 --strictPort",
    });
    expect(config.webServer).toMatchObject({
      url: "http://127.0.0.1:14173/playwright/gallery/index.html",
      reuseExistingServer: true,
    });
    expect(
      resolvePlaywrightServerSettings("PLAYWRIGHT_GALLERY_PORT", 4173, { ...env, CI: "true" }),
    ).toEqual({ port: 14173, reuseExistingServer: false });
  });

  test("caps workers from PLAYWRIGHT_WORKERS so parallel lanes share the CPU", () => {
    expect(resolvePlaywrightWorkers({})).toBeUndefined();
    expect(resolvePlaywrightWorkers({ PLAYWRIGHT_WORKERS: "2" })).toBe(2);
    expect(resolvePlaywrightWorkers({ PLAYWRIGHT_WORKERS: "25%" })).toBe("25%");
  });

  test.each(["", "0", "1.5", "two", "0%", "101%"])(
    "rejects an invalid PLAYWRIGHT_WORKERS override %j",
    (workers) => {
      expect(() => resolvePlaywrightWorkers({ PLAYWRIGHT_WORKERS: workers })).toThrow(
        "PLAYWRIGHT_WORKERS must be a positive integer or a percentage from 1% to 100%",
      );
    },
  );

  test.each(["", "0", "1.5", "4100oops", "65536"])(
    "rejects an invalid port override %j",
    (port) => {
      expect(() =>
        resolvePlaywrightServerSettings("PLAYWRIGHT_E2E_PORT", 4100, {
          PLAYWRIGHT_E2E_PORT: port,
        }),
      ).toThrow("PLAYWRIGHT_E2E_PORT must be an integer from 1 to 65535");
    },
  );

  test("creates deterministic visual configs for story gallery and E2E with platform-normalized snapshots", () => {
    expect(VISUAL_TEST_MATCH.test("smoke.visual.spec.ts")).toBe(true);
    expect(VISUAL_TEST_MATCH.test("nested/card.visual.spec.ts")).toBe(true);
    expect(VISUAL_TEST_MATCH.test("smoke.spec.ts")).toBe(false);
    expect(VISUAL_SNAPSHOT_PATH_TEMPLATE).not.toContain("{platform}");
    expect(VISUAL_SNAPSHOT_PATH_TEMPLATE).not.toContain("{snapshotSuffix}");

    const uiVisual = createStoryGalleryVisualPlaywrightConfig({
      port: 4173,
      webServerCommand: "bunx --bun vite --host 127.0.0.1 --port 4173 --strictPort",
    });
    expect(uiVisual.projects).toHaveLength(1);
    expect(uiVisual.projects?.[0]?.name).toBe("visual");
    expect(uiVisual.projects?.[0]?.testMatch).toEqual(VISUAL_TEST_MATCH);
    expect(uiVisual.projects?.[0]?.use).toMatchObject({
      defaultBrowserType: "chromium",
      baseURL: "http://127.0.0.1:4173/playwright/gallery/index.html",
      serviceWorkers: "block",
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
      colorScheme: "light",
    });
    expect(uiVisual.projects?.[0]?.use?.reuseContext).toBeUndefined();
    expect(uiVisual.snapshotPathTemplate).toBe(VISUAL_SNAPSHOT_PATH_TEMPLATE);
    expect(uiVisual.expect?.toHaveScreenshot).toMatchObject({
      animations: "disabled",
      caret: "hide",
      scale: "css",
    });
    expect(uiVisual.expect?.toHaveScreenshot?.maxDiffPixelRatio).toBeGreaterThan(0);
    expect(uiVisual.expect?.toHaveScreenshot?.maxDiffPixelRatio).toBeLessThanOrEqual(0.01);
    expect(uiVisual.expect?.toHaveScreenshot?.threshold).toBeGreaterThan(0);
    expect(uiVisual.expect?.toHaveScreenshot?.threshold).toBeLessThanOrEqual(0.2);
    expect(uiVisual.retries).toBe(0);
    expect(uiVisual.use?.trace).toBe("retain-on-failure");

    const e2eVisual = createE2EVisualPlaywrightConfig({
      port: 14100,
      webServerCommand: "bun scripts/start-test-server.ts",
      readyPath: "/health/ready",
      env: { HOST: "127.0.0.1" },
    });
    expect(e2eVisual.projects).toHaveLength(1);
    expect(e2eVisual.projects?.[0]?.name).toBe("visual");
    expect(e2eVisual.projects?.[0]?.testMatch).toEqual(VISUAL_TEST_MATCH);
    expect(e2eVisual.projects?.[0]?.use).toMatchObject({
      defaultBrowserType: "chromium",
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
      colorScheme: "light",
    });
    expect(e2eVisual.use?.baseURL).toBe("http://127.0.0.1:14100");
    expect(e2eVisual.snapshotPathTemplate).toBe(VISUAL_SNAPSHOT_PATH_TEMPLATE);
    expect(e2eVisual.expect?.toHaveScreenshot).toMatchObject({
      animations: "disabled",
      caret: "hide",
      scale: "css",
    });
    expect(e2eVisual.webServer).toMatchObject({
      command: "bun scripts/start-test-server.ts",
      url: "http://127.0.0.1:14100/health/ready",
      env: { HOST: "127.0.0.1", PORT: "14100" },
    });
    expect(e2eVisual.retries).toBe(0);
    expect(e2eVisual.use?.trace).toBe("retain-on-failure");
  });
});
