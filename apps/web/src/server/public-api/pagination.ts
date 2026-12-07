import { createHmac, timingSafeEqual } from "node:crypto";
import { canonicalStringify } from "@openstudy/db";
import type { OpenApiParameter, OpenApiSchema } from "./openapi-types";
import { type PublicApiValidationError, validationFailedProblem } from "./problem";

/**
 * The shared `/api/v1` list contract: `{ items, nextCursor }` pages in the immutable
 * `(createdAt, id)` order, opaque cursors bound to the Collection, the resource, and the
 * filter set, and `422 validation_failed` for any bad `limit`, `cursor`, or filter.
 * Pages are not a snapshot: a row created or trashed while paging may or may not appear,
 * but every row present throughout appears exactly once.
 */

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 100;

/** A row's place in the list order: `createdAt` (epoch ms, immutable), then `id`. */
export interface KeysetPosition {
  readonly createdAt: number;
  readonly id: string;
}

export interface Page<Item> {
  readonly items: readonly Item[];
  /** Pass back as `cursor` for the next page; null on the last page. */
  readonly nextCursor: string | null;
}

/** What a list operation needs to know about its query parameters. */
export interface ListQuerySpec<Filters> {
  /** Binds cursors to this list, e.g. `"decks"`. */
  readonly resource: string;
  /** The filter query parameters this list accepts, besides `limit` and `cursor`. */
  readonly filterParameters: readonly string[];
  /**
   * Turns the filter parameters present (each given at most once) into the filter set.
   * Push one error per invalid parameter. The result must be JSON: cursors are bound to
   * its canonical form, so normalise equivalent spellings to one value.
   */
  parseFilters(
    values: Readonly<Record<string, string>>,
    errors: PublicApiValidationError[],
  ): Filters;
}

export interface ListQuery<Filters> {
  readonly limit: number;
  /** Return only rows after this position; null for the first page. */
  readonly after: KeysetPosition | null;
  readonly filters: Filters;
  /**
   * Builds the page from rows read in `(createdAt, id)` order after `after`. Read
   * `limit + 1` rows so the extra row tells whether another page exists.
   */
  page<Row, Item>(
    rows: readonly Row[],
    position: (row: Row) => KeysetPosition,
    toItem: (row: Row) => Item,
  ): Page<Item>;
}

/** The parts of the operation context a list query reads (a `PublicApiContext` fits). */
export interface ListQueryContext {
  readonly request: Request;
  readonly collectionId: string;
  /** Cursors are signed with the Instance app signing key. */
  readonly config: { readonly secrets: { getAppSigningKey(): string } };
}

/** The list position of a row read with `created_at` and `id` columns, for `page`. */
export function rowKeysetPosition(row: {
  readonly created_at: number;
  readonly id: string;
}): KeysetPosition {
  return { createdAt: row.created_at, id: row.id };
}

const CURSOR_VERSION = "v1";
const CURSOR_DOMAIN = "openstudy:api-cursor:v1\0";
const MAX_CURSOR_LENGTH = 1024;
const LIMIT_PATTERN = /^[1-9][0-9]{0,2}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Every bad cursor gets this one error, so it never says why (or whose) it was. */
const INVALID_CURSOR: PublicApiValidationError = {
  parameter: "cursor",
  detail: "The cursor is invalid or was issued for a different list request.",
};

interface CursorBinding {
  readonly signingKey: string;
  readonly resource: string;
  readonly collectionId: string;
  readonly filters: unknown;
}

function cursorSignature(binding: CursorBinding, payload: string): string {
  return createHmac("sha256", binding.signingKey)
    .update(CURSOR_DOMAIN)
    .update(`${binding.resource}\0${binding.collectionId}\0`)
    .update(`${canonicalStringify(binding.filters)}\0`)
    .update(payload)
    .digest("base64url");
}

function encodeCursor(binding: CursorBinding, position: KeysetPosition): string {
  const payload = Buffer.from(JSON.stringify([position.createdAt, position.id])).toString(
    "base64url",
  );
  return `${CURSOR_VERSION}.${payload}.${cursorSignature(binding, payload)}`;
}

function decodeCursor(binding: CursorBinding, cursor: string): KeysetPosition | null {
  if (cursor.length > MAX_CURSOR_LENGTH) return null;
  const [version, payload, signature, ...rest] = cursor.split(".");
  if (version !== CURSOR_VERSION || !payload || !signature || rest.length > 0) return null;
  if (!SIGNATURE_PATTERN.test(signature)) return null;
  const expected = cursorSignature(binding, payload);
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!Array.isArray(decoded) || decoded.length !== 2) return null;
    const [createdAt, id] = decoded as unknown[];
    if (!Number.isSafeInteger(createdAt) || typeof id !== "string" || id.length === 0) return null;
    return { createdAt: createdAt as number, id };
  } catch {
    return null;
  }
}

