import { openstudyMathJaxVitePlugin } from "@openstudy/config/vite-mathjax";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";
import { openStudyOfflineVitePlugin } from "./scripts/vite-offline";

export default defineConfig({
  server: {
    port: 3000,
  },
  plugins: [
    tailwindcss(),
    tanstackStart(),
    nitro({ preset: "bun" }),
    viteReact(),
    openstudyMathJaxVitePlugin({ resolveFrom: import.meta.url }),
    openStudyOfflineVitePlugin(),
  ],
});
