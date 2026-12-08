import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { cpSync } from "node:fs";
import { ensureUserCollectionSeeded, migrateDatabase, openDatabase, user } from "@openstudy/db";
import type { CollectionCursor } from "@openstudy/domain";
import { runAdminCli } from "./admin-cli";
import { stampInstanceAuthLock } from "./auth-lock";
import { createCollectionNote, updateCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot } from "./collection-snapshot-service";
import { getUserCollectionChanges } from "./collection-sync-service";
import type { AuthConfig } from "./config";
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
    const env = createValidLocalEnv(tempDirs.create());
    const dataDir = env.OPENSTUDY_DATA_DIR ?? "";
    const password = "restore-prep-password-001";
    const preRestore = createInstanceRuntime();
    preRestore.bootstrap(env);
    const created = await runAdminCli(
      ["create-local-admin", "--email", "admin@example.com", "--password-stdin"],
      { OPENSTUDY_DATA_DIR: dataDir },
      { ...captureIo().io, readStdin: async () => `${password}\n` },
    );
    expect(created).toBe(0);
    const cookies = [
      await signIn(preRestore, "admin@example.com", password),
      await signIn(preRestore, "admin@example.com", password),
    ];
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
      const fresh = await signIn(restored, "admin@example.com", password);
      expect((await restored.getActiveSession(new Headers({ cookie: fresh })))?.user.email).toBe(
        "admin@example.com",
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
});
