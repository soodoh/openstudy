import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { createTempTree, removeTempTrees } from "./temp-tree";
import { checkWebBuildOutput, checkWorkspaceBoundaries } from "./workspace-boundaries";

const createFixtureWorkspace = (files: Record<string, string>) =>
  createTempTree("openstudy-boundaries-", files);

afterEach(removeTempTrees);

describe("checkWorkspaceBoundaries", () => {
  test("passes a compliant workspace with pure isomorphic modules and isolated landing app", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*", "packages/*"],
      }),
      "packages/domain/package.json": JSON.stringify({
        name: "@openstudy/domain",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/domain/tsconfig.json": JSON.stringify({
        extends: "@openstudy/config/tsconfig/base.json",
      }),
      "packages/domain/src/index.ts": `export const DECK_SEPARATOR = "::";\n`,
      "apps/landing/package.json": JSON.stringify({
        name: "@openstudy/landing",
        private: true,
        license: "AGPL-3.0-only",
        dependencies: {
          "@openstudy/ui": "workspace:*",
          react: "^19.0.0",
        },
        devDependencies: {
          "@openstudy/config": "workspace:*",
        },
      }),
      "apps/landing/src/main.tsx": `import { Button } from "@openstudy/ui";\nexport const x = Button;\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toEqual([]);
  });

  test("rejects @openstudy/db or Bun/Node/DOM imports inside pure isomorphic packages", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["packages/*"],
      }),
      "packages/domain/package.json": JSON.stringify({
        name: "@openstudy/domain",
        private: true,
        license: "AGPL-3.0-only",
        dependencies: {
          "@openstudy/db": "workspace:*",
        },
      }),
      "packages/domain/tsconfig.json": JSON.stringify({
        extends: "@openstudy/config/tsconfig/bun.json",
      }),
      "packages/domain/src/index.ts": `import { Database } from "bun:sqlite";\nimport { readFile } from "node:fs";\nexport { Database, readFile };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("@openstudy/db"),
        expect.stringContaining("base.json"),
        expect.stringContaining("bun:sqlite"),
        expect.stringContaining("node:fs"),
      ]),
    );
  });

  test("rejects apps/landing depending on workspace packages other than @openstudy/ui", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/landing/package.json": JSON.stringify({
        name: "@openstudy/landing",
        private: true,
        license: "AGPL-3.0-only",
        dependencies: {
          "@openstudy/ui": "workspace:*",
          "@openstudy/domain": "workspace:*",
        },
      }),
      "apps/landing/src/app.tsx": `import { x } from "@openstudy/domain";\nexport { x };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([expect.stringContaining("@openstudy/domain")]),
    );
  });

  test("rejects @types/node and non-AGPL-3.0-only licenses", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "MIT",
        devDependencies: {
          "@types/node": "^22.0.0",
        },
        workspaces: ["packages/*"],
      }),
      "packages/db/package.json": JSON.stringify({
        name: "@openstudy/db",
        private: true,
        license: "AGPL-3.0-only",
      }),
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("AGPL-3.0-only"),
        expect.stringContaining("@types/node"),
      ]),
    );
  });

  test("rejects bare Node built-ins and DOM/Bun tsconfig overrides inside pure isomorphic packages", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["packages/*"],
      }),
      "packages/scheduler/package.json": JSON.stringify({
        name: "@openstudy/scheduler",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/scheduler/tsconfig.json": JSON.stringify({
        extends: "@openstudy/config/tsconfig/base.json",
        compilerOptions: {
          lib: ["ES2023", "DOM"],
          types: ["bun"],
        },
      }),
      "packages/scheduler/src/index.ts": `import { readFileSync } from "fs";\nexport { readFileSync };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"fs"'),
        expect.stringContaining("DOM"),
        expect.stringContaining("bun"),
      ]),
    );
  });

  test("rejects apps/landing depending on openstudy or disallowed workspace devDependencies", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/landing/package.json": JSON.stringify({
        name: "@openstudy/landing",
        private: true,
        license: "AGPL-3.0-only",
        dependencies: {
          "@openstudy/ui": "workspace:*",
          openstudy: "workspace:*",
        },
        devDependencies: {
          "@openstudy/config": "workspace:*",
          "@openstudy/db": "workspace:*",
        },
      }),
      "apps/landing/src/app.tsx": `import { getRouter } from "openstudy";\nexport { getRouter };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"openstudy"'),
        expect.stringContaining("@openstudy/db"),
      ]),
    );
  });

  test("rejects banned Node-only tools, npx scripts, and invalid bun --cwd flag order across the workspace", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        scripts: {
          bad: "npx vitest run",
          migrate: "bun --cwd packages/db run db:migrate",
          goodMigrate: "bun run --cwd packages/db db:migrate",
        },
        devDependencies: {
          vitest: "^3.0.0",
          tsx: "^4.0.0",
        },
        workspaces: ["packages/*"],
      }),
      "packages/domain/package.json": JSON.stringify({
        name: "@openstudy/domain",
        private: true,
        license: "AGPL-3.0-only",
        scripts: {
          check: "npx tsc --noEmit",
        },
      }),
      "packages/domain/tsconfig.json": JSON.stringify({
        extends: "@openstudy/config/tsconfig/base.json",
      }),
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vitest"),
        expect.stringContaining("tsx"),
        expect.stringContaining("npx"),
        expect.stringContaining("bun --cwd"),
      ]),
    );
    expect(violations.some((v) => v.reason.includes("goodMigrate"))).toBe(false);
  });

  test("enforces an allowlist on web route server imports and rejects DB, auth, and cross-workspace relative imports", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/routes/health.ready.ts": `import { getGlobalReadinessTarget } from "../server/runtime-registry";\nimport { handleReadinessProbe } from "../server/health";\nimport { getServerAuthState } from "../server/auth-fns";\nimport { getCollectionOverviewFn } from "../server/collection-fns";\nexport { getGlobalReadinessTarget, handleReadinessProbe, getServerAuthState, getCollectionOverviewFn };\n`,
      "apps/web/src/routes/leaky.ts": `import { createInstanceRuntime } from "../server/runtime";\nimport { createAuthService } from "../server/auth";\nimport { openDatabase } from "@openstudy/db";\nimport { Database } from "bun:sqlite";\nimport { betterAuth } from "better-auth";\nexport { createInstanceRuntime, createAuthService, openDatabase, Database, betterAuth };\n`,
      "apps/e2e/package.json": JSON.stringify({
        name: "@openstudy/e2e",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/e2e/tests/cross.spec.ts": `import { x } from "../../web/src/server/oidc-test-stub";\nexport { x };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(6);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("../server/runtime"),
        expect.stringContaining("../server/auth"),
        expect.stringContaining("@openstudy/db"),
        expect.stringContaining("bun:sqlite"),
        expect.stringContaining("better-auth"),
        expect.stringContaining("../../web/src/server/oidc-test-stub"),
      ]),
    );
  });

  test("lets app API route files import only the app API table, and the splat forwarders only runtime-registry", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/server/app-api/index.ts": `export const appApiHandlers = () => ({});\n`,
      "apps/web/src/server/runtime-registry.ts": `export const getGlobalInstanceRuntime = () => null;\n`,
      "apps/web/src/server/health.ts": `export const NOT_READY = 503;\n`,
      "apps/web/src/routes/api/collection/decks.ts": `import { appApiHandlers } from "../../../server/app-api";\nexport { appApiHandlers };\n`,
      "apps/web/src/routes/api/v1/$.ts": `import { getGlobalInstanceRuntime } from "../../../server/runtime-registry";\nexport { getGlobalInstanceRuntime };\n`,
      "apps/web/src/routes/api/collection/overview.ts": `import { getGlobalInstanceRuntime } from "../../../server/runtime-registry";\nexport { getGlobalInstanceRuntime };\n`,
      "apps/web/src/routes/api/auth/$.ts": `import { appApiHandlers } from "../../../server/app-api/index";\nexport { appApiHandlers };\n`,
      "apps/web/src/routes/health.ready.ts": `import { NOT_READY } from "../server/health";\nexport { NOT_READY };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map(({ file, reason }) => ({ file, reason: reason.split(" (")[0] }))).toEqual(
      expect.arrayContaining([
        {
          file: "apps/web/src/routes/api/collection/overview.ts",
          reason: 'App API route must not import "../../../server/runtime-registry"',
        },
        {
          file: "apps/web/src/routes/api/auth/$.ts",
          reason: 'Forwarder route must not import "../../../server/app-api/index"',
        },
      ]),
    );
    expect(violations).toHaveLength(2);
  });

  test("keeps route-reachable server modules from importing the runtime or session binder, even for types", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/server/runtime-registry.ts": `import { notReadyResponse } from "./not-ready";\nexport type * from "./runtime-types/collection";\nexport { notReadyResponse };\n`,
      "apps/web/src/server/not-ready.ts": `export const NOT_READY = 503;\n`,
      "apps/web/src/server/runtime-types/collection.ts": `export interface Deck {\n  readonly id: string;\n}\n`,
      "apps/web/src/server/route-helpers.ts": `import {\n  getGlobalInstanceRuntime,\n} from "./runtime-registry";\nimport type { InstanceRuntime } from "./runtime";\nexport { getGlobalInstanceRuntime };\nexport type Leak = InstanceRuntime;\n`,
      "apps/web/src/server/collection-fns.ts": `import { type SessionActor } from "./session-user-handle";\n// import { createInstanceRuntime } from "./runtime";\nexport type Actor = SessionActor;\n`,
      "apps/web/src/server/stats-fns.ts": `export async function load() {\n  return import("./runtime");\n}\n`,
      "apps/web/src/server/health.ts": `export { NOT_READY } from "./not-ready";\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(
      violations.map(({ file, reason }) => ({ file, specifier: reason.match(/"([^"]+)"/)?.[1] })),
    ).toEqual(
      expect.arrayContaining([
        { file: "apps/web/src/server/route-helpers.ts", specifier: "./runtime" },
        { file: "apps/web/src/server/collection-fns.ts", specifier: "./session-user-handle" },
        { file: "apps/web/src/server/stats-fns.ts", specifier: "./runtime" },
      ]),
    );
    expect(violations).toHaveLength(3);
  });

  test("names every module the route-reachable leak check allows in its message", async () => {
    const allowed = [
      "app-api/index",
      "runtime-registry",
      "route-helpers",
      "health",
      "auth-fns",
      "collection-fns",
      "stats-fns",
      "server-fn-session",
      "not-ready",
      "public-api/problem",
      "public-api/openapi-types",
    ];
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      // app-api/index reaches app-api/ops and runtime-types/*, which the check accepts, and every
      // other route-reachable module; only the import of ./runtime is a leak.
      "apps/web/src/server/app-api/index.ts": [
        `import "./ops";`,
        `import "../runtime-types/collection";`,
        ...allowed.filter((name) => name !== "app-api/index").map((name) => `import "../${name}";`),
        `import "../runtime";`,
      ].join("\n"),
      "apps/web/src/server/app-api/ops.ts": `export const ops = {};\n`,
      "apps/web/src/server/runtime-types/collection.ts": `export type Deck = string;\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(1);
    const reason = violations[0]?.reason ?? "";
    expect(reason).toContain('"../runtime"');
    const named = reason.match(/routes reach only (.*?), so they cannot/)?.[1]?.split(", ");
    expect(named).toEqual(expect.arrayContaining([...allowed, "app-api/*", "runtime-types/*"]));
    expect(named).toHaveLength(allowed.length + 2);
  });

  test("names each allowed bridge module once in the route import message", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/server/server-fn-session.ts": `export const refuse = () => null;\n`,
      "apps/web/src/routes/direct.tsx": `import { refuse } from "../server/server-fn-session";\nexport { refuse };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.reason).toContain(
      "only allowlisted server bridge modules like src/server/app-api, src/server/runtime-registry, src/server/health, src/server/auth-fns, src/server/collection-fns, or src/server/stats-fns may be imported",
    );
  });

  test("rejects components.json with missing tailwind css or unmapped aliases", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["packages/*"],
      }),
      "packages/ui/package.json": JSON.stringify({
        name: "@openstudy/ui",
        private: true,
        license: "AGPL-3.0-only",
        exports: {
          ".": "./src/index.ts",
        },
      }),
      "packages/ui/tsconfig.json": JSON.stringify({
        extends: "@openstudy/config/tsconfig/react.json",
      }),
      "packages/ui/components.json": JSON.stringify({
        tailwind: {
          css: "src/styles/missing.css",
        },
        aliases: {
          components: "@openstudy/ui/components",
          utils: "@openstudy/ui/lib/utils",
        },
      }),
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("src/styles/missing.css"),
        expect.stringContaining("@openstudy/ui/components"),
        expect.stringContaining("@openstudy/ui/lib/utils"),
      ]),
    );
  });

  test("rejects non-deterministic clock/RNG calls in @openstudy/scheduler across nested modules", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["packages/*"],
      }),
      "packages/scheduler/package.json": JSON.stringify({
        name: "@openstudy/scheduler",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/scheduler/tsconfig.json": JSON.stringify({
        extends: "@openstudy/config/tsconfig/base.json",
      }),
      "packages/scheduler/src/nested/bad.ts": `// Comments mentioning Date.now() and Math.random() are fine\nexport const a = Date.now();\nexport const b = Math.random();\nexport const c = new Date();\nexport const ok = new Date(1700000000000);\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(3);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Date.now()"),
        expect.stringContaining("Math.random()"),
        expect.stringContaining("new Date()"),
      ]),
    );
  });

  test("requires web routes calling status-setting (refuse or withSessionCollection) server functions to import getHttpErrorStatus", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/lib/http-error.ts": `export function getHttpErrorStatus(e: unknown): number | null { return null; }\n`,
      "apps/web/src/server/collection-fns.ts": [
        `export const getOverviewFn = createServerFn({ method: "GET" }).handler(async () => {`,
        `  return refuse(403, { status: "forbidden" });`,
        `});`,
        `export const getPublicFn = createServerFn({ method: "GET" }).handler(async () => ({ ok: true }));`,
      ].join("\n"),
      "apps/web/src/routes/safe.tsx": `import { getHttpErrorStatus } from "../lib/http-error";\nimport { getOverviewFn } from "../server/collection-fns";\nexport { getHttpErrorStatus, getOverviewFn };\n`,
      "apps/web/src/routes/public.tsx": `import { getPublicFn } from "../server/collection-fns";\nexport { getPublicFn };\n`,
      "apps/web/src/routes/unsafe.tsx": `import { getOverviewFn } from "../server/collection-fns";\nexport { getOverviewFn };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe("apps/web/src/routes/unsafe.tsx");
    expect(violations[0]?.reason).toContain("getOverviewFn");
    expect(violations[0]?.reason).toContain("getHttpErrorStatus");
  });

  test("recognises server functions that set statuses through the session helper", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/lib/http-error.ts": `export function getHttpErrorStatus(e: unknown): number | null { return null; }\n`,
      "apps/web/src/server/collection-fns.ts": [
        `export const getOverviewFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withSessionCollection((s) => s.collection.getOverview(), (overview) => ({ status: "ok", overview })),`,
        `);`,
        `export const getAdminFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => refuse(403, { status: "forbidden" })),`,
        `);`,
        `export const getTokensFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => ({ status: "ok" })),`,
        `);`,
      ].join("\n"),
      "apps/web/src/routes/safe.tsx": `import { getHttpErrorStatus } from "../lib/http-error";\nimport { getOverviewFn } from "../server/collection-fns";\nexport { getHttpErrorStatus, getOverviewFn };\n`,
      "apps/web/src/routes/unsafe-collection.tsx": `import { getOverviewFn } from "../server/collection-fns";\nexport { getOverviewFn };\n`,
      "apps/web/src/routes/unsafe-refuse.tsx": `import { getAdminFn } from "../server/collection-fns";\nexport { getAdminFn };\n`,
      "apps/web/src/routes/tokens.tsx": `import { getTokensFn } from "../server/collection-fns";\nexport { getTokensFn };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.file).sort()).toEqual([
      "apps/web/src/routes/unsafe-collection.tsx",
      "apps/web/src/routes/unsafe-refuse.tsx",
    ]);
  });

  test("rejects a server function that answers a refusal without setting an HTTP status", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/server/collection-fns.ts": [
        `export type PageData = { readonly status: "unauthenticated" } | { readonly status: "ok" };`,
        `export const getSilentFn = createServerFn({ method: "GET" }).handler(async () => {`,
        `  const result = collection.getOverview();`,
        `  if (!result.ok && result.status === 403) return { status: "unauthenticated" };`,
        `  return { status: "ok" };`,
        `});`,
        `export const getHelperFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withSessionCollection(() => query(), (data) => ({ status: "ok", data }), {`,
        `    notFound: (error) => ({ status: "not_found", error }),`,
        `  }),`,
        `);`,
        `export const getRefusedFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => refuse(404, { error, status: "not_found" })),`,
        `);`,
        `export const getFieldLaterFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => ({ error, status: "not_found" })),`,
        `);`,
        `export const getSpreadFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => ({ ...base, status: "forbidden" })),`,
        `);`,
        `export const getMixedFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(async ({ admin }) => {`,
        `    const first = await admin.listUsers();`,
        `    if (!first.ok) return refuse(403, { status: "forbidden" });`,
        `    const second = await admin.listInvitations();`,
        `    if (!second.ok) return { status: "forbidden" };`,
        `    return { status: "ok" };`,
        `  }),`,
        `);`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual([
      expect.stringContaining('"getSilentFn" writes a "unauthenticated" body'),
      expect.stringContaining('"getFieldLaterFn" writes a "not_found" body'),
      expect.stringContaining('"getSpreadFn" writes a "forbidden" body'),
      expect.stringContaining('"getMixedFn" writes a "forbidden" body'),
    ]);
    expect(violations[0]?.file).toBe("apps/web/src/server/collection-fns.ts");
    expect(violations[0]?.reason).toContain("withAdmittedSession or withSessionCollection");
    expect(violations[1]?.reason).toContain("refuse(404, body)");
    expect(violations[2]?.reason).toContain("refuse(403, body)");
  });

  test("rejects a refusal body whose refuse(...) status code does not match it", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/server/collection-fns.ts": [
        `export const getOkFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(({ admin }) => {`,
        `    if (a) return refuse(403, { status: "forbidden" });`,
        `    if (b) return refuse(404, { status: "not_found" });`,
        `    return withSessionCollection(() => query(), (data) => data, {`,
        `      notFound: () => ({ status: "not_found" }),`,
        `    });`,
        `  }),`,
        `);`,
        `export const getForbiddenAs404Fn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => refuse(404, { status: "forbidden" })),`,
        `);`,
        `export const getNotFoundAs403Fn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => refuse(403, { status: "not_found" })),`,
        `);`,
        `export const getNestedFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => refuse(403, wrap(refuse(404, { status: "not_found" })))),`,
        `);`,
        `export const getNestedOkFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => refuse(404, wrap(refuse(404, { status: "not_found" })))),`,
        `);`,
        `export const getNestedInnerFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => refuse(404, wrap(refuse(403, { status: "not_found" })))),`,
        `);`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual([
      expect.stringContaining('"getForbiddenAs404Fn" writes a "forbidden" body inside refuse(404'),
      expect.stringContaining('"getNotFoundAs403Fn" writes a "not_found" body inside refuse(403'),
      // The outermost refuse(...) runs last and sets the status, so an inner refuse(404, ...) cannot excuse it.
      expect.stringContaining('"getNestedFn" writes a "not_found" body inside refuse(403'),
      // Every enclosing refuse(...) must match, so a wrong inner call is reported too.
      expect.stringContaining('"getNestedInnerFn" writes a "not_found" body inside refuse(403'),
    ]);
    for (const { reason } of violations) {
      expect(reason).toContain("the status and body don't match");
    }
  });

  test("reports a non-literal refuse status and an unauthenticated body in refuse(...) with their own messages", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/server/collection-fns.ts": [
        `export const getConstantFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => refuse(FORBIDDEN, { status: "forbidden" })),`,
        `);`,
        `export const getUnauthenticatedFn = createServerFn({ method: "GET" }).handler(() =>`,
        `  withAdmittedSession(() => refuse(403, { status: "unauthenticated" })),`,
        `);`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual([
      expect.stringContaining(
        '"getConstantFn" writes a "forbidden" body inside a refuse(...) whose status is not a literal 403 or 404',
      ),
      expect.stringContaining(
        '"getUnauthenticatedFn" writes a "unauthenticated" body, which a loader never writes',
      ),
    ]);
    for (const { reason } of violations) {
      expect(reason).not.toContain("outside the session helpers");
    }
  });

  test("rejects a *-fns.ts file that calls setResponseStatus directly", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/server/collection-fns.ts": [
        `export const getDirectFn = createServerFn({ method: "GET" }).handler(async () => {`,
        `  setResponseStatus(404);`,
        `  return { ok: true };`,
        `});`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe("apps/web/src/server/collection-fns.ts");
    expect(violations[0]?.reason).toContain("setResponseStatus");
    expect(violations[0]?.reason).toContain("refuse(status, body)");
  });

  test("rejects banned GLOSSARY.md Avoid compound identifiers in domain/app packages but ignores anki-interop", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["packages/*"],
      }),
      "packages/domain/package.json": JSON.stringify({
        name: "@openstudy/domain",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/domain/tsconfig.json": JSON.stringify({
        extends: "@openstudy/config/tsconfig/base.json",
      }),
      "packages/domain/src/bad.ts": [
        "// Comment mentioning Workspace is ignored",
        "export interface NoteTypesWorkspace { cramDeckId: string; emptyCardCount: number; }",
      ].join("\n"),
      "packages/anki-interop/package.json": JSON.stringify({
        name: "@openstudy/anki-interop",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/anki-interop/src/schema.ts": `export const ANKI_REVLOG_TABLE = "revlog";\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("NoteTypesWorkspace"),
        expect.stringContaining("cramDeckId"),
        expect.stringContaining("emptyCardCount"),
      ]),
    );
    expect(violations.some((v) => v.file.includes("anki-interop"))).toBe(false);
  });

  test("enforces the 1,000-line cohesion ceiling on production UI components while exempting stories and tests", async () => {
    const oversized = Array.from({ length: 1_005 }, (_, i) => `export const line${i} = ${i};`).join(
      "\n",
    );
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["packages/*"],
      }),
      "packages/ui/package.json": JSON.stringify({
        name: "@openstudy/ui",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/ui/src/components/giant-panel.tsx": oversized,
      "packages/ui/src/components/giant-panel.story.tsx": oversized,
      "packages/ui/src/components/small-panel.tsx":
        "export function SmallPanel() { return null; }\n",
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe("packages/ui/src/components/giant-panel.tsx");
    expect(violations[0]?.reason).toContain("1000-line cohesion ceiling");
  });

  test("enforces Modal as the sole modal overlay seam across @openstudy/ui and apps/*", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*", "packages/*"],
      }),
      "packages/ui/package.json": JSON.stringify({
        name: "@openstudy/ui",
        private: true,
        license: "AGPL-3.0-only",
      }),
      // Compliant: canonical Modal component and focus-trap definition
      "packages/ui/src/components/modal.tsx": [
        `import { useModalFocusTrap } from "../lib/focus-trap";`,
        `export function Modal({ role = "dialog" }: { role?: "dialog" | "alertdialog" }) {`,
        `  useModalFocusTrap({ open: true, containerRef });`,
        `  return <div role={role} aria-modal="true" />;`,
        `}`,
      ].join("\n"),
      "packages/ui/src/lib/focus-trap.ts": [
        `export function useModalFocusTrap() {}`,
        `export function helper() { return useModalFocusTrap; }`,
      ].join("\n"),
      // Compliant: <Modal role="dialog" | "alertdialog" | {"alertdialog"} /> callers
      "packages/ui/src/components/orphan-dialog.tsx": [
        `export function OrphanDialog() {`,
        `  return (`,
        `    <>`,
        `      <Modal open role="alertdialog" ariaLabel="Confirm" />`,
        `      <Modal open role="dialog" ariaLabel="Details" />`,
        `      <Modal open role={"alertdialog"} ariaLabel="Expr" />`,
        `      <Modal open role={/* comment */ 'dialog'} ariaLabel="Commented" />`,
        `    </>`,
        `  );`,
        `}`,
      ].join("\n"),
      // Compliant: CSS attribute selectors, comments, non-matching identifiers, JSX prose
      "packages/ui/src/components/selector-only.tsx": [
        `// aria-modal="true" role="dialog" useModalFocusTrap() in line comment`,
        `/* role="alertdialog" aria-modal={true} useModalFocusTrap in block comment */`,
        `export function SelectorOnly() {`,
        `  const isOpen = Boolean(document.querySelector('[role="alertdialog"], [role="dialog"], [aria-modal="true"]'));`,
        `  const cls = "aria-modal-wrapper";`,
        `  return (`,
        `    <div data-aria-modal="true" data-open={isOpen} className={cls}>`,
        `      {/* <div role="dialog" aria-modal="true" /> useModalFocusTrap() */}`,
        `      Do not use useModalFocusTrap or aria-modal="true" directly`,
        `    </div>`,
        `  );`,
        `}`,
      ].join("\n"),
      "packages/ui/src/lib/selector-only.ts": [
        `// aria-modal="true" and useModalFocusTrap in a comment`,
        `/* useModalFocusTrap\n * aria-modal="true"\n */`,
        `export function canDelegate() {`,
        `  return !document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]');`,
        `}`,
      ].join("\n"),
      // Compliant: skipped test/spec/story/routeTree.gen.ts files
      "packages/ui/src/components/modal.story.tsx": `import { useModalFocusTrap } from "../lib/focus-trap";\nexport const S = () => { useModalFocusTrap(); return <div role="dialog" aria-modal="true" />; };\n`,
      "packages/ui/src/components/modal.story.ts": `export { useModalFocusTrap } from "../lib/focus-trap";\n`,
      "packages/ui/src/components/modal.test.tsx": `export const T = () => <div role="alertdialog" aria-modal="true" />;\n`,
      "packages/ui/src/lib/modal.test.ts": `import { useModalFocusTrap } from "./focus-trap";\nexport const t = useModalFocusTrap;\n`,
      "packages/ui/src/components/modal.spec.tsx": `export const P = () => <div role="dialog" aria-modal="true" />;\n`,
      "packages/ui/src/lib/modal.spec.ts": `export const s = 'aria-modal="true"';\n`,
      // Violations in @openstudy/ui
      "packages/ui/src/index.ts": `export { useModalFocusTrap } from "./lib/focus-trap";\n`,
      "packages/ui/src/components/raw-aria-modal.tsx": [
        `export function RawAriaModal() {`,
        `  return (`,
        `    <>`,
        `      <div aria-modal="true" />`,
        `      <div aria-modal="false" />`,
        `      <div aria-modal={true} />`,
        `      <div aria-modal />`,
        `      <Modal open aria-modal="true" ariaLabel="Bad" />`,
        `    </>`,
        `  );`,
        `}`,
      ].join("\n"),
      "packages/ui/src/components/raw-role-dialog.tsx": [
        `export function RawRoleDialog() {`,
        `  return (`,
        `    <>`,
        `      <div role="dialog" />`,
        `      <section role='alertdialog' />`,
        `      <CustomPanel role={"dialog"} />`,
        `      <div role={'alertdialog'} />`,
        `      <div role={\`dialog\`} />`,
        `      <div role={/* note */ "alertdialog"} />`,
        `      <div role={("dialog")} />`,
        `      <div role={"alertdialog" as const} />`,
        `      <Modal open ariaLabel="Wrap"><div role="dialog" /></Modal>`,
        `    </>`,
        `  );`,
        `}`,
      ].join("\n"),
      "packages/ui/src/components/direct-trap.tsx": [
        `import * as ft from "../lib/focus-trap";`,
        `export function DirectTrap() {`,
        `  const url = "https://example.com"; ft.useModalFocusTrap({ open: true, containerRef });`,
        `  return <div>{url}</div>;`,
        `}`,
      ].join("\n"),
      "packages/ui/src/lib/imperative-aria-modal.ts": [
        `export function markModal(el: HTMLElement) {`,
        `  const url = "https://example.com"; el.setAttribute("aria-modal", "true");`,
        `  return url;`,
        `}`,
      ].join("\n"),
      "packages/ui/src/lib/nested-expr-violation.tsx": [
        `export function NestedExpr() {`,
        `  return <Wrapper content={<div role="dialog" />} {...{ "aria-modal": "true" }} />;`,
        `}`,
      ].join("\n"),
      "packages/ui/src/lib/template-violation.ts": [
        `export const html = \`<div aria-modal="\${"true"}"></div>\`;`,
        `export const fnRef = \`\${useModalFocusTrap}\`;`,
      ].join("\n"),
      // Violations & skips in apps/*
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/routeTree.gen.ts": `export const gen = () => { useModalFocusTrap(); el.setAttribute("aria-modal", "true"); };\n`,
      "apps/web/src/components/modal.tsx": `export const FakeModal = () => <div role="dialog" aria-modal="true" />;\n`,
      "apps/web/src/routes/raw-web.tsx": `export const RawWeb = () => <section role="alertdialog" />;\n`,
      "apps/landing/package.json": JSON.stringify({
        name: "@openstudy/landing",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/landing/src/main.tsx": [
        `import { useModalFocusTrap } from "@openstudy/ui";`,
        `export const LandingDialog = () => { useModalFocusTrap(); return <div role="dialog" />; };`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    violations.sort((a, b) => a.file.localeCompare(b.file) || a.reason.localeCompare(b.reason));

    const summary = violations
      .map(({ packageName, file, reason }) => ({
        packageName,
        file,
        kind: reason.includes("aria-modal")
          ? "aria-modal"
          : reason.includes("useModalFocusTrap")
            ? "useModalFocusTrap"
            : reason.includes('role="')
              ? "role"
              : reason,
        line: Number(reason.match(/^Line (\d+):/)?.[1] ?? 0),
      }))
      .sort(
        (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.kind.localeCompare(b.kind),
      );

    expect(summary).toEqual([
      {
        packageName: "@openstudy/landing",
        file: "apps/landing/src/main.tsx",
        line: 1,
        kind: "useModalFocusTrap",
      },
      {
        packageName: "@openstudy/landing",
        file: "apps/landing/src/main.tsx",
        line: 2,
        kind: "role",
      },
      {
        packageName: "@openstudy/landing",
        file: "apps/landing/src/main.tsx",
        line: 2,
        kind: "useModalFocusTrap",
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/components/modal.tsx",
        line: 1,
        kind: "aria-modal",
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/components/modal.tsx",
        line: 1,
        kind: "role",
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/raw-web.tsx",
        line: 1,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/direct-trap.tsx",
        line: 3,
        kind: "useModalFocusTrap",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-aria-modal.tsx",
        line: 4,
        kind: "aria-modal",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-aria-modal.tsx",
        line: 5,
        kind: "aria-modal",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-aria-modal.tsx",
        line: 6,
        kind: "aria-modal",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-aria-modal.tsx",
        line: 7,
        kind: "aria-modal",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-aria-modal.tsx",
        line: 8,
        kind: "aria-modal",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-role-dialog.tsx",
        line: 4,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-role-dialog.tsx",
        line: 5,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-role-dialog.tsx",
        line: 6,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-role-dialog.tsx",
        line: 7,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-role-dialog.tsx",
        line: 8,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-role-dialog.tsx",
        line: 9,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-role-dialog.tsx",
        line: 10,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-role-dialog.tsx",
        line: 11,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/raw-role-dialog.tsx",
        line: 12,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/index.ts",
        line: 1,
        kind: "useModalFocusTrap",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/lib/imperative-aria-modal.ts",
        line: 2,
        kind: "aria-modal",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/lib/nested-expr-violation.tsx",
        line: 2,
        kind: "aria-modal",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/lib/nested-expr-violation.tsx",
        line: 2,
        kind: "role",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/lib/template-violation.ts",
        line: 1,
        kind: "aria-modal",
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/lib/template-violation.ts",
        line: 2,
        kind: "useModalFocusTrap",
      },
    ]);
  });

  test("rejects raw aria-modal and JSX dialog roles inside packages/ui/src/lib/focus-trap.ts", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["packages/*"],
      }),
      "packages/ui/package.json": JSON.stringify({
        name: "@openstudy/ui",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/ui/src/lib/focus-trap.ts": [
        `export function useModalFocusTrap(el: HTMLElement) {`,
        `  el.setAttribute("aria-modal", "true");`,
        `}`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe("packages/ui/src/lib/focus-trap.ts");
    expect(violations[0]?.reason).toContain("aria-modal");
  });

  test("flags string-named exports/imports, computed member access, and string/computed keys for useModalFocusTrap without double-reporting", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["packages/*"],
      }),
      "packages/ui/package.json": JSON.stringify({
        name: "@openstudy/ui",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/ui/src/lib/reexport-string.ts": [
        `export { "useModalFocusTrap" as trap } from "./focus-trap";`,
        `export { type "useModalFocusTrap" as typeTrap } from "./focus-trap";`,
        `export * as "useModalFocusTrap" from "./focus-trap";`,
      ].join("\n"),
      "packages/ui/src/lib/import-string.ts": [
        `import { "useModalFocusTrap" as importedTrap } from "./focus-trap";`,
        `export const x = importedTrap;`,
      ].join("\n"),
      "packages/ui/src/lib/computed-and-keys.ts": [
        `import * as ft from "./focus-trap";`,
        `export async function run(containerRef: unknown, obj: Record<string, Record<string, unknown>>) {`,
        `  ft["useModalFocusTrap"]({ open: true, containerRef });`,
        `  ft?.["useModalFocusTrap"]({ open: true, containerRef });`,
        `  ft[\`useModalFocusTrap\`]({ open: true, containerRef });`,
        `  ft[("useModalFocusTrap" as const)]({ open: true, containerRef });`,
        `  const { "useModalFocusTrap": strKeyTrap } = ft;`,
        `  const { ["useModalFocusTrap"]: computedTrap } = await import("./focus-trap");`,
        `  const { [\`useModalFocusTrap\`]: templateTrap } = ft;`,
        `  const { useModalFocusTrap } = ft;`,
        `  const { useModalFocusTrap: renamed } = ft;`,
        `  ft.useModalFocusTrap({ open: true, containerRef });`,
        `  const { "useModalFocusTrap": { "aria-modal": m } } = obj;`,
        `  const plain = { "useModalFocusTrap": strKeyTrap };`,
        `  const methodObj = { "useModalFocusTrap"() {}, ["useModalFocusTrap"]() {} };`,
        `  class Holder { "useModalFocusTrap" = 1; ["useModalFocusTrap"]() {} }`,
        `  interface Shape { "useModalFocusTrap": () => void; ["useModalFocusTrap"](): void; }`,
        `  type TrapType = (typeof ft)["useModalFocusTrap"];`,
        `  type TplTrap = (typeof ft)[\`useModalFocusTrap\`];`,
        `  type ParenTrap = (typeof ft)[("useModalFocusTrap")];`,
        `  enum TrapEnum { "useModalFocusTrap" = 1 }`,
        `  const msg = "Do not use useModalFocusTrap directly";`,
        `  return { strKeyTrap, computedTrap, templateTrap, useModalFocusTrap, renamed, m, plain, methodObj, Holder, TrapEnum, msg } as unknown as Shape & TrapType & TplTrap & ParenTrap;`,
        `}`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    const summary = violations
      .map(({ file, reason }) => ({
        file,
        kind: reason.includes("aria-modal")
          ? "aria-modal"
          : reason.includes("useModalFocusTrap")
            ? "useModalFocusTrap"
            : reason,
        line: Number(reason.match(/^Line (\d+):/)?.[1] ?? 0),
      }))
      .sort(
        (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.kind.localeCompare(b.kind),
      );

    expect(summary).toEqual([
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 3, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 4, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 5, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 6, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 7, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 8, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 9, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 10, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 11, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 12, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 13, kind: "aria-modal" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 13, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 14, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 15, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 15, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 16, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 16, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 17, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 17, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 18, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 19, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 20, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 21, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/computed-and-keys.ts", line: 23, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/import-string.ts", line: 1, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/reexport-string.ts", line: 1, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/reexport-string.ts", line: 2, kind: "useModalFocusTrap" },
      { file: "packages/ui/src/lib/reexport-string.ts", line: 3, kind: "useModalFocusTrap" },
    ]);
  });

  test("rejects the bare text-destructive class in apps and packages TypeScript sources", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*", "packages/*", "tooling/*"],
      }),
      "packages/ui/package.json": JSON.stringify({
        name: "@openstudy/ui",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/ui/src/components/field-error.tsx": `export const a = "text-sm text-destructive";\nexport const b = "text-destructive-text text-destructive-foreground bg-destructive";\nexport const c = cn("hover:text-destructive", "text-destructive/80");\n`,
      "packages/ui/src/styles.css": `.error { @apply text-destructive; }\n`,
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/routes/reset.tsx": `export const ok = <p className="text-destructive-text">x</p>;\n`,
      "apps/web/scripts/banner.ts": `export const cls = \`text-destructive \${"font-medium"}\`;\n`,
      "tooling/demo/package.json": JSON.stringify({
        name: "@openstudy/demo",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "tooling/demo/src/index.ts": `export const cls = "text-destructive";\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map(({ file, reason }) => ({ file, reason }))).toEqual([
      {
        file: "apps/web/scripts/banner.ts",
        reason: expect.stringMatching(/^Line 1: .*text-destructive-text/),
      },
      {
        file: "packages/ui/src/components/field-error.tsx",
        reason: expect.stringMatching(/^Line 1: .*text-destructive-text/),
      },
      {
        file: "packages/ui/src/components/field-error.tsx",
        reason: expect.stringMatching(/^Line 3: .*text-destructive-text/),
      },
      {
        file: "packages/ui/src/components/field-error.tsx",
        reason: expect.stringMatching(/^Line 3: .*text-destructive-text/),
      },
    ]);
  });

  test("keeps dispatch over every Pending Change version in the offline kind table", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/offline/pending-kinds.ts": `switch (edit.version) {\n  case OFFLINE_RATING_VERSION:\n}\n`,
      "apps/web/src/offline/pending-kinds/note.ts": `switch (edit.version) {}\n`,
      "apps/web/src/offline/pending-fixtures.ts": `switch (fixture.version) {\n  case OFFLINE_TRASH_VERSION:\n}\n`,
      "apps/web/src/offline/offline-trash.ts": `switch (edit.version) {}\n`,
      "apps/web/src/offline/sync-ledger.test.ts": `switch (entry.edit.version) {}\n`,
      "apps/web/src/offline/review-undo.ts": `// switch (edit.version) in a comment\nif (edit.version === OFFLINE_RATING_VERSION) {}\n`,
      "apps/web/src/offline/sync-status.tsx": `const a = 1;\nswitch (entry.edit.version) {\n  case OFFLINE_TRASH_VERSION:\n}\n`,
      "apps/web/src/offline/nested/replica.ts": `switch (change.version) {}\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    violations.sort((a, b) => a.file.localeCompare(b.file) || a.reason.localeCompare(b.reason));
    expect(violations).toEqual([
      {
        packageName: "openstudy",
        file: "apps/web/src/offline/nested/replica.ts",
        reason: expect.stringMatching(/^Line 1: .*PendingKind entry/),
      },
      // Dependency inference reads footprints, so no module is exempt.
      {
        packageName: "openstudy",
        file: "apps/web/src/offline/offline-trash.ts",
        reason: expect.stringMatching(/^Line 1: Dispatches over Pending Change versions/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/offline/sync-status.tsx",
        reason: expect.stringMatching(/^Line 2: Dispatches over Pending Change versions/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/offline/sync-status.tsx",
        reason: expect.stringMatching(/^Line 3: .*"case OFFLINE_TRASH_VERSION"/),
      },
    ]);
  });

  test("keeps IndexedDB behind the replica storage adapter", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/offline/replica-store.ts": `const request = indexedDB.open("db");\nlet store: IDBObjectStore;\n`,
      "apps/web/src/offline/replica-access.test.ts": `const db: IDBDatabase | undefined = undefined;\n`,
      "apps/web/src/offline/memory-replica.ts": `// Mirrors IDBObjectStore semantics.\nconst records = new Map();\n`,
      "apps/web/src/offline/replica.ts": `const ok = typeof indexedDB !== "undefined";\n`,
      "apps/web/src/offline/nested/media.ts": `const a = 1;\nfunction f(mode: IDBTransactionMode) {}\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    violations.sort((a, b) => a.file.localeCompare(b.file) || a.reason.localeCompare(b.reason));
    expect(violations).toEqual([
      {
        packageName: "openstudy",
        file: "apps/web/src/offline/nested/media.ts",
        reason: expect.stringMatching(/^Line 2: Reaches IndexedDB \("IDBTransactionMode"\)/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/offline/replica.ts",
        reason: expect.stringMatching(/^Line 1: Reaches IndexedDB \("indexedDB"\)/),
      },
    ]);
  });

  describe("bun test discovery root", () => {
    const sampleWorkspace = (
      testScript: string | undefined,
      extraFiles: Record<string, string> = {},
    ) =>
      createFixtureWorkspace({
        "package.json": JSON.stringify({
          name: "openstudy-workspace",
          private: true,
          license: "AGPL-3.0-only",
          workspaces: ["packages/*"],
        }),
        "packages/sample/package.json": JSON.stringify({
          name: "@openstudy/sample",
          private: true,
          license: "AGPL-3.0-only",
          scripts: testScript === undefined ? {} : { test: testScript },
        }),
        ...extraFiles,
      });

    test("rejects a bun test script in a workspace with no bunfig.toml", async () => {
      const root = await sampleWorkspace("bun test");

      expect(await checkWorkspaceBoundaries(root)).toEqual([
        {
          packageName: "@openstudy/sample",
          file: "packages/sample/package.json",
          reason:
            'Script "test" runs bun test but bunfig.toml is missing; add [test] root so discovery skips Playwright *.spec.ts suites',
        },
      ]);
    });

    test("detects bun test inside chained commands", async () => {
      for (const script of [
        "cd src && bun test",
        "echo hi; bun test",
        "(bun test)",
        "bun test&&echo",
      ]) {
        const root = await sampleWorkspace(script);
        const violations = await checkWorkspaceBoundaries(root);
        expect(violations.map((v) => v.reason)).toEqual([
          expect.stringContaining("bunfig.toml is missing"),
        ]);
      }
    });

    test("rejects a bunfig.toml with no [test] root string", async () => {
      for (const bunfig of [
        `preload = ["./setup.ts"]\n`,
        `[test]\ntimeout = 5000\n`,
        `[test]\nroot = 3\n`,
      ]) {
        const root = await sampleWorkspace("bun test", {
          "packages/sample/bunfig.toml": bunfig,
          "packages/sample/src/a.test.ts": "",
        });

        expect(await checkWorkspaceBoundaries(root)).toEqual([
          {
            packageName: "@openstudy/sample",
            file: "packages/sample/bunfig.toml",
            reason:
              'Script "test" runs bun test but bunfig.toml has no [test] root string; add [test] root so discovery skips Playwright *.spec.ts suites',
          },
        ]);
      }
    });

    test("rejects a bunfig.toml that does not parse", async () => {
      const root = await sampleWorkspace("bun test", {
        "packages/sample/bunfig.toml": `[test\nroot = "src"\n`,
      });

      expect(await checkWorkspaceBoundaries(root)).toEqual([
        {
          packageName: "@openstudy/sample",
          file: "packages/sample/bunfig.toml",
          reason: expect.stringMatching(/^bunfig\.toml does not parse as TOML/),
        },
      ]);
    });

    test("rejects a [test] root that is missing or is not a directory inside the workspace", async () => {
      const cases: Array<[string, Record<string, string>]> = [
        ["tests", {}],
        ["src", { "packages/sample/src": "" }],
        ["../other", { "packages/other/a.test.ts": "" }],
      ];
      for (const [rootValue, files] of cases) {
        const root = await sampleWorkspace("bun test", {
          "packages/sample/bunfig.toml": `[test]\nroot = "${rootValue}"\n`,
          ...files,
        });

        expect(await checkWorkspaceBoundaries(root)).toEqual([
          {
            packageName: "@openstudy/sample",
            file: "packages/sample/bunfig.toml",
            reason: `bunfig.toml [test] root "${rootValue}" is not a directory inside the workspace`,
          },
        ]);
      }
    });

    test("accepts a bunfig.toml whose [test] root is a workspace directory, and scripts that do not run bun test", async () => {
      const valid = await sampleWorkspace("bun test src/a.test.ts", {
        "packages/sample/bunfig.toml": `[test]\nroot = "src"\n`,
        "packages/sample/src/a.test.ts": "",
      });
      expect(await checkWorkspaceBoundaries(valid)).toEqual([]);

      const dotDotName = await sampleWorkspace("bun test", {
        "packages/sample/bunfig.toml": `[test]\nroot = "..cache"\n`,
        "packages/sample/..cache/a.test.ts": "",
      });
      expect(await checkWorkspaceBoundaries(dotDotName)).toEqual([]);

      for (const script of [
        undefined,
        "vite build",
        "bun run bun-test-helper",
        "echo bun testing",
      ]) {
        const root = await sampleWorkspace(script);
        expect(await checkWorkspaceBoundaries(root)).toEqual([]);
      }
    });
  });

  test('requires method="post" on forms containing password inputs in UI and web TSX files', async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*", "packages/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/routes/sign-in-ok.tsx": [
        `export function SignInOk() {`,
        `  return (`,
        `    <form method="post">`,
        `      <input type="password" name="password" />`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/sign-in-upper.tsx": [
        `export function SignInUpper() {`,
        `  return (`,
        `    <form method="POST">`,
        `      <input type="password" name="password" />`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/email-only.tsx": [
        `export function EmailOnly() {`,
        `  return (`,
        `    <form>`,
        `      <input type="email" name="email" />`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/missing-method.tsx": [
        `export function MissingMethod() {`,
        `  return (`,
        `    <form onSubmit={handleSubmit}>`,
        `      <input type="password" name="password" />`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/get-method.tsx": [
        `export function GetMethod() {`,
        `  return (`,
        `    <form method="get">`,
        `      <input type="password" name="password" />`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
      "packages/ui/package.json": JSON.stringify({
        name: "@openstudy/ui",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/ui/src/components/password-form.tsx": [
        `export function PasswordForm() {`,
        `  return (`,
        `    <form>`,
        `      <input type="password" name="password" />`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    violations.sort((a, b) => a.file.localeCompare(b.file));
    expect(violations).toEqual([
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/get-method.tsx",
        reason: expect.stringMatching(/^Line 3: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/missing-method.tsx",
        reason: expect.stringMatching(/^Line 3: .*method="post".*GET query strings/),
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/password-form.tsx",
        reason: expect.stringMatching(/^Line 3: .*method="post".*GET query strings/),
      },
    ]);
  });

  test("handles dynamic password toggles, multi-form files, and JSX scanning edge cases", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*", "packages/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/routes/toggle-ok.tsx": [
        `export function ToggleOk({ show }: { show: boolean }) {`,
        `  return (`,
        `    <form method="post">`,
        `      <input type={show ? "text" : "password"} />`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/toggle-bad.tsx": [
        `export function ToggleBad({ show }: { show: boolean }) {`,
        `  return (`,
        `    <form onSubmit={(event) => void handleSubmit(event)}>`,
        `      <input type={show ? 'text' : 'password'} />`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/method-variants.tsx": [
        `export function MethodVariants() {`,
        `  return (`,
        `    <>`,
        `      <form method={"POST"}><input type='password' /></form>`,
        `      <form method={'post'}><input type={"password"} /></form>`,
        `      <form method={\`post\`}><input type={'password'} /></form>`,
        `      <form data-method="post"><input type="password" /></form>`,
        `      <form method={dynamicMethod}><input type="password" /></form>`,
        `      <form method="post" method="get"><input type="password" /></form>`,
        `    </>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/multi-form.tsx": [
        `export function MultiForm({ reset }: { reset: boolean }) {`,
        `  return reset ? (`,
        `    <form key="ok" method="post">`,
        `      <input type="password" name="newPassword" />`,
        `    </form>`,
        `  ) : (`,
        `    <form key="bad" onSubmit={(event) => void submit(event)}>`,
        `      <input type="password" name="currentPassword" />`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/edge-cases.tsx": [
        `// <form><input type="password" /></form>`,
        `/*`,
        `  <form><input type="password" /></form>`,
        `*/`,
        `export function EdgeCases({ show }: { show: boolean }) {`,
        `  const snippet = '<form><input type="password" /></form>';`,
        `  return (`,
        `    <div>`,
        `      <p>Don't forget your password</p>`,
        `      <input type="file" accept="image/*" />`,
        `      <form method="get">`,
        `        {/* <input type="password" /> */}`,
        `        <input type="text" name="password" />`,
        `        <input type={show ? "text" : /* "password" */ "tel"} />`,
        `      </form>`,
        `      <input type="password" name="outside" />`,
        `      <form onSubmit={(event) => void handle(event)}>`,
        `        <p>We'll check it right away</p>`,
        `        <button type="button" title="</form>">Help</button>`,
        `        {show && (`,
        `          <input`,
        `            type={show ? "text" : "password"}`,
        `            name="secret"`,
        `          />`,
        `        )}`,
        `      </form>`,
        `      <span>{snippet}</span>`,
        `    </div>`,
        `  );`,
        `}`,
      ].join("\n"),
      "packages/ui/package.json": JSON.stringify({
        name: "@openstudy/ui",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/ui/src/components/form.story.tsx": `<form><input type="password" /></form>\n`,
      "packages/ui/src/components/form.test.tsx": `<form><input type="password" /></form>\n`,
      "packages/ui/src/components/form.spec.tsx": `<form><input type="password" /></form>\n`,
      "apps/web/src/routes/form.test.tsx": `<form><input type="password" /></form>\n`,
      "apps/web/src/routes/scanner-edge-cases.tsx": [
        `export function ScannerEdgeCases({ show, x }: { show: boolean; x: string }) {`,
        `  return (`,
        `    <div>`,
        `      <p>Don't</p><form><input type="password" /></form><p>it's</p>`,
        `      <form onSubmit={(e) => /^\\d{2}$/.test(x)}>`,
        `        <input type={/['"]/.test(x) ? "text" : "password"} />`,
        `      </form>`,
        `      <form method="get">`,
        `        {show && (`,
        `          <button title="line1`,
        `<input type='password' />`,
        `line2">Info</button>`,
        `        )}`,
        `      </form>`,
        `      <form>`,
        `        {show && <span>Don't <input type="password" /> it's</span>}`,
        `      </form>`,
        `      <form header={<span>a</span>}><input type="password" /></form>`,
        `      <form>{show && <span>a</span>}<input type="password" /></form>`,
        `      <form>{show && <span>/</span>}<input type="password" /></form>`,
        `      <form>{show && <Field render={() => <input type="password" />} />}</form>`,
        `      <form method="post"><input type={\`password\`} /></form>`,
        `      <form><input type={\`password\`} /></form>`,
        `      <form>{show && <button title="line1`,
        `line2" onClick={() => <input type="password" />}>Info</button>}</form>`,
        `      <form>`,
        `        {show && <p>Type foo="</p>}`,
        `        <input type="password" />`,
        `      </form>`,
        `      <form method="get">`,
        `        {show && (`,
        `          <button title =`,
        `"line1`,
        `<input type='password' />`,
        `line2">Info</button>`,
        `        )}`,
        `      </form>`,
        `      {/* a:// <form><input type="password" /></form> */}`,
        `    </div>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/colon-comment.tsx": [
        `export function f() {`,
        `  a:// <form><input type="password" /></form>`,
        `  return 1;`,
        `}`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    violations.sort((a, b) => a.file.localeCompare(b.file) || a.reason.localeCompare(b.reason));
    expect(violations).toEqual([
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/edge-cases.tsx",
        reason: expect.stringMatching(/^Line 17: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/method-variants.tsx",
        reason: expect.stringMatching(/^Line 7: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/method-variants.tsx",
        reason: expect.stringMatching(/^Line 8: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/method-variants.tsx",
        reason: expect.stringMatching(/^Line 9: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/multi-form.tsx",
        reason: expect.stringMatching(/^Line 7: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/scanner-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 15: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/scanner-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 18: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/scanner-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 19: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/scanner-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 20: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/scanner-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 21: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/scanner-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 23: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/scanner-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 24: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/scanner-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 26: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/scanner-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 4: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/scanner-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 5: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/toggle-bad.tsx",
        reason: expect.stringMatching(/^Line 3: .*method="post".*GET query strings/),
      },
    ]);
  });

  test("scans exprRanges on form and direct-child tags, JSX inside props, and JSX/JS mode transitions", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/routes/direct-and-form-expr-ranges.tsx": [
        `export function ExprRanges({ handleSubmit }: { handleSubmit: () => void }) {`,
        `  return (`,
        `    <>`,
        `      <form onSubmit={handleSubmit}><Field render={() => <input type="password" name="password" />} /></form>`,
        `      <form><Dialog content={<input type="password" />} /></form>`,
        `      <form children={<input type="password" name="password" />} />`,
        `      <form method="post" children={<input type="password" name="password" />} />`,
        `      <form children={<input type="password" name="password" />}></form>`,
        `      <form {...{ children: <input type="password" /> }} />`,
        `      <form onSubmit={() => toast(<form><input type="password" /></form>)}>`,
        `        <input type="text" />`,
        `      </form>`,
        `    </>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/jsx-inside-form-props.tsx": [
        `export function JsxInsideFormProps() {`,
        `  return (`,
        `    <>`,
        `      <form onSubmit={() => toast(<span>Couldn't sign in</span>)}>`,
        `        <input type="password" name="password" />`,
        `      </form>`,
        `      <form onSubmit={() => toast(<p>See https://example.com</p>)}>`,
        `        <input type="password" name="password" />`,
        `      </form>`,
        `      <form onSubmit={() => toast(<>Couldn't open https://example.com</>)}>`,
        `        <input type="password" name="password" />`,
        `      </form>`,
        `      <form method="post" onSubmit={() => toast(<p>See https://example.com</p>)}>`,
        `        <input type="password" name="password" />`,
        `      </form>`,
        `    </>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/jsx-text-comment-and-outside.tsx": [
        `export function JsxTextComment({ show }: { show: boolean }) {`,
        `  return (`,
        `    <>`,
        `      <form method="get">`,
        `        {show && <p>Hint // optional</p>}`,
        `      </form>`,
        `      <input type="password" name="outside" />`,
        `    </>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/jsx-text-colon-slash.tsx": [
        `export function JsxTextColonSlash({ show, handleSubmit }: { show: boolean; handleSubmit: () => void }) {`,
        `  return (`,
        `    <form onSubmit={handleSubmit}>`,
        `      {show && <label>Path: /admin <input type="password" name="password" /></label>}`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/jsx-text-wildcard-and-quotes.tsx": [
        `export function JsxTextWildcard({ show, handleSubmit }: { show: boolean; handleSubmit: () => void }) {`,
        `  return (`,
        `    <>`,
        `      <p>Accepts image/*</p><form onSubmit={handleSubmit}><input type="password" name="password" /></form>`,
        `      <form>{show && <div><p>Accepts image/*</p><input type="password" /></div>}</form>`,
        `      <form>{show && <p>'hi</p>}<input type="password" /><p>bye'</p></form>`,
        `    </>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/top-level-regex-and-attrs.tsx": [
        `const BLOCKED = /[/*]/;`,
        `const QUOTE_RE = /["'\`]/;`,
        `const FORM_RE = /<form><input type="password"><\\/form>/;`,
        `type Fn = <T>(x: T) => T;`,
        `const id = <T extends string>(x: T) => x;`,
        `export function TopLevelEdgeCases() {`,
        `  const note = \`ok \${String(BLOCKED)} \${String(QUOTE_RE)} \${String(FORM_RE)} \${id("a")}\`;`,
        `  const header =`,
        `    // comment preserving = before JSX`,
        `    <button title="line1`,
        `<form><input type='password' /></form>`,
        `line2">Info</button>;`,
        `  const bad =`,
        `    // comment preserving = before form`,
        `    <form><input type="password" /></form>;`,
        `  return <>{note}{header}{bad}</>;`,
        `}`,
        `export type UnusedFn = Fn;`,
      ].join("\n"),
      "apps/web/src/routes/top-level-regex-only.tsx": [
        `const FORM_RE = /<form><input type="password"><\\/form>/;`,
        `export function RegexOnly() {`,
        `  return <button title="line1`,
        `<form><input type='password' /></form>`,
        `line2">{String(FORM_RE)}</button>;`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/template-and-generic-edge-cases.tsx": [
        `type Renderer = <Item>(item: Item) => void;`,
        `// <form><input type="password" /></form>`,
        `export function Page() { return <Item>ok</Item>; }`,
        `export function TemplateForms() {`,
        `  const msg = \`\${render(<form><input type="password" /></form>)}\`;`,
        `  return (`,
        `    <>`,
        `      {msg}`,
        `      <form children={\`\${<input type="password" />}\`} />`,
        `      <Box extends><p>Accepts image/*</p><form><input type="password" /></form></Box>`,
        `      {(() => { if (true) { console.log(1); } /\`/.test(""); return <form><input type="password" /></form>; })()}`,
        `      {void <form><input type="password" /></form>}`,
        `    </>`,
        `  );`,
        `}`,
        `export type UnusedRenderer = Renderer;`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    violations.sort((a, b) => a.file.localeCompare(b.file) || a.reason.localeCompare(b.reason));
    expect(violations).toEqual([
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/direct-and-form-expr-ranges.tsx",
        reason: expect.stringMatching(/^Line 10: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/direct-and-form-expr-ranges.tsx",
        reason: expect.stringMatching(/^Line 4: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/direct-and-form-expr-ranges.tsx",
        reason: expect.stringMatching(/^Line 5: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/direct-and-form-expr-ranges.tsx",
        reason: expect.stringMatching(/^Line 6: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/direct-and-form-expr-ranges.tsx",
        reason: expect.stringMatching(/^Line 8: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/direct-and-form-expr-ranges.tsx",
        reason: expect.stringMatching(/^Line 9: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/jsx-inside-form-props.tsx",
        reason: expect.stringMatching(/^Line 10: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/jsx-inside-form-props.tsx",
        reason: expect.stringMatching(/^Line 4: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/jsx-inside-form-props.tsx",
        reason: expect.stringMatching(/^Line 7: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/jsx-text-colon-slash.tsx",
        reason: expect.stringMatching(/^Line 3: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/jsx-text-wildcard-and-quotes.tsx",
        reason: expect.stringMatching(/^Line 4: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/jsx-text-wildcard-and-quotes.tsx",
        reason: expect.stringMatching(/^Line 5: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/jsx-text-wildcard-and-quotes.tsx",
        reason: expect.stringMatching(/^Line 6: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/template-and-generic-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 10: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/template-and-generic-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 11: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/template-and-generic-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 12: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/template-and-generic-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 5: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/template-and-generic-edge-cases.tsx",
        reason: expect.stringMatching(/^Line 9: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/top-level-regex-and-attrs.tsx",
        reason: expect.stringMatching(/^Line 15: .*method="post".*GET query strings/),
      },
    ]);
  });

  test("handles generic JSX tags, TS generic forms, and postfix/member division", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/routes/generic-jsx-tags.tsx": [
        `export function TopLevelGeneric() {`,
        `  return (<Box<string>><form><input type="password" name="password" /></form></Box>);`,
        `}`,
        `export function ExprGeneric({ show }: { show: boolean }) {`,
        `  return <form>{show && <Box<string>><input type="password" /></Box>}</form>;`,
        `}`,
        `export function BracedExprGeneric() {`,
        `  return (`,
        `    <form onSubmit={() => toast(<Box<string>>Couldn't save</Box>)}>`,
        `      <input type="password" name="password" />`,
        `    </form>`,
        `  );`,
        `}`,
        `export function JsxChildrenGeneric() {`,
        `  return (`,
        `    <form method="get">`,
        `      <Field<string> title={"a"}`,
        `        help="line1`,
        `<input type='password' />`,
        `line2" />`,
        `    </form>`,
        `  );`,
        `}`,
        `export function ComplexGenericArgs() {`,
        `  return (`,
        `    <>`,
        `      <Box<Array<string>>><form><input type="password" /></form></Box>`,
        `      <Box<(x: number) => string>><form><input type="password" /></form></Box>`,
        `      <Field.Item<{ label: "a > b"; tpl: \`x > \${string}\` } /* > */>><form><input type="password" /></form></Field.Item>`,
        `      <Box<string>>(note)<form><input type="password" /></form></Box>`,
        `    </>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/ts-generics-long-and-annotations.tsx": [
        `type RenderFormOptions = <Item>(item: Item) => void;`,
        `// <form><input type="password" /></form>`,
        `const render: <Item>(item: Item) => void = () => {};`,
        `// <form><input type="password" /></form>`,
        `interface Props { render: <Item>(item: Item) => void; }`,
        `// <form><input type="password" /></form>`,
        `type Maybe = (<Item>(item: Item) => void) | null;`,
        `// <form><input type="password" /></form>`,
        `type Union = null | (<Item>(item: Item) => void);`,
        `// <form><input type="password" /></form>`,
        `type Inter = Base & (<Item>(item: Item) => void);`,
        `// <form><input type="password" /></form>`,
        `type Callable = { <Item>(item: Item): void };`,
        `// <form><input type="password" /></form>`,
        `interface CallableWithField { a: number; <Item>(item: Item): void }`,
        `// <form><input type="password" /></form>`,
        `const withDefault = <Item extends string = "a">(item: Item) => item;`,
        `// <form><input type="password" /></form>`,
        `const withConst = <const Item extends string>(item: Item) => item;`,
        `// <form><input type="password" /></form>`,
        `const withKeyof = <Item extends keyof typeof Object>(item: Item) => item;`,
        `// <form><input type="password" /></form>`,
        `export function Page() {`,
        `  void render;`,
        `  void withDefault;`,
        `  void withConst;`,
        `  void withKeyof;`,
        `  return <Item>ok</Item>;`,
        `}`,
        `export type Unused = RenderFormOptions | Props | Maybe | Union | Inter | Callable | CallableWithField;`,
      ].join("\n"),
      "apps/web/src/routes/ts-generic-object-constraint.tsx": [
        `const id = <Item extends { id: string }>(item: Item) => item;`,
        `const marker = "{/*";`,
        `export function Login() {`,
        `  void id;`,
        `  void marker;`,
        `  return <form><input type="password" /></form>;`,
        `}`,
        `export function Page() {`,
        `  return <Item>ok</Item>;`,
        `}`,
        `export function JsxTextParensNotGeneric() {`,
        `  return (`,
        `    <Item>(optional): <form><input type="password" /></form></Item>`,
        `  );`,
        `}`,
        `export const defaultJsxWithApostrophe = (`,
        `  a = <Item>(Don't) <form><input type="password" /></form></Item>`,
        `) => a;`,
      ].join("\n"),
      "apps/web/src/routes/division-vs-regex.tsx": [
        `export function PostfixNonNullTemplate(count: number | null, arr: Array<number | null>, fn: () => number | null) {`,
        `  const a = \`\${count! / 2} / 10\`;`,
        `  const b = \`\${arr[0]! / 2} / 10\`;`,
        `  const c = \`\${fn()! / 2} / 10\`;`,
        `  return <form data-v={a + b + c}><input type="password" name="password" /></form>;`,
        `}`,
        `export function PostfixUpdateAndMemberTemplate(count: number, stats: { new: number; in: number }) {`,
        `  const a = \`\${count++ / 2} / 10\`;`,
        `  const b = \`\${count-- / 2} / 10\`;`,
        `  const c = \`\${stats.new / 2} / 10\`;`,
        `  const d = \`\${stats?.in / 2} / 10\`;`,
        `  return <form data-v={a + b + c + d}><input type="password" name="password" /></form>;`,
        `}`,
        `export function DivisionBeforeComment(width: number | null, count: number, stats: { new: number }) {`,
        `  const half = width! / 2; // accepts image/*`,
        `  const next = count++ / 2; // accepts image/*`,
        `  const prev = count-- / 2; // accepts image/*`,
        `  const rate = stats.new / 2; // accepts image/*`,
        `  return <form data-v={half + next + prev + rate}><input type="password" name="password" /></form>;`,
        `}`,
        `export function InputTypeDivisionAndPrefixNot(a: number | null, b: number, c: number, stats: { new: number }, x: string) {`,
        `  return (`,
        `    <>`,
        `      <form><input type={a! / 2 > b ? "password" : c / 2 ? "text" : "email"} /></form>`,
        `      <form><input type={b++ / 2 > c ? "password" : c / 2 ? "text" : "email"} /></form>`,
        `      <form><input type={stats.new / 2 > b ? "password" : c / 2 ? "text" : "email"} /></form>`,
        `      <form><input type={!/["']/.test(x) ? "password" : "text"} /></form>`,
        `      <form><input type={!!/["']/.test(x) ? "password" : "text"} /></form>`,
        `    </>`,
        `  );`,
        `}`,
        `export function* PrefixNotAndSpreadRegex(x: string) {`,
        `  const items = [...yield /["'\`]/];`,
        `  if (items.length === 0) {`,
        `    return !/["'\`]/.test(x) ? <form><input type="password" /></form> : null;`,
        `  }`,
        `  return null;`,
        `}`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    violations.sort((a, b) => a.file.localeCompare(b.file) || a.reason.localeCompare(b.reason));
    expect(violations).toEqual([
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/division-vs-regex.tsx",
        reason: expect.stringMatching(/^Line 12: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/division-vs-regex.tsx",
        reason: expect.stringMatching(/^Line 19: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/division-vs-regex.tsx",
        reason: expect.stringMatching(/^Line 24: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/division-vs-regex.tsx",
        reason: expect.stringMatching(/^Line 25: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/division-vs-regex.tsx",
        reason: expect.stringMatching(/^Line 26: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/division-vs-regex.tsx",
        reason: expect.stringMatching(/^Line 27: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/division-vs-regex.tsx",
        reason: expect.stringMatching(/^Line 28: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/division-vs-regex.tsx",
        reason: expect.stringMatching(/^Line 35: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/division-vs-regex.tsx",
        reason: expect.stringMatching(/^Line 5: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/generic-jsx-tags.tsx",
        reason: expect.stringMatching(/^Line 2: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/generic-jsx-tags.tsx",
        reason: expect.stringMatching(/^Line 27: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/generic-jsx-tags.tsx",
        reason: expect.stringMatching(/^Line 28: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/generic-jsx-tags.tsx",
        reason: expect.stringMatching(/^Line 29: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/generic-jsx-tags.tsx",
        reason: expect.stringMatching(/^Line 30: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/generic-jsx-tags.tsx",
        reason: expect.stringMatching(/^Line 5: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/generic-jsx-tags.tsx",
        reason: expect.stringMatching(/^Line 9: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/ts-generic-object-constraint.tsx",
        reason: expect.stringMatching(/^Line 13: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/ts-generic-object-constraint.tsx",
        reason: expect.stringMatching(/^Line 17: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/ts-generic-object-constraint.tsx",
        reason: expect.stringMatching(/^Line 6: .*method="post".*GET query strings/),
      },
    ]);
  });

  test("enforces all workspace dependency-direction and license invariants on the OpenStudy repo", async () => {
    const repoRoot = resolve(import.meta.dir, "../../..");
    const violations = await checkWorkspaceBoundaries(repoRoot);
    expect(violations).toEqual([]);
  });

  test("handles regex after closing paren, JSX apostrophe in input type comma expr, TS generic call signature in object type, and role satisfies", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "apps/web/src/routes/regex-after-paren.tsx": [
        `export function RegexAfterParen(cond: boolean, x: string) {`,
        `  if (cond) /["'\`]/.test(x); return <form><input type="password" name="password" /></form>;`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/comma-expr-apostrophe.tsx": [
        `export function CommaExprApostrophe(toast: (node: unknown) => void) {`,
        `  return (`,
        `    <form>`,
        `      <input type={(toast(<span>Don't</span>), "password")} />`,
        `    </form>`,
        `  );`,
        `}`,
      ].join("\n"),
      "apps/web/src/routes/callable-object-type.tsx": [
        `type CallableWithComma = { label: string, <Item>(x: Item): void };`,
        `// <form><input type="password" /></form>`,
        `type CallableWithNewline = {`,
        `  label: string`,
        `  <Item>(x: Item): void`,
        `};`,
        `// <form><input type="password" /></form>`,
        `export function Page(Item: (props: { children: string }) => unknown) {`,
        `  return <Item>ok</Item>;`,
        `}`,
        `export type Unused = CallableWithComma | CallableWithNewline;`,
      ].join("\n"),
      "apps/web/src/routes/role-satisfies.tsx": [
        `export function RoleSatisfies() {`,
        `  return <div role={("dialog" as const) satisfies string} />;`,
        `}`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    violations.sort((a, b) => a.file.localeCompare(b.file) || a.reason.localeCompare(b.reason));
    expect(violations).toEqual([
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/comma-expr-apostrophe.tsx",
        reason: expect.stringMatching(/^Line 3: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/regex-after-paren.tsx",
        reason: expect.stringMatching(/^Line 2: .*method="post".*GET query strings/),
      },
      {
        packageName: "openstudy",
        file: "apps/web/src/routes/role-satisfies.tsx",
        reason: expect.stringMatching(/^Line 2: Renders JSX role="dialog" on <div>/),
      },
    ]);
  });

  test("preserves code after MIME accept='...audio/*...' while still stripping line and block comments", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["packages/*"],
      }),
      "packages/ui/package.json": JSON.stringify({
        name: "@openstudy/ui",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/ui/src/components/media-picker.tsx": [
        `// IgnoredLineRevlog`,
        `/* IgnoredBlockCramDeck */`,
        `export function MediaPicker() {`,
        `  return (`,
        `    <div>`,
        `      <input type="file" accept="image/png,audio/*,video/*" />`,
        `      <span data-label="ok">AfterAcceptWorkspace</span>`,
        `      {/* IgnoredTrailingEmptyCard */}`,
        `    </div>`,
        `  );`,
        `}`,
        `export const keepLine = "AfterMimeRecycleBin";`,
        `/* IgnoredFinalLeech: StuckCard */`,
      ].join("\n"),
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toEqual([
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/media-picker.tsx",
        reason: expect.stringContaining('"AfterAcceptWorkspace"'),
      },
      {
        packageName: "@openstudy/ui",
        file: "packages/ui/src/components/media-picker.tsx",
        reason: expect.stringContaining('"AfterMimeRecycleBin"'),
      },
    ]);
  });
});

describe("checkWebBuildOutput", () => {
  test("passes a clean Nitro build output and rejects client secret leaks or server migration leakage", async () => {
    const cleanWebDir = await createFixtureWorkspace({
      ".output/server/index.mjs": `export default {};\n`,
      ".output/public/assets/app.js": `console.log("hello openstudy");\n`,
    });
    expect(await checkWebBuildOutput(cleanWebDir)).toEqual([]);

    const leakyWebDir = await createFixtureWorkspace({
      ".output/server/index.mjs": `export default {};\n`,
      ".output/server/_ssr/router.mjs": `const dir = DEFAULT_MIGRATIONS_FOLDER; const t = "__drizzle_migrations"; const a = "better-auth"; const m = "nodemailer";\n`,
      ".output/public/assets/app.js": `const x = "bun:sqlite"; const s = "OPENSTUDY_BETTER_AUTH_SECRET";\n`,
    });

    const violations = await checkWebBuildOutput(leakyWebDir);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("bun:sqlite"),
        expect.stringContaining("OPENSTUDY_BETTER_AUTH_SECRET"),
        expect.stringContaining("DEFAULT_MIGRATIONS_FOLDER"),
        expect.stringContaining("__drizzle_migrations"),
        expect.stringContaining("better-auth"),
        expect.stringContaining("nodemailer"),
      ]),
    );
  });
});
