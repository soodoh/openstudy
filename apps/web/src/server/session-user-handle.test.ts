import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { openDatabase } from "@openstudy/db";
import { NOT_READY_QUERY } from "./not-ready";
import { createPublicApiHarnessTracker, PUBLIC_API_TEST_ORIGIN } from "./public-api/test-harness";
import { prepareRestoredInstance } from "./restore-prep";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import type { SessionUserHandle } from "./runtime-registry";
import {
  ACCOUNT_CAPABILITIES,
  ADMIN_CAPABILITIES,
  COLLECTION_CAPABILITIES,
  type SessionActor,
} from "./session-user-handle";

const harnesses = createPublicApiHarnessTracker("openstudy-session-user-handle-test-");
const runtimes: InstanceRuntime[] = [];

afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.close();
  harnesses.cleanup();
});

const TABLES = {
  collection: COLLECTION_CAPABILITIES,
  account: ACCOUNT_CAPABILITIES,
  admin: ADMIN_CAPABILITIES,
} as const;

type Namespace = keyof typeof TABLES;

/** The capabilities whose not-ready answer has no HTTP status; every other one answers 503. */
const CUSTOM_NOT_READY: Readonly<Record<string, unknown>> = {
  "collection.getUserCollection": null,
  "collection.executeCollectionCommand": {
    ok: false,
    code: "INVARIANT_VIOLATION",
    message: "Instance not ready",
  },
  "account.getOfflineGrantCookieUpdate": null,
};

const CAPABILITIES = Object.entries(TABLES).flatMap(([namespace, table]) =>
  Object.entries(table).map(([method, capability]) => ({
    namespace: namespace as Namespace,
    method,
    label: `${namespace}.${method}`,
    capability: capability as { readonly async: boolean; readonly notReady: unknown },
  })),
);

const ACTOR: SessionActor = { userId: "user", sessionId: "session" };

/** Calls every bound method with no input: the gate answers before any input is read. */
async function expectEveryMethodNotReady(handle: SessionUserHandle): Promise<void> {
  for (const { namespace, method, label, capability } of CAPABILITIES) {
    const bound = (handle[namespace] as unknown as Record<string, () => unknown>)[method];
    if (!bound) throw new Error(`${label} is not bound`);
    const answer = bound();
    expect(answer instanceof Promise, label).toBe(capability.async);
    expect(await answer, label).toEqual(capability.notReady);
  }
}

function holdVolume(dataDir: string): void {
  const connection = openDatabase({ dataDir });
  try {
    prepareRestoredInstance(connection);
  } finally {
    connection.close();
  }
}

async function signedInUser() {
  const harness = await harnesses.start();
  const email = "learner@example.com";
  const password = "session-user-handle-password";
  const userId = await harness.seedUser({ email, password });
  const cookie = await harness.signIn(email, password);
  return { harness, userId, cookie };
}

describe("session-bound runtime handles", () => {
  test("every capability answers its kind's not-ready result, and only the listed ones lack a 503", () => {
    for (const [namespace, table] of Object.entries(TABLES)) {
      expect(Object.keys(table).length, namespace).toBeGreaterThan(0);
    }
    for (const { label, capability } of CAPABILITIES) {
      if (Object.hasOwn(CUSTOM_NOT_READY, label)) {
        expect(capability.notReady, label).toEqual(CUSTOM_NOT_READY[label]);
      } else {
        expect(capability.notReady, label).toMatchObject(NOT_READY_QUERY);
      }
    }
    expect(
      Object.keys(CUSTOM_NOT_READY).filter(
        (label) => !CAPABILITIES.some((entry) => entry.label === label),
      ),
    ).toEqual([]);
  });

  test("binds exactly the methods its capability tables list", async () => {
    const { harness, userId } = await signedInUser();
    const handle = harness.runtime.actAs({ userId, sessionId: "session" });
    for (const [namespace, table] of Object.entries(TABLES)) {
      expect(Object.keys(handle[namespace as Namespace]).sort(), namespace).toEqual(
        Object.keys(table).sort(),
      );
    }
  });

  test("an unbooted runtime answers not ready on every method", async () => {
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    await expectEveryMethodNotReady(runtime.actAs(ACTOR));
  });

  test("a runtime that failed to start answers not ready on every method", async () => {
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    expect(() => runtime.bootstrap({})).toThrow();
    await expectEveryMethodNotReady(runtime.actAs(ACTOR));
  });

  test("a closed runtime answers not ready on every method, even through a handle bound earlier", async () => {
    const { harness, userId } = await signedInUser();
    const handle = harness.runtime.actAs({ userId, sessionId: "session" });
    expect(handle.collection.getCollectionOverview().ok).toBe(true);
    harness.runtime.close();
    await expectEveryMethodNotReady(handle);
    await expectEveryMethodNotReady(harness.runtime.actAs(ACTOR));
  });

  test("a handle admitted before a restore hold answers not ready on every method once held", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { harness, userId, cookie } = await signedInUser();
      const admission = await harness.runtime.admit(new Headers({ cookie }));
      if (admission.status !== "admitted") throw new Error(admission.status);
      expect(admission.collection.getCollectionOverview().ok).toBe(true);
      expect(admission.collection.getUserCollection()?.userId).toBe(userId);

      holdVolume(harness.dataDir);

      await expectEveryMethodNotReady(admission);
      await expectEveryMethodNotReady(harness.runtime.actAs(ACTOR));
      expect(await harness.runtime.admit(new Headers({ cookie }))).toEqual({
        status: "not_ready",
      });
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });
});

