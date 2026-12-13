import { defineConfig, devices, type PlaywrightTestConfig, type TraceMode } from "@playwright/test";

interface PlaywrightServerOptions {
  port: number;
  reuseExistingServer?: boolean;
  webServerCommand: string;
  testDir?: string;
  env?: Record<string, string>;
}

export interface StoryGalleryPlaywrightOptions extends PlaywrightServerOptions {
  galleryPath?: string;
}

export interface E2EPlaywrightOptions extends PlaywrightServerOptions {
  readyPath?: string;
  webServerCwd?: string;
}

export function resolvePlaywrightServerSettings(
  portVariable: "PLAYWRIGHT_E2E_PORT" | "PLAYWRIGHT_GALLERY_PORT",
  defaultPort: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const override = env[portVariable];
  const port = override === undefined ? defaultPort : Number(override);
  if (
    (override !== undefined && !/^\d+$/.test(override)) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error(`${portVariable} must be an integer from 1 to 65535`);
  }
  return { port, reuseExistingServer: !env.CI && env.PLAYWRIGHT_REUSE_SERVER === "1" };
}

/**
 * Worker cap from `PLAYWRIGHT_WORKERS` (a count or a percentage of CPU cores).
 * Parallel worktree lanes set it so their combined workers don't oversubscribe the CPU.
 */
