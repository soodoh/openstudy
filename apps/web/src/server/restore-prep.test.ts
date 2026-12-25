import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { cpSync } from "node:fs";
import { ensureUserCollectionSeeded, migrateDatabase, openDatabase, user } from "@openstudy/db";
import type { CollectionCursor } from "@openstudy/domain";
import { runAdminCli } from "./admin-cli";
import { callAppApi } from "./app-api/test-harness";
import { stampInstanceAuthLock } from "./auth-lock";
import { startInstanceCleanupScheduler } from "./cleanup-scheduler";
import { createCollectionNote, updateCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot } from "./collection-snapshot-service";
import { getUserCollectionChanges } from "./collection-sync-service";
import type { AuthConfig } from "./config";
import { createInstanceRuntime } from "./runtime";
import { type InstanceRuntimeHandle, registerGlobalInstanceRuntime } from "./runtime-registry";
import { asUser, collectionOf, createTempDirTracker, createValidLocalEnv } from "./test-helpers";

const origin = "https://study.example.com";
const tempDirs = createTempDirTracker("openstudy-restore-prep-test-");

const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");
const previousGlobalRuntime = (globalThis as Record<symbol, InstanceRuntimeHandle | undefined>)[
  GLOBAL_RUNTIME_KEY
];

afterEach(() => {
  (globalThis as Record<symbol, InstanceRuntimeHandle | undefined>)[GLOBAL_RUNTIME_KEY] =
    previousGlobalRuntime;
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

async function restorePrep(dataDir: string, ...flags: string[]) {
  const capture = captureIo();
  const exitCode = await runAdminCli(
    ["restore-prep", ...flags],
    { OPENSTUDY_DATA_DIR: dataDir },
    capture.io,
  );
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
    const basic = data(
      getUserCollectionSnapshot(collectionOf(db, "learner"), origin),
    ).noteTypes.find(({ builtInKind }) => builtInKind === "basic");
    if (!basic) throw new Error("No Basic Note Type");
    const { noteId } = data(
      await createCollectionNote(collectionOf(db, "learner"), {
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
      updateCollectionNote(collectionOf(db, "learner"), {
        noteId,
        fields: { Front: "Question", Back: back },
      }),
    );
    return data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin)).cursor;
  });
}

function pull(dataDir: string, cursor: CollectionCursor) {
  return withVolume(dataDir, (db) =>
    data(getUserCollectionChanges(collectionOf(db, "learner"), cursor)),
  );
}

