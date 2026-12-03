import { createE2EPlaywrightConfig } from "@openstudy/config/playwright";

export default createE2EPlaywrightConfig({
  port: 4100,
  webServerCommand: "bun ../web/.output/server/index.mjs",
  readyPath: "/",
  env: {
    HOST: "127.0.0.1",
    PORT: "4100",
  },
});
