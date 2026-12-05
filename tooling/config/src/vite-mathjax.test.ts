import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  OPENSTUDY_MATHJAX_ASSET_PATH,
  OPENSTUDY_MATHJAX_OUTPUT_FILENAME,
  openstudyMathJaxVitePlugin,
  resolveMathJaxBundlePath,
} from "./vite-mathjax";

const WEB_RESOLVE_FROM = pathToFileURL(
  resolve(import.meta.dir, "../../../apps/web/vite.config.ts"),
).href;

describe("openstudyMathJaxVitePlugin", () => {
  test("resolves bundled mathjax es5/tex-svg-full.js with mhchem support", async () => {
    const bundlePath = resolveMathJaxBundlePath(WEB_RESOLVE_FROM);
    expect(bundlePath.endsWith("mathjax/es5/tex-svg-full.js")).toBe(true);

    const file = Bun.file(bundlePath);
    expect(await file.exists()).toBe(true);
    const content = await file.text();
    expect(content).toContain("MathJax");
    expect(content).toContain("mhchem");
  });

  test("dev middleware serves GET/HEAD for /mathjax/tex-svg-full.js and passes through other paths", () => {
    const plugin = openstudyMathJaxVitePlugin({ resolveFrom: WEB_RESOLVE_FROM });
    const handlers: Array<
      (
        req: { method?: string; url?: string },
        res: {
          statusCode: number;
          setHeader: (name: string, value: string) => void;
          end: (body?: Uint8Array | string) => void;
        },
        next: () => void,
      ) => void
    > = [];

    plugin.configureServer?.({
      middlewares: {
        use: (fn) => handlers.push(fn),
      },
    });
    expect(handlers).toHaveLength(1);
    const middleware = handlers[0];
    expect(middleware).toBeDefined();

    // Non-matching path delegates to next()
    let calledNext = false;
    middleware?.(
      { method: "GET", url: "/index.html" },
      { statusCode: 0, setHeader: () => {}, end: () => {} },
      () => {
        calledNext = true;
      },
    );
    expect(calledNext).toBe(true);

    // Matching GET request serves MathJax JS bytes
    const headers = new Map<string, string>();
    let endedBody: Uint8Array | string | undefined;
    let status = 0;
    let getCalledNext = false;
    middleware?.(
      { method: "GET", url: `${OPENSTUDY_MATHJAX_ASSET_PATH}?v=1` },
      {
        get statusCode() {
          return status;
        },
        set statusCode(val: number) {
          status = val;
        },
        setHeader: (k, v) => headers.set(k.toLowerCase(), v),
        end: (body) => {
          endedBody = body;
        },
      },
      () => {
        getCalledNext = true;
      },
    );
    expect(getCalledNext).toBe(false);
    expect(status).toBe(200);
    expect(headers.get("content-type")).toContain("javascript");
    expect(headers.get("cache-control")).toContain("immutable");
    expect(endedBody instanceof Uint8Array).toBe(true);
    expect((endedBody as Uint8Array).byteLength).toBeGreaterThan(1_000_000);

    // HEAD request sends empty body with Content-Length header
    const headHeaders = new Map<string, string>();
    let headBody: Uint8Array | string | undefined;
    let headStatus = 0;
    middleware?.(
      { method: "HEAD", url: OPENSTUDY_MATHJAX_ASSET_PATH },
      {
        get statusCode() {
          return headStatus;
        },
        set statusCode(val: number) {
          headStatus = val;
        },
        setHeader: (k, v) => headHeaders.set(k.toLowerCase(), v),
        end: (body) => {
          headBody = body;
        },
      },
      () => {},
    );
    expect(headStatus).toBe(200);
    expect(Number(headHeaders.get("content-length"))).toBeGreaterThan(1_000_000);
    expect(headBody).toBeUndefined();
  });

  test("generateBundle emits static asset ONLY for client builds and skips SSR/server builds", () => {
    const plugin = openstudyMathJaxVitePlugin({ resolveFrom: WEB_RESOLVE_FROM });
    const emitted: Array<{ type: string; fileName: string; source: Uint8Array }> = [];

    // Server / SSR environment should NOT emit MathJax into server bundle
    plugin.generateBundle?.call(
      {
        environment: { name: "ssr" },
        emitFile: (file) => {
          emitted.push(file);
          return file.fileName;
        },
      },
      {},
      {},
    );
    expect(emitted).toHaveLength(0);

    // Client environment MUST emit mathjax/tex-svg-full.js
    plugin.generateBundle?.call(
      {
        environment: { name: "client" },
        emitFile: (file) => {
          emitted.push(file);
          return file.fileName;
        },
      },
      {},
      {},
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.type).toBe("asset");
    expect(emitted[0]?.fileName).toBe(OPENSTUDY_MATHJAX_OUTPUT_FILENAME);
    expect(emitted[0]?.source.byteLength).toBeGreaterThan(1_000_000);
  });
});
