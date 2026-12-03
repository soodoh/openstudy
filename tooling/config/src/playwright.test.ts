import { describe, expect, test } from "bun:test";
import { createE2EPlaywrightConfig, createStoryGalleryPlaywrightConfig } from "./playwright";

describe("shared Playwright config helpers", () => {
  test("creates a Chromium story gallery config pointing baseURL at the gallery page", () => {
    const config = createStoryGalleryPlaywrightConfig({
      port: 4173,
      webServerCommand: "bunx --bun vite --port 4173 --strictPort",
    });

    expect(config.testDir).toBe("./tests");
    expect(config.projects).toHaveLength(1);
    expect(config.projects?.[0]?.name).toBe("components");
    expect(config.projects?.[0]?.use?.baseURL).toBe(
      "http://127.0.0.1:4173/playwright/gallery/index.html",
    );
    expect(config.projects?.[0]?.use?.serviceWorkers).toBe("block");
    expect(config.webServer).toMatchObject({
      command: "bunx --bun vite --port 4173 --strictPort",
      url: "http://127.0.0.1:4173/playwright/gallery/index.html",
    });
  });

  test("creates a Chromium E2E config targeting a built server", () => {
    const config = createE2EPlaywrightConfig({
      port: 4100,
      webServerCommand: "bun ../web/.output/server/index.mjs",
      readyPath: "/",
    });

    expect(config.testDir).toBe("./tests");
    expect(config.projects).toHaveLength(1);
    expect(config.projects?.[0]?.name).toBe("chromium");
    expect(config.use?.baseURL).toBe("http://127.0.0.1:4100");
    expect(config.webServer).toMatchObject({
      command: "bun ../web/.output/server/index.mjs",
      url: "http://127.0.0.1:4100/",
    });
  });
});
