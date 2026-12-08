import { afterEach, describe, expect, test } from "bun:test";
import { createAppApiHarnessTracker } from "./test-harness";

const tracker = createAppApiHarnessTracker("openstudy-app-api-collection-test-");

afterEach(() => tracker.cleanup());

async function signedIn() {
  const harness = await tracker.start();
  const { userId, cookie } = await harness.signedInUser();
  return { harness, userId, cookie };
}

describe("Trash routes", () => {
  test("emptying Trash answers the purged IDs, the receipt, then Trash and the overview", async () => {
    const { harness, cookie } = await signedIn();
    const response = await harness.call("POST", "/api/collection/trash/purge", {
      cookie,
      json: { emptyAll: true },
    });
    expect(response.status).toBe(200);
    expect(Object.keys((await response.json()) as object)).toEqual([
      "purgedIds",
      "receipt",
      "trash",
      "overview",
    ]);
  });

  test("restore rejects ID lists that are not strings", async () => {
    const { harness, cookie } = await signedIn();
    const response = await harness.call("POST", "/api/collection/trash/restore", {
      cookie,
      json: { noteIds: [1] },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "noteIds must be an array of strings." });
  });
});

describe("Browser routes", () => {
  test("a bulk body must be a JSON object and name a supported action", async () => {
    const { harness, cookie } = await signedIn();
    const notObject = await harness.call("POST", "/api/collection/browser/bulk", {
      cookie,
      json: [],
    });
    expect(notObject.status).toBe(400);
    expect(await notObject.json()).toEqual({ error: "Invalid JSON payload." });

    const unsupported = await harness.call("POST", "/api/collection/browser/bulk", {
      cookie,
      json: { action: "explode" },
    });
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toEqual({
      error: 'Unsupported Browser bulk action "explode".',
    });
  });

  test("search answers the Browser view", async () => {
    const { harness, cookie } = await signedIn();
    const response = await harness.call("GET", "/api/collection/browser?mode=notes&q=", { cookie });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ browser: { mode: "notes" } });
  });
});

describe("preferences and commands", () => {
  test("a preferences update answers the Collection, the receipt, and the overview", async () => {
    const { harness, cookie } = await signedIn();
    const response = await harness.call("PATCH", "/api/collection/preferences", {
      cookie,
      json: { trashRetentionDays: 10 },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["collection", "receipt", "overview"]);
    expect(body.collection).toMatchObject({ trashRetentionDays: 10 });
  });

  test("the command endpoint answers 400 for a body that is not JSON", async () => {
    const { harness, cookie } = await signedIn();
    const response = await harness.call("POST", "/api/collection/commands", { cookie, body: "x" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid JSON payload." });
  });
});

describe("Anki routes", () => {
  test("staging rejects an unknown Import mode and a missing archive", async () => {
    const { harness, cookie } = await signedIn();
    const badMode = await harness.call("POST", "/api/collection/anki-import?mode=x", { cookie });
    expect(badMode.status).toBe(400);
    expect(await badMode.json()).toEqual({ error: "Choose a supported Import mode." });

    const noArchive = await harness.call("POST", "/api/collection/anki-import?filename=a.apkg", {
      cookie,
    });
    expect(noArchive.status).toBe(400);
    expect(await noArchive.json()).toEqual({ error: "An Anki archive upload is required." });
  });

  test("confirming and cancelling require an Import session ID", async () => {
    const { harness, cookie } = await signedIn();
    for (const method of ["PUT", "DELETE"] as const) {
      const response = await harness.call(method, "/api/collection/anki-import?sessionId=x", {
        cookie,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "An Import session ID is required." });
    }
  });

  test("an export answers a multipart report and archive", async () => {
    const { harness, cookie } = await signedIn();
    const response = await harness.call("POST", "/api/collection/anki-export", {
      cookie,
      json: { format: "colpkg", includeMedia: false },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const form = await response.formData();
    expect(form.get("archive")).toBeInstanceOf(File);
    expect(typeof form.get("report")).toBe("string");
  });
});
