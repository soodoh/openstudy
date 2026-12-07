import type { OpenStudyDatabase } from "./client";

/** How long a public API `Idempotency-Key` replays its outcome. */
export const API_IDEMPOTENCY_KEY_TTL_MS = 24 * 60 * 60 * 1000;

/** One key's identity: keys are scoped to the acting PAT and the API operation. */
export interface ApiIdempotencyScope {
  readonly tokenId: string;
  /** The API operation, e.g. its OpenAPI `operationId`. */
  readonly operation: string;
  /** A digest of the client's key; the key itself is never stored. */
  readonly keyHash: string;
}

/** The response a completed request recorded, replayed verbatim to retries. */
export interface RecordedApiResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface ApiIdempotencyReservation<Ids> {
  readonly operationId: string;
  readonly ids: Ids;
}

export interface ClaimApiIdempotencyKeyInput<Ids> extends ApiIdempotencyScope {
  /** A digest of the request; the same key with a different digest is a mismatch. */
  readonly requestHash: string;
  readonly now: number;
  /**
   * How long a pending request holds the key. A retry after the lease (for example after
   * a crash) resumes with the reserved IDs, so the command receipt replays any write that
   * already committed.
   */
  readonly leaseMs: number;
  /** Fresh operation and entity IDs; called only when a new reservation is made. */
  readonly reserve: () => ApiIdempotencyReservation<Ids>;
  /**
   * Whether a recorded response may still be replayed, checked in the claim transaction
   * (e.g. that the created resource still exists). When it returns false the record is
   * dropped and the request executes again as a new reservation.
   */
  readonly isReplayCurrent?: (response: RecordedApiResponse) => boolean;
}

export type ApiIdempotencyClaim<Ids> =
  | ({ readonly kind: "execute"; readonly resumed: boolean } & ApiIdempotencyReservation<Ids>)
  | { readonly kind: "replay"; readonly response: RecordedApiResponse }
  | { readonly kind: "request_mismatch" }
  | { readonly kind: "in_progress" };

interface ApiIdempotencyKeyRow {
  readonly request_hash: string;
  readonly state: "pending" | "completed";
  readonly operation_id: string;
  readonly reserved_ids_json: string;
  readonly lease_expires_at: number | null;
  readonly response_status: number | null;
  readonly response_headers_json: string | null;
  readonly response_body: string | null;
  readonly expires_at: number;
}

function recordedResponse(row: ApiIdempotencyKeyRow): RecordedApiResponse {
  return {
    status: row.response_status ?? 500,
    headers: JSON.parse(row.response_headers_json ?? "{}") as Record<string, string>,
    body: row.response_body ?? "",
  };
}

const SCOPE_WHERE = "token_id = ? AND operation = ? AND key_hash = ?";

function scopeParams(scope: ApiIdempotencyScope): [string, string, string] {
  return [scope.tokenId, scope.operation, scope.keyHash];
}

/**
 * Looks up or reserves a key in one immediate transaction, so two concurrent requests
 * with one key can never both execute: the second sees the first's pending reservation.
 * A key older than `API_IDEMPOTENCY_KEY_TTL_MS` is treated as unused.
 */
