import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

export const OPENSTUDY_MATHJAX_OUTPUT_FILENAME = "mathjax/tex-svg-full.js";
export const OPENSTUDY_MATHJAX_ASSET_PATH = `/${OPENSTUDY_MATHJAX_OUTPUT_FILENAME}`;
const MATHJAX_PACKAGE_SPECIFIER = "mathjax/es5/tex-svg-full.js";

export interface OpenStudyMathJaxVitePluginOptions {
  /**
   * File URL (typically `import.meta.url`) of the consumer `vite.config.ts`
   * used to resolve `mathjax/es5/tex-svg-full.js` from its workspace dependencies.
   */
  readonly resolveFrom: string;
}

interface MinimalConnectReq {
  method?: string;
  url?: string;
}

interface MinimalConnectRes {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(body?: Uint8Array | string): void;
}

interface MinimalViteDevServer {
  middlewares: {
    use(fn: (req: MinimalConnectReq, res: MinimalConnectRes, next: () => void) => void): void;
  };
}

interface MinimalRollupPluginContext {
  environment?: { name?: string };
  emitFile(asset: { type: "asset"; fileName: string; source: Uint8Array }): string;
}

export interface OpenStudyMathJaxVitePlugin {
  readonly name: string;
  configureServer?(server: MinimalViteDevServer): void;
  generateBundle?(
    this: MinimalRollupPluginContext,
    outputOptions: Record<string, unknown>,
    bundle: Record<string, unknown>,
  ): void;
}

/**
 * Resolves the self-hosted MathJax v3 SVG + mhchem single-file bundle from `node_modules`.
 */
export function resolveMathJaxBundlePath(resolveFrom: string): string {
  const req = createRequire(resolveFrom);
  return req.resolve(MATHJAX_PACKAGE_SPECIFIER);
}

/**
 * Vite plugin that serves the self-hosted MathJax SVG + mhchem bundle at
 * `/mathjax/tex-svg-full.js` in dev/preview servers and emits it as a static
 * client asset into production builds (`.output/public/mathjax/tex-svg-full.js`
 * for Nitro Bun / Docker).
 */
export function openstudyMathJaxVitePlugin(
  options: OpenStudyMathJaxVitePluginOptions,
): OpenStudyMathJaxVitePlugin {
  const bundlePath = resolveMathJaxBundlePath(options.resolveFrom);
  let cachedBytes: Uint8Array | null = null;

  const getBundleBytes = (): Uint8Array => {
    if (!cachedBytes) {
      cachedBytes = new Uint8Array(readFileSync(bundlePath));
    }
    return cachedBytes;
  };

  return {
    name: "openstudy-self-hosted-mathjax",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const method = (req.method ?? "GET").toUpperCase();
        if (method !== "GET" && method !== "HEAD") {
          next();
          return;
        }
        const rawUrl = req.url ?? "";
        const pathname = rawUrl.split("?")[0] ?? "";
        if (pathname !== OPENSTUDY_MATHJAX_ASSET_PATH) {
          next();
          return;
        }

        const bytes = getBundleBytes();
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
        res.setHeader("Content-Length", String(bytes.byteLength));
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        if (method === "HEAD") {
          res.end();
        } else {
          res.end(bytes);
        }
      });
    },
    generateBundle() {
      const envName = this.environment?.name;
      if (envName !== undefined && envName !== "client") {
        return;
      }
      this.emitFile({
        type: "asset",
        fileName: OPENSTUDY_MATHJAX_OUTPUT_FILENAME,
        source: getBundleBytes(),
      });
    },
  };
}
