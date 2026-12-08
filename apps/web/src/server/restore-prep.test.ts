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
});
