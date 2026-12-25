import { join } from "node:path";
import {
  ensureUserCollectionSeeded,
  openDatabase,
  session as sessionTable,
  user as userTable,
} from "@openstudy/db";
import type { ApiScope } from "@openstudy/domain";
import { hashPassword } from "better-auth/crypto";
import {
  type CreateInstanceRuntimeOptions,
  createInstanceRuntime,
  type InstanceRuntime,
} from "../runtime";
import type { SessionUserHandle } from "../runtime-registry";
import { asUser, createTempDirTracker, createValidLocalEnv } from "../test-helpers";
import {
  createOpenApiContract,
  type OpenApiContract,
  recordPublicApiExchange,
} from "./openapi-contract";
import type { OpenApiDocument } from "./openapi-types";

export const PUBLIC_API_TEST_ORIGIN = "https://study.example.com";

export interface SeedUserOptions {
  readonly email?: string;
  readonly role?: "admin" | "user";
  /** Seeds a local credential so the User can sign in for a browser session. */
  readonly password?: string;
  /** False leaves the time zone unchosen, as a first OIDC or local Admin sign-in does. Default UTC. */
  readonly choseTimezone?: boolean;
  /** Study Day rollover hour (0-23). Defaults to `(new Date().getUTCHours() + 12) % 24`. */
  readonly dayRolloverHour?: number;
}

export interface PublicApiRequestOptions {
  readonly method?: string;
  /** Sent as `Authorization: Bearer <token>`. */
  readonly token?: string;
  readonly headers?: Record<string, string>;
  /** A string, `FormData` (multipart), or a stream for bounded-read tests. */
  readonly body?: string | FormData | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
}

export interface PublicApiHarness {
  readonly runtime: InstanceRuntime;
  readonly dataDir: string;
  seedUser(options?: SeedUserOptions): Promise<string>;
  /** The ID of a signed-in browser session recorded for `userId`, as signing in would; one per User. */
  sessionOf(userId: string): string;
  /** Handles bound to `userId` and its `sessionOf` browser session, as admitting its request would. */
  actAs(userId: string): SessionUserHandle;
  mintToken(
    userId: string,
    scopes: readonly ApiScope[],
    options?: { readonly expiresInDays?: number },
  ): { readonly id: string; readonly secret: string };
  /**
   * Calls the public API in-process; `path` is relative to `/api/v1`. Rejects when the
   * response does not match the served OpenAPI document (see `expectPublicApiContract`).
   */
  request(path: string, options?: PublicApiRequestOptions): Promise<Response>;
  /** Signs in with a seeded password and returns the session cookie header. */
  signIn(email: string, password: string): Promise<string>;
}

const contractsByDocument = new Map<string, OpenApiContract>();
const contractsByRuntime = new WeakMap<InstanceRuntime, Promise<OpenApiContract>>();

async function loadContract(runtime: InstanceRuntime): Promise<OpenApiContract> {
  const response = await runtime.handlePublicApiRequest(
    new Request(`${PUBLIC_API_TEST_ORIGIN}/api/v1/openapi.json`),
  );
  if (response.status !== 200) throw new Error(`openapi.json returned ${response.status}`);
  const text = await response.text();
  let contract = contractsByDocument.get(text);
  if (!contract) {
    contract = createOpenApiContract(JSON.parse(text) as OpenApiDocument);
    contractsByDocument.set(text, contract);
  }
  return contract;
}

/**
 * Throws unless the response matches the operation the runtime's served OpenAPI document
 * gives for this request. `harness.request` runs it on every exchange, so each API test
 * is also a contract test.
 */
export async function expectPublicApiContract(
  runtime: InstanceRuntime,
  request: Request,
  response: Response,
): Promise<void> {
  let contract = contractsByRuntime.get(runtime);
  if (!contract) {
    contract = loadContract(runtime);
    contractsByRuntime.set(runtime, contract);
  }
  const exchange = await recordPublicApiExchange(request, response);
  const violations = (await contract).checkExchange(exchange);
  if (violations.length > 0) {
    throw new Error(
      `The /api/v1 response does not match the OpenAPI contract:\n- ${violations.join("\n- ")}`,
    );
  }
}

/** Boots isolated Instance runtimes for in-process `/api/v1` tests. Call `cleanup` in `afterEach`. */
export function createPublicApiHarnessTracker(prefix = "openstudy-public-api-test-") {
  const tempDirs = createTempDirTracker(prefix);
  const runtimes: InstanceRuntime[] = [];

  async function start(
    env: Record<string, string> = {},
    runtimeOptions?: CreateInstanceRuntimeOptions,
  ): Promise<PublicApiHarness> {
    const dir = tempDirs.create();
    const runtime = createInstanceRuntime(runtimeOptions);
    runtimes.push(runtime);
    runtime.bootstrap(createValidLocalEnv(dir, env));
    const dataDir = join(dir, "data");
    let seeded = 0;
    const sessions = new Map<string, string>();

    function sessionOf(userId: string): string {
      const existing = sessions.get(userId);
      if (existing) return existing;
      const id = crypto.randomUUID();
      const now = Date.now();
      const conn = openDatabase({ dataDir });
      try {
        conn.db
          .insert(sessionTable)
          .values({
            id,
            token: crypto.randomUUID(),
            userId,
            expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1_000),
            createdAt: new Date(now),
            updatedAt: new Date(now),
          })
          .run();
      } finally {
        conn.close();
      }
      sessions.set(userId, id);
      return id;
    }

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
          ensureUserCollectionSeeded(conn, id, {
            ...(options.choseTimezone === false ? {} : { timezone: "UTC" }),
            dayRolloverHour: options.dayRolloverHour ?? (new Date().getUTCHours() + 12) % 24,
          });
        } finally {
          conn.close();
        }
        return id;
      },
      sessionOf,
      actAs(userId) {
        return runtime.actAs({ userId, sessionId: sessionOf(userId) });
      },
      mintToken(userId, scopes, options = {}) {
        // PATs are not tied to a browser session, so none is recorded.
        const result = asUser(runtime, userId).account.createPersonalAccessToken({
          label: `Test ${scopes.join(" ")}`,
          scopes,
          ...(options.expiresInDays === undefined ? {} : { expiresInDays: options.expiresInDays }),
        });
        if (!result.ok) throw new Error(`Could not mint PAT: ${result.error}`);
        return { id: result.token.id, secret: result.secret };
      },
      async request(path, options = {}) {
        const headers = new Headers(options.headers);
        if (options.token !== undefined) headers.set("authorization", `Bearer ${options.token}`);
        const request = new Request(`${PUBLIC_API_TEST_ORIGIN}/api/v1${path}`, {
          method: options.method ?? "GET",
          headers,
          body: options.body,
        });
        const response = await runtime.handlePublicApiRequest(request.clone());
        await expectPublicApiContract(runtime, request, response);
        return response;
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