describe("restore-prep", () => {
  test("is listed in the host-only admin CLI usage", async () => {
    const capture = captureIo();
    await runAdminCli([], {}, capture.io);
    expect(capture.out.join("\n")).toMatch(/^ {2}restore-prep\b/m);
    expect(capture.out.join("\n")).toMatch(/--require-password-reset <user-id>/);
    expect(capture.out.join("\n")).toMatch(/--require-password-reset-all\b/);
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
      (db) => data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin)).cursor,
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
    expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);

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

  test("holds the restored Instance out of traffic across restarts until --complete", async () => {
    const env = createValidLocalEnv(tempDirs.create());
    const dataDir = env.OPENSTUDY_DATA_DIR ?? "";
    withVolume(dataDir, () => undefined);

    const prep = await restorePrep(dataDir);
    expect(prep.exitCode).toBe(0);

    for (let restart = 0; restart < 2; restart += 1) {
      const held = createInstanceRuntime();
      expect(() => held.bootstrap(env)).toThrow(/restore hold.*restore-prep --complete/s);
      expect(held.checkReadiness().ready).toBe(false);
      held.close();
    }

    const complete = await restorePrep(dataDir, "--complete");
    expect(complete.exitCode).toBe(0);
    expect(complete.out.join("\n")).toContain("Restore hold lifted");

    const reopened = createInstanceRuntime();
    try {
      reopened.bootstrap(env);
      expect(reopened.checkReadiness().ready).toBe(true);
    } finally {
      reopened.close();
    }
  });

  test("a running Instance stops being ready once restore-prep holds its volume", async () => {
    const env = createValidLocalEnv(tempDirs.create());
    const running = createInstanceRuntime();
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      running.bootstrap(env);
      expect(running.checkReadiness().ready).toBe(true);

      expect((await restorePrep(env.OPENSTUDY_DATA_DIR ?? "")).exitCode).toBe(0);
      expect(running.checkReadiness().ready).toBe(false);
      expect(running.checkReadiness().ready).toBe(false);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(String(logged.mock.calls[0]?.[0])).toMatch(/restore hold.*restore-prep --complete/s);
    } finally {
      logged.mockRestore();
      running.close();
    }
  });

  test("a running Instance stops admitting traffic and sign-in once restore-prep holds its volume", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    const { env, dataDir, runtime, cookie } = await startWithAdmin();
    try {
      const admission = await runtime.admit(new Headers({ cookie }));
      if (admission.status !== "admitted") throw new Error(admission.status);
      const { collection } = admission;
      expect(collection.getCollectionOverview().ok).toBe(true);
      expect((await restorePrep(dataDir)).exitCode).toBe(0);

      const signInAttempt = await runtime.handleAuthRequest(
        new Request(`${origin}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
        }),
      );
      expect(signInAttempt.status).toBe(503);
      // A handle admitted before the hold answers not ready (every method: session-user-handle.test.ts).
      expect(collection.getCollectionOverview()).toMatchObject({ ok: false, status: 503 });
      expect(await runtime.admit(new Headers({ cookie }))).toEqual({ status: "not_ready" });
      expect((await listDecks(runtime, "any-token")).status).toBe(503);
      expect(runtime.checkReadiness().ready).toBe(false);

      // Lifting the hold admits traffic again only after a restart.
      expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);
      expect(collection.getCollectionOverview()).toMatchObject({ ok: false, status: 503 });
      expect(logged).toHaveBeenCalledTimes(1);
      expect(String(logged.mock.calls[0]?.[0])).toMatch(/restore hold.*restore-prep --complete/s);

      runtime.bootstrap(env);
      // restore-prep ended every browser session, so the old cookie admits no one.
      expect(await runtime.admit(new Headers({ cookie }))).toEqual({ status: "unauthenticated" });
      expect(collection.getCollectionOverview().ok).toBe(true);
      await signIn(runtime, ADMIN_EMAIL, ADMIN_PASSWORD);
    } finally {
      logged.mockRestore();
      runtime.close();
    }
  });

  test("a held Instance answers browser API and session requests as not ready, so offline sync retries later", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    const { dataDir, runtime, cookie } = await startWithAdmin();
    registerGlobalInstanceRuntime(runtime);
    try {
      const syncRequest = () =>
        new Request(`${origin}/api/collection/sync`, {
          method: "POST",
          headers: { cookie, origin, "content-type": "application/json" },
        });
      const sessionRequest = () => new Request(`${origin}/api/session`, { headers: { cookie } });
      // Admitted: the sync route gets past the gate to its replica owner check (412).
      expect((await callAppApi(syncRequest())).status).toBe(412);
      expect((await callAppApi(sessionRequest())).status).toBe(200);

      expect((await restorePrep(dataDir)).exitCode).toBe(0);

      // Offline sync keeps a Pending Change queued on 503 but gives up on 403, and treats a 401
      // from /api/session as a signed-out User.
      expect((await callAppApi(syncRequest())).status).toBe(503);
      expect((await callAppApi(sessionRequest())).status).toBe(503);
    } finally {
      logged.mockRestore();
      runtime.close();
    }
  });

  test("the cleanup scheduler stops instead of running on a held volume", async () => {
    const env = createValidLocalEnv(tempDirs.create());
    const dataDir = env.OPENSTUDY_DATA_DIR ?? "";
    withVolume(dataDir, () => undefined);
    const database = openDatabase({ dataDir });
    const scheduler = startInstanceCleanupScheduler(database, { tickIntervalMs: 60 * 60 * 1_000 });
    try {
      expect(scheduler.runTick()).not.toBeNull();
      expect((await restorePrep(dataDir)).exitCode).toBe(0);
      expect(scheduler.runTick()).toBeNull();
      expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);
      expect(scheduler.runTick()).toBeNull();
    } finally {
      scheduler.stop();
      database.close();
    }
  });

  test("the admin CLI reconciles access during the hold, and the reconciled access works after --complete", async () => {
    const env = createValidLocalEnv(tempDirs.create());
    const dataDir = env.OPENSTUDY_DATA_DIR ?? "";
    const cliEnv = { OPENSTUDY_DATA_DIR: dataDir };
    const preRestore = createInstanceRuntime();
    preRestore.bootstrap(env);
    preRestore.close();
    const withPassword = (password: string) => ({
      ...captureIo().io,
      readStdin: async () => `${password}\n`,
    });
    expect(
      await runAdminCli(
        ["create-local-admin", "--email", "admin@example.com", "--password-stdin"],
        cliEnv,
        withPassword("restored-password-001"),
      ),
    ).toBe(0);
    expect((await restorePrep(dataDir)).exitCode).toBe(0);

    const listed = captureIo();
    expect(await runAdminCli(["list-users"], cliEnv, listed.io)).toBe(0);
    const adminId = /user_id=(\S+) email=admin@example\.com role=admin/.exec(
      listed.out.join("\n"),
    )?.[1];
    if (!adminId) throw new Error(`Admin not listed: ${listed.out.join("\n")}`);
    expect(
      await runAdminCli(
        ["recover-admin", "--user-id", adminId, "--reset-password", "--password-stdin"],
        cliEnv,
        withPassword("reconciled-password-002"),
      ),
    ).toBe(0);
    expect(
      await runAdminCli(
        ["reset-local-password", "--user-id", adminId, "--password-stdin"],
        cliEnv,
        withPassword("reconciled-password-003"),
      ),
    ).toBe(0);

    expect(() => createInstanceRuntime().bootstrap(env)).toThrow(/restore hold/);
    expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);

    const reopened = createInstanceRuntime();
    try {
      reopened.bootstrap(env);
      const cookie = await signIn(reopened, "admin@example.com", "reconciled-password-003");
      expect((await reopened.getActiveSession(new Headers({ cookie })))?.user.email).toBe(
        "admin@example.com",
      );
    } finally {
      reopened.close();
    }
  });

  describe("reconciliation report", () => {
    function seedUsers(dataDir: string, auth: AuthConfig) {
      withVolume(dataDir, (db) => {
        stampInstanceAuthLock(db, auth);
        const at = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms);
        const users = [
          { id: "owner", role: "admin", disabledAt: null },
          { id: "learner", role: "user", disabledAt: null },
          { id: "former-admin", role: "admin", disabledAt: at(60_000) },
          { id: "leaver", role: "user", disabledAt: at(120_000) },
        ] as const;
        users.forEach(({ id, role, disabledAt }, index) => {
          db.db
            .insert(user)
            .values({
              id,
              name: id,
              email: `${id}@example.test`,
              role,
              disabledAt,
              createdAt: at(index),
              updatedAt: at(index),
            })
            .run();
        });
      });
    }

    test("lists Instance Admins, disabled Users, and the local sign-in mode", async () => {
      const volume = tempDirs.create();
      seedUsers(volume, { mode: "local" });

      const prep = await restorePrep(volume);
      expect(prep.exitCode).toBe(0);
      const report = prep.out.join("\n");
      expect(report).toContain(
        [
          "[openstudy:admin] Sign-in mode: local",
          "[openstudy:admin] Instance Admins (2):",
          "[openstudy:admin]   user_id=owner email=owner@example.test status=active",
          "[openstudy:admin]   user_id=former-admin email=former-admin@example.test status=disabled",
          "[openstudy:admin] Disabled Users (2):",
          "[openstudy:admin]   user_id=former-admin email=former-admin@example.test role=admin disabled_at=2026-01-01T00:01:00.000Z",
          "[openstudy:admin]   user_id=leaver email=leaver@example.test role=user disabled_at=2026-01-01T00:02:00.000Z",
        ].join("\n"),
      );
      expect(report).toContain('"restore-prep --complete"');
      expect(report).toMatch(/Fix differences with .*disable-user, enable-user/);
      expect(report).not.toContain("IdP");
    });

    test("reminds the operator to check IdP admission only in OIDC mode", async () => {
      const volume = tempDirs.create();
      seedUsers(volume, {
        mode: "oidc",
        issuer: "https://idp.example.test",
        clientId: "openstudy",
      });

      const report = (await restorePrep(volume)).out.join("\n");
      expect(report).toContain(
        "[openstudy:admin] Sign-in mode: oidc (issuer https://idp.example.test)",
      );
      expect(report).toMatch(/IdP still admits only/);
    });
  });

  describe("required password resets", () => {
    const LEARNER_PASSWORD = "learner-restored-password-001";

    /** A live local Instance with the CLI-created admin and a second local User. */
    async function startWithLearner(
      extraEnv: Record<string, string> = {},
      options?: Parameters<typeof createInstanceRuntime>[0],
    ) {
      const started = await startWithAdmin(extraEnv, options);
      const invited = await asUser(started.runtime, started.adminId).admin.createInvitation({
        email: "learner@example.com",
      });
      if (!invited.ok) throw new Error(invited.error);
      const redeemed = await started.runtime.redeemInvitation({
        token: invited.token,
        name: "Learner",
        password: LEARNER_PASSWORD,
        headers: new Headers({ origin }),
      });
      expect(redeemed.status).toBe(201);
      const { user: learner } = (await redeemed.json()) as { user: { id: string } };
      started.runtime.close();
      return { ...started, learnerId: learner.id };
    }

    test("restore-prep flags the chosen Users and lists them in the report", async () => {
      const { dataDir, learnerId } = await startWithLearner();

      const prep = await restorePrep(dataDir, "--require-password-reset", learnerId);
      expect(prep.err).toEqual([]);
      expect(prep.exitCode).toBe(0);
      expect(prep.out.join("\n")).toContain(
        [
          "[openstudy:admin] Required password resets (1):",
          `[openstudy:admin]   user_id=${learnerId} email=learner@example.com`,
        ].join("\n"),
      );
    });

    function attemptSignIn(
      runtime: ReturnType<typeof createInstanceRuntime>,
      email: string,
      password: string,
    ) {
      return runtime.handleAuthRequest(
        new Request(`${origin}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ email, password }),
        }),
      );
    }

    test("a flagged User's sign-in is refused as needing a reset; other Users sign in normally", async () => {
      const { env, dataDir, learnerId } = await startWithLearner();
      expect((await restorePrep(dataDir, "--require-password-reset", learnerId)).exitCode).toBe(0);
      expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);

      const restored = createInstanceRuntime();
      try {
        restored.bootstrap(env);
        const refused = await attemptSignIn(restored, "learner@example.com", LEARNER_PASSWORD);
        expect(refused.status).toBe(403);
        expect(refused.headers.getSetCookie().join(";")).not.toContain("session_token");
        expect(await refused.json()).toMatchObject({
          code: "PASSWORD_RESET_REQUIRED",
          message: expect.stringMatching(/password reset is required/i),
        });

        // Without the right password the response is the same as for an unknown email, so the
        // flag reveals nothing about which accounts exist.
        const wrongPassword = await attemptSignIn(
          restored,
          "learner@example.com",
          "not-it-0000001",
        );
        const unknownEmail = await attemptSignIn(restored, "nobody@example.com", "not-it-0000001");
        expect(wrongPassword.status).toBe(unknownEmail.status);
        expect(await wrongPassword.json()).toEqual(await unknownEmail.json());

        await signIn(restored, ADMIN_EMAIL, ADMIN_PASSWORD);
      } finally {
        restored.close();
      }
    });

    test("resetting the password with the admin CLI clears the flag", async () => {
      const { env, dataDir, learnerId } = await startWithLearner();
      expect((await restorePrep(dataDir, "--require-password-reset-all")).exitCode).toBe(0);
      const reset = await runAdminCli(
        ["reset-local-password", "--user-id", learnerId, "--password-stdin"],
        { OPENSTUDY_DATA_DIR: dataDir },
        { ...captureIo().io, readStdin: async () => "learner-new-password-0002\n" },
      );
      expect(reset).toBe(0);
      const report = (await restorePrep(dataDir)).out.join("\n");
      expect(report).toMatch(
        /Required password resets \(1\):\n\[openstudy:admin\] {3}user_id=\S+ email=admin@example\.com\n/,
      );
      expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);

      const restored = createInstanceRuntime();
      try {
        restored.bootstrap(env);
        await signIn(restored, "learner@example.com", "learner-new-password-0002");
        // The admin, still flagged by --require-password-reset-all, stays refused.
        expect((await attemptSignIn(restored, ADMIN_EMAIL, ADMIN_PASSWORD)).status).toBe(403);
      } finally {
        restored.close();
      }
    });

    test("resetting the password through the reset email clears the flag", async () => {
      const smtpEnv = {
        OPENSTUDY_SMTP_HOST: "mail.example.com",
        OPENSTUDY_SMTP_PORT: "587",
        OPENSTUDY_SMTP_FROM: "noreply@example.com",
      };
      const sent: string[] = [];
      const sendMail = async ({ text }: { text: string }) => {
        sent.push(text);
      };
      const { env, dataDir, learnerId } = await startWithLearner(smtpEnv, { sendMail });
      // Password reset is only offered to verified mailboxes.
      withVolume(dataDir, (db) =>
        db.sqlite.query("UPDATE user SET email_verified = 1 WHERE id = ?").run(learnerId),
      );
      expect((await restorePrep(dataDir, "--require-password-reset", learnerId)).exitCode).toBe(0);
      expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);

      const restored = createInstanceRuntime({ sendMail });
      try {
        restored.bootstrap(env);
        const requested = await restored.handleAuthRequest(
          new Request(`${origin}/api/auth/request-password-reset`, {
            method: "POST",
            headers: { "content-type": "application/json", origin },
            body: JSON.stringify({
              email: "learner@example.com",
              redirectTo: `${origin}/reset-password`,
            }),
          }),
        );
        expect(requested.status).toBe(200);
        const resetToken = sent.at(-1)?.match(/reset-password\/([A-Za-z0-9_-]+)/)?.[1];
        if (!resetToken) throw new Error("No reset link was sent");
        const reset = await restored.handleAuthRequest(
          new Request(`${origin}/api/auth/reset-password`, {
            method: "POST",
            headers: { "content-type": "application/json", origin },
            body: JSON.stringify({ token: resetToken, newPassword: "learner-new-password-0003" }),
          }),
        );
        expect(reset.status).toBe(200);
        await signIn(restored, "learner@example.com", "learner-new-password-0003");
      } finally {
        restored.close();
      }
    });

    test("is rejected in OIDC mode, and invalid requests change nothing", async () => {
      const oidcVolume = tempDirs.create();
      withVolume(oidcVolume, (db) =>
        stampInstanceAuthLock(db, {
          mode: "oidc",
          issuer: "https://idp.example.test",
          clientId: "openstudy",
        }),
      );
      for (const flags of [
        ["--require-password-reset", "someone"],
        ["--require-password-reset-all"],
      ]) {
        const rejected = await restorePrep(oidcVolume, ...flags);
        expect(rejected.exitCode).toBe(1);
        expect(rejected.err.join("\n")).toMatch(/only for local sign-in.*OIDC/);
      }

      const { dataDir, learnerId } = await startWithLearner();
      const invalid = [
        ["--require-password-reset", learnerId, "--require-password-reset", "no-such-user"],
        ["--require-password-reset", learnerId, "--require-password-reset-all"],
        ["--complete", "--require-password-reset", learnerId],
      ];
      for (const flags of invalid) {
        const rejected = await restorePrep(dataDir, ...flags);
        expect(rejected.exitCode).toBe(1);
        expect(rejected.out).toEqual([]);
      }
      expect((await restorePrep(dataDir, "--require-password-reset", "no-such-user")).err).toEqual([
        '[openstudy:admin] Error: No User found with exact ID "no-such-user".',
      ]);
      // None of the rejected runs flagged anyone or set the hold.
      expect((await restorePrep(dataDir, "--complete")).out).toEqual([
        "[openstudy:admin] No restore hold is in place.",
      ]);
      expect((await restorePrep(dataDir)).out).toContain(
        "[openstudy:admin] Required password resets (0):",
      );
    });
  });

  test("revokes every restored PAT: it gets 401 on /api/v1 and is listed as revoked", async () => {
    const { env, dataDir, adminId, runtime: preRestore } = await startWithAdmin();
    const minted = ["Sync script", "Backup job"].map((label) => {
      const result = asUser(preRestore, adminId).account.createPersonalAccessToken({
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
    expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);

    const restored = createInstanceRuntime();
    try {
      restored.bootstrap(env);
      for (const { secret } of minted) {
        expect((await listDecks(restored, secret)).status).toBe(401);
      }
      const listed = asUser(restored, adminId).account.listPersonalAccessTokens();
      if (!listed.ok) throw new Error(listed.error);
      expect(listed.tokens.map(({ label, status }) => [label, status]).sort()).toEqual([
        ["Backup job", "revoked"],
        ["Sync script", "revoked"],
      ]);
      // A replacement PAT created after the restore works.
      const replacement = asUser(restored, adminId).account.createPersonalAccessToken({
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
      const created = await asUser(preRestore, adminId).admin.createInvitation({ email });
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
    expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);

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
    expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);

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

  test("invalidates outstanding email-verification links", async () => {
    const smtpEnv = {
      OPENSTUDY_SMTP_HOST: "mail.example.com",
      OPENSTUDY_SMTP_PORT: "587",
      OPENSTUDY_SMTP_FROM: "noreply@example.com",
    };
    const sent: string[] = [];
    const sendMail = async ({ text }: { text: string }) => {
      sent.push(text);
    };
    const {
      env,
      dataDir,
      adminId,
      runtime: preRestore,
    } = await startWithAdmin(smtpEnv, { sendMail });

    const requested = await asUser(preRestore, adminId).account.requestEmailVerification();
    if (!requested.ok) throw new Error(requested.error);
    const verifyToken = sent[0]?.match(/\/verify-email\/([A-Za-z0-9_-]+)/)?.[1];
    if (!verifyToken) throw new Error("No verification link was sent");
    preRestore.close();

    const prep = await restorePrep(dataDir);
    expect(prep.exitCode).toBe(0);
    expect(prep.out.join("\n")).toContain("Invalidated 1 email-verification links.");
    expect((await restorePrep(dataDir, "--complete")).exitCode).toBe(0);

    const restored = createInstanceRuntime({ sendMail });
    try {
      restored.bootstrap({ ...env, ...smtpEnv });
      expect(restored.verifyEmail(verifyToken)).toMatchObject({
        ok: false,
        status: 404,
        reason: "invalid",
      });
      const freshCookie = await signIn(restored, ADMIN_EMAIL, ADMIN_PASSWORD);
      const session = await restored.getActiveSession(new Headers({ cookie: freshCookie }));
      expect(session?.user.emailVerified).toBe(false);
    } finally {
      restored.close();
    }
  });
});