export function resolvePlaywrightWorkers(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number | string | undefined {
  const override = env.PLAYWRIGHT_WORKERS;
  if (override === undefined) return undefined;
  const percent = /^(\d+)%$/.exec(override);
  if (percent) {
    const value = Number(percent[1]);
    if (value >= 1 && value <= 100) return override;
  } else if (/^\d+$/.test(override) && Number(override) >= 1) {
    return Number(override);
  }
  throw new Error("PLAYWRIGHT_WORKERS must be a positive integer or a percentage from 1% to 100%");
}

const isCI = Boolean(process.env.CI);

/** Trace mode for every Playwright config; specs that override trace options reuse it. */
export const PLAYWRIGHT_TRACE_MODE: TraceMode = isCI ? "retain-on-failure" : "on-first-retry";

/** Story tests tagged with this also run in the Firefox and WebKit gallery projects. */
export const CROSS_BROWSER_TAG = /@cross-browser/;

/** Visual regression specs run exclusively in the dedicated `visual` Playwright projects. */
export const VISUAL_TEST_MATCH = /\.visual\.spec\.ts$/;

/** Platform-normalized snapshot path template so references do not encode host OS or project suffixes. */
export const VISUAL_SNAPSHOT_PATH_TEMPLATE =
  "{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{ext}";

export const VISUAL_CONTEXT_DEFAULTS = {
  ...devices["Desktop Chrome"],
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "UTC",
  reducedMotion: "reduce" as const,
  colorScheme: "light" as const,
};

export const VISUAL_EXPECT_SCREENSHOT_DEFAULTS = {
  animations: "disabled" as const,
  caret: "hide" as const,
  scale: "css" as const,
  threshold: 0.1,
  maxDiffPixelRatio: 0.002,
};

function createBasePlaywrightConfig(
  options: Omit<PlaywrightServerOptions, "port"> & {
    webServerUrl: string;
    webServerCwd?: string;
  },
  overrides: Pick<
    PlaywrightTestConfig,
    "projects" | "use" | "expect" | "snapshotPathTemplate" | "retries" | "reporter"
  >,
): PlaywrightTestConfig {
  return defineConfig({
    testDir: options.testDir ?? "./tests",
    fullyParallel: true,
    workers: resolvePlaywrightWorkers(),
    forbidOnly: isCI,
    retries: overrides.retries ?? (isCI ? 2 : 0),
    reporter: overrides.reporter ?? (isCI ? "github" : "list"),
    snapshotPathTemplate: overrides.snapshotPathTemplate,
    expect: overrides.expect,
    use: {
      trace: PLAYWRIGHT_TRACE_MODE,
      ...overrides.use,
    },
    projects: overrides.projects,
    webServer: {
      command: options.webServerCommand,
      url: options.webServerUrl,
      cwd: options.webServerCwd,
      reuseExistingServer: options.reuseExistingServer ?? false,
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
      reuseExistingServer: options.reuseExistingServer,
      env: options.env,
    },
    {
      projects: [
        {
          name: "components",
          testIgnore: VISUAL_TEST_MATCH,
          use: {
            ...devices["Desktop Chrome"],
            baseURL: galleryUrl,
            serviceWorkers: "block",
            reuseContext: true,
          },
        },
        // ADR-0010: opaque-iframe rendering must behave the same in every engine.
        ...(["Desktop Firefox", "Desktop Safari"] as const).map((device) => ({
          name: device === "Desktop Firefox" ? "components-firefox" : "components-webkit",
          testIgnore: VISUAL_TEST_MATCH,
          grep: CROSS_BROWSER_TAG,
          use: {
            ...devices[device],
            baseURL: galleryUrl,
            serviceWorkers: "block" as const,
            reuseContext: true,
          },
        })),
      ],
    },
  );
}

export function createStoryGalleryVisualPlaywrightConfig(
  options: StoryGalleryPlaywrightOptions,
): PlaywrightTestConfig {
  const galleryPath = options.galleryPath ?? "/playwright/gallery/index.html";
  const galleryUrl = `http://127.0.0.1:${options.port}${galleryPath}`;

  return createBasePlaywrightConfig(
    {
      testDir: options.testDir,
      webServerCommand: options.webServerCommand,
      webServerUrl: galleryUrl,
      reuseExistingServer: options.reuseExistingServer,
      env: options.env,
    },
    {
      retries: 0,
      reporter: process.env.GITHUB_ACTIONS === "true" ? "github" : "list",
      snapshotPathTemplate: VISUAL_SNAPSHOT_PATH_TEMPLATE,
      expect: {
        toHaveScreenshot: VISUAL_EXPECT_SCREENSHOT_DEFAULTS,
      },
      use: {
        trace: "retain-on-failure",
      },
      projects: [
        {
          name: "visual",
          testMatch: VISUAL_TEST_MATCH,
          use: {
            ...VISUAL_CONTEXT_DEFAULTS,
            baseURL: galleryUrl,
            serviceWorkers: "block",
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
      reuseExistingServer: options.reuseExistingServer,
      env: { ...options.env, PORT: String(options.port) },
    },
    {
      use: {
        baseURL,
      },
      projects: [
        {
          name: "chromium",
          testIgnore: VISUAL_TEST_MATCH,
          use: {
            ...devices["Desktop Chrome"],
          },
        },
      ],
    },
  );
}

export function createE2EVisualPlaywrightConfig(
  options: E2EPlaywrightOptions,
): PlaywrightTestConfig {
  const baseURL = `http://127.0.0.1:${options.port}`;
  const readyPath = options.readyPath ?? "/";

  return createBasePlaywrightConfig(
    {
      testDir: options.testDir,
      webServerCommand: options.webServerCommand,
      webServerUrl: `${baseURL}${readyPath}`,
      webServerCwd: options.webServerCwd,
      reuseExistingServer: options.reuseExistingServer,
      env: { ...options.env, PORT: String(options.port) },
    },
    {
      retries: 0,
      reporter: process.env.GITHUB_ACTIONS === "true" ? "github" : "list",
      snapshotPathTemplate: VISUAL_SNAPSHOT_PATH_TEMPLATE,
      expect: {
        toHaveScreenshot: VISUAL_EXPECT_SCREENSHOT_DEFAULTS,
      },
      use: {
        baseURL,
        trace: "retain-on-failure",
      },
      projects: [
        {
          name: "visual",
          testMatch: VISUAL_TEST_MATCH,
          use: {
            ...VISUAL_CONTEXT_DEFAULTS,
          },
        },
      ],
    },
  );
}
