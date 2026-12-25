import {
  createPublicApiHarnessTracker,
  PUBLIC_API_TEST_ORIGIN,
  type PublicApiHarness,
} from "../public-api/test-harness";
import { type CreateInstanceRuntimeOptions, createInstanceRuntime } from "../runtime";
import { type InstanceRuntimeHandle, registerGlobalInstanceRuntime } from "../runtime-registry";
import { APP_API_OPERATIONS, type AppApiPath, appApiHandlers } from "./index";
import type { AppApiMethod } from "./operation";

export const APP_API_TEST_ORIGIN = PUBLIC_API_TEST_ORIGIN;

const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");
type GlobalHolder = Record<symbol, InstanceRuntimeHandle | undefined>;

export interface AppApiRequestOptions {
  /** A `cookie` header, e.g. from `signIn`. */
  readonly cookie?: string;
  /** Sent as JSON with `content-type: application/json`. */
  readonly json?: unknown;
  /** A raw body (a string, or `FormData` for multipart). */
  readonly body?: string | FormData;
  readonly headers?: Record<string, string>;
  /** Sends a foreign `origin`; otherwise the request carries the Instance's own origin. */
  readonly crossOrigin?: boolean;
}

export interface AppApiHarness extends PublicApiHarness {
  /**
   * Calls an app API route in-process: `path` (e.g. "/api/collection/decks/d1?x=1") is matched
   * against the table's `$param` templates, and the request runs through the same
   * `appApiHandlers(P)[method]` the route file binds. A method the route does not serve throws.
   */
  call(method: AppApiMethod, path: string, options?: AppApiRequestOptions): Promise<Response>;
  /** Seeds a User with a password and returns its ID and a signed-in session cookie. */
  signedInUser(options?: {
    readonly role?: "admin" | "user";
    readonly email?: string;
    readonly choseTimezone?: boolean;
    readonly dayRolloverHour?: number;
  }): Promise<{ readonly userId: string; readonly cookie: string }>;
}

function matchTemplate(template: string, pathname: string): Record<string, string> | null {
  const expected = template.split("/");
  const actual = pathname.split("/");
  if (expected.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (const [i, segment] of expected.entries()) {
    const value = actual[i] ?? "";
    if (segment.startsWith("$")) params[segment.slice(1)] = decodeURIComponent(value);
    else if (segment !== value) return null;
  }
  return params;
}

/** Resolves a concrete path to its route ID and params; literal templates win over `$param` ones. */
export function matchAppApiPath(
  pathname: string,
): { readonly path: AppApiPath; readonly params: Record<string, string> } | null {
  const paths = [...new Set(APP_API_OPERATIONS.map((op) => op.path))].sort(
    (a, b) => (a.match(/\$/g)?.length ?? 0) - (b.match(/\$/g)?.length ?? 0),
  );
  for (const path of paths) {
    const params = matchTemplate(path, pathname);
    if (params) return { path, params };
  }
  return null;
}

/** Sends `request` to the handler a route file binds for its path and method. */
export async function callAppApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const matched = matchAppApiPath(url.pathname);
  if (!matched) throw new Error(`No app API route serves ${url.pathname}.`);
  const handler = appApiHandlers(matched.path)[request.method as AppApiMethod];
  if (!handler) throw new Error(`${matched.path} does not serve ${request.method}.`);
  return handler({ request, params: matched.params });
}

let passwordCount = 0;

/**
 * Boots isolated Instances for in-process app API tests and registers each as the global
 * runtime the routes read. Call `cleanup` in `afterEach`: it restores the previous registration.
 */
export function createAppApiHarnessTracker(prefix = "openstudy-app-api-test-") {
  const harnesses = createPublicApiHarnessTracker(prefix);
  const previous = (globalThis as GlobalHolder)[GLOBAL_RUNTIME_KEY];

  async function start(
    env: Record<string, string> = {},
    runtimeOptions?: CreateInstanceRuntimeOptions,
  ): Promise<AppApiHarness> {
    const harness = await harnesses.start(env, runtimeOptions);
    registerGlobalInstanceRuntime(harness.runtime);
    return {
      ...harness,
      async call(method, path, options = {}) {
        const headers = new Headers(options.headers);
        if (options.cookie) headers.set("cookie", options.cookie);
        if (!headers.has("origin")) {
          headers.set(
            "origin",
            options.crossOrigin ? "https://evil.example.com" : APP_API_TEST_ORIGIN,
          );
        }
        let body: string | FormData | undefined = options.body;
        if (options.json !== undefined) {
          headers.set("content-type", "application/json");
          body = JSON.stringify(options.json);
        }
        return callAppApi(
          new Request(new URL(path, APP_API_TEST_ORIGIN), { method, headers, body }),
        );
      },
      async signedInUser(options = {}) {
        passwordCount += 1;
        const password = `app-api-test-password-${passwordCount}`;
        const email = options.email ?? `app-api-${passwordCount}@example.com`;
        const userId = await harness.seedUser({ ...options, email, password });
        return { userId, cookie: await harness.signIn(email, password) };
      },
    };
  }

  /** Registers a runtime that never started, so every gate answers not ready. */
  function registerUnreadyRuntime(): void {
    registerGlobalInstanceRuntime(createInstanceRuntime());
  }

  function cleanup(): void {
    (globalThis as GlobalHolder)[GLOBAL_RUNTIME_KEY] = previous;
    harnesses.cleanup();
  }

  return { start, registerUnreadyRuntime, cleanup };
}
