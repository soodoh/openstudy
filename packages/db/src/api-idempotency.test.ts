import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  API_IDEMPOTENCY_KEY_TTL_MS,
  type ApiIdempotencyScope,
  abandonApiIdempotencyKey,
  type ClaimApiIdempotencyKeyInput,
  claimApiIdempotencyKey,
  completeApiIdempotencyKey,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  purgeExpiredApiIdempotencyKeys,
  releaseApiIdempotencyKey,
  user,
} from "./index";

const tempDirs: string[] = [];
const databases: OpenStudyDatabase[] = [];
const T0 = Date.UTC(2026, 2, 4, 5, 6, 7);
const LEASE_MS = 60_000;

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createTempDb(): OpenStudyDatabase {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-api-idempotency-test-"));
  tempDirs.push(dir);
  const database = openDatabase({ dataDir: dir });
  databases.push(database);
  migrateDatabase(database);
  const now = new Date(T0);
  database.db
    .insert(user)
    .values({
      id: "user-1",
      name: "Alice",
      email: "alice@example.com",
      emailVerified: true,
      role: "user",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  for (const tokenId of ["pat-1", "pat-2"]) {
    database.sqlite
      .query(
        "INSERT INTO personal_access_token (id, user_id, label, scopes, secret_hash, created_at, expires_at) VALUES (?, 'user-1', ?, '[]', ?, ?, ?)",
      )
      .run(tokenId, tokenId, `hash-${tokenId}`, T0, T0 + 90 * API_IDEMPOTENCY_KEY_TTL_MS);
  }
  return database;
}

const scope: ApiIdempotencyScope = { tokenId: "pat-1", operation: "createDeck", keyHash: "k1" };
let reservations = 0;

function claim(
  database: OpenStudyDatabase,
  input: Partial<ApiIdempotencyScope> &
    Partial<
      Pick<ClaimApiIdempotencyKeyInput<unknown>, "requestHash" | "now" | "isReplayCurrent">
    > = {},
) {
  return claimApiIdempotencyKey(database, {
    ...scope,
    requestHash: "request-a",
    now: T0,
    leaseMs: LEASE_MS,
    reserve: () => {
      reservations += 1;
      return { operationId: `op-${reservations}`, ids: { deckId: `deck-${reservations}` } };
    },
    ...input,
  });
}

const RESPONSE = {
  status: 201,
  headers: { location: "/api/v1/decks/deck-1", etag: '"abc"' },
  body: '{"id":"deck-1"}',
};

describe("API Idempotency-Key records", () => {
  test("a new key reserves IDs; while that request runs the same key is in progress", () => {
    const database = createTempDb();

    const first = claim(database);
    expect(first).toMatchObject({ kind: "execute", resumed: false });
    if (first.kind !== "execute") throw new Error("unreachable");
    expect(first.ids).toEqual({ deckId: expect.any(String) });

    expect(claim(database, { now: T0 + LEASE_MS - 1 })).toEqual({ kind: "in_progress" });
    expect(claim(database, { requestHash: "request-b" })).toEqual({
      kind: "request_mismatch",
    });
  });

  test("a completed key replays its recorded response for the same request only", () => {
    const database = createTempDb();
    const first = claim(database);
    if (first.kind !== "execute") throw new Error("expected execute");
    completeApiIdempotencyKey(database, {
      ...scope,
      operationId: first.operationId,
      response: RESPONSE,
    });

    expect(claim(database, { now: T0 + 1_000 })).toEqual({ kind: "replay", response: RESPONSE });
    expect(claim(database, { requestHash: "request-b" })).toEqual({ kind: "request_mismatch" });
  });

  test("a recorded response that is no longer current is dropped and the request executes anew", () => {
    const database = createTempDb();
    const first = claim(database);
    if (first.kind !== "execute") throw new Error("expected execute");
    completeApiIdempotencyKey(database, {
      ...scope,
      operationId: first.operationId,
      response: RESPONSE,
    });
    const seen: unknown[] = [];

    expect(claim(database, { isReplayCurrent: (response) => seen.push(response) > 0 })).toEqual({
      kind: "replay",
      response: RESPONSE,
    });
    expect(seen).toEqual([RESPONSE]);
    expect(claim(database, { requestHash: "request-b", isReplayCurrent: () => false })).toEqual({
      kind: "request_mismatch",
    });

    const fresh = claim(database, { isReplayCurrent: () => false });
    expect(fresh).toMatchObject({ kind: "execute", resumed: false });
    if (fresh.kind !== "execute") throw new Error("expected execute");
    expect(fresh.operationId).not.toBe(first.operationId);
    expect(claim(database)).toEqual({ kind: "in_progress" });
  });

  test("keys are independent per PAT and per operation", () => {
    const database = createTempDb();
    const first = claim(database);
    if (first.kind !== "execute") throw new Error("expected execute");
    completeApiIdempotencyKey(database, {
      ...scope,
      operationId: first.operationId,
      response: RESPONSE,
    });

    expect(claim(database, { tokenId: "pat-2", requestHash: "request-b" })).toMatchObject({
      kind: "execute",
      resumed: false,
    });
    expect(claim(database, { operation: "createNote", requestHash: "request-b" })).toMatchObject({
      kind: "execute",
      resumed: false,
    });
  });

  test("after 24 hours a key is new again and can be purged", () => {
    const database = createTempDb();
    const first = claim(database);
    if (first.kind !== "execute") throw new Error("expected execute");
    completeApiIdempotencyKey(database, {
      ...scope,
      operationId: first.operationId,
      response: RESPONSE,
    });

    expect(claim(database, { now: T0 + API_IDEMPOTENCY_KEY_TTL_MS - 1 })).toMatchObject({
      kind: "replay",
    });
    const fresh = claim(database, {
      now: T0 + API_IDEMPOTENCY_KEY_TTL_MS,
      requestHash: "request-b",
    });
    expect(fresh).toMatchObject({ kind: "execute", resumed: false });
    if (fresh.kind !== "execute") throw new Error("expected execute");
    expect(fresh.operationId).not.toBe(first.operationId);

    claim(database, { tokenId: "pat-2" });
    expect(purgeExpiredApiIdempotencyKeys(database, T0 + 2 * API_IDEMPOTENCY_KEY_TTL_MS)).toBe(2);
    expect(claim(database, { now: T0 + 2 * API_IDEMPOTENCY_KEY_TTL_MS })).toMatchObject({
      kind: "execute",
      resumed: false,
    });
  });

  test("an abandoned reservation frees the key; a released or lapsed one resumes with the same IDs", () => {
    const database = createTempDb();
    const first = claim(database);
    if (first.kind !== "execute") throw new Error("expected execute");

    abandonApiIdempotencyKey(database, { ...scope, operationId: first.operationId });
    const second = claim(database, { requestHash: "request-b" });
    expect(second).toMatchObject({ kind: "execute", resumed: false });
    if (second.kind !== "execute") throw new Error("expected execute");

    releaseApiIdempotencyKey(database, { ...scope, operationId: second.operationId });
    expect(claim(database, { requestHash: "request-b" })).toEqual({
      kind: "execute",
      resumed: true,
      operationId: second.operationId,
      ids: second.ids,
    });
    expect(claim(database, { requestHash: "request-b", now: T0 + LEASE_MS - 1 })).toEqual({
      kind: "in_progress",
    });
    expect(claim(database, { requestHash: "request-b", now: T0 + LEASE_MS })).toEqual({
      kind: "execute",
      resumed: true,
      operationId: second.operationId,
      ids: second.ids,
    });
  });

  test("deleting the PAT removes its keys", () => {
    const database = createTempDb();
    claim(database);

    database.sqlite.query("DELETE FROM personal_access_token WHERE id = 'pat-1'").run();

    expect(database.sqlite.query("SELECT COUNT(*) AS n FROM api_idempotency_keys").get()).toEqual({
      n: 0,
    });
  });
});
