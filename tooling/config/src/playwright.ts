import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";

export interface StoryGalleryPlaywrightOptions {
  port: number;
  webServerCommand: string;
  testDir?: string;
  galleryPath?: string;
  env?: Record<string, string>;
}

export interface E2EPlaywrightOptions {
  port: number;
  webServerCommand: string;
  testDir?: string;
  readyPath?: string;
  webServerCwd?: string;
  env?: Record<string, string>;
}

const isCI = Boolean(process.env.CI);

export function createStoryGalleryPlaywrightConfig(
  options: StoryGalleryPlaywrightOptions,
): PlaywrightTestConfig {
  const galleryPath = options.galleryPath ?? "/playwright/gallery/index.html";
  const galleryUrl = `http://127.0.0.1:${options.port}${galleryPath}`;

  return defineConfig({
    testDir: options.testDir ?? "./tests",
    fullyParallel: true,
    forbidOnly: isCI,
    retries: isCI ? 2 : 0,
    reporter: isCI ? "github" : "list",
    use: {
      trace: "on-first-retry",
    },
    projects: [
      {
        name: "components",
        use: {
          ...devices["Desktop Chrome"],
          baseURL: galleryUrl,
          serviceWorkers: "block",
          reuseContext: true,
        },
      },
    ],
    webServer: {
      command: options.webServerCommand,
      url: galleryUrl,
      reuseExistingServer: !isCI,
      env: options.env,
    },
  });
}

export function createE2EPlaywrightConfig(options: E2EPlaywrightOptions): PlaywrightTestConfig {
  const baseURL = `http://127.0.0.1:${options.port}`;
  const readyPath = options.readyPath ?? "/";

  return defineConfig({
    testDir: options.testDir ?? "./tests",
    fullyParallel: true,
    forbidOnly: isCI,
    retries: isCI ? 2 : 0,
    reporter: isCI ? "github" : "list",
    use: {
      baseURL,
      trace: "on-first-retry",
    },
    projects: [
      {
        name: "chromium",
        use: {
          ...devices["Desktop Chrome"],
        },
      },
    ],
    webServer: {
      command: options.webServerCommand,
      url: `${baseURL}${readyPath}`,
      cwd: options.webServerCwd,
      reuseExistingServer: !isCI,
      env: options.env,
    },
  });
}
