import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ensureUserCollectionSeeded,
  migrateDatabase,
  openDatabase,
  user as userTable,
} from "@openstudy/db";
import { hashPassword } from "better-auth/crypto";
import { runAdminCli } from "./admin-cli";
import { OIDC_PROVIDER_ID } from "./auth";
import { type OidcTestStub, startOidcTestStub } from "./oidc-test-stub";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import { asUser, createTempDirTracker, createValidLocalEnv, writeSecretFile } from "./test-helpers";

const tempDirs = createTempDirTracker("openstudy-col-seed-web-");
const runtimes: InstanceRuntime[] = [];
const stubs: OidcTestStub[] = [];
const restoreFns: Array<() => void> = [];

afterEach(() => {
  for (const restore of restoreFns.splice(0)) {
    restore();
  }
  for (const runtime of runtimes.splice(0)) {
    runtime.close();
  }
  for (const stub of stubs.splice(0)) {
    stub.stop();
  }
  tempDirs.cleanup();
});

/** The User's time zone, Automatic mode, and whether they still have to choose it before studying. */
function timezoneState(runtime: InstanceRuntime, userId: string) {
  const overview = asUser(runtime, userId).collection.getCollectionOverview();
  if (!overview.ok) throw new Error(overview.error);
  const { collection, timezoneAwaitingChoice } = overview.data;
  return {
    timezone: collection.timezone,
    automatic: collection.timezoneAutomatic,
    awaiting: timezoneAwaitingChoice,
  };
}

