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

function createBasePlaywrightConfig(
  options: {
    testDir?: string;
    webServerCommand: string;
    webServerUrl: string;
    webServerCwd?: string;
    env?: Record<string, string>;
  },
  overrides: Pick<PlaywrightTestConfig, "projects" | "use">,
): PlaywrightTestConfig {
  return defineConfig({
    testDir: options.testDir ?? "./tests",
    fullyParallel: true,
    forbidOnly: isCI,
    retries: isCI ? 2 : 0,
    reporter: isCI ? "github" : "list",
    use: {
      trace: "on-first-retry",
      ...overrides.use,
    },
    projects: overrides.projects,
    webServer: {
      command: options.webServerCommand,
      url: options.webServerUrl,
      cwd: options.webServerCwd,
      reuseExistingServer: !isCI,
      env: options.env,
    },
  });
}

export function createStoryGalleryPlaywrightConfig(
  options: StoryGalleryPlaywrightOptions,
): PlaywrightTestConfig {
  const galleryPath = options.galleryPath ?? "/playwright/gallery/index.html";
  const galleryUrl = `http://127.0.0.1:${options.port}${galleryPath}`;

  return createBasePlaywrightConfig(
    {
      testDir: options.testDir,
      webServerCommand: options.webServerCommand,
      webServerUrl: galleryUrl,
      env: options.env,
    },
    {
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
    },
  );
}

export function createE2EPlaywrightConfig(options: E2EPlaywrightOptions): PlaywrightTestConfig {
  const baseURL = `http://127.0.0.1:${options.port}`;
  const readyPath = options.readyPath ?? "/";

  return createBasePlaywrightConfig(
    {
      testDir: options.testDir,
      webServerCommand: options.webServerCommand,
      webServerUrl: `${baseURL}${readyPath}`,
      webServerCwd: options.webServerCwd,
      env: options.env,
    },
    {
      use: {
        baseURL,
      },
      projects: [
        {
          name: "chromium",
          use: {
            ...devices["Desktop Chrome"],
          },
        },
      ],
    },
  );
}
