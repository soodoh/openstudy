import { describe, expect, mock, test } from "bun:test";
import {
  ApiError,
  getHttpErrorStatus,
  isStaleBaseRevisionError,
  isStaleRevisionResponse,
  refreshOnStaleBaseRevision,
  STALE_COLLECTION_MESSAGE,
} from "./http-error";

describe("getHttpErrorStatus", () => {
  test("extracts HTTP status codes from direct status and nested response.status objects", () => {
    expect(getHttpErrorStatus({ status: 403 })).toBe(403);
    expect(getHttpErrorStatus({ status: 404 })).toBe(404);
    expect(getHttpErrorStatus({ response: { status: 403 } })).toBe(403);
    expect(getHttpErrorStatus({ response: { status: 404 } })).toBe(404);
  });

  test("returns null for non-HTTP errors and primitives", () => {
    expect(getHttpErrorStatus(null)).toBeNull();
    expect(getHttpErrorStatus(undefined)).toBeNull();
    expect(getHttpErrorStatus("403")).toBeNull();
    expect(getHttpErrorStatus(new Error("boom"))).toBeNull();
    expect(getHttpErrorStatus({ status: "404" })).toBeNull();
  });
});

describe("ApiError and stale-revision helpers", () => {
  test("ApiError preserves Error semantics, status, and code", () => {
    const error = new ApiError("Expected Collection revision 1, but current revision is 2.", {
      status: 409,
      code: "STALE_BASE_REVISION",
    });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ApiError");
    expect(error.message).toBe("Expected Collection revision 1, but current revision is 2.");
    expect(error.status).toBe(409);
    expect(error.code).toBe("STALE_BASE_REVISION");
    expect(getHttpErrorStatus(error)).toBe(409);
    expect(new ApiError("Boom", { status: 500 }).code).toBeNull();
  });

  test("isStaleBaseRevisionError matches only 409 STALE_BASE_REVISION ApiError instances", () => {
    expect(
      isStaleBaseRevisionError(new ApiError("stale", { status: 409, code: "STALE_BASE_REVISION" })),
    ).toBe(true);
    expect(
      isStaleBaseRevisionError(
        new ApiError("conflict", { status: 409, code: "CARD_NOT_ELIGIBLE" }),
      ),
    ).toBe(false);
    expect(
      isStaleBaseRevisionError(new ApiError("bad", { status: 400, code: "STALE_BASE_REVISION" })),
    ).toBe(false);
    expect(isStaleBaseRevisionError(new Error("stale"))).toBe(false);
    expect(isStaleBaseRevisionError({ status: 409, code: "STALE_BASE_REVISION" })).toBe(false);
  });

  test("isStaleRevisionResponse matches only 409 responses with STALE_BASE_REVISION code", () => {
    expect(
      isStaleRevisionResponse(new Response(null, { status: 409 }), { code: "STALE_BASE_REVISION" }),
    ).toBe(true);
    expect(
      isStaleRevisionResponse(new Response(null, { status: 409 }), { code: "CARD_NOT_ELIGIBLE" }),
    ).toBe(false);
    expect(
      isStaleRevisionResponse(new Response(null, { status: 400 }), { code: "STALE_BASE_REVISION" }),
    ).toBe(false);
    expect(isStaleRevisionResponse(new Response(null, { status: 409 }), null)).toBe(false);
  });

  test("refreshOnStaleBaseRevision refreshes and throws plain-language message on 409 STALE_BASE_REVISION", async () => {
    const refresh = mock(async () => undefined);
    await expect(
      refreshOnStaleBaseRevision(async () => {
        throw new ApiError("Expected Collection revision 2, but current revision is 3.", {
          status: 409,
          code: "STALE_BASE_REVISION",
        });
      }, refresh),
    ).rejects.toThrow(STALE_COLLECTION_MESSAGE);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(STALE_COLLECTION_MESSAGE).not.toMatch(/revision|\d/i);
  });

  test("refreshOnStaleBaseRevision still throws plain-language message if refresh fails", async () => {
    const refresh = mock(async () => {
      throw new Error("network down");
    });
    await expect(
      refreshOnStaleBaseRevision(async () => {
        throw new ApiError("Expected Collection revision 2, but current revision is 3.", {
          status: 409,
          code: "STALE_BASE_REVISION",
        });
      }, refresh),
    ).rejects.toThrow(STALE_COLLECTION_MESSAGE);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("refreshOnStaleBaseRevision rethrows non-stale errors without refreshing and returns success values", async () => {
    const refresh = mock(async () => undefined);
    expect(await refreshOnStaleBaseRevision(async () => "ok", refresh)).toBe("ok");
    expect(refresh).toHaveBeenCalledTimes(0);

    const boom = new ApiError("Server failure", { status: 500 });
    await expect(
      refreshOnStaleBaseRevision(async () => {
        throw boom;
      }, refresh),
    ).rejects.toBe(boom);
    expect(refresh).toHaveBeenCalledTimes(0);
  });
});
