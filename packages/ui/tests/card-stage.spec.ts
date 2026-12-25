import {
  createTestPngBytes,
  createTestTrueTypeFontBytes,
} from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";

function getGalleryOrigin(baseURL: string | undefined): string {
  if (!baseURL) throw new Error("The story gallery requires a Playwright baseURL.");
  return new URL(baseURL).origin;
}

function isExternalRequest(url: string, galleryOrigin: string): boolean {
  return (
    !url.startsWith(`${galleryOrigin}/`) &&
    !url.startsWith("about:") &&
    !url.startsWith("blob:") &&
    !url.startsWith("data:")
  );
}

function trackPolicyViolations(page: import("@playwright/test").Page): string[] {
  const violations: string[] = [];
  page.on("console", (message) => {
    const text = message.text();
    if (
      text.includes("Permissions policy violation") ||
      text.includes("focus-without-user-activation")
    ) {
      violations.push(text);
    }
  });
  return violations;
}

test.describe("CardStage universal opaque-iframe sandbox", () => {
  test("renders all 4 Standard built-in Note Types with strict Front/Back separation and Type-in diff grading", async ({
    mount,
    page,
  }) => {
    const policyViolations = trackPolicyViolations(page);
    const component = await mount("components/card-stage/StandardNoteTypes");

    // 1. Basic card
    const iframe = component.locator("iframe");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    await expect(iframe).toHaveAttribute("title", "Card front");

    const frame = component.frameLocator("iframe");
    await expect(frame.locator("#qa")).toContainText("Capital of Japan");
    // Back-only content must NOT exist in iframe before reveal
    await expect(frame.locator("#qa")).not.toContainText("Tokyo");

    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("#qa")).toContainText("Tokyo");
    await expect(frame.locator("hr#answer")).toBeVisible();

    // 2. Basic (and reversed card) — Card 1 and Card 2 render distinctly
    await component.getByRole("button", { name: "Basic Reversed" }).click();
    await expect(component.getByTestId("card-count")).toHaveText("2 cards");
    await expect(frame.locator("#qa")).toContainText("犬");
    await component.getByRole("button", { name: "Next Card" }).click();
    await expect(frame.locator("#qa")).toContainText("dog");

    // 3. Basic (optional reversed card) — toggle Add Reverse changes active card count
    await component.getByRole("button", { name: "Optional Reversed" }).click();
    await expect(component.getByTestId("card-count")).toHaveText("1 cards");
    await component.getByRole("checkbox", { name: "Add Reverse" }).check();
    await expect(component.getByTestId("card-count")).toHaveText("2 cards");
    await component.getByRole("button", { name: "Next Card" }).click();
    await expect(frame.locator("#qa")).toContainText("cat");

    // 4. Basic (type in the answer) — Front hides expected answer, focuses input via host delegation, Enter submits and renders colored diff
    await component.getByRole("button", { name: "Type-in" }).click();
    await expect(frame.locator("input#typeans")).toBeVisible();
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("typeans");
    await expect(iframe).toHaveAttribute("data-frame-focused", "true");
    // Verify expected answer "Paris" is NOT leaked anywhere in the front iframe DOM/HTML
    const frontBodyHtml = await frame.locator("body").innerHTML();
    expect(frontBodyHtml).not.toContain("Paris");

    await frame.locator("input#typeans").fill("Parix");
    await expect(component.getByTestId("typed-value")).toHaveText("Parix");
    await frame.locator("input#typeans").press("Enter");

    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(component.getByTestId("grade-outcome")).toHaveText("mismatch");
    await expect(frame.locator("code#typeans .typeGood").first()).toHaveText("Pari");
    await expect(frame.locator("code#typeans .typeBad").first()).toHaveText("x");
    await expect(frame.locator("code#typeans .typeMissed").last()).toHaveText("s");
    expect(policyViolations).toEqual([]);
  });

  test("transitions Front -> Back inside one iframe preserving window & ephemeral sessionStorage, executing back scripts, scrolling to #answer, and isolating across cards", async ({
    mount,
  }) => {
    const component = await mount("components/card-stage/SameIframeTransition");
    const frame = component.frameLocator("iframe");

    await expect(frame.locator("#front-ready")).toHaveText("front-script-ran");

    await component.getByRole("button", { name: "Show Answer" }).click();

    // Back script executed and read both window property and ephemeral sessionStorage from Front
    await expect(frame.locator("#back-state-output")).toHaveText("win=preserved-front|ss=front-42");

    // #answer auto-scrolled inside the capped-height iframe
    await expect
      .poll(async () => frame.locator("html").evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);

    // Switching to Card 2 mounts a brand-new srcdoc iframe with zero leaked window/sessionStorage
    await component.getByRole("button", { name: "Switch to Card 2" }).click();
    await expect(frame.locator("#card2-isolation")).toHaveText("win=none|ss=none");
  });

  test("dynamically resizes via ResizeObserver when hint expands and syncs .nightMode + theme tokens live", async ({
    mount,
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    const component = await mount("components/card-stage/ResizeAndTheme");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    await expect(frame.locator("button.hint")).toBeVisible();
    await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);

    const initialHeight = Number(await iframe.getAttribute("data-content-height"));
    expect(initialHeight).toBeGreaterThan(0);

    // Clicking hint reveals multi-line content and triggers ResizeObserver height increase
    await frame.locator("button.hint").click();
    await expect(frame.locator("[data-openstudy-hint-content]")).toBeVisible();
    await expect
      .poll(async () => Number(await iframe.getAttribute("data-content-height")))
      .toBeGreaterThan(initialHeight + 40);

    // Switching host theme to Dark syncs .nightMode and CSS tokens live without remounting
    await component.getByRole("radio", { name: "Dark" }).click();
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);
    // Hint stays revealed, proving the iframe was NOT remounted on theme change
    await expect(frame.locator("[data-openstudy-hint-content]")).toBeVisible();
  });

  test("forwards validated external links and study shortcuts outside inputs while suppressing shortcuts inside inputs", async ({
    mount,
  }) => {
    const component = await mount("components/card-stage/LinksAndShortcuts");
    const frame = component.frameLocator("iframe");

    await expect(frame.locator("#qa")).toContainText("Shortcut and Link Test");

    // Valid https link forwards to host callback
    await frame.locator("a#valid-link").click();
    await expect(component.getByTestId("opened-link")).toHaveText(
      "https://openstudy.example/guide",
    );

    // Invalid javascript: link is blocked by host validator
    await frame.locator("a#bad-link").click();
    await expect(component.getByTestId("blocked-link")).toHaveText("javascript:alert(1)");
    await expect(component.getByTestId("opened-link")).toHaveText(
      "https://openstudy.example/guide",
    );

    // An in-Card fragment link stays inside the Card instead of navigating the frame
    await frame.locator("a#anchor-link").click();
    await expect(frame.locator("#anchor-target")).toBeInViewport();
    await expect(frame.locator("#shortcut-target")).toHaveText("Shortcut and Link Test");
    await expect(component.getByTestId("opened-link")).toHaveText(
      "https://openstudy.example/guide",
    );

    // Clicking card body and pressing "2" forwards shortcut to host
    await frame.locator("#shortcut-target").click();
    await frame.locator("#shortcut-target").press("2");
    await expect(component.getByTestId("last-shortcut")).toHaveText("2");

    // Focusing #typeans input and pressing "3" must NOT forward study shortcut
    await frame.locator("input#typeans").click();
    await frame.locator("input#typeans").press("3");
    await expect(component.getByTestId("last-shortcut")).toHaveText("2");
    await expect(frame.locator("input#typeans")).toHaveValue("3");
  });

  test("isolates malicious template scripts from host DOM, cookies, localStorage, popups, and network exfiltration", async ({
    baseURL,
    mount,
    page,
  }) => {
    const exfilResponses: string[] = [];
    const exfilFailures: Array<{ url: string; errorText: string }> = [];
    page.on("response", (res) => {
      if (res.url().includes("exfil-")) {
        exfilResponses.push(res.url());
      }
    });
    page.on("requestfailed", (req) => {
      if (req.url().includes("exfil-")) {
        exfilFailures.push({
          url: req.url(),
          errorText: req.failure()?.errorText ?? "",
        });
      }
    });

    // Seed host secrets before mounting malicious card (cookie + localStorage on gallery origin)
    await page.context().addCookies([
      {
        name: "host_secret",
        value: "supersecret",
        url: getGalleryOrigin(baseURL),
      },
    ]);
    await page.addInitScript(() => {
      try {
        window.localStorage.setItem("host_token", "secret-local-token");
      } catch {
        // Ignore inside opaque srcdoc subframes where localStorage is blocked
      }
    });

    const component = await mount("components/card-stage/SecurityIsolation");
    const iframe = component.locator("iframe");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");

    const frame = component.frameLocator("iframe");
    await expect(frame.locator("#probe-done")).toHaveText("done");

    const resultsText = await frame.locator("#probe-results").textContent();
    const results = JSON.parse(resultsText ?? "{}") as {
      origin: string;
      parentDom: string;
      cookie: string;
      localStorage: string;
      fetch: string;
      xhr: string;
      img: string;
      popup: string;
      cspViolations: string[];
    };

    expect(results.origin).toBe("null");
    expect(results.parentDom).toBe("blocked");
    expect(results.cookie).toBe("blocked");
    expect(results.localStorage).toBe("blocked");
    expect(results.fetch).toBe("blocked");
    expect(results.xhr).toBe("blocked");
    expect(results.img).toBe("blocked");
    expect(results.popup).toBe("blocked");
    expect(results.cspViolations).toContain("connect-src");
    expect(results.cspViolations).toContain("img-src");

    // Zero exfiltration requests ever reach the server
    expect(exfilResponses).toEqual([]);
    for (const failure of exfilFailures) {
      expect(failure.errorText.toLowerCase()).toContain("csp");
    }

    // Host secret DOM remains intact and unmutated
    await expect(component.getByTestId("host-secret")).toHaveText("HOST_ONLY_SECRET");
  });

  test("a Card script cannot open a link or navigate its own frame", {
    tag: "@cross-browser",
  }, async ({ mount, page }) => {
    const exfilRequests: string[] = [];
    await page.route("**/exfil-*", async (route) => {
      exfilRequests.push(route.request().url());
      await route.fulfill({ status: 204 });
    });
    const navigating = page.waitForEvent("console", {
      predicate: (message) => message.text() === "openstudy-nav-probe:navigating",
    });

    const component = await mount("components/card-stage/HostileNavigation");
    await navigating;
    // A refused navigation changes nothing observable, so give the 100 ms and 300 ms
    // attempts time to have produced a request.
    await page.waitForTimeout(1_000);

    expect(exfilRequests).toEqual([]);
    await expect(component.getByTestId("opened-link")).toHaveText("");
  });

  test("renders openstudy-media:// image and custom template font via allowedMediaOrigin, blocks external third-party URLs via CSP, and refreshes signed URLs in-place without remounting", async ({
    mount,
    page,
  }) => {
    const pngBytes = createTestPngBytes(4, 4);
    const fontBytes = createTestTrueTypeFontBytes("OpenStudyCardFont");
    const requestedMediaUrls: string[] = [];
    const externalRequests: string[] = [];

    await page.route("**/api/media/*", async (route) => {
      const url = route.request().url();
      requestedMediaUrls.push(url);
      if (url.includes("/api/media/img-1")) {
        await route.fulfill({
          status: 200,
          contentType: "image/png",
          headers: {
            "cache-control": "private, max-age=300",
            "cross-origin-resource-policy": "cross-origin",
            "access-control-allow-origin": "*",
          },
          body: pngBytes,
        });
        return;
      }
      if (url.includes("/api/media/font-1")) {
        await route.fulfill({
          status: 200,
          contentType: "font/ttf",
          headers: {
            "cache-control": "private, max-age=300",
            "cross-origin-resource-policy": "cross-origin",
            "access-control-allow-origin": "*",
          },
          body: fontBytes,
        });
        return;
      }
      await route.fulfill({ status: 404, body: "Not found" });
    });

    await page.route("https://external-blocked.example/**", async (route) => {
      externalRequests.push(route.request().url());
      await route.abort();
    });

    const component = await mount("components/card-stage/MediaAndCsp");
    const iframe = component.locator("iframe");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");

    const frame = component.frameLocator("iframe");
    await expect(frame.locator("#media-state-marker")).toHaveText("mount-count=1");

    // Local Media Asset image loads cleanly inside the opaque-origin iframe
    await expect
      .poll(async () =>
        frame.locator("#local-media-img").evaluate((el) => {
          const img = el as HTMLImageElement;
          return {
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            naturalHeight: img.naturalHeight,
          };
        }),
      )
      .toEqual({ complete: true, naturalWidth: 4, naturalHeight: 4 });

    // Custom template font loads cleanly inside the opaque-origin iframe via @font-face
    await expect
      .poll(async () =>
        frame.locator("#media-font-sample").evaluate(async () => {
          await document.fonts.ready;
          const matches = Array.from(document.fonts).filter(
            (f) => f.family.replace(/['"]/g, "") === "OpenStudyCardFont",
          );
          return matches.some((f) => f.status === "loaded");
        }),
      )
      .toBe(true);

    // External third-party image is blocked by CSP and never reaches the external host
    await expect(frame.locator("#csp-violation-log")).toContainText("img-src");
    const externalImgSize = await frame.locator("#external-blocked-img").evaluate((el) => {
      const img = el as HTMLImageElement;
      return { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight };
    });
    expect(externalImgSize).toEqual({ naturalWidth: 0, naturalHeight: 0 });
    expect(externalRequests).toEqual([]);

    // Refreshing signed capability URLs updates DOM/CSS in-place WITHOUT remounting or re-running scripts!
    await component.getByRole("button", { name: "Refresh Signed URLs" }).click();
    await expect(component.getByTestId("media-url-gen")).toHaveText("2");

    await expect
      .poll(async () => frame.locator("#local-media-img").getAttribute("src"))
      .toContain("sig=gen-2");
    await expect
      .poll(async () => frame.locator("#openstudy-template-css").textContent())
      .toContain("sig=gen-2");

    // Mount count stayed at 1 -> iframe was NOT remounted and scripts were NOT re-run
    await expect(frame.locator("#media-state-marker")).toHaveText("mount-count=1");
    expect(requestedMediaUrls.some((u) => u.includes("sig=gen-2"))).toBe(true);
  });

  test("renders type:cloze: with strict front answer separation and ci:/nc: character-level grading", async ({
    mount,
    page,
  }) => {
    const policyViolations = trackPolicyViolations(page);
    const component = await mount("components/card-stage/ClozeAndTypedCloze");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    await expect(component.getByTestId("cloze-card-count")).toHaveText("2 cards");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa .cloze")).toHaveText("[coffee]");
    await expect(frame.locator("input#typeans")).toBeVisible();
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("typeans");
    await expect(iframe).toHaveAttribute("data-frame-focused", "true");

    // Expected cloze answer strictly absent from front iframe HTML
    const frontHtml = await frame.locator("body").innerHTML();
    expect(frontHtml).not.toContain("Café");

    // Submit accent/case-folded answer -> passes with .typeGood
    await frame.locator("input#typeans").fill("cafe");
    await frame.locator("input#typeans").press("Enter");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(component.getByTestId("cloze-grade-outcome")).toHaveText("passed");
    await expect(frame.locator("#qa .cloze")).toHaveText("Café");
    await expect(frame.locator("code#typeans .typeGood").first()).toContainText("cafe");

    // Next Cloze Card (c2) -> submit misspelled answer -> character-level diff
    await component.getByRole("button", { name: "Next Cloze Card" }).click();
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa .cloze")).toHaveText("[...]");
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("typeans");
    await expect(iframe).toHaveAttribute("data-frame-focused", "true");
    await frame.locator("input#typeans").fill("Sao Paulx");
    await frame.locator("input#typeans").press("Enter");
    await expect(component.getByTestId("cloze-grade-outcome")).toHaveText("mismatch");
    await expect(frame.locator("code#typeans .typeBad").first()).toHaveText("x");
    await expect(frame.locator("code#typeans .typeMissed").last()).toHaveText("o");
    expect(policyViolations).toEqual([]);
  });

  test("renders inline, display, AMS, and mhchem MathJax SVGs via lazy MessageChannel Blob transfer with Light/Dark currentColor, ResizeObserver height updates, currency immunity, and zero external requests", async ({
    baseURL,
    mount,
    page,
  }) => {
    const galleryOrigin = getGalleryOrigin(baseURL);
    const externalRequests: string[] = [];
    const mathjaxRequests: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      if (url.includes("/mathjax/")) {
        mathjaxRequests.push(url);
      }
      if (isExternalRequest(url, galleryOrigin)) externalRequests.push(url);
    });

    await page.emulateMedia({ colorScheme: "light" });
    const component = await mount("components/card-stage/MathJaxRenderingAndTheme");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    // Wait for MathJax SVG typesetting to complete inside the opaque srcdoc iframe
    await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });

    // Self-hosted MathJax script was minted as an opaque-origin blob:null/... URL
    const blobScriptSrc = await frame.locator("script[data-openstudy-mathjax]").getAttribute("src");
    expect(blobScriptSrc).toBeTruthy();
    expect(blobScriptSrc?.startsWith("blob:null/")).toBe(true);

    // Inline \(E=mc^2\), 2 mhchem expressions, display integral, and AMS align = 5 SVGs
    const svgs = frame.locator('#qa mjx-container[jax="SVG"] > svg');
    await expect(svgs).toHaveCount(5);

    // Verify rendered SVGs have real geometry (non-zero bounding box) and inherit currentColor
    const lightMetrics = await svgs.first().evaluate((svg) => {
      const rect = svg.getBoundingClientRect();
      const g = svg.querySelector("g[fill='currentColor'], g[stroke='currentColor']");
      return {
        width: rect.width,
        height: rect.height,
        color: window.getComputedStyle(svg).color,
        usesCurrentColor: g !== null,
      };
    });
    expect(lightMetrics.width).toBeGreaterThan(10);
    expect(lightMetrics.height).toBeGreaterThan(8);
    expect(lightMetrics.usesCurrentColor).toBe(true);

    // Currency strings ($5 and $10 or $$100) must remain plain text and NEVER become math
    await expect(frame.locator("#qa")).toContainText("currency $5 and $10 or $$100.");
    const rawMathCount = await frame
      .locator("#qa")
      .evaluate(
        (el) => el.textContent?.includes("\\ce{") || el.textContent?.includes("\\begin{align}"),
      );
    expect(rawMathCount).toBe(false);

    // ResizeObserver / post-typeset height updated upward to fit multi-line AMS align + 5-row vector
    await expect
      .poll(async () => {
        const initial = Number(await component.getByTestId("math-initial-height").textContent());
        const latest = Number(await component.getByTestId("math-latest-height").textContent());
        return { initial, latest, grew: latest > initial + 40 };
      })
      .toMatchObject({ grew: true });
    expect(Number(await iframe.getAttribute("data-content-height"))).toBeGreaterThan(220);

    // Toggle Light -> Dark live without remounting; SVG currentColor updates automatically
    await component.getByRole("radio", { name: "Dark" }).click();
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);
    const darkColor = await svgs.first().evaluate((svg) => window.getComputedStyle(svg).color);
    expect(darkColor).not.toBe(lightMetrics.color);

    // Reveal Back inside the same iframe: new mhchem equation typesets WITHOUT re-injecting MathJax
    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(frame.locator("script[data-openstudy-mathjax]")).toHaveCount(1);
    await expect(svgs).toHaveCount(6);

    // Zero external third-party CDN requests
    expect(externalRequests).toEqual([]);
    // Host cached the self-hosted bundle so at most 1 fetch occurred in this gallery page
    expect(mathjaxRequests.length).toBeLessThanOrEqual(1);

    // Unmount triggers clean teardown
    await component.getByRole("button", { name: "Toggle Mount" }).click();
    await expect(component.getByTestId("math-unmounted")).toHaveText("unmounted");
  });

  test("skips MathJax injection completely on non-math cards and lazy-loads only when a math-bearing Back is revealed", async ({
    baseURL,
    mount,
    page,
  }) => {
    const galleryOrigin = getGalleryOrigin(baseURL);
    const externalRequests: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      if (isExternalRequest(url, galleryOrigin)) externalRequests.push(url);
    });

    const component = await mount("components/card-stage/MathJaxLazyNonMathVsBackOnly");
    const frame = component.frameLocator("iframe");

    // 1. Plain non-math card (even with currency $5, $10, $$100) must NOT inject or execute MathJax
    await expect(frame.locator("#qa")).toContainText("Plain text card: costs $5 and $10 or $$100.");
    await expect(frame.locator("script[data-openstudy-mathjax]")).toHaveCount(0);
    const plainHasMathJax = await frame
      .locator("body")
      .evaluate(() => typeof (window as unknown as { MathJax?: unknown }).MathJax);
    expect(plainHasMathJax).toBe("undefined");

    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(frame.locator("#qa")).toContainText("Still plain text: $15 total.");
    await expect(frame.locator("script[data-openstudy-mathjax]")).toHaveCount(0);
    expect(
      await frame
        .locator("body")
        .evaluate(() => typeof (window as unknown as { MathJax?: unknown }).MathJax),
    ).toBe("undefined");

    // 2. Math-on-back-only card: Front skips MathJax, Back lazily transfers Blob and typesets SVG
    await component.getByRole("button", { name: "Math On Back Only" }).click();
    await expect(frame.locator("#qa")).toContainText("Question without math");
    await expect(frame.locator("script[data-openstudy-mathjax]")).toHaveCount(0);
    expect(
      await frame
        .locator("body")
        .evaluate(() => typeof (window as unknown as { MathJax?: unknown }).MathJax),
    ).toBe("undefined");

    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });
    await expect(frame.locator("script[data-openstudy-mathjax]")).toHaveCount(1);
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(1);

    expect(externalRequests).toEqual([]);
  });

  test("transitions html[data-openstudy-mathjax] cleanly across non-math (absent), math Front (loading->ready), math Back re-typeset (loading->ready before side flip), and non-math face clear", async ({
    mount,
  }) => {
    const component = await mount("components/card-stage/MathJaxLifecycleTransitions");
    const frame = component.frameLocator("iframe");
    const html = frame.locator("html");

    // 1. Initial non-math Front: data-openstudy-mathjax must be absent
    await expect(frame.locator("#qa")).toContainText("Plain front without math ($5)");
    await expect(html).toHaveAttribute("data-openstudy-side", "front");
    expect(await html.getAttribute("data-openstudy-mathjax")).toBeNull();

    // Record every synchronous data-openstudy-mathjax / data-openstudy-side attribute transition
    await html.evaluate(() => {
      const log: Array<{
        attr: string | null;
        side: string | null;
        mathjax: string | null;
      }> = [];
      (window as unknown as { __mathLifecycleLog: typeof log }).__mathLifecycleLog = log;
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          log.push({
            attr: record.attributeName,
            side: document.documentElement.getAttribute("data-openstudy-side"),
            mathjax: document.documentElement.getAttribute("data-openstudy-mathjax"),
          });
        }
      });
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-openstudy-mathjax", "data-openstudy-side"],
      });
    });

    // 2. Same-iframe transition to math Front: loading -> ready
    await component.getByRole("button", { name: "Math Front" }).click();
    await expect(html).toHaveAttribute("data-openstudy-mathjax", "ready", { timeout: 15_000 });
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(1);

    // 3. Same-iframe transition to math Back: renderHtml synchronously marks "loading" BEFORE
    //    onPortMessage flips data-openstudy-side to "back", then transitions to "ready"
    await component.getByRole("button", { name: "Math Back" }).click();
    await expect(html).toHaveAttribute("data-openstudy-side", "back");
    await expect(html).toHaveAttribute("data-openstudy-mathjax", "ready", { timeout: 15_000 });
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(2);

    const logAfterMathBack = await html.evaluate(
      () =>
        (
          window as unknown as {
            __mathLifecycleLog: Array<{
              attr: string | null;
              side: string | null;
              mathjax: string | null;
            }>;
          }
        ).__mathLifecycleLog,
    );
    const backSideFlipIndex = logAfterMathBack.findIndex(
      (entry) => entry.attr === "data-openstudy-side" && entry.side === "back",
    );
    expect(backSideFlipIndex).toBeGreaterThan(-1);
    const backSideFlip = logAfterMathBack[backSideFlipIndex];
    // Ordering invariant: when data-openstudy-side flipped to "back", mathjax was ALREADY "loading"
    // (never stale "ready" from Front).
    expect(backSideFlip?.mathjax).toBe("loading");
    const backReadyAfterFlip = logAfterMathBack
      .slice(backSideFlipIndex + 1)
      .some((entry) => entry.attr === "data-openstudy-mathjax" && entry.mathjax === "ready");
    expect(backReadyAfterFlip).toBe(true);

    // 4. Same-iframe transition to a non-math face: clears data-openstudy-mathjax completely
    await component.getByRole("button", { name: "Plain Back" }).click();
    await expect(frame.locator("#qa")).toContainText("Plain back without math");
    await expect.poll(async () => html.getAttribute("data-openstudy-mathjax")).toBeNull();
  });

  test("renders Cloze deletions nested inside inline, mhchem, AMS, and wrapped MathJax expressions accurately on Front and Back", async ({
    baseURL,
    mount,
    page,
  }) => {
    const galleryOrigin = getGalleryOrigin(baseURL);
    const externalRequests: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      if (isExternalRequest(url, galleryOrigin)) externalRequests.push(url);
    });

    const component = await mount("components/card-stage/ClozeInsideMathJax");
    const frame = component.frameLocator("iframe");

    await expect(component.getByTestId("cloze-math-card-count")).toHaveText("4 cards");
    await expect(component.getByTestId("cloze-math-active-key")).toHaveText("c1");

    // Card c1 Front: inline \frac{1}{[denom]} plus 3 other active expressions -> 4 SVGs, zero \sqrt{2} leak
    await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(4);
    const c1FrontHtml = await frame.locator("#qa").innerHTML();
    expect(c1FrontHtml).not.toContain("sqrt");

    // Card c1 Back: reveals \frac{1}{\sqrt{2}} as SVG
    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(4);
    await expect(frame.locator("#qa")).toContainText("Cloze + MathJax verification");

    // Card c2 Front/Back: Cloze inside display mhchem \[ \ce{2H_{2} + O_{2} -> [product]} \]
    await component.getByRole("button", { name: "Next Cloze Card" }).click();
    await expect(component.getByTestId("cloze-math-active-key")).toHaveText("c2");
    await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(4);
    const c2FrontText = await frame.locator("#qa").innerHTML();
    expect(c2FrontText).not.toContain("2H_{2}O");
    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(4);

    // Card c3 Front/Back: Cloze inside standalone AMS \begin{align}
    await component.getByRole("button", { name: "Next Cloze Card" }).click();
    await expect(component.getByTestId("cloze-math-active-key")).toHaveText("c3");
    await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(4);
    const c3FrontText = await frame.locator("#qa").innerHTML();
    expect(c3FrontText).not.toContain("2a");
    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(4);

    // Card c4 Front/Back: Cloze wrapping MathJax ({{c4::\(\ce{H_{2}O}\)::formula}})
    await component.getByRole("button", { name: "Next Cloze Card" }).click();
    await expect(component.getByTestId("cloze-math-active-key")).toHaveText("c4");
    await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });
    await expect(frame.locator("#qa .cloze")).toHaveText("[formula]");
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(3);
    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(frame.locator('#qa .cloze mjx-container[jax="SVG"] > svg')).toHaveCount(1);
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(4);

    expect(externalRequests).toEqual([]);
  });

  test("delegates autoFocusTypeInput on mount and front updates without Permissions Policy errors or stealing dialog focus", async ({
    mount,
    page,
  }) => {
    const policyViolations = trackPolicyViolations(page);
    const component = await mount("components/card-stage/TypeInFocusDelegation");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    const expectTypeInputFocused = async () => {
      await expect
        .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
        .toBe(true);
      await expect
        .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
        .toBe("typeans");
      await expect(iframe).toHaveAttribute("data-frame-focused", "true");
    };

    // Initial mount with no user activation focuses #typeans via host delegation
    await expect(frame.locator("#qa")).toContainText("Type prompt 1");
    await expectTypeInputFocused();

    // Returning from Back to Front re-focuses #typeans via host delegation
    await component.getByRole("button", { name: "Show Back" }).click();
    await expect(iframe).toHaveAttribute("title", "Card back");
    await component.getByRole("button", { name: "Show Front" }).click();
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expectTypeInputFocused();

    // Updating frontHtml while on Front re-focuses #typeans via host delegation
    await component.getByRole("button", { name: "Update Front" }).click();
    await expect(frame.locator("#qa")).toContainText("Type prompt 2");
    await expectTypeInputFocused();

    // With an open dialog, remounting and updating Front must not steal focus from the dialog
    await component.getByRole("button", { name: "Show Back" }).click();
    await expect(iframe).toHaveAttribute("title", "Card back");
    await component.getByRole("button", { name: "Open Dialog" }).click();
    const dialog = component.getByRole("dialog", { name: "Test dialog" });
    await expect(dialog).toBeVisible();

    const dialogShowFront = dialog.getByRole("button", { name: "Dialog Show Front" });
    await dialogShowFront.click();
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(dialogShowFront).toBeFocused();

    const dialogUpdateFront = dialog.getByRole("button", { name: "Dialog Update Front" });
    await dialogUpdateFront.click();
    await expect(frame.locator("#qa")).toContainText("Type prompt 3");
    await expect(dialogUpdateFront).toBeFocused();

    const dialogRemount = dialog.getByRole("button", { name: "Dialog Remount Card" });
    await dialogRemount.click();
    await expect(frame.locator("#qa")).toContainText("Type prompt 3");
    // Give the iframe handshake + mounted message a moment to confirm focus is never stolen
    await page.waitForTimeout(250);
    await expect(dialogRemount).toBeFocused();

    expect(policyViolations).toEqual([]);
  });
});

