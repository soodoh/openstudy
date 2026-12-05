import { afterEach, describe, expect, test } from "bun:test";
import {
  loadMathJaxBundleBlob,
  OPENSTUDY_MATHJAX_ASSET_PATH,
  resetMathJaxBundleCacheForTests,
} from "./mathjax";

describe("loadMathJaxBundleBlob", () => {
  afterEach(() => {
    resetMathJaxBundleCacheForTests();
  });

  test("fetches the self-hosted MathJax static asset lazily, wraps it as a JS Blob, and caches across cards", async () => {
    let calls = 0;
    const seenUrls: string[] = [];
    const seenCredentials: Array<RequestCredentials | undefined> = [];

    const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      seenUrls.push(typeof input === "string" ? input : input.toString());
      seenCredentials.push(init?.credentials);
      return new Response("window.MathJax = { version: '3.2.2' };", {
        status: 200,
        headers: { "content-type": "application/javascript; charset=utf-8" },
      });
    };

    const [blob1, blob2] = await Promise.all([
      loadMathJaxBundleBlob({ fetchImpl: mockFetch }),
      loadMathJaxBundleBlob({ fetchImpl: mockFetch }),
    ]);

    expect(calls).toBe(1);
    expect(seenUrls).toEqual([OPENSTUDY_MATHJAX_ASSET_PATH]);
    expect(seenCredentials).toEqual(["same-origin"]);
    expect(blob1).toBe(blob2);
    expect(blob1.type).toContain("javascript");
    expect(await blob1.text()).toContain("MathJax");
  });

  test("evicts failed fetch from cache so subsequent math-bearing cards can retry", async () => {
    let calls = 0;
    const mockFetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("Service unavailable", { status: 503 });
      }
      return new Response("/* ok */", {
        status: 200,
        headers: { "content-type": "application/javascript" },
      });
    };

    await expect(
      loadMathJaxBundleBlob({ assetUrl: "/mathjax/retry-test.js", fetchImpl: mockFetch }),
    ).rejects.toThrow(/503/);

    const recovered = await loadMathJaxBundleBlob({
      assetUrl: "/mathjax/retry-test.js",
      fetchImpl: mockFetch,
    });
    expect(calls).toBe(2);
    expect(await recovered.text()).toBe("/* ok */");
  });
});
