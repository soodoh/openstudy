import {
  createTestPngBytes,
  createTestTrueTypeFontBytes,
} from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

test.describe("Private Media Asset storage, signed capability delivery & opaque iframe rendering E2E (#43)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("uploads image + custom template font, streams with required headers + Range, renders inside opaque iframe while CSP blocks external URLs, protects referenced deletes, and revokes on User disable", async ({
    browser,
  }) => {
    const adminPassword = "e2e-media-admin-password-001";
    const learnerPassword = "e2e-media-learner-password-002";

    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "admin@openstudy.test",
        "--name",
        "Media Admin",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${adminPassword}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrapProc.exitCode).toBe(0);

    // 1. Admin signs in and creates an invitation for Learner
    const adminContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const adminPage = await adminContext.newPage();
    await adminPage.goto(`${server.origin}/sign-in`);
    await adminPage.getByLabel("Email").fill("admin@openstudy.test");
    await adminPage.getByLabel("Password").fill(adminPassword);
    await adminPage.getByRole("button", { name: "Sign in" }).click();
    await expect(adminPage).toHaveURL(`${server.origin}/app`);

    const inviteRes = await adminContext.request.post(`${server.origin}/api/admin/invitations`, {
      headers: { origin: server.origin },
      data: { email: "learner@openstudy.test", expiresInHours: 24 },
    });
    expect(inviteRes.status()).toBe(201);
    const inviteJson = (await inviteRes.json()) as {
      invitation: { token: string; invitePath: string };
    };

    // 2. Learner redeems invitation and signs in
    const learnerContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const learnerPage = await learnerContext.newPage();
    const learnerGuard = attachPageErrorGuard(learnerPage);
    await learnerPage.goto(`${server.origin}${inviteJson.invitation.invitePath}`);
    await learnerPage.getByLabel("Display name").fill("Media Learner");
    await learnerPage.getByLabel("Password (minimum 12 characters)").fill(learnerPassword);
    await learnerPage.getByLabel("Confirm password").fill(learnerPassword);
    await learnerPage.getByRole("button", { name: "Set password & sign in" }).click();
    await expect(learnerPage).toHaveURL(`${server.origin}/app`);

    const learnerOverviewRes = await learnerContext.request.get(
      `${server.origin}/api/collection/overview`,
    );
    expect(learnerOverviewRes.status()).toBe(200);
    const learnerOverviewJson = (await learnerOverviewRes.json()) as {
      overview: {
        collection: { id: string };
        defaultDeckId: string;
        noteTypes: Array<{
          id: string;
          builtInKind: string | null;
          cardTemplates: Array<{
            id: string;
            name: string;
            ordinal: number;
            frontTemplate: string;
            backTemplate: string;
            deckOverrideId: string | null;
          }>;
        }>;
      };
    };

    const basicNoteType = learnerOverviewJson.overview.noteTypes.find(
      (nt) => nt.builtInKind === "basic",
    );
    expect(basicNoteType).toBeDefined();
    const basicTemplate = basicNoteType?.cardTemplates[0];
    expect(basicTemplate).toBeDefined();

    // 3. Learner uploads PNG image (with NFD filename), custom TTF font (static template asset), and an unused PNG
    const pngBytes = createTestPngBytes(4, 4);
    const fontBytes = createTestTrueTypeFontBytes("OpenStudyE2EFont");

    const imgUploadRes = await learnerContext.request.post(`${server.origin}/api/media`, {
      headers: { origin: server.origin },
      multipart: {
        file: {
          name: "cafe\u0301-cell.png",
          mimeType: "image/png",
          buffer: pngBytes,
        },
      },
    });
    expect(imgUploadRes.status()).toBe(201);
    const imgUploadJson = (await imgUploadRes.json()) as {
      mediaAsset: {
        id: string;
        originalFilename: string;
        mimeType: string;
        byteSize: number;
        isStaticTemplateAsset: boolean;
      };
      uri: string;
      url: string;
      expiresAt: number;
    };
    expect(imgUploadJson.mediaAsset.originalFilename).toBe("caf\u00e9-cell.png");
    expect(imgUploadJson.mediaAsset.mimeType).toBe("image/png");
    expect(imgUploadJson.mediaAsset.byteSize).toBe(pngBytes.byteLength);
    expect(imgUploadJson.uri).toBe(`openstudy-media://${imgUploadJson.mediaAsset.id}`);

    const fontUploadRes = await learnerContext.request.post(`${server.origin}/api/media`, {
      headers: { origin: server.origin },
      multipart: {
        file: {
          name: "custom-template.ttf",
          mimeType: "font/ttf",
          buffer: fontBytes,
        },
        isStaticTemplateAsset: "true",
      },
    });
    expect(fontUploadRes.status()).toBe(201);
    const fontUploadJson = (await fontUploadRes.json()) as {
      mediaAsset: { id: string; isStaticTemplateAsset: boolean; mimeType: string };
      uri: string;
      url: string;
    };
    expect(fontUploadJson.mediaAsset.isStaticTemplateAsset).toBe(true);
    expect(fontUploadJson.mediaAsset.mimeType).toBe("font/ttf");

    const unusedUploadRes = await learnerContext.request.post(`${server.origin}/api/media`, {
      headers: { origin: server.origin },
      multipart: {
        file: {
          name: "unused.png",
          mimeType: "image/png",
          buffer: pngBytes,
        },
      },
    });
    expect(unusedUploadRes.status()).toBe(201);
    const unusedUploadJson = (await unusedUploadRes.json()) as {
      mediaAsset: { id: string };
    };

    // 4. Verify unauthenticated (cookie-free) capability URL fetch, CORS/CORP/cache headers, Range 206/416, tamper & expiry rejection
    const anonContext = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const capRes = await anonContext.request.get(imgUploadJson.url);
      expect(capRes.status()).toBe(200);
      expect(capRes.headers()["content-type"]).toBe("image/png");
      expect(capRes.headers()["cache-control"]).toBe("private, max-age=300");
      expect(capRes.headers()["cross-origin-resource-policy"]).toBe("cross-origin");
      expect(capRes.headers()["access-control-allow-origin"]).toBe("*");
      expect(capRes.headers()["accept-ranges"]).toBe("bytes");
      expect(await capRes.body()).toEqual(pngBytes);

      const rangeRes = await anonContext.request.get(imgUploadJson.url, {
        headers: { Range: "bytes=0-7" },
      });
      expect(rangeRes.status()).toBe(206);
      expect(rangeRes.headers()["content-range"]).toBe(`bytes 0-7/${pngBytes.byteLength}`);
      expect(await rangeRes.body()).toEqual(pngBytes.subarray(0, 8));

      const invalidRangeRes = await anonContext.request.get(imgUploadJson.url, {
        headers: { Range: "bytes=999999-" },
      });
      expect(invalidRangeRes.status()).toBe(416);

      // Tampered signature rejected immediately
      const tamperedUrl = new URL(imgUploadJson.url);
      tamperedUrl.searchParams.set("sig", "tampered-signature");
      const tamperedRes = await anonContext.request.get(tamperedUrl.toString());
      expect(tamperedRes.status()).toBe(403);

      // Expired timestamp rejected immediately
      const expiredUrl = new URL(imgUploadJson.url);
      expiredUrl.searchParams.set("exp", "1");
      const expiredRes = await anonContext.request.get(expiredUrl.toString());
      expect(expiredRes.status()).toBe(403);
    } finally {
      await anonContext.close();
    }

    // Cross-Collection isolation: Admin cannot sign or delete Learner's Media Asset
    const crossSignRes = await adminContext.request.post(`${server.origin}/api/media/sign`, {
      headers: { origin: server.origin },
      data: { mediaAssetIds: [imgUploadJson.mediaAsset.id] },
    });
    expect(crossSignRes.status()).toBe(200);
    const crossSignJson = (await crossSignRes.json()) as { urls: Record<string, string> };
    expect(crossSignJson.urls).toEqual({});

    const crossDeleteRes = await adminContext.request.delete(
      `${server.origin}/api/media/${imgUploadJson.mediaAsset.id}`,
      { headers: { origin: server.origin } },
    );
    expect(crossDeleteRes.status()).toBe(404);

    // 5. Attach custom font to Learner's Basic Note Type CSS and add an external CSP probe image to the template
    const updateNtRes = await learnerContext.request.post(
      `${server.origin}/api/collection/commands`,
      {
        headers: { origin: server.origin },
        data: {
          schemaVersion: 1,
          operationId: "e2e-media-update-nt",
          collectionId: learnerOverviewJson.overview.collection.id,
          command: {
            type: "note_type.update",
            payload: {
              id: basicNoteType?.id,
              css: [
                "@font-face {",
                '  font-family: "OpenStudyE2EFont";',
                `  src: url("${fontUploadJson.uri}") format("truetype");`,
                "}",
                ".card {",
                '  font-family: "OpenStudyE2EFont", sans-serif;',
                "}",
              ].join("\n"),
              cardTemplates: [
                {
                  id: basicTemplate?.id,
                  name: basicTemplate?.name ?? "Card 1",
                  ordinal: basicTemplate?.ordinal ?? 0,
                  frontTemplate: [
                    '<div id="e2e-font-probe">A</div>',
                    "{{Front}}",
                    '<img id="e2e-external-blocked" src="https://external-blocked.invalid/tracker.png" alt="Blocked" />',
                    '<div id="e2e-csp-log"></div>',
                    "<script>",
                    "document.addEventListener('securitypolicyviolation', function (e) {",
                    "  var el = document.getElementById('e2e-csp-log');",
                    "  if (el) el.textContent = (el.textContent ? el.textContent + ',' : '') + e.effectiveDirective;",
                    "});",
                    "</script>",
                  ].join("\n"),
                  backTemplate:
                    basicTemplate?.backTemplate ?? "{{FrontSide}}<hr id=answer>{{Back}}",
                  deckOverrideId: basicTemplate?.deckOverrideId ?? null,
                },
              ],
            },
          },
        },
      },
    );
    expect(updateNtRes.status()).toBe(200);

    // 6. Create Note referencing the uploaded PNG via openstudy-media://
    const createNoteRes = await learnerContext.request.post(
      `${server.origin}/api/collection/notes`,
      {
        headers: { origin: server.origin },
        data: {
          noteTypeId: basicNoteType?.id,
          deckId: learnerOverviewJson.overview.defaultDeckId,
          fields: {
            Front: `<p>Diagram</p><img src="${imgUploadJson.uri}" alt="Uploaded Diagram">`,
            Back: "Mitochondria",
          },
          tags: ["media"],
          operationId: "e2e-media-create-note",
        },
      },
    );
    expect(createNoteRes.status()).toBe(201);

    // 7. Explicit deletion MUST refuse both referenced assets and succeed on the unused asset
    const deleteImgRes = await learnerContext.request.delete(
      `${server.origin}/api/media/${imgUploadJson.mediaAsset.id}`,
      { headers: { origin: server.origin } },
    );
    expect(deleteImgRes.status()).toBe(422);

    const deleteFontRes = await learnerContext.request.delete(
      `${server.origin}/api/media/${fontUploadJson.mediaAsset.id}`,
      { headers: { origin: server.origin } },
    );
    expect(deleteFontRes.status()).toBe(422);

    const deleteUnusedRes = await learnerContext.request.delete(
      `${server.origin}/api/media/${unusedUploadJson.mediaAsset.id}`,
      { headers: { origin: server.origin } },
    );
    expect(deleteUnusedRes.status()).toBe(200);

    // 8. Open Active Review in real Chromium and verify image + custom font render inside opaque iframe while external URL is blocked by CSP
    await learnerPage.goto(
      `${server.origin}/app/study?deckId=${learnerOverviewJson.overview.defaultDeckId}`,
    );

    const iframe = learnerPage.locator("iframe");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    const frame = learnerPage.frameLocator("iframe");

    // Verify opaque origin ("null")
    await expect
      .poll(async () => frame.locator("#qa").evaluate(() => String(window.origin)))
      .toBe("null");

    // Verify uploaded PNG rendered cleanly inside opaque iframe via signed capability URL
    await expect
      .poll(async () =>
        frame.locator('img[alt="Uploaded Diagram"]').evaluate((el) => {
          const img = el as HTMLImageElement;
          return {
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            naturalHeight: img.naturalHeight,
            src: img.getAttribute("src") ?? "",
          };
        }),
      )
      .toMatchObject({
        complete: true,
        naturalWidth: 4,
        naturalHeight: 4,
      });

    const renderedImgSrc = await frame.locator('img[alt="Uploaded Diagram"]').getAttribute("src");
    expect(renderedImgSrc).toContain(`${server.origin}/api/media/${imgUploadJson.mediaAsset.id}?`);

    // Verify custom template font loaded cleanly inside opaque iframe via signed capability URL
    await expect
      .poll(async () =>
        frame.locator("#e2e-font-probe").evaluate(async () => {
          await document.fonts.ready;
          const matches = Array.from(document.fonts).filter(
            (f) => f.family.replace(/['"]/g, "") === "OpenStudyE2EFont",
          );
          return matches.some((f) => f.status === "loaded");
        }),
      )
      .toBe(true);

    // Verify external third-party image in unsanitized template was blocked by CSP
    await expect(frame.locator("#e2e-csp-log")).toContainText("img-src");
    const externalSize = await frame.locator("#e2e-external-blocked").evaluate((el) => {
      const img = el as HTMLImageElement;
      return { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight };
    });
    expect(externalSize).toEqual({ naturalWidth: 0, naturalHeight: 0 });

    // 9. Admin disables Learner -> previously valid, unexpired capability URL is revoked IMMEDIATELY!
    const usersRes = await adminContext.request.get(`${server.origin}/api/admin/users`);
    expect(usersRes.status()).toBe(200);
    const usersJson = (await usersRes.json()) as {
      users: Array<{ id: string; email: string }>;
    };
    const learnerUser = usersJson.users.find((u) => u.email === "learner@openstudy.test");
    expect(learnerUser).toBeDefined();

    const disableRes = await adminContext.request.patch(
      `${server.origin}/api/admin/users/${learnerUser?.id}/status`,
      {
        headers: { origin: server.origin },
        data: { disabled: true },
      },
    );
    expect(disableRes.status()).toBe(200);

    const revokedContext = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const revokedRes = await revokedContext.request.get(imgUploadJson.url);
      expect(revokedRes.status()).toBe(403);
      expect(revokedRes.headers()["cache-control"]).toBe("no-store");
    } finally {
      await revokedContext.close();
    }

    learnerGuard.assertClean();
    await learnerContext.close();
    await adminContext.close();
  });
});
