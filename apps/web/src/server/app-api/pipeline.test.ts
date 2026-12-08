import { afterEach, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { APP_API_OPERATIONS } from "./index";
import type { AppApiOperation } from "./operation";
import { createAppApiHarnessTracker } from "./test-harness";

const tracker = createAppApiHarnessTracker("openstudy-app-api-pipeline-test-");

afterEach(() => tracker.cleanup());

const OPERATIONS = APP_API_OPERATIONS as readonly AppApiOperation[];

async function answer(response: Response) {
  return { status: response.status, body: await response.json() };
}

describe("app API gates", () => {
  test("a not-ready Instance answers 503 before the origin or the session is checked", async () => {
    const harness = await tracker.start();
    tracker.registerUnreadyRuntime();
    expect(
      await answer(
        await harness.call("POST", "/api/collection/decks", { json: {}, crossOrigin: true }),
      ),
    ).toEqual({ status: 503, body: { error: "Instance not ready" } });
    expect(await answer(await harness.call("GET", "/api/collection/overview"))).toEqual({
      status: 503,
      body: { error: "Instance not ready" },
    });
  });

  test("a cross-origin write answers 403 before the session is read", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    for (const options of [{ cookie }, {}]) {
      expect(
        await answer(
          await harness.call("POST", "/api/collection/decks", {
            ...options,
            json: { name: "X" },
            crossOrigin: true,
          }),
        ),
      ).toEqual({ status: 403, body: { error: "Cross-origin request rejected." } });
    }
  });

  test("a read does not verify the origin unless its operation asks to", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    const response = await harness.call("GET", "/api/collection/overview", {
      cookie,
      crossOrigin: true,
    });
    expect(response.status).toBe(200);
  });

  test("a request without a session answers 401", async () => {
    const harness = await tracker.start();
    expect(await answer(await harness.call("GET", "/api/collection/overview"))).toEqual({
      status: 401,
      body: { error: "unauthorized" },
    });
  });
});

describe("app API request handling", () => {
  test("a body that is not JSON answers 400 after the gate", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    expect(
      await answer(await harness.call("POST", "/api/collection/decks", { cookie, body: "{" })),
    ).toEqual({ status: 400, body: { error: "Invalid JSON payload." } });
  });

  test("a parse rejection keeps its exact status and message", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    expect(
      await answer(
        await harness.call("POST", "/api/collection/decks", { cookie, json: { name: 1 } }),
      ),
    ).toEqual({ status: 400, body: { error: "Deck name is required." } });
  });

  test("a command failure carries its code and current revision, without views", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    const created = await harness.call("POST", "/api/collection/decks", {
      cookie,
      json: { id: "deck-a", name: "A" },
    });
    expect(created.status).toBe(201);
    const { status, body } = await answer(
      await harness.call("PATCH", "/api/collection/decks/deck-a", {
        cookie,
        json: { parentDeckId: "deck-a" },
      }),
    );
    expect(status).toBe(422);
    expect(body).toEqual({
      error: expect.any(String),
      code: "INVARIANT_VIOLATION",
      currentRevision: expect.any(Number),
    });
  });

  test("a success returns its members, then the receipt, then the views it re-reads", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    const response = await harness.call("POST", "/api/collection/decks", {
      cookie,
      json: { id: "deck-a", name: "A" },
    });
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["deckId", "receipt", "overview"]);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("an unexpected exception propagates, as from a route handler", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    await expect(
      harness.call("POST", "/api/collection/decks", { cookie, body: "null" }),
    ).rejects.toThrow(TypeError);
  });
});

/** Operations that run without an admitted session: Instance-wide probes and signed media. */
const UNGATED_OPERATIONS: readonly string[] = [];

