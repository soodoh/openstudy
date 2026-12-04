import { describe, expect, test } from "bun:test";
import { getHttpErrorStatus } from "./http-error";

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
