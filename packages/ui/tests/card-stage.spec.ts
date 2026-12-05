import {
  createTestPngBytes,
  createTestTrueTypeFontBytes,
} from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";

test.describe("CardStage universal opaque-iframe sandbox", () => {
  test("renders all 4 Standard built-in Note Types with strict Front/Back separation and Type-in diff grading", async ({
    mount,
  }) => {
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

    // 4. Basic (type in the answer) — Front hides expected answer, Enter submits and renders colored diff
    await component.getByRole("button", { name: "Type-in" }).click();
    await expect(frame.locator("input#typeans")).toBeVisible();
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
        url: "http://127.0.0.1:4173",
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
  }) => {
    const component = await mount("components/card-stage/ClozeAndTypedCloze");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    await expect(component.getByTestId("cloze-card-count")).toHaveText("2 cards");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa .cloze")).toHaveText("[coffee]");
    await expect(frame.locator("input#typeans")).toBeVisible();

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
    await frame.locator("input#typeans").fill("Sao Paulx");
    await frame.locator("input#typeans").press("Enter");
    await expect(component.getByTestId("cloze-grade-outcome")).toHaveText("mismatch");
    await expect(frame.locator("code#typeans .typeBad").first()).toHaveText("x");
    await expect(frame.locator("code#typeans .typeMissed").last()).toHaveText("o");
  });
});
