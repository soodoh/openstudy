import {
  type APIRequestContext,
  test as base,
  expect,
  type Page,
  type Request,
  type Route,
} from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

interface OfflineFixtures {
  readonly httpsServer: ManagedHttpsOpenStudyServer;
  readonly offlineAdmin: { readonly email: string; readonly password: string };
}

interface OfflineWorkerOptions {
  /**
   * Tests in a worker share one HTTPS server and Collection. A test that replaces the whole
   * Collection sets its own value so it runs in a separate worker and cannot leak the imported
   * state (such as a Default Deck Preset that does not bury siblings) into later tests.
   */
  readonly offlineServerGroup: string;
}

interface OfflineTestFixtures {
  /**
   * The Study Day rollover hour pinned on `offlineAdmin`'s shared Collection before every test
   * body. Specs that change the rollover on purpose pick a different hour; others never call
   * `pinSafeStudyDayRollover` themselves.
   */
  readonly studyDayRolloverHour: number;
}

export const test = base.extend<OfflineTestFixtures, OfflineFixtures & OfflineWorkerOptions>({
  studyDayRolloverHour: [
    async ({ playwright, httpsServer, offlineAdmin }, use) => {
      // A throwaway context keeps the test's own `context`, `page` and cookies signed out.
      const api = await playwright.request.newContext({ ignoreHTTPSErrors: true });
      let hour: number;
      try {
        await signInOfflineUser(api, httpsServer.origin, offlineAdmin);
        hour = await pinSafeStudyDayRollover(api, httpsServer.origin);
        // Disposing the context would leave the session behind, and tests that count the
        // Instance's browser sessions (cold restore) must only see their own.
        const signedOut = await postOfflineRequest(
          api,
          httpsServer.origin,
          "/api/auth/sign-out",
          {},
        );
        expect(signedOut.ok()).toBe(true);
      } finally {
        await api.dispose();
      }
      await use(hour);
    },
    { auto: true, scope: "test" },
  ],
  offlineServerGroup: ["shared", { scope: "worker", option: true }],
  httpsServer: [
    async ({ browserName }, use) => {
      if (browserName !== "chromium")
        throw new Error("The HTTPS worker fixture requires Chromium.");
      const server = await startHttpsOpenStudyServer({ mode: "local" });
      try {
        await use(server);
      } finally {
        await server.stop();
      }
    },
    { scope: "worker" },
  ],
  offlineAdmin: [
    async ({ httpsServer }, use) => {
      const email = "offline-admin@openstudy.test";
      const password = crypto.randomUUID();
      const result = Bun.spawnSync(
        [
          process.execPath,
          httpsServer.adminScriptPath,
          "create-local-admin",
          "--email",
          email,
          "--password-stdin",
        ],
        {
          env: { OPENSTUDY_DATA_DIR: httpsServer.dataDir },
          stdin: Buffer.from(`${password}\n`),
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      await use({ email, password });
    },
    { scope: "worker" },
  ],
  launchOptions: async ({ httpsServer, launchOptions }, use) => {
    // Context-level ignoreHTTPSErrors does not cover worker script installation.
    // Pin only the disposable test server certificate, not every HTTPS connection.
    await use({
      ...launchOptions,
      args: [
        ...(launchOptions.args ?? []),
        `--ignore-certificate-errors-spki-list=${httpsServer.tlsSpkiHash}`,
      ],
    });
  },
});

const offlineRequestTimeoutMs = 10_000;

interface HeldOfflineRequest extends AsyncDisposable {
  waitForRequest(): Promise<Request>;
  release(): void;
  fail(status: number): void;
  /** Forward a sync upload once, require HTTP 200, then drop the response. */
  commitAndDropResponse(): Promise<Request>;
}

/** Use `await using` to abort an unfinished request and unregister the route on scope exit. */
export async function holdNextOfflineRequest(
  page: Page,
  path: string,
  matches: (request: Request) => boolean,
  description: string,
): Promise<HeldOfflineRequest> {
  const matchUrl = (url: URL) => url.pathname === path;
  const started = Promise.withResolvers<Request>();
  const finish = Promise.withResolvers<(route: Route) => Promise<void>>();
  let handling: Promise<void> | undefined;
  let disposed = false;

  function intercept(route: Route, request: Request): Promise<void> {
    if (disposed || handling || !matches(request)) return route.fallback();
    handling = finish.promise.then((action) => action(route));
    started.resolve(request);
    return handling;
  }

  async function waitForRequest(): Promise<Request> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        started.promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(
                `Timed out waiting for ${description} at ${path} (${offlineRequestTimeoutMs}ms).`,
              ),
            );
          }, offlineRequestTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  await page.route(matchUrl, intercept);
  return {
    waitForRequest,
    release: () => finish.resolve((route) => route.fallback()),
    fail: (status) => finish.resolve((route) => route.fulfill({ status })),
    async commitAndDropResponse() {
      const request = await waitForRequest();
      let failure: Error | undefined;
      finish.resolve(async (route) => {
        try {
          const response = await route.fetch({ timeout: offlineRequestTimeoutMs, maxRedirects: 0 });
          if (response.status() !== 200)
            throw new Error(`Expected HTTP 200, got ${response.status()}.`);
          await route.abort();
        } catch (cause) {
          failure = new Error(
            `Could not commit and drop the response for ${description} at ${path}.`,
            { cause },
          );
          // Unblock the browser if forwarding failed before we could drop the response.
          await route.abort().catch(() => undefined);
        }
      });
      await handling;
      if (failure) throw failure;
      return request;
    },
    async [Symbol.asyncDispose]() {
      disposed = true;
      finish.resolve((route) => route.abort());
      await page.unroute(matchUrl, intercept);
      await handling;
    },
  };
}

