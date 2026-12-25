import { describe, expect, test } from "bun:test";
import {
  ApiError,
  getHttpErrorStatus,
  isStaleBaseRevisionError,
  isStaleRevisionResponse,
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
});
