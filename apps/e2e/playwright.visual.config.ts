import {
  createE2EVisualPlaywrightConfig,
  resolvePlaywrightServerSettings,
} from "@openstudy/config/playwright";

export default createE2EVisualPlaywrightConfig({
  ...resolvePlaywrightServerSettings("PLAYWRIGHT_E2E_PORT", 4100),
  webServerCommand: "bun scripts/start-test-server.ts",
  readyPath: "/health/ready",
  env: { HOST: "127.0.0.1" },
});