function collectCookieJar(responses: Response[]): string {
  const jar = new Map<string, string>();
  for (const res of responses) {
    for (const raw of res.headers.getSetCookie()) {
      const pair = raw.split(";")[0]?.trim();
      if (!pair) continue;
      const eqIdx = pair.indexOf("=");
      if (eqIdx === -1) continue;
      const name = pair.slice(0, eqIdx);
      const val = pair.slice(eqIdx + 1);
      if (val === "") {
        jar.delete(name);
      } else {
        jar.set(name, val);
      }
    }
  }
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function createOidcEnv(dir: string, stub: OidcTestStub): Record<string, string> {
  const base = createValidLocalEnv(dir);
  const secretsDir = join(dir, "secrets");
  return {
    ...base,
    OPENSTUDY_AUTH_MODE: "oidc",
    OPENSTUDY_OIDC_ISSUER: stub.issuer,
    OPENSTUDY_OIDC_CLIENT_ID: stub.clientId,
    OPENSTUDY_OIDC_CLIENT_SECRET_FILE: writeSecretFile(
      secretsDir,
      "oidc_client_secret",
      stub.clientSecret,
    ),
  };
}

function assertSeededCollection(
  dataDir: string,
  userId: string,
): {
  collectionId: string;
  defaultPresetId: string;
  defaultDeckId: string;
  noteTypeIds: string[];
} {
  const conn = openDatabase({ dataDir });
  try {
    const col = conn.sqlite
      .query<{ id: string; user_id: string }, [string]>(
        "SELECT id, user_id FROM collections WHERE user_id = ? LIMIT 1",
      )
      .get(userId);
    expect(col).not.toBeNull();
    if (!col) throw new Error(`Missing Collection for user ${userId}`);

    const presets = conn.sqlite
      .query<{ id: string; is_default: number }, [string]>(
        "SELECT id, is_default FROM deck_presets WHERE collection_id = ?",
      )
      .all(col.id);
    expect(presets).toHaveLength(1);
    expect(presets[0]?.is_default).toBe(1);

    const deckRows = conn.sqlite
      .query<{ id: string; name: string; is_default: number }, [string]>(
        "SELECT id, name, is_default FROM decks WHERE collection_id = ?",
      )
      .all(col.id);
    expect(deckRows).toHaveLength(1);
    expect(deckRows[0]?.is_default).toBe(1);
    expect(deckRows[0]?.name).toBe("Default");

    const ntRows = conn.sqlite
      .query<{ id: string; name: string }, [string]>(
        "SELECT id, name FROM note_types WHERE collection_id = ?",
      )
      .all(col.id);
    expect(ntRows).toHaveLength(6);
    expect(ntRows.map((nt) => nt.name).sort()).toEqual([
      "Basic",
      "Basic (and reversed card)",
      "Basic (optional reversed card)",
      "Basic (type in the answer)",
      "Cloze",
      "Image Occlusion",
    ]);

    const tplRows = conn.sqlite
      .query<{ id: string }, [string]>("SELECT id FROM card_templates WHERE collection_id = ?")
      .all(col.id);
    expect(tplRows).toHaveLength(8);

    const defaultPreset = presets[0];
    const defaultDeck = deckRows[0];
    if (!defaultPreset || !defaultDeck) {
      throw new Error(`Missing default preset or deck for user ${userId}`);
    }

    return {
      collectionId: col.id,
      defaultPresetId: defaultPreset.id,
      defaultDeckId: defaultDeck.id,
      noteTypeIds: ntRows.map((nt) => nt.id),
    };
  } finally {
    conn.close();
  }
}

describe("per-User Default Collection seeding & runtime command seam", () => {
  test("seeds isolated Collections on bootstrap local admin creation and invitation redemption, and enforces ownership via runtime handle", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const dataDir = join(dir, "data");

    const conn = openDatabase({ dataDir });
    migrateDatabase(conn);
    conn.close();

    // 1. Bootstrap initial local Admin via CLI -> must seed Admin's Collection immediately
    const adminPassword = "initial-admin-password-001";
    const exitCode = await runAdminCli(
      ["create-local-admin", "--email", "admin@example.com", "--name", "Admin", "--password-stdin"],
      { OPENSTUDY_DATA_DIR: dataDir },
      {
        readStdin: async () => `${adminPassword}\n`,
        stdout: () => {},
        stderr: () => {},
      },
    );
    expect(exitCode).toBe(0);

    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    // Sign in Admin (must stay idempotent without duplicating seeded rows)
    const adminSignIn = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({ email: "admin@example.com", password: adminPassword }),
      }),
    );
    expect(adminSignIn.status).toBe(200);
    const adminSession = await runtime.getActiveSession(
      new Headers({ cookie: collectCookieJar([adminSignIn]) }),
    );
    expect(adminSession).not.toBeNull();
    if (!adminSession) throw new Error("Expected active admin session");
    const adminId = adminSession.user.id;

    const adminSeed = assertSeededCollection(dataDir, adminId);
    expect(timezoneState(runtime, adminId)).toEqual({
      timezone: "UTC",
      automatic: true,
      awaiting: true,
    });

    // 2. Invite & redeem a second User -> must seed an isolated Collection
    const invite = await asUser(runtime, adminId).admin.createInvitation({
      email: "learner@example.com",
      expiresInHours: 24,
    });
    expect(invite.ok).toBe(true);
    if (!invite.ok) throw new Error(invite.error);

    const redeemRes = await runtime.redeemInvitation({
      token: invite.token,
      name: "Learner",
      password: "learner-super-secret-pass",
      headers: new Headers({ "user-agent": "test-agent" }),
    });
    expect(redeemRes.status).toBe(201);
    const redeemedBody = (await redeemRes.json()) as { user: { id: string } };
    const learnerId = redeemedBody.user.id;

    const learnerSeed = assertSeededCollection(dataDir, learnerId);

    // Strict isolation: zero shared row IDs between Admin and Learner
    expect(adminSeed.collectionId).not.toBe(learnerSeed.collectionId);
    expect(adminSeed.defaultPresetId).not.toBe(learnerSeed.defaultPresetId);
    expect(adminSeed.defaultDeckId).not.toBe(learnerSeed.defaultDeckId);
    for (const id of adminSeed.noteTypeIds) {
      expect(learnerSeed.noteTypeIds).not.toContain(id);
    }

    // 3. Each runtime handle acts only in its own User's Collection
    const adminCollection = asUser(runtime, adminId).collection.getUserCollection();
    expect(adminCollection?.id).toBe(adminSeed.collectionId);

    const learnerDeck = asUser(runtime, learnerId).collection.createDeck({
      id: "deck-learner-1",
      name: "Physics",
      presetId: learnerSeed.defaultPresetId,
      operationId: "op-learner-deck",
      baseRevision: 0,
    });
    expect(learnerDeck.ok).toBe(true);
    expect(asUser(runtime, learnerId).collection.getUserCollection()?.id).toBe(
      learnerSeed.collectionId,
    );
  });

  test("seeds isolated Collection on OIDC first sign-in and stays idempotent across subsequent sign-ins", async () => {
    const stub = await startOidcTestStub({
      initialUser: {
        sub: "sub-oidc-seed-001",
        email: "oidc-learner@example.com",
        name: "OIDC Learner",
        emailVerified: true,
      },
    });
    stubs.push(stub);
    restoreFns.push(stub.installScopedFetchTls());

    const dir = tempDirs.create();
    const env = createOidcEnv(dir, stub);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    async function signInOidc() {
      const initRes = await runtime.handleAuthRequest(
        new Request("https://study.example.com/api/auth/sign-in/social", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://study.example.com",
          },
          body: JSON.stringify({
            provider: OIDC_PROVIDER_ID,
            callbackURL: "/app",
            errorCallbackURL: "/sign-in",
            disableRedirect: true,
          }),
        }),
      );
      expect(initRes.status).toBe(200);
      const initBody = (await initRes.json()) as { url: string };
      const authzRes = await fetch(initBody.url, { redirect: "manual" });
      const callbackUrl = authzRes.headers.get("location") ?? "";
      const callbackRes = await runtime.handleAuthRequest(
        new Request(callbackUrl, {
          method: "GET",
          headers: { cookie: collectCookieJar([initRes]) },
        }),
      );
      expect(callbackRes.status).toBe(302);
      return runtime.getActiveSession(
        new Headers({ cookie: collectCookieJar([initRes, callbackRes]) }),
      );
    }

    const firstSession = await signInOidc();
    expect(firstSession).not.toBeNull();
    if (!firstSession) throw new Error("Expected active OIDC session");
    const firstSeed = assertSeededCollection(join(dir, "data"), firstSession.user.id);

    const userId = firstSession.user.id;
    expect(timezoneState(runtime, userId)).toEqual({
      timezone: "UTC",
      automatic: true,
      awaiting: true,
    });
    asUser(runtime, userId).collection.updateCollectionPreferences({ timezone: "Asia/Tokyo" });

    // Second OIDC sign-in must stay idempotent with the exact same Collection IDs
    const secondSession = await signInOidc();
    expect(secondSession?.user.id).toBe(firstSession.user.id);
    const secondSeed = assertSeededCollection(join(dir, "data"), firstSession.user.id);
    expect(secondSeed.collectionId).toBe(firstSeed.collectionId);
    expect(secondSeed.defaultDeckId).toBe(firstSeed.defaultDeckId);
    expect(timezoneState(runtime, userId)).toEqual({
      timezone: "Asia/Tokyo",
      automatic: true,
      awaiting: false,
    });
  });

  test("seeds a pre-existing unseeded User on first sign-in", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    // Simulate a legacy User existing prior to migration 0002 (no Collection row yet)
    const userId = "usr-legacy-001";
    const password = "legacy-user-password-123";
    const passwordHash = await hashPassword(password);
    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      const now = new Date();
      conn.db
        .insert(userTable)
        .values({
          id: userId,
          name: "Legacy User",
          email: "legacy@example.com",
          emailVerified: false,
          role: "user",
          disabledAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      conn.sqlite
        .query(
          "INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
        )
        .run(crypto.randomUUID(), userId, userId, passwordHash, now.getTime(), now.getTime());
    } finally {
      conn.close();
    }

    // First sign-in triggers idempotent seeding
    const signInRes = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({ email: "legacy@example.com", password }),
      }),
    );
    expect(signInRes.status).toBe(200);

    assertSeededCollection(join(dir, "data"), userId);
  });

  test("the first start after the upgrade moves a Collection on UTC to the container's TZ", () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);
    runtime.close();
    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      conn.db
        .insert(userTable)
        .values({
          id: "usr-utc",
          name: "UTC User",
          email: "utc@example.com",
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .run();
      ensureUserCollectionSeeded(conn, "usr-utc", { timezone: "UTC" });
      conn.sqlite.run("UPDATE instance_metadata SET schema_version = 22");
    } finally {
      conn.close();
    }

    runtime.bootstrap({ ...env, TZ: "America/Los_Angeles" });
    expect(timezoneState(runtime, "usr-utc")).toEqual({
      timezone: "America/Los_Angeles",
      automatic: true,
      awaiting: false,
    });
  });

  test("keeps the time zone chosen at invitation redemption, and asks at the first sign-in when it was invalid or omitted", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const dataDir = join(dir, "data");

    const conn = openDatabase({ dataDir });
    migrateDatabase(conn);
    conn.close();

    const adminPassword = "initial-admin-password-tz";
    const exitCode = await runAdminCli(
      ["create-local-admin", "--email", "admin@example.com", "--name", "Admin", "--password-stdin"],
      { OPENSTUDY_DATA_DIR: dataDir },
      {
        readStdin: async () => `${adminPassword}\n`,
        stdout: () => {},
        stderr: () => {},
      },
    );
    expect(exitCode).toBe(0);

    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const adminSignIn = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({ email: "admin@example.com", password: adminPassword }),
      }),
    );
    expect(adminSignIn.status).toBe(200);
    const adminSession = await runtime.getActiveSession(
      new Headers({ cookie: collectCookieJar([adminSignIn]) }),
    );
    if (!adminSession) throw new Error("Expected admin session");

    // 1. Valid IANA timezone -> persisted on newly seeded Collection
    const inviteTokyo = await asUser(runtime, adminSession.user.id).admin.createInvitation({
      email: "tokyo@example.com",
      expiresInHours: 24,
    });
    expect(inviteTokyo.ok).toBe(true);
    if (!inviteTokyo.ok) throw new Error(inviteTokyo.error);

    const redeemTokyo = await runtime.redeemInvitation({
      token: inviteTokyo.token,
      name: "Tokyo Learner",
      password: "tokyo-learner-password-123",
      timezone: "Asia/Tokyo",
      headers: new Headers({ "user-agent": "test-agent" }),
    });
    expect(redeemTokyo.status).toBe(201);
    const tokyoBody = (await redeemTokyo.json()) as { user: { id: string } };
    expect(timezoneState(runtime, tokyoBody.user.id)).toEqual({
      timezone: "Asia/Tokyo",
      automatic: true,
      awaiting: false,
    });

    // 1b. Explicit fixed timezone on invitation redemption
    const inviteFixed = await asUser(runtime, adminSession.user.id).admin.createInvitation({
      email: "fixed-tz@example.com",
      expiresInHours: 24,
    });
    expect(inviteFixed.ok).toBe(true);
    if (!inviteFixed.ok) throw new Error(inviteFixed.error);

    const redeemFixed = await runtime.redeemInvitation({
      token: inviteFixed.token,
      name: "Fixed TZ Learner",
      password: "fixed-tz-password-123",
      timezone: "Asia/Seoul",
      timezoneAutomatic: false,
      headers: new Headers({ "user-agent": "test-agent" }),
    });
    expect(redeemFixed.status).toBe(201);
    const fixedBody = (await redeemFixed.json()) as { user: { id: string } };
    expect(timezoneState(runtime, fixedBody.user.id)).toEqual({
      timezone: "Asia/Seoul",
      automatic: false,
      awaiting: false,
    });

    // 2. Invalid timezone -> redemption still works, on "UTC" until the User chooses
    const inviteInvalid = await asUser(runtime, adminSession.user.id).admin.createInvitation({
      email: "invalid-tz@example.com",
      expiresInHours: 24,
    });
    expect(inviteInvalid.ok).toBe(true);
    if (!inviteInvalid.ok) throw new Error(inviteInvalid.error);

    const redeemInvalid = await runtime.redeemInvitation({
      token: inviteInvalid.token,
      name: "Invalid TZ Learner",
      password: "invalid-tz-password-123",
      timezone: "Mars/Olympus_Mons",
      headers: new Headers({ "user-agent": "test-agent" }),
    });
    expect(redeemInvalid.status).toBe(201);
    const invalidBody = (await redeemInvalid.json()) as { user: { id: string } };
    expect(timezoneState(runtime, invalidBody.user.id)).toEqual({
      timezone: "UTC",
      automatic: true,
      awaiting: true,
    });

    // 3. Omitted timezone (an invitation page opened before the upgrade) -> the same
    const inviteOmitted = await asUser(runtime, adminSession.user.id).admin.createInvitation({
      email: "omitted-tz@example.com",
      expiresInHours: 24,
    });
    expect(inviteOmitted.ok).toBe(true);
    if (!inviteOmitted.ok) throw new Error(inviteOmitted.error);

    const redeemOmitted = await runtime.redeemInvitation({
      token: inviteOmitted.token,
      name: "Omitted TZ Learner",
      password: "omitted-tz-password-123",
      headers: new Headers({ "user-agent": "test-agent" }),
    });
    expect(redeemOmitted.status).toBe(201);
    const omittedBody = (await redeemOmitted.json()) as { user: { id: string } };
    expect(timezoneState(runtime, omittedBody.user.id)).toEqual({
      timezone: "UTC",
      automatic: true,
      awaiting: true,
    });
  });
});
