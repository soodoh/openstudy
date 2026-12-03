import { createE2EPlaywrightConfig } from "@openstudy/config/playwright";

export default createE2EPlaywrightConfig({
  port: 4100,
  webServerCommand: "bun scripts/start-test-server.ts",
  readyPath: "/health/ready",
  env: {
    HOST: "127.0.0.1",
    PORT: "4100",
  },
});
