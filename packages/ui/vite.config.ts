import { openstudyMathJaxVitePlugin } from "@openstudy/config/vite-mathjax";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss(), react(), openstudyMathJaxVitePlugin({ resolveFrom: import.meta.url })],
  optimizeDeps: {
    entries: ["playwright/gallery/index.html", "src/**/*.story.{tsx,jsx}"],
  },
});