/**
 * Reads `limit`, `cursor`, and the list's filter parameters from the request URL. Throws
 * `422 validation_failed` for an unknown or repeated parameter, a `limit` outside
 * 1–100, an invalid filter, or a cursor that is malformed, tampered with, or was issued
 * for another Collection, resource, or filter set.
 */
export function readListQuery<Filters>(
  context: ListQueryContext,
  spec: ListQuerySpec<Filters>,
): ListQuery<Filters> {
  const params = new URL(context.request.url).searchParams;
  const allowed = new Set(["limit", "cursor", ...spec.filterParameters]);
  const errors: PublicApiValidationError[] = [];
  const values: Record<string, string> = {};
  for (const name of new Set(params.keys())) {
    if (!allowed.has(name)) {
      errors.push({ parameter: name, detail: "This list does not accept this query parameter." });
    } else if (params.getAll(name).length > 1) {
      errors.push({ parameter: name, detail: "Give this query parameter at most once." });
    } else {
      values[name] = params.get(name) ?? "";
    }
  }

  let limit = DEFAULT_PAGE_LIMIT;
  if (values.limit !== undefined) {
    const parsed = LIMIT_PATTERN.test(values.limit) ? Number(values.limit) : Number.NaN;
    if (parsed >= 1 && parsed <= MAX_PAGE_LIMIT) limit = parsed;
    else {
      errors.push({
        parameter: "limit",
        detail: `Must be an integer from 1 to ${MAX_PAGE_LIMIT}.`,
      });
    }
  }

  const filterValues: Record<string, string> = {};
  for (const name of spec.filterParameters) {
    const value = values[name];
    if (value !== undefined) filterValues[name] = value;
  }
  const filters = spec.parseFilters(filterValues, errors);
  if (errors.length > 0) throw validationFailedProblem(errors);

  const binding: CursorBinding = {
    signingKey: context.config.secrets.getAppSigningKey(),
    resource: spec.resource,
    collectionId: context.collectionId,
    filters,
  };
  let after: KeysetPosition | null = null;
  if (values.cursor !== undefined) {
    after = decodeCursor(binding, values.cursor);
    if (!after) throw validationFailedProblem([INVALID_CURSOR]);
  }

  return {
    limit,
    after,
    filters,
    page(rows, position, toItem) {
      const pageRows = rows.slice(0, limit);
      const last = pageRows.at(-1);
      const nextCursor = rows.length > limit && last ? encodeCursor(binding, position(last)) : null;
      return { items: pageRows.map(toItem), nextCursor };
    },
  };
}

/**
 * The SQL condition for rows after `after` in `(createdAt, id)` order, with its
 * parameters. Pair it with `ORDER BY <createdAt>, <id> LIMIT <limit + 1>`.
 */
export function keysetAfter(
  after: KeysetPosition | null,
  columns: { readonly createdAt: string; readonly id: string } = {
    createdAt: "created_at",
    id: "id",
  },
): { readonly sql: string; readonly params: readonly (string | number)[] } {
  if (!after) return { sql: "1 = 1", params: [] };
  return {
    sql: `(${columns.createdAt}, ${columns.id}) > (?, ?)`,
    params: [after.createdAt, after.id],
  };
}

/** OpenAPI `limit` and `cursor` query parameters for a list operation. */
export const PAGINATION_PARAMETERS: readonly OpenApiParameter[] = [
  {
    name: "limit",
    in: "query",
    required: false,
    description: `Page size, from 1 to ${MAX_PAGE_LIMIT}. Any other value is \`422 validation_failed\`.`,
    schema: { type: "integer", minimum: 1, maximum: MAX_PAGE_LIMIT, default: DEFAULT_PAGE_LIMIT },
  },
  {
    name: "cursor",
    in: "query",
    required: false,
    description:
      "The `nextCursor` from the previous page. Opaque: it only works with the same list, filters, and Collection that issued it; anything else (including an edited cursor) is `422 validation_failed`. `limit` may change between pages.",
    schema: { type: "string", minLength: 1 },
  },
];

/** A page schema for `components.schemas`, e.g. `DeckPage: pageSchema("Deck", "Decks")`. */
export function pageSchema(itemSchema: string, itemsDescription: string): OpenApiSchema {
  return {
    type: "object",
    description: `One page of ${itemsDescription}, oldest first (by \`createdAt\`, then \`id\`).`,
    additionalProperties: false,
    required: ["items", "nextCursor"],
    properties: {
      items: {
        type: "array",
        maxItems: MAX_PAGE_LIMIT,
        items: { $ref: `#/components/schemas/${itemSchema}` },
      },
      nextCursor: {
        type: ["string", "null"],
        description: "Pass as `cursor` to get the next page; null when this is the last page.",
      },
    },
  };
}