export function postOfflineRequest(
  api: APIRequestContext,
  origin: string,
  path: string,
  data: object,
  expectedSyncUser?: string,
) {
  const headers: Record<string, string> = expectedSyncUser
    ? { origin, "x-openstudy-offline-sync-user": expectedSyncUser }
    : { origin };
  return api.post(`${origin}${path}`, { data, headers });
}

export async function signInOfflineUser(
  api: APIRequestContext,
  origin: string,
  credentials: OfflineFixtures["offlineAdmin"],
) {
  const response = await postOfflineRequest(api, origin, "/api/auth/sign-in/email", credentials);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { user: { id: string } }).user.id;
}

export async function addOfflineNote(api: APIRequestContext, origin: string, title: string) {
  const response = await api.get(`${origin}/api/collection/overview`);
  expect(response.ok()).toBe(true);
  const { overview } = (await response.json()) as {
    overview: { noteTypes: Array<{ id: string; builtInKind: string | null }> };
  };
  const basic = overview.noteTypes.find((type) => type.builtInKind === "basic");
  if (!basic) throw new Error("Basic Note Type not seeded");
  const deck = await postOfflineRequest(api, origin, "/api/collection/decks", {
    name: title,
    parentDeckId: null,
  });
  expect(deck.status()).toBe(201);
  const { deckId } = (await deck.json()) as { deckId: string };
  const note = await postOfflineRequest(api, origin, "/api/collection/notes", {
    noteTypeId: basic.id,
    deckId,
    fields: { Front: "<b>Cold-open Note</b>", Back: "A searchable answer" },
    tags: ["offline::example"],
  });
  expect(note.status()).toBe(201);
  const result = (await note.json()) as {
    note: { noteId: string; generatedCards: Array<{ id: string }> };
  };
  const cardId = result.note.generatedCards[0]?.id;
  if (!cardId) throw new Error("Card not generated");
  return { deckId, cardId, noteId: result.note.noteId };
}

/** Worker-scoped Collections can contain multiple Notes with the fixture's title. */
export function offlineNoteById(page: Page, noteId: string) {
  return page.locator(`details[data-note-id="${noteId}"]`);
}

export async function downloadOfflineCollection(page: Page): Promise<void> {
  const ready = page.getByRole("status").filter({ hasText: /^Ready offline$/ });
  const failed = page.getByRole("alert").filter({ hasText: /^Offline setup did not finish\./ });
  // SyncHub's effect pulls once seeding creates a replica generation, which can finish after
  // "Ready offline" renders. Arm before clicking so callers never race that IndexedDB commit.
  const postDownloadPull = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/collection/sync" &&
      response.request().method() === "GET",
  );
  // Avoid unhandled rejections if setup fails before postDownloadPull is awaited; awaiting the
  // original promise below still fails loudly on the ready path.
  postDownloadPull.catch(() => undefined);
  await page.getByRole("button", { name: "Download Collection" }).click();
  await expect(ready.or(failed)).toBeVisible();
  if (await failed.isVisible()) {
    throw new Error((await failed.textContent()) ?? "Offline setup did not finish.");
  }
  await postDownloadPull;
  await page.evaluate(() => navigator.locks?.request("openstudy-collection-sync", () => undefined));
}
