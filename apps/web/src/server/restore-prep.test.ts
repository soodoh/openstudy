import { afterEach, describe, expect, test } from "bun:test";
import { cpSync } from "node:fs";
import { ensureUserCollectionSeeded, migrateDatabase, openDatabase, user } from "@openstudy/db";
import type { CollectionCursor } from "@openstudy/domain";
import { runAdminCli } from "./admin-cli";
import { createCollectionNote, updateCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot } from "./collection-snapshot-service";
import { getUserCollectionChanges } from "./collection-sync-service";
import { createInstanceRuntime } from "./runtime";
import { createTempDirTracker, createValidLocalEnv } from "./test-helpers";

const origin = "https://study.example.com";
const tempDirs = createTempDirTracker("openstudy-restore-prep-test-");

afterEach(() => {
  tempDirs.cleanup();
});

function captureIo() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      readStdin: async () => "",
      promptHidden: async () => "",
      stdout: (line: string) => out.push(line),
      stderr: (line: string) => err.push(line),
    },
  };
}

function data<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

async function signIn(
  runtime: ReturnType<typeof createInstanceRuntime>,
  email: string,
  password: string,
): Promise<string> {
  const response = await runtime.handleAuthRequest(
    new Request(`${origin}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email, password }),
    }),
  );
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0]?.trim())
    .join("; ");
}

const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "restore-prep-password-001";

/** Boots a live Instance with a local admin; the caller closes it to take a cold backup. */
async function startWithAdmin(
  extraEnv: Record<string, string> = {},
  options?: Parameters<typeof createInstanceRuntime>[0],
) {
  const env = createValidLocalEnv(tempDirs.create(), extraEnv);
  const dataDir = env.OPENSTUDY_DATA_DIR ?? "";
  const runtime = createInstanceRuntime(options);
  runtime.bootstrap(env);
  const created = await runAdminCli(
    ["create-local-admin", "--email", ADMIN_EMAIL, "--password-stdin"],
    { OPENSTUDY_DATA_DIR: dataDir },
    { ...captureIo().io, readStdin: async () => `${ADMIN_PASSWORD}\n` },
  );
  expect(created).toBe(0);
  const cookie = await signIn(runtime, ADMIN_EMAIL, ADMIN_PASSWORD);
  const session = await runtime.getActiveSession(new Headers({ cookie }));
  if (!session) throw new Error("Admin could not sign in");
  return { env, dataDir, runtime, cookie, adminId: session.user.id };
}

function listDecks(runtime: ReturnType<typeof createInstanceRuntime>, secret: string) {
  return runtime.handlePublicApiRequest(
    new Request(`${origin}/api/v1/decks`, { headers: { authorization: `Bearer ${secret}` } }),
  );
}

async function restorePrep(dataDir: string) {
  const capture = captureIo();
  const exitCode = await runAdminCli(["restore-prep"], { OPENSTUDY_DATA_DIR: dataDir }, capture.io);
  return { exitCode, ...capture };
}

/** Opens the volume, runs `use`, and closes it again so the CLI sees a cold volume. */
function withVolume<T>(dataDir: string, use: (db: ReturnType<typeof openDatabase>) => T): T {
  const db = openDatabase({ dataDir });
  try {
    migrateDatabase(db);
    return use(db);
  } finally {
    db.close();
  }
}

async function seedLearnerVolume(dataDir: string) {
  const db = openDatabase({ dataDir });
  try {
    migrateDatabase(db);
    db.db
      .insert(user)
      .values({
        id: "learner",
        name: "Learner",
        email: "learner@example.test",
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .run();
    const { defaultDeckId } = ensureUserCollectionSeeded(db, "learner", { timezone: "UTC" });
    const basic = data(getUserCollectionSnapshot(db, "learner", origin)).noteTypes.find(
      ({ builtInKind }) => builtInKind === "basic",
    );
    if (!basic) throw new Error("No Basic Note Type");
    const { noteId } = data(
      await createCollectionNote(db, "learner", {
        deckId: defaultDeckId,
        noteTypeId: basic.id,
        fields: { Front: "Question", Back: "Answer" },
        tags: [],
      }),
    );
    return { noteId };
  } finally {
    db.close();
  }
}

function editNote(dataDir: string, noteId: string, back: string): CollectionCursor {
  return withVolume(dataDir, (db) => {
    data(
      updateCollectionNote(db, "learner", { noteId, fields: { Front: "Question", Back: back } }),
    );
    return data(getUserCollectionSnapshot(db, "learner", origin)).cursor;
  });
}

function pull(dataDir: string, cursor: CollectionCursor) {
  return withVolume(dataDir, (db) => data(getUserCollectionChanges(db, "learner", cursor)));
}

describe("restore-prep", () => {
  test("is listed in the host-only admin CLI usage", async () => {
    const capture = captureIo();
    await runAdminCli([], {}, capture.io);
    expect(capture.out.join("\n")).toMatch(/^ {2}restore-prep\b/m);
  });

  test("a pre-restore checkpoint must reseed even after the restored Collection reaches the same revision", async () => {
    const live = tempDirs.create();
    const { noteId } = await seedLearnerVolume(live);
    const backup = tempDirs.create();
    cpSync(live, backup, { recursive: true });

    // Work the Instance accepted after the backup, which a replica pulled.
    const preRestore = editNote(live, noteId, "Accepted after backup");

    const prep = await restorePrep(backup);
    expect(prep.err).toEqual([]);
    expect(prep.exitCode).toBe(0);

    // A different change in the restored history reuses the same revision number.
    const restored = editNote(backup, noteId, "Different change after restore");
    expect(restored.revision).toBe(preRestore.revision);
    expect(restored.syncEpoch).not.toBe(preRestore.syncEpoch);
    expect(pull(backup, preRestore)).toEqual({ kind: "reseed-required" });
  });

  test("restarts keep the new sync history, and running it again starts another", async () => {
    const volume = tempDirs.create();
    const { noteId } = await seedLearnerVolume(volume);

    expect((await restorePrep(volume)).exitCode).toBe(0);
    const afterFirstPrep = editNote(volume, noteId, "After first prep");
    // Each pull reopens and migrates the volume, as an Instance restart does.
    expect(pull(volume, afterFirstPrep)).toMatchObject({ kind: "changes", cursor: afterFirstPrep });
    expect(pull(volume, afterFirstPrep)).toMatchObject({ kind: "changes", cursor: afterFirstPrep });

    expect((await restorePrep(volume)).exitCode).toBe(0);
    expect(pull(volume, afterFirstPrep)).toEqual({ kind: "reseed-required" });
    const afterSecondPrep = withVolume(
      volume,
      (db) => data(getUserCollectionSnapshot(db, "learner", origin)).cursor,
    );
    expect(afterSecondPrep.revision).toBe(afterFirstPrep.revision);
    expect(afterSecondPrep.syncEpoch).not.toBe(afterFirstPrep.syncEpoch);
  });

  test("ends every restored browser session so pre-restore cookies are rejected", async () => {
    const { env, dataDir, cookie, runtime: preRestore } = await startWithAdmin();
    const cookies = [cookie, await signIn(preRestore, ADMIN_EMAIL, ADMIN_PASSWORD)];
    preRestore.close();

    const prep = await restorePrep(dataDir);
    expect(prep.exitCode).toBe(0);
    expect(prep.out.join("\n")).toContain("Ended 2 browser sessions");

    const restored = createInstanceRuntime();
    try {
      restored.bootstrap(env);
      for (const cookie of cookies) {
        expect(await restored.getActiveSession(new Headers({ cookie }))).toBeNull();
        const getSession = await restored.handleAuthRequest(
          new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }),
        );
        expect(await getSession.json()).toBeNull();
      }
      const fresh = await signIn(restored, ADMIN_EMAIL, ADMIN_PASSWORD);
      expect((await restored.getActiveSession(new Headers({ cookie: fresh })))?.user.email).toBe(
        ADMIN_EMAIL,
      );
    } finally {
      restored.close();
    }
  });

  test("revokes every restored PAT: it gets 401 on /api/v1 and is listed as revoked", async () => {
    const { env, dataDir, adminId, runtime: preRestore } = await startWithAdmin();
    const minted = ["Sync script", "Backup job"].map((label) => {
      const result = preRestore.createPersonalAccessToken(adminId, {
        label,
        scopes: ["decks:read"],
      });
      if (!result.ok) throw new Error(result.error);
      return result;
    });
    const [first] = minted;
    if (!first) throw new Error("No PAT minted");
    expect((await listDecks(preRestore, first.secret)).status).toBe(200);
    preRestore.close();

    const prep = await restorePrep(dataDir);
    expect(prep.exitCode).toBe(0);
    expect(prep.out.join("\n")).toContain("Revoked 2 personal access tokens");

    const restored = createInstanceRuntime();
    try {
      restored.bootstrap(env);
      for (const { secret } of minted) {
        expect((await listDecks(restored, secret)).status).toBe(401);
      }
      const listed = restored.listPersonalAccessTokens(adminId);
      if (!listed.ok) throw new Error(listed.error);
      expect(listed.tokens.map(({ label, status }) => [label, status]).sort()).toEqual([
        ["Backup job", "revoked"],
        ["Sync script", "revoked"],
      ]);
      // A replacement PAT created after the restore works.
      const replacement = restored.createPersonalAccessToken(adminId, {
        label: "Replacement",
        scopes: ["decks:read"],
      });
      if (!replacement.ok) throw new Error(replacement.error);
      expect((await listDecks(restored, replacement.secret)).status).toBe(200);
    } finally {
      restored.close();
    }
  });
  test("revokes outstanding invitations so a pre-restore link no longer accepts sign-up", async () => {
    const { env, dataDir, adminId, runtime: preRestore } = await startWithAdmin();
    const invite = async (email: string) => {
      const created = await preRestore.createInvitation(adminId, { email });
      if (!created.ok) throw new Error(created.error);
      return created.token;
    };
    const outstanding = [await invite("one@example.com"), await invite("two@example.com")];
    const redeemed = await invite("redeemed@example.com");
    const redemption = await preRestore.redeemInvitation({
      token: redeemed,
      name: "Redeemed",
      password: "redeemed-password-001",
      headers: new Headers({ origin }),
    });
    expect(redemption.status).toBe(201);
    preRestore.close();

    const prep = await restorePrep(dataDir);
    expect(prep.exitCode).toBe(0);
    expect(prep.out.join("\n")).toContain("Revoked 2 outstanding invitations");

    const restored = createInstanceRuntime();
    try {
      restored.bootstrap(env);
      for (const token of outstanding) {
        expect(restored.previewInvitation(token)).toEqual({ valid: false, reason: "revoked" });
        const signUp = await restored.redeemInvitation({
          token,
          name: "Late joiner",
          password: "late-joiner-password-001",
          headers: new Headers({ origin }),
        });
        expect(signUp.status).toBe(410);
      }
      // A redeemed invitation keeps its history instead of being reported as revoked.
      expect(restored.previewInvitation(redeemed)).toEqual({ valid: false, reason: "used" });
    } finally {
      restored.close();
    }
  });
  test("invalidates outstanding password-reset links", async () => {
    const smtpEnv = {
      OPENSTUDY_SMTP_HOST: "mail.example.com",
      OPENSTUDY_SMTP_PORT: "587",
      OPENSTUDY_SMTP_FROM: "noreply@example.com",
    };
    const sent: string[] = [];
    const sendMail = async ({ text }: { text: string }) => {
      sent.push(text);
    };
    const { env, dataDir, runtime: preRestore } = await startWithAdmin(smtpEnv, { sendMail });
    // Password reset is only offered to verified mailboxes.
    withVolume(dataDir, (db) =>
      db.sqlite.query("UPDATE user SET email_verified = 1 WHERE email = ?").run(ADMIN_EMAIL),
    );
    const requested = await preRestore.handleAuthRequest(
      new Request(`${origin}/api/auth/request-password-reset`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ email: ADMIN_EMAIL, redirectTo: `${origin}/reset-password` }),
      }),
    );
    expect(requested.status).toBe(200);
    const resetToken = sent[0]?.match(/reset-password\/([A-Za-z0-9_-]+)/)?.[1];
    if (!resetToken) throw new Error("No reset link was sent");
    preRestore.close();

    const prep = await restorePrep(dataDir);
    expect(prep.exitCode).toBe(0);
    expect(prep.out.join("\n")).toContain("Invalidated 1 password-reset links");

    const restored = createInstanceRuntime({ sendMail });
    try {
      restored.bootstrap({ ...env, ...smtpEnv });
      const reset = await restored.handleAuthRequest(
        new Request(`${origin}/api/auth/reset-password`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ token: resetToken, newPassword: "hijacked-password-0001" }),
        }),
      );
      expect(reset.status).toBe(400);
      // The restored password still signs in.
      await signIn(restored, ADMIN_EMAIL, ADMIN_PASSWORD);
    } finally {
      restored.close();
    }
  });
});
