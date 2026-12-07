import { join } from "node:path";
import { openDatabase, user as userTable } from "@openstudy/db";
import type { ApiScope } from "@openstudy/domain";
import { hashPassword } from "better-auth/crypto";
import { createInstanceRuntime, type InstanceRuntime } from "../runtime";
import { createTempDirTracker, createValidLocalEnv } from "../test-helpers";

export const PUBLIC_API_TEST_ORIGIN = "https://study.example.com";

export interface SeedUserOptions {
  readonly email?: string;
  readonly role?: "admin" | "user";
  /** Seeds a local credential so the User can sign in for a browser session. */
  readonly password?: string;
}

export interface PublicApiRequestOptions {
  readonly method?: string;
  /** Sent as `Authorization: Bearer <token>`. */
  readonly token?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

export interface PublicApiHarness {
  readonly runtime: InstanceRuntime;
  readonly dataDir: string;
  seedUser(options?: SeedUserOptions): Promise<string>;
  mintToken(
    userId: string,
    scopes: readonly ApiScope[],
    options?: { readonly expiresInDays?: number },
  ): { readonly id: string; readonly secret: string };
  /** Calls the public API in-process; `path` is relative to `/api/v1`. */
  request(path: string, options?: PublicApiRequestOptions): Promise<Response>;
  /** Signs in with a seeded password and returns the session cookie header. */
  signIn(email: string, password: string): Promise<string>;
}

/** Boots isolated Instance runtimes for in-process `/api/v1` tests. Call `cleanup` in `afterEach`. */
export function createPublicApiHarnessTracker(prefix = "openstudy-public-api-test-") {
  const tempDirs = createTempDirTracker(prefix);
  const runtimes: InstanceRuntime[] = [];

  async function start(env: Record<string, string> = {}): Promise<PublicApiHarness> {
    const dir = tempDirs.create();
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(createValidLocalEnv(dir, env));
    const dataDir = join(dir, "data");
    let seeded = 0;

    return {
      runtime,
      dataDir,
      async seedUser(options = {}) {
        seeded += 1;
        const id = crypto.randomUUID();
        const email = options.email ?? `user-${seeded}@example.com`;
        const passwordHash = options.password ? await hashPassword(options.password) : null;
        const conn = openDatabase({ dataDir });
        try {
          const now = new Date();
          conn.db
            .insert(userTable)
            .values({
              id,
              name: email,
              email,
              emailVerified: false,
              role: options.role ?? "user",
              createdAt: now,
              updatedAt: now,
            })
            .run();
          if (passwordHash) {
            conn.sqlite
              .query(
                "INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
              )
              .run(crypto.randomUUID(), id, id, passwordHash, now.getTime(), now.getTime());
          }
        } finally {
          conn.close();
        }
        return id;
      },
      mintToken(userId, scopes, options = {}) {
        const result = runtime.createPersonalAccessToken(userId, {
          label: `Test ${scopes.join(" ")}`,
          scopes,
          ...(options.expiresInDays === undefined ? {} : { expiresInDays: options.expiresInDays }),
        });
        if (!result.ok) throw new Error(`Could not mint PAT: ${result.error}`);
        return { id: result.token.id, secret: result.secret };
      },
      request(path, options = {}) {
        const headers = new Headers(options.headers);
        if (options.token !== undefined) headers.set("authorization", `Bearer ${options.token}`);
        return runtime.handlePublicApiRequest(
          new Request(`${PUBLIC_API_TEST_ORIGIN}/api/v1${path}`, {
            method: options.method ?? "GET",
            headers,
            body: options.body,
          }),
        );
      },
      async signIn(email, password) {
        const response = await runtime.handleAuthRequest(
          new Request(`${PUBLIC_API_TEST_ORIGIN}/api/auth/sign-in/email`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: PUBLIC_API_TEST_ORIGIN },
            body: JSON.stringify({ email, password }),
          }),
        );
        if (response.status !== 200) throw new Error(`Sign-in failed: ${response.status}`);
        return response.headers
          .getSetCookie()
          .map((cookie) => cookie.split(";")[0]?.trim())
          .filter(Boolean)
          .join("; ");
      },
    };
  }

  function cleanup(): void {
    for (const runtime of runtimes.splice(0)) runtime.close();
    tempDirs.cleanup();
  }

  return { start, cleanup };
}
