import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { DEFAULT_DECK_PRESET_CONFIG } from "@openstudy/domain";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-deck-presets-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";

const EXAM_CONFIG = {
  fsrsWeights: [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
  ],
  desiredRetention: 0.95,
  maximumInterval: 180,
  enableShortTerm: false,
  newPerDay: 40,
  reviewsPerDay: 400,
  newCardsIgnoreReviewLimit: true,
  learningStepsMinutes: [1, 5, 30],
  relearningStepsMinutes: [5],
  learnAheadMinutes: 10,
  newCardMix: "mix",
  newSortOrder: "random",
  reviewSortOrder: "due_then_ascending_retrievability",
  buryNewSiblings: false,
  buryReviewSiblings: false,
  buryInterdayLearningSiblings: true,
  leechThreshold: 6,
  leechAction: "tag_only",
  maxAnswerSeconds: 90,
  easyDays: { sun: 0, mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 0.5 },
} as const;

function createExamPreset(harness: PublicApiHarness, userId: string, id = "preset-exam"): void {
  const result = harness.actAs(userId).collection.createDeckPreset({
    id,
    name: "Exam cram",
    config: EXAM_CONFIG,
  });
  if (!result.ok) throw new Error(result.error);
}

interface Page {
  readonly items: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly nextCursor: string | null;
}

describe("GET /api/v1/deck-presets/{id}", () => {
  test("returns the Deck Preset and its configuration with a strong ETag", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    setSystemTime(new Date(CREATED_AT));
    createExamPreset(harness, alice);
    setSystemTime();
    const { secret } = harness.mintToken(alice, ["deck-presets:read"]);

    const response = await harness.request("/deck-presets/preset-exam", { token: secret });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("etag")).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(await response.json()).toEqual({
      id: "preset-exam",
      name: "Exam cram",
      isDefault: false,
      config: EXAM_CONFIG,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
  });

  test("a Deck's deckPresetId resolves to the Collection's default Deck Preset", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["decks:read", "deck-presets:read"]);
    const decks = (await (await harness.request("/decks", { token: secret })).json()) as Page;
    const deckPresetId = decks.items[0]?.deckPresetId as string;

    const response = await harness.request(`/deck-presets/${deckPresetId}`, { token: secret });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: deckPresetId,
      isDefault: true,
      config: { ...DEFAULT_DECK_PRESET_CONFIG },
    });
  });

  test("the ETag is stable across reads and changes when the Deck Preset changes", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createExamPreset(harness, alice);
    const { secret } = harness.mintToken(alice, ["deck-presets:read"]);
    const read = async () => {
      const response = await harness.request("/deck-presets/preset-exam", { token: secret });
      expect(response.status).toBe(200);
      return { etag: response.headers.get("etag"), body: await response.json() };
    };

    const first = await read();
    expect((await read()).etag).toBe(first.etag);

    const updated = harness.actAs(alice).collection.updateDeckPreset({
      presetId: "preset-exam",
      config: { ...EXAM_CONFIG, newPerDay: 5 },
    });
    expect(updated.ok).toBe(true);
    const after = await read();
    expect(after.body).toMatchObject({ config: { newPerDay: 5 } });
    expect(after.etag).not.toBe(first.etag);
  });

  test("a missing, deleted, or another User's Deck Preset returns one identical 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createExamPreset(harness, alice, "preset-deleted");
    expect(
      harness.actAs(alice).collection.deleteDeckPreset({ presetId: "preset-deleted" }).ok,
    ).toBe(true);
    createExamPreset(harness, bob, "preset-bob");
    const { secret } = harness.mintToken(alice, ["deck-presets:read"]);

    const snapshots = await Promise.all(
      ["preset-missing", "preset-deleted", "preset-bob"].map(async (id) => {
        const response = await harness.request(`/deck-presets/${id}`, { token: secret });
        return {
          status: response.status,
          etag: response.headers.get("etag"),
          body: await response.text(),
        };
      }),
    );

    const [first, ...rest] = snapshots;
    expect(first).toMatchObject({ status: 404, etag: null });
    expect(JSON.parse(first?.body ?? "{}")).toMatchObject({ code: "not_found" });
    for (const snapshot of rest) expect(snapshot).toEqual(first as typeof snapshot);
  });
});

describe("GET /api/v1/deck-presets", () => {
  test("lists the Collection's Deck Presets oldest first, one page at a time", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["deck-presets:read"]);
    const initial = (await (
      await harness.request("/deck-presets", { token: secret })
    ).json()) as Page;
    expect(initial.items).toEqual([expect.objectContaining({ isDefault: true })]);
    setSystemTime(new Date("2099-01-01T00:00:00.000Z"));
    for (const id of ["preset-c", "preset-a", "preset-b"]) createExamPreset(harness, alice, id);
    createExamPreset(harness, bob, "preset-bob");
    setSystemTime();

    const first = await harness.request("/deck-presets?limit=2", { token: secret });
    expect(first.status).toBe(200);
    expect(first.headers.get("etag")).toBeNull();
    const firstPage = (await first.json()) as Page;
    const second = (await (
      await harness.request(
        `/deck-presets?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor ?? "")}`,
        { token: secret },
      )
    ).json()) as Page;

    expect([...firstPage.items, ...second.items].map((item) => item.id)).toEqual([
      initial.items[0]?.id as string,
      "preset-a",
      "preset-b",
      "preset-c",
    ]);
    expect(second.nextCursor).toBeNull();
    expect(second.items[1]).toEqual({
      id: "preset-c",
      name: "Exam cram",
      isDefault: false,
      config: EXAM_CONFIG,
      createdAt: "2099-01-01T00:00:00.000Z",
      updatedAt: "2099-01-01T00:00:00.000Z",
    });
  });

  test("rejects unknown query parameters with 422", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["deck-presets:read"]);

    const response = await harness.request("/deck-presets?isDefault=true", { token: secret });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ errors: [{ parameter: "isDefault" }] });
  });
});

describe("Deck Presets are read-only and scoped", () => {
  test.each(["/deck-presets", "/deck-presets/preset-exam"])(
    "GET %s requires deck-presets:read",
    async (path) => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      createExamPreset(harness, alice);
      const { secret } = harness.mintToken(alice, ["decks:write", "note-types:read"]);

      const response = await harness.request(path, { token: secret });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "insufficient_scope",
        requiredScopes: ["deck-presets:read"],
      });
    },
  );

  test.each([
    ["POST", "/deck-presets"],
    ["PUT", "/deck-presets/preset-exam"],
    ["PATCH", "/deck-presets/preset-exam"],
    ["DELETE", "/deck-presets/preset-exam"],
  ])("%s %s is not supported: 405 with Allow: GET", async (method, path) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createExamPreset(harness, alice);
    const { secret } = harness.mintToken(alice, ["deck-presets:read"]);

    const response = await harness.request(path, {
      method,
      token: secret,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Renamed" }),
    });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    expect(await response.json()).toMatchObject({ code: "method_not_allowed" });
    const unchanged = await harness.request("/deck-presets/preset-exam", { token: secret });
    expect(await unchanged.json()).toMatchObject({ name: "Exam cram" });
  });
});
