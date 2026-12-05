export const OPENSTUDY_MATHJAX_ASSET_PATH = "/mathjax/tex-svg-full.js";

export type MathJaxFetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface LoadMathJaxBundleOptions {
  /**
   * Optional override for the self-hosted MathJax static asset URL.
   * Defaults to `/mathjax/tex-svg-full.js`.
   */
  readonly assetUrl?: string;
  /**
   * Optional custom `fetch` implementation for testing.
   */
  readonly fetchImpl?: MathJaxFetchLike;
}

const bundleBlobCache = new Map<string, Promise<Blob>>();

/**
 * Lazily fetches the self-hosted MathJax SVG + `mhchem` static asset as a `Blob`
 * for `MessageChannel` transfer into opaque `srcdoc` card iframes (ADR-0010).
 *
 * Caches the in-flight/resolved `Blob` promise per URL across cards in the same host session
 * and evicts failed attempts so subsequent math-bearing cards can retry cleanly.
 */
export function loadMathJaxBundleBlob(options: LoadMathJaxBundleOptions = {}): Promise<Blob> {
  const assetUrl = options.assetUrl ?? OPENSTUDY_MATHJAX_ASSET_PATH;
  const cached = bundleBlobCache.get(assetUrl);
  if (cached) {
    return cached;
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const loadPromise = (async () => {
    const response = await fetchFn(assetUrl, { credentials: "same-origin" });
    if (!response.ok) {
      throw new Error(
        `Failed to load self-hosted MathJax bundle from "${assetUrl}" (HTTP ${response.status}).`,
      );
    }
    const rawBlob = await response.blob();
    if (rawBlob.type.toLowerCase().includes("javascript")) {
      return rawBlob;
    }
    return new Blob([rawBlob], { type: "application/javascript; charset=utf-8" });
  })().catch((error: unknown) => {
    bundleBlobCache.delete(assetUrl);
    throw error;
  });

  bundleBlobCache.set(assetUrl, loadPromise);
  return loadPromise;
}

export function resetMathJaxBundleCacheForTests(): void {
  bundleBlobCache.clear();
}
