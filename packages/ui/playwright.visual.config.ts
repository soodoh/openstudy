import {
  createStoryGalleryVisualPlaywrightConfig,
  resolvePlaywrightServerSettings,
} from "@openstudy/config/playwright";

const server = resolvePlaywrightServerSettings("PLAYWRIGHT_GALLERY_PORT", 4173);

export default createStoryGalleryVisualPlaywrightConfig({
  ...server,
  webServerCommand: `bunx --bun vite --host 127.0.0.1 --port ${server.port} --strictPort`,
});