describe("the app API table", () => {
  test("lists each method and path once", () => {
    const keys = OPERATIONS.map((op) => `${op.method} ${op.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("every authenticated write verifies the origin", () => {
    const unverified = OPERATIONS.filter(
      (op) =>
        op.gate !== "none" && !["GET", "HEAD", "OPTIONS"].includes(op.method) && !op.verifyOrigin,
    ).map((op) => `${op.method} ${op.path}`);
    expect(unverified).toEqual([]);
  });

  test("only the allowlisted operations run without a session", () => {
    const ungated = OPERATIONS.filter((op) => op.gate === "none")
      .map((op) => `${op.method} ${op.path}`)
      .sort();
    expect(ungated).toEqual([...UNGATED_OPERATIONS].sort());
  });
});

const ROUTES_DIR = resolve(import.meta.dir, "../../routes/api");
/** Splat forwarders to runtime-registry, not table operations. */
const FORWARDER_ROUTES = ["auth/$.ts", "v1/$.ts"];
/** Route files not yet served from the table; empty once every route is migrated. */
const UNMIGRATED_ROUTES = new Set([
  "admin/invitations.$invitationId.revoke.ts",
  "admin/invitations.ts",
  "admin/users.$userId.role.ts",
  "admin/users.$userId.status.ts",
  "admin/users.ts",
  "collection/anki-export.ts",
  "collection/anki-import.ts",
  "collection/browser.bulk.ts",
  "collection/browser.change-note-type-preview.ts",
  "collection/browser.find-replace-preview.ts",
  "collection/browser.ts",
  "collection/commands.ts",
  "collection/deck-presets.$presetId.reschedule-preview.ts",
  "collection/deck-presets.$presetId.reschedule.ts",
  "collection/deck-presets.$presetId.ts",
  "collection/deck-presets.ts",
  "collection/filtered-decks.$filteredDeckId.empty.ts",
  "collection/filtered-decks.$filteredDeckId.rebuild.ts",
  "collection/filtered-decks.$filteredDeckId.ts",
  "collection/filtered-decks.preview.ts",
  "collection/filtered-decks.ts",
  "collection/note-types.$noteTypeId.ts",
  "collection/note-types.ts",
  "collection/notes.$noteId.ts",
  "collection/notes.duplicate-check.ts",
  "collection/notes.ts",
  "collection/preferences.ts",
  "collection/snapshot.ts",
  "collection/sync.media.ts",
  "collection/sync.ts",
  "collection/trash.purge.ts",
  "collection/trash.restore.ts",
  "collection/trash.ts",
  "invitations.$token.ts",
  "invitations.ts",
  "media.$mediaAssetId.ts",
  "media.sign.ts",
  "media.ts",
  "personal-access-tokens.$tokenId.revoke.ts",
  "personal-access-tokens.ts",
  "session.ts",
  "study/action.ts",
  "study/cards.$cardId.info.ts",
  "study/rate.ts",
  "study/reveal.ts",
  "study/session.ts",
  "study/undo.ts",
]);

function expectedRouteFile(file: string, path: string): string {
  const depth = file.split("/").length + 1;
  return `import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "${"../".repeat(depth)}server/app-api";

export const Route = createFileRoute("${path}")({
  server: { handlers: appApiHandlers("${path}") },
});
`;
}

describe("app API route files", () => {
  test("each binds exactly the table's handlers for its own route ID, and each table path has one", async () => {
    const files: string[] = [];
    for await (const file of new Bun.Glob("**/*.ts").scan({ cwd: ROUTES_DIR })) {
      if (!file.endsWith(".test.ts")) files.push(file.replaceAll("\\", "/"));
    }
    const servedPaths = new Set<string>();
    for (const file of files.sort()) {
      if (FORWARDER_ROUTES.includes(file) || UNMIGRATED_ROUTES.has(file)) continue;
      const source = await Bun.file(join(ROUTES_DIR, file)).text();
      const path = source.match(/createFileRoute\("([^"]+)"\)/)?.[1];
      expect(path, file).toBeDefined();
      if (!path) continue;
      expect(source, file).toBe(expectedRouteFile(file, path));
      servedPaths.add(path);
    }
    const tablePaths = [...new Set(OPERATIONS.map((op) => op.path))].sort();
    expect(tablePaths).toEqual([...servedPaths].sort());
    expect(
      [...UNMIGRATED_ROUTES].filter((file) => !files.includes(file)),
      "stale UNMIGRATED_ROUTES entries",
    ).toEqual([]);
  });
});
