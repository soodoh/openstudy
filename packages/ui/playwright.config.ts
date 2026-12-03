import { createStoryGalleryPlaywrightConfig } from "@openstudy/config/playwright";

export default createStoryGalleryPlaywrightConfig({
  port: 4173,
  webServerCommand: "bunx --bun vite --host 127.0.0.1 --port 4173 --strictPort",
});