/** The Collection capabilities that answer for a User without opening a Collection context. */
const OPENS_NO_COLLECTION = ["getUserCollection", "executeCollectionCommand"];

describe("Collection capabilities", () => {
  test("each one opens the Collection context first, so a disabled User gets its declared refusal", async () => {
    const harness = await harnesses.start();
    const userId = await harness.seedUser({ email: "disabled@example.com" });
    const connection = openDatabase({ dataDir: harness.dataDir });
    try {
      connection.sqlite
        .query("UPDATE user SET disabled_at = ? WHERE id = ?")
        .run(Date.now(), userId);
    } finally {
      connection.close();
    }
    const handle = harness.runtime.actAs({ userId, sessionId: "session" })
      .collection as unknown as Record<string, () => unknown>;

    const withoutRefusal: string[] = [];
    for (const [method, capability] of Object.entries(COLLECTION_CAPABILITIES)) {
      const { refused } = capability as { readonly refused?: unknown };
      if (refused === undefined) {
        withoutRefusal.push(method);
        continue;
      }
      expect(refused, method).toMatchObject({
        ok: false,
        status: 403,
        error: "Active User required.",
      });
      // No arguments: the binder answers before `run` reads any input.
      expect(await handle[method]?.(), method).toEqual(refused);
    }
    expect(withoutRefusal.sort()).toEqual([...OPENS_NO_COLLECTION].sort());
  });
});

describe("CollectionHandle.patchDeck", () => {
  test("a patch whose move fails keeps the old name, and its operation ID stays usable", async () => {
    const harness = await harnesses.start();
    const userId = await harness.seedUser();
    const { collection } = harness.actAs(userId);
    for (const [id, name, parentDeckId] of [
      ["deck-a", "A", null],
      ["deck-b", "B", null],
      ["deck-a-child", "Child", "deck-a"],
    ] as const) {
      expect(collection.createDeck({ id, name, parentDeckId }).ok).toBe(true);
    }
    const nameOf = (deckId: string) => {
      const overview = collection.getCollectionOverview();
      if (!overview.ok) throw new Error(overview.error);
      return overview.data.decks.find((deck) => deck.id === deckId);
    };

    const failed = collection.patchDeck({
      deckId: "deck-a",
      name: "Renamed",
      parentDeckId: "deck-a-child",
      operationId: "op-patch",
    });
    expect(failed).toMatchObject({ ok: false, status: 422, code: "INVARIANT_VIOLATION" });
    expect(nameOf("deck-a")).toMatchObject({ name: "A", parentDeckId: null });

    const retried = collection.patchDeck({
      deckId: "deck-a",
      name: "Renamed",
      parentDeckId: "deck-b",
      operationId: "op-patch",
    });
    expect(retried).toMatchObject({
      ok: true,
      status: 200,
      data: { deckId: "deck-a" },
      receipt: { operationId: "op-patch:move", replayed: false },
    });
    expect(nameOf("deck-a")).toMatchObject({ name: "Renamed", parentDeckId: "deck-b" });
  });
});

describe("InstanceRuntimeHandle.admit", () => {
  const FOREIGN_ORIGIN = "https://evil.example.com";

  test("a not-ready Instance answers not_ready before checking the origin or the session", async () => {
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    const headers = new Headers({ origin: FOREIGN_ORIGIN });
    expect(await runtime.admit(headers, { verifyOrigin: true })).toEqual({ status: "not_ready" });
    expect(await runtime.admit(new Headers())).toEqual({ status: "not_ready" });
  });

  test("checks the origin before the session when asked to", async () => {
    const { harness, cookie } = await signedInUser();
    const foreign = new Headers({ cookie, origin: FOREIGN_ORIGIN });
    expect(await harness.runtime.admit(foreign, { verifyOrigin: true })).toEqual({
      status: "cross_origin",
    });
    expect(
      await harness.runtime.admit(new Headers({ origin: FOREIGN_ORIGIN }), { verifyOrigin: true }),
    ).toEqual({ status: "cross_origin" });
    expect((await harness.runtime.admit(foreign)).status).toBe("admitted");
  });

  test("a request without a session is unauthenticated", async () => {
    const harness = await harnesses.start();
    const sameOrigin = new Headers({ origin: PUBLIC_API_TEST_ORIGIN });
    expect(await harness.runtime.admit(sameOrigin, { verifyOrigin: true })).toEqual({
      status: "unauthenticated",
    });
    expect(await harness.runtime.admit(new Headers({ cookie: "unrelated=1" }))).toEqual({
      status: "unauthenticated",
    });
  });

  test("a signed-in request is admitted with handles bound to its session User", async () => {
    const { harness, userId, cookie } = await signedInUser();
    const other = await harness.seedUser({ email: "other@example.com" });
    const admission = await harness.runtime.admit(
      new Headers({ cookie, origin: PUBLIC_API_TEST_ORIGIN }),
      { verifyOrigin: true },
    );
    if (admission.status !== "admitted") throw new Error(admission.status);
    expect(admission.session.user.id).toBe(userId);

    const collection = admission.collection.getUserCollection();
    expect(collection?.userId).toBe(userId);
    const overview = admission.collection.getCollectionOverview();
    if (!overview.ok) throw new Error(overview.error);
    expect(overview.data.collection.id).toBe(collection?.id ?? "");
    expect(
      harness.runtime.actAs({ userId: other, sessionId: "s" }).collection.getUserCollection(),
    ).not.toEqual(collection);

    // A learner is not an admin: the services, not the gate, refuse the admin handle.
    expect(await admission.admin.listUsers()).toMatchObject({ ok: false, status: 403 });
  });
});
