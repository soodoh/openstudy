import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { CARD_HOST_CSP } from "@openstudy/card-runtime";
import { OPENSTUDY_MATHJAX_OUTPUT_FILENAME } from "@openstudy/config/vite-mathjax";
import { type Plugin, transformWithOxc } from "vite";
import { OFFLINE_SHELL_QUERY } from "../src/offline/navigation";

const shellFilename = "offline-shell.html";
const workerFilename = "service-worker.js";
const offlineWorker = fileURLToPath(new URL("../src/offline/worker.ts", import.meta.url));

export function openStudyOfflineVitePlugin(): Plugin {
  return {
    name: "openstudy-offline-shell",
    apply: "build",
    enforce: "post",
    async generateBundle(_options, bundle) {
      if (this.environment.name !== "client") return;
      const entry = Object.values(bundle).find((file) => file.type === "chunk" && file.isEntry);
      const mathJax = bundle[OPENSTUDY_MATHJAX_OUTPUT_FILENAME];
      if (entry?.type !== "chunk" || mathJax?.type !== "asset") {
        this.error("Missing the offline client entry or self-hosted MathJax in production output.");
      }
      const styles = [...(entry.viteMetadata?.importedCss ?? [])]
        .map((file) => `<link rel="stylesheet" href="/${file}">`)
        .join("");
      const shell = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CARD_HOST_CSP}"><meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content"><meta name="theme-color" content="#1c2430"><title>OpenStudy offline</title><link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icons/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">${styles}</head><body class="min-h-screen bg-background text-foreground antialiased"><div id="offline-root"></div><script type="module" src="/${entry.fileName}"></script></body></html>`;
      const chunks = Object.keys(bundle).filter(
        (file) => file.startsWith("assets/") && !file.endsWith(".map"),
      );
      const paths = [shellFilename, OPENSTUDY_MATHJAX_OUTPUT_FILENAME, ...chunks]
        .sort()
        .map((file) => `/${file}`);
      const build = createHash("sha256")
        .update(JSON.stringify(paths))
        .update(shell)
        .update(mathJax.source)
        .digest("hex");
      this.emitFile({ type: "asset", fileName: shellFilename, source: shell });
      // The worker is transpiled, not bundled. Pass shared navigation configuration as data.
      const { code } = await transformWithOxc(await readFile(offlineWorker, "utf8"), offlineWorker);
      this.emitFile({
        type: "asset",
        fileName: workerFilename,
        source: `${code}
installOfflineWorker(${JSON.stringify(build)}, "/${shellFilename}", ${JSON.stringify(paths)}, ${JSON.stringify(OFFLINE_SHELL_QUERY)});
`,
      });
    },
  };
}
