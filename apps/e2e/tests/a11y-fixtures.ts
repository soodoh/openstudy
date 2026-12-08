import { type Browser, type BrowserContext, expect, type Page } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";

export const THEMES = ["light", "dark"] as const;
export const VIEWPORTS = {
  desktop: { viewport: { width: 1280, height: 900 } },
  mobile: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
} as const;
export type Theme = (typeof THEMES)[number];
export type Viewport = keyof typeof VIEWPORTS;

type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

/** IDs of the Collection content every accessibility audit server starts with. */
export interface A11ySeed {
  readonly deckId: string;
  readonly deckName: string;
  readonly basicCardId: string;
  readonly clozeCardId: string;
  readonly trashedNoteId: string;
  readonly inviteToken: string;
  readonly patLabel: string;
  readonly inviteEmail: string;
}

export interface A11yAuditServer {
  readonly server: ManagedHttpsOpenStudyServer;
  readonly seed: A11ySeed;
  /** Signed-in session of the seeded Instance Admin, for `browser.newContext({ storageState })`. */
  readonly signedInState: StorageState;
  readonly email: string;
  readonly password: string;
}

export async function signIn(
  page: Page,
  origin: string,
  credentials: { email: string; password: string },
): Promise<void> {
  await page.goto(`${origin}/sign-in`);
  await page.getByLabel("Email").fill(credentials.email);
  await page.getByLabel("Password").fill(credentials.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${origin}/app`);
}

async function seedCollection(context: BrowserContext, origin: string): Promise<A11ySeed> {
  const headers = { origin };
  const post = async <T>(path: string, data: unknown): Promise<T> => {
    const res = await context.request.post(`${origin}${path}`, { headers, data });
    expect(res.status(), `POST ${path}`).toBe(201);
    return (await res.json()) as T;
  };

  // Keep the Study Day rollover far away so seeded new Cards stay due for every test.
  const safeRolloverHour = (new Date().getUTCHours() + 12) % 24;
  const prefs = await context.request.patch(`${origin}/api/collection/preferences`, {
    headers,
    data: { dayRolloverHour: safeRolloverHour, operationId: "e2e-a11y-rollover" },
  });
  expect(prefs.status()).toBe(200);

  const overviewRes = await context.request.get(`${origin}/api/collection/overview`);
  expect(overviewRes.status()).toBe(200);
  const { overview } = (await overviewRes.json()) as {
    overview: { noteTypes: Array<{ id: string; builtInKind: string | null }> };
  };
  const noteTypeId = (kind: string) => {
    const id = overview.noteTypes.find((noteType) => noteType.builtInKind === kind)?.id;
    expect(id, `${kind} Note Type`).toBeTruthy();
    return id;
  };

  const deckName = "Audit Routes";
  const { deckId } = await post<{ deckId: string }>("/api/collection/decks", {
    name: deckName,
    parentDeckId: null,
  });
  type CreatedNote = { note: { noteId: string; generatedCards: Array<{ id: string }> } };
  const basic = await post<CreatedNote>("/api/collection/notes", {
    noteTypeId: noteTypeId("basic"),
    deckId,
    fields: { Front: "Capital of <b>Japan</b>", Back: "Tokyo" },
    tags: ["geography"],
  });
  const cloze = await post<CreatedNote>("/api/collection/notes", {
    noteTypeId: noteTypeId("cloze"),
    deckId,
    fields: { Text: "{{c1::Ribosomes}} build {{c2::proteins}}", "Back Extra": "Cells" },
    tags: ["biology"],
  });
  const trashed = await post<CreatedNote>("/api/collection/notes", {
    noteTypeId: noteTypeId("basic"),
    deckId,
    fields: { Front: "Trashed prompt", Back: "Trashed answer" },
    tags: [],
  });
  const trashRes = await context.request.delete(
    `${origin}/api/collection/notes/${trashed.note.noteId}`,
    { headers },
  );
  expect(trashRes.status()).toBe(200);

  // One Review so Stats and the Browser Scheduling panel have data.
  const basicCardId = basic.note.generatedCards[0]?.id ?? "";
  await post("/api/study/rate", { deckId, cardId: basicCardId, rating: 3, durationMs: 2400 });
  const patLabel = "Audit reader";
  await post("/api/personal-access-tokens", { label: patLabel, scopes: ["decks:read"] });
  const inviteEmail = "invitee@openstudy.test";
  const { invitation } = await post<{ invitation: { token: string } }>("/api/admin/invitations", {
    email: inviteEmail,
    expiresInHours: 24,
  });

  return {
    deckId,
    deckName,
    basicCardId,
    clozeCardId: cloze.note.generatedCards[0]?.id ?? "",
    trashedNoteId: trashed.note.noteId,
    inviteToken: invitation.token,
    patLabel,
    inviteEmail,
  };
}

/**
 * Starts a disposable HTTPS Instance with one local Instance Admin and a small Collection: a Deck
 * with a reviewed Basic Note and a Cloze Note, a trashed Note, a PAT, and a pending invitation.
 */
export async function startA11yAuditServer(
  browser: Browser,
  credentials: { email: string; password: string },
): Promise<A11yAuditServer> {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  const bootstrap = Bun.spawnSync(
    [
      process.execPath,
      server.adminScriptPath,
      "create-local-admin",
      "--email",
      credentials.email,
      "--name",
      "Audit Admin",
      "--password-stdin",
    ],
    {
      env: { OPENSTUDY_DATA_DIR: server.dataDir },
      stdin: Buffer.from(`${credentials.password}\n`),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  expect(bootstrap.exitCode, bootstrap.stderr.toString()).toBe(0);

  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await signIn(page, server.origin, credentials);
  const seed = await seedCollection(context, server.origin);
  const signedInState = await context.storageState();
  await context.close();
  return { server, seed, signedInState, ...credentials };
}

/** A context whose resolved theme follows `colorScheme` (the default theme preference is "system"). */
export async function newAuditContext(
  browser: Browser,
  theme: Theme,
  viewport: Viewport,
  storageState?: StorageState,
): Promise<BrowserContext> {
  return browser.newContext({
    ignoreHTTPSErrors: true,
    colorScheme: theme,
    reducedMotion: "reduce",
    storageState,
    ...VIEWPORTS[viewport],
  });
}