test.describe("CardStage offline Media Asset Blobs", () => {
  test("mints transferred Blobs inside the opaque iframe for Front and Back, renders an inline placeholder for missing media, and stays off the network", {
    tag: "@cross-browser",
  }, async ({ baseURL, mount, page }) => {
    const galleryOrigin = getGalleryOrigin(baseURL);
    const mediaRequests: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (url.includes("/api/media") || isExternalRequest(url, galleryOrigin)) {
        mediaRequests.push(url);
      }
    });

    const component = await mount("components/card-stage/OfflineMediaBlobs", {
      pngBase64: createTestPngBytes(4, 4).toString("base64"),
      backPngBase64: createTestPngBytes(6, 3).toString("base64"),
      fontBase64: createTestTrueTypeFontBytes("OpenStudyOfflineFont").toString("base64"),
    });
    const iframe = component.locator("iframe");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    const frame = component.frameLocator("iframe");
    const imageSize = (selector: string) =>
      frame.locator(selector).evaluate((el) => {
        const img = el as HTMLImageElement;
        return { complete: img.complete, width: img.naturalWidth, height: img.naturalHeight };
      });

    await expect(frame.locator("#offline-marker")).toHaveText("mount-count=1");
    await expect(frame.locator("#offline-img")).toHaveAttribute("src", /^blob:/);
    await expect
      .poll(() => imageSize("#offline-img"))
      .toEqual({ complete: true, width: 4, height: 4 });
    await expect
      .poll(() =>
        frame.locator("#offline-font-sample").evaluate(async () => {
          await document.fonts.ready;
          return Array.from(document.fonts).some(
            (font) =>
              font.family.replace(/['"]/g, "") === "OpenStudyOfflineFont" &&
              font.status === "loaded",
          );
        }),
      )
      .toBe(true);

    await expect(frame.locator("#missing-img")).toHaveCount(0);
    await expect(frame.getByRole("img", { name: "Media unavailable offline" })).toHaveText(
      "Media unavailable offline",
    );

    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect
      .poll(() => imageSize("#back-img"))
      .toEqual({ complete: true, width: 6, height: 3 });
    await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });
    await expect(frame.locator('#qa mjx-container[jax="SVG"] > svg')).toHaveCount(1);
    await expect(frame.locator("#offline-marker")).toHaveText("mount-count=1");

    expect(mediaRequests).toEqual([]);
  });
});