export function claimApiIdempotencyKey<Ids>(
  database: OpenStudyDatabase,
  input: ClaimApiIdempotencyKeyInput<Ids>,
): ApiIdempotencyClaim<Ids> {
  const { sqlite } = database;
  return sqlite
    .transaction((): ApiIdempotencyClaim<Ids> => {
      const params = scopeParams(input);
      let row = sqlite
        .query<ApiIdempotencyKeyRow, [string, string, string]>(
          `SELECT request_hash, state, operation_id, reserved_ids_json, lease_expires_at,
                  response_status, response_headers_json, response_body, expires_at
           FROM api_idempotency_keys WHERE ${SCOPE_WHERE}`,
        )
        .get(...params);
      if (row && row.expires_at <= input.now) {
        sqlite.query(`DELETE FROM api_idempotency_keys WHERE ${SCOPE_WHERE}`).run(...params);
        row = null;
      }
      if (
        row?.state === "completed" &&
        row.request_hash === input.requestHash &&
        input.isReplayCurrent &&
        !input.isReplayCurrent(recordedResponse(row))
      ) {
        sqlite.query(`DELETE FROM api_idempotency_keys WHERE ${SCOPE_WHERE}`).run(...params);
        row = null;
      }

      if (!row) {
        const reservation = input.reserve();
        sqlite
          .query(
            `INSERT INTO api_idempotency_keys
               (token_id, operation, key_hash, request_hash, state, operation_id,
                reserved_ids_json, lease_expires_at, created_at, expires_at)
             VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
          )
          .run(
            ...params,
            input.requestHash,
            reservation.operationId,
            JSON.stringify(reservation.ids),
            input.now + input.leaseMs,
            input.now,
            input.now + API_IDEMPOTENCY_KEY_TTL_MS,
          );
        return { kind: "execute", resumed: false, ...reservation };
      }

      if (row.request_hash !== input.requestHash) return { kind: "request_mismatch" };
      if (row.state === "completed") return { kind: "replay", response: recordedResponse(row) };
      if ((row.lease_expires_at ?? 0) > input.now) return { kind: "in_progress" };

      sqlite
        .query(`UPDATE api_idempotency_keys SET lease_expires_at = ? WHERE ${SCOPE_WHERE}`)
        .run(input.now + input.leaseMs, ...params);
      return {
        kind: "execute",
        resumed: true,
        operationId: row.operation_id,
        ids: JSON.parse(row.reserved_ids_json) as Ids,
      };
    })
    .immediate();
}

export interface SettleApiIdempotencyKeyInput extends ApiIdempotencyScope {
  /** The reservation's operation ID; a row reserved by another request is left alone. */
  readonly operationId: string;
}

/** Records a successful outcome; later retries of the same request replay it. */
export function completeApiIdempotencyKey(
  database: OpenStudyDatabase,
  input: SettleApiIdempotencyKeyInput & { readonly response: RecordedApiResponse },
): void {
  database.sqlite
    .query(
      `UPDATE api_idempotency_keys
       SET state = 'completed', lease_expires_at = NULL, response_status = ?,
           response_headers_json = ?, response_body = ?
       WHERE ${SCOPE_WHERE} AND operation_id = ? AND state = 'pending'`,
    )
    .run(
      input.response.status,
      JSON.stringify(input.response.headers),
      input.response.body,
      ...scopeParams(input),
      input.operationId,
    );
}

/**
 * Frees a key whose request failed without writing anything (e.g. a `422`), so a
 * corrected request may reuse it.
 */
export function abandonApiIdempotencyKey(
  database: OpenStudyDatabase,
  input: SettleApiIdempotencyKeyInput,
): void {
  database.sqlite
    .query(
      `DELETE FROM api_idempotency_keys
       WHERE ${SCOPE_WHERE} AND operation_id = ? AND state = 'pending'`,
    )
    .run(...scopeParams(input), input.operationId);
}

/**
 * Ends the lease of a request whose outcome is unknown (an unexpected error), keeping
 * its reserved IDs so the next retry resumes them instead of creating a duplicate.
 */
export function releaseApiIdempotencyKey(
  database: OpenStudyDatabase,
  input: SettleApiIdempotencyKeyInput,
): void {
  database.sqlite
    .query(
      `UPDATE api_idempotency_keys SET lease_expires_at = 0
       WHERE ${SCOPE_WHERE} AND operation_id = ? AND state = 'pending'`,
    )
    .run(...scopeParams(input), input.operationId);
}

/** Deletes keys past their 24-hour window; returns how many were removed. */
export function purgeExpiredApiIdempotencyKeys(database: OpenStudyDatabase, now: number): number {
  return database.sqlite.query("DELETE FROM api_idempotency_keys WHERE expires_at <= ?").run(now)
    .changes;
}
