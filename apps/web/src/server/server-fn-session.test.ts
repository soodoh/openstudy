import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

const responseStatuses: number[] = [];
const requestHeaders = new Headers({ cookie: "session=abc" });

// The TanStack request context only exists inside a request, so stand in for it. Bun shares module
// mocks across files, so also stub the header functions `auth-fns.ts` imports.
mock.module("@tanstack/react-start/server", () => ({
  getRequestHeaders: () => requestHeaders,
  appendResponseHeader: () => {},
  setResponseHeader: () => {},
  setResponseStatus: (status: number) => {
    responseStatuses.push(status);
  },
}));

const { registerGlobalInstanceRuntime } = await import("./runtime-registry");
const { refuse, withAdmittedSession, withSessionCollection } = await import("./server-fn-session");

import type { Admission, CollectionQueryResult, InstanceRuntimeHandle } from "./runtime-registry";

const SESSION = { user: { id: "user-1", role: "member" } };

function admittedWith(collection: Record<string, unknown>): Admission {
  return { status: "admitted", session: SESSION, collection } as unknown as Admission;
}

function stubAdmission(admission: Admission): { readonly seenHeaders: Headers[] } {
  const seenHeaders: Headers[] = [];
  registerGlobalInstanceRuntime({
    admit: async (headers: Headers) => {
      seenHeaders.push(headers);
      return admission;
    },
  } as unknown as InstanceRuntimeHandle);
  return { seenHeaders };
}

beforeEach(() => {
  responseStatuses.length = 0;
});

afterEach(() => {
  // Leave no stub behind for other test files sharing this process.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("openstudy.instanceRuntime")];
});

const toPage = (data: string) => ({ status: "ok" as const, value: data });
const query = (result: CollectionQueryResult<string>) => () => result;

describe("withSessionCollection", () => {
  test("answers unauthenticated with a 200 when no session is present", async () => {
    stubAdmission({ status: "unauthenticated" });
    let ran = false;
    const result = await withSessionCollection(() => {
      ran = true;
      return { ok: true, data: "x" };
    }, toPage);

    expect(result).toEqual({ status: "unauthenticated" });
    expect(ran).toBe(false);
    expect(responseStatuses).toEqual([]);
  });

  test("answers unauthenticated with a 200 while the Instance is not ready", async () => {
    stubAdmission({ status: "not_ready" });
    const result = await withSessionCollection(query({ ok: true, data: "x" }), toPage);

    expect(result).toEqual({ status: "unauthenticated" });
    expect(responseStatuses).toEqual([]);
  });

  test("maps a refused (403) result to unauthenticated and sets the 403 status", async () => {
    stubAdmission(admittedWith({}));
    const result = await withSessionCollection(
      query({ ok: false, status: 403, error: "Active User required." }),
      toPage,
    );

    expect(result).toEqual({ status: "unauthenticated" });
    expect(responseStatuses).toEqual([403]);
  });

  test("returns the projected data for an ok result without touching the status", async () => {
    stubAdmission(admittedWith({}));
    const result = await withSessionCollection(query({ ok: true, data: "overview" }), toPage);

    expect(result).toEqual({ status: "ok", value: "overview" });
    expect(responseStatuses).toEqual([]);
  });

  test("hands the admission and the request headers to the query", async () => {
    const { seenHeaders } = stubAdmission(admittedWith({ marker: 1 }));
    let seen: { userId: string; marker: unknown; headers: Headers } | undefined;
    await withSessionCollection(async (admission, headers) => {
      seen = {
        userId: admission.session.user.id,
        marker: (admission.collection as unknown as { marker: unknown }).marker,
        headers,
      };
      return { ok: true, data: "x" };
    }, toPage);

    expect(seen).toEqual({ userId: "user-1", marker: 1, headers: requestHeaders });
    expect(seenHeaders).toEqual([requestHeaders]);
  });

  test("maps a 404 to the declared not-found body and sets the 404 status", async () => {
    stubAdmission(admittedWith({}));
    const result = await withSessionCollection(
      query({ ok: false, status: 404, error: "No such deck." }),
      toPage,
      { notFound: (error) => ({ status: "not_found" as const, error }) },
    );

    expect(result).toEqual({ status: "not_found", error: "No such deck." });
    expect(responseStatuses).toEqual([404]);
  });

  test("throws a 404 when the loader declares no not-found body", async () => {
    stubAdmission(admittedWith({}));
    await expect(
      withSessionCollection(query({ ok: false, status: 404, error: "No such deck." }), toPage),
    ).rejects.toThrow("No such deck.");
    expect(responseStatuses).toEqual([]);
  });

  test("throws any other failure without setting a status", async () => {
    stubAdmission(admittedWith({}));
    await expect(
      withSessionCollection(query({ ok: false, status: 500, error: "Boom." }), toPage),
    ).rejects.toThrow("Boom.");
    expect(responseStatuses).toEqual([]);
  });
});

describe("withAdmittedSession", () => {
  test("answers unauthenticated for every refused admission without running the loader", async () => {
    for (const status of ["not_ready", "cross_origin", "unauthenticated"] as const) {
      stubAdmission({ status });
      let ran = false;
      const result = await withAdmittedSession(() => {
        ran = true;
        return "ran";
      });
      expect(result).toEqual({ status: "unauthenticated" });
      expect(ran).toBe(false);
    }
    expect(responseStatuses).toEqual([]);
  });

  test("returns whatever the loader returns once admitted", async () => {
    stubAdmission(admittedWith({}));
    const result = await withAdmittedSession((admission) => ({ id: admission.session.user.id }));

    expect(result).toEqual({ id: "user-1" });
  });
});

describe("refuse", () => {
  test("sets the status and returns the body", () => {
    const body = { status: "forbidden" as const };

    expect(refuse(403, body)).toBe(body);
    expect(responseStatuses).toEqual([403]);
  });
});
