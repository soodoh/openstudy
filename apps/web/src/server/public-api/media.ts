import { rmSync } from "node:fs";
import type { OpenStudyDatabase } from "@openstudy/db";
import { resolveMediaAssetFilePath } from "@openstudy/db";
import { ALLOWED_MEDIA_MIME_TYPES, isValidMediaAssetIdentifier } from "@openstudy/domain";
import { executePublicApiCommand } from "./commands";
import {
  conditionalWriteProblems,
  ifMatchParameter,
  requireIfMatch,
  runConditionalWrite,
} from "./conditional-write";
import {
  documentJson,
  documentProblems,
  documentResource,
  idPathParameter,
  type PublicApiSchemaGroup,
  schemaRef,
} from "./openapi";
import type { OpenApiHeader, OpenApiMediaType } from "./openapi-types";
import type { PublicApiOperation } from "./operation";
import {
  keysetAfter,
  type ListQuerySpec,
  PAGINATION_PARAMETERS,
  pageSchema,
  readListQuery,
} from "./pagination";
import { notFoundProblem, PublicApiProblem, validationFailedProblem } from "./problem";
import { jsonResponse, resourceResponse } from "./responses";

/**
 * The documented public representation of a Media Asset: metadata only. It never
 * carries a storage path or a signed capability URL. Media Assets are immutable, so
 * the projection (and its ETag) never changes.
 */
export interface MediaAssetProjection {
  readonly id: string;
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly createdAt: string;
}

interface MediaAssetProjectionRow {
  readonly id: string;
  readonly original_filename: string;
  readonly mime_type: string;
  readonly byte_size: number;
  readonly sha256: string;
  readonly created_at: number;
}

const MEDIA_ASSET_COLUMNS = "id, original_filename, mime_type, byte_size, sha256, created_at";

function toMediaAssetProjection(row: MediaAssetProjectionRow): MediaAssetProjection {
  return {
    id: row.id,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    sha256: row.sha256,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * Reads a Media Asset in the Collection, or null when it is missing, in another
 * Collection, or the ID could never name one. Synchronous, so it is safe inside a write
 * transaction (e.g. a conditional delete recomputing the ETag).
 */
export function readMediaAssetProjection(
  database: OpenStudyDatabase,
  collectionId: string,
  mediaAssetId: string,
): MediaAssetProjection | null {
  if (!isValidMediaAssetIdentifier(mediaAssetId)) return null;
  const row = database.sqlite
    .query<MediaAssetProjectionRow, [string, string]>(
      `SELECT ${MEDIA_ASSET_COLUMNS} FROM media_assets
       WHERE id = ? AND collection_id = ? LIMIT 1`,
    )
    .get(mediaAssetId, collectionId);
  return row ? toMediaAssetProjection(row) : null;
}

export const MEDIA_ASSET_EXAMPLE: MediaAssetProjection = {
  id: "3c9d2e1f-8a7b-4c6d-9e0f-1a2b3c4d5e6f",
  originalFilename: "mitochondrion.png",
  mimeType: "image/png",
  byteSize: 48213,
  sha256: "b944018ef9802bada2fa5b24099d8d1bb28ac56621cae5e0634532fbbb6a791a",
  createdAt: "2026-03-04T05:06:07.000Z",
};

/** `components.schemas` for Media Asset operations; registered in `operations.ts`. */
export const mediaSchemas: PublicApiSchemaGroup = {
  MediaAssetPage: pageSchema("MediaAsset", "Media Assets"),
  MediaAsset: {
    type: "object",
    description:
      "Media Asset metadata. Media Assets are immutable: to change one, upload a new asset and update the references. Download the bytes from `/media/{id}/content`.",
    additionalProperties: false,
    required: ["id", "originalFilename", "mimeType", "byteSize", "sha256", "createdAt"],
    properties: {
      id: { type: "string", description: "Opaque, stable Media Asset ID." },
      originalFilename: { type: "string", description: "The filename it was uploaded with." },
      mimeType: { type: "string", description: "The stored MIME type, sent as `Content-Type`." },
      byteSize: { type: "integer", minimum: 1, description: "Size of the bytes." },
      sha256: {
        type: "string",
        pattern: "^[a-f0-9]{64}$",
        description: "Lowercase hex SHA-256 digest of the bytes.",
      },
      createdAt: { type: "string", format: "date-time" },
    },
  },
};

const mediaIdParameter = idPathParameter("id", "The Media Asset ID.");

/** Replaces anything a quoted-string fallback cannot carry safely with `_`. */
function asciiFilenameFallback(filename: string): string {
  return Array.from(filename, (char) => (/^[ !#-[\]-~]$/.test(char) ? char : "_")).join("");
}

/** RFC 8187 `ext-value`: percent-encodes everything outside `attr-char`. */
function encodeRfc8187(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * `attachment` with an ASCII `filename` fallback and the exact UTF-8 name in
 * `filename*` (RFC 6266), so a browser saves the bytes instead of rendering them.
 */
function attachmentDisposition(filename: string): string {
  return `attachment; filename="${asciiFilenameFallback(filename)}"; filename*=UTF-8''${encodeRfc8187(filename)}`;
}

/** Download headers; the last three keep the bytes inert even if a client renders them. */
const CONTENT_HEADERS: Readonly<Record<string, OpenApiHeader>> = {
  "Content-Length": {
    description: "The exact size of the bytes (`byteSize`).",
    required: true,
    schema: { type: "string", pattern: "^[1-9][0-9]*$" },
  },
  "Content-Disposition": {
    description:
      "Always `attachment`, with an ASCII `filename` fallback and the original filename in `filename*` (RFC 6266, UTF-8).",
    required: true,
    schema: {
      type: "string",
      pattern:
        "^attachment; filename=\"[ !#-\\[\\]-~]*\"; filename\\*=UTF-8''[A-Za-z0-9!#$&+.^_`|~%-]+$",
    },
  },
  "X-Content-Type-Options": {
    description: "Stops clients from sniffing a type other than the stored MIME type.",
    required: true,
    schema: { type: "string", const: "nosniff" },
  },
  "Content-Security-Policy": {
    description: "Sandboxes the bytes if a browser renders them anyway.",
    required: true,
    schema: { type: "string", const: "default-src 'none'; sandbox" },
  },
};

/** One entry per allowed Media Asset MIME type; a response uses the asset's stored one. */
const MEDIA_CONTENT: Readonly<Record<string, OpenApiMediaType>> = Object.fromEntries(
  [...ALLOWED_MEDIA_MIME_TYPES].map((mimeType) => [
    mimeType,
    { schema: { type: "string", format: "binary", contentMediaType: mimeType } },
  ]),
);

/** `409`: an active or trashed Note, or a Note Type, still references the asset. */
export function mediaReferencedProblem(): PublicApiProblem {
  return new PublicApiProblem("media_referenced", {
    detail:
      "This Media Asset is still referenced by a Note (active or in the Trash) or a Note Type, so it was not deleted.",
  });
}

/** `GET /media` has no filters: just the shared `limit` and `cursor`. */
const MEDIA_LIST_QUERY: ListQuerySpec<null> = {
  resource: "media",
  filterParameters: [],
  parseFilters: () => null,
};

export const mediaOperations: readonly PublicApiOperation[] = [
  {
    operationId: "listMediaAssets",
    method: "GET",
    path: "/media",
    requiredScopes: ["media:read"],
    openapi: {
      summary: "List Media Assets",
      description:
        "Lists the Media Asset metadata in the Collection, oldest first, whether or not any Note or Note Type references them.",
      tags: ["Media"],
      parameters: [...PAGINATION_PARAMETERS],
      responses: {
        ...documentJson({
          description: "One page of Media Asset metadata.",
          schema: schemaRef("MediaAssetPage"),
          example: { items: [MEDIA_ASSET_EXAMPLE], nextCursor: null },
        }),
        ...documentProblems(
          validationFailedProblem([
            { parameter: "limit", detail: "Must be an integer from 1 to 100." },
          ]),
        ),
      },
    },
    handle({ database, collectionId, request, config }) {
      const query = readListQuery(
        { request, collectionId, signingKey: config.secrets.getAppSigningKey() },
        MEDIA_LIST_QUERY,
      );
      const after = keysetAfter(query.after);
      const rows = database.sqlite
        .query<MediaAssetProjectionRow, (string | number)[]>(
          `SELECT ${MEDIA_ASSET_COLUMNS} FROM media_assets
           WHERE collection_id = ? AND ${after.sql}
           ORDER BY created_at, id LIMIT ?`,
        )
        .all(collectionId, ...after.params, query.limit + 1);
      return jsonResponse(
        query.page(
          rows,
          (row) => ({ createdAt: row.created_at, id: row.id }),
          toMediaAssetProjection,
        ),
      );
    },
  },
  {
    operationId: "getMediaAsset",
    method: "GET",
    path: "/media/{id}",
    requiredScopes: ["media:read"],
    openapi: {
      summary: "Get Media Asset metadata",
      description:
        "The ETag is stable because a Media Asset never changes. A missing ID and an ID in another Collection both return the same `404`.",
      tags: ["Media"],
      parameters: [mediaIdParameter],
      responses: {
        ...documentResource({
          description: "The Media Asset metadata.",
          schema: schemaRef("MediaAsset"),
          example: MEDIA_ASSET_EXAMPLE,
        }),
        ...documentProblems(notFoundProblem()),
      },
    },
    handle({ database, collectionId, params }) {
      const asset = readMediaAssetProjection(database, collectionId, params.id ?? "");
      if (!asset) throw notFoundProblem();
      return resourceResponse(asset);
    },
  },
  {
    operationId: "getMediaAssetContent",
    method: "GET",
    path: "/media/{id}/content",
    requiredScopes: ["media:read"],
    openapi: {
      summary: "Download Media Asset bytes",
      description:
        "Streams the exact bytes with the stored MIME type as `Content-Type` (one of the documented types) and as a download (`Content-Disposition: attachment`). Media Assets are never exposed through public or signed URLs. A missing ID and an ID in another Collection both return the same `404`.",
      tags: ["Media"],
      parameters: [mediaIdParameter],
      responses: {
        200: {
          description: "The Media Asset bytes.",
          headers: CONTENT_HEADERS,
          content: MEDIA_CONTENT,
        },
        ...documentProblems(notFoundProblem()),
      },
    },
    async handle({ database, collectionId, params }) {
      const asset = readMediaAssetProjection(database, collectionId, params.id ?? "");
      if (!asset) throw notFoundProblem();
      const file = Bun.file(
        resolveMediaAssetFilePath(database.paths.mediaDir, collectionId, asset.id),
      );
      if (!(await file.exists())) {
        // Deleted between the lookup and the read, so the asset is gone. Otherwise the
        // stored bytes are missing: an Instance fault (500), not a client error.
        if (!readMediaAssetProjection(database, collectionId, asset.id)) throw notFoundProblem();
        throw new Error(`Media Asset ${asset.id} has no stored bytes.`);
      }
      return new Response(file, {
        status: 200,
        headers: {
          "content-type": asset.mimeType,
          "content-length": String(file.size),
          "content-disposition": attachmentDisposition(asset.originalFilename),
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    },
  },
  {
    operationId: "deleteMediaAsset",
    method: "DELETE",
    path: "/media/{id}",
    requiredScopes: ["media:delete"],
    openapi: {
      summary: "Delete an unreferenced Media Asset",
      description:
        "Deletes the Media Asset metadata and its bytes. Only an unreferenced asset can be deleted: a reference from any Note, including one in the Trash, or from a Note Type's templates or CSS returns `409 media_referenced` and nothing changes. Send `If-Match` with the asset's ETag. A missing ID and an ID in another Collection both return the same `404`.",
      tags: ["Media"],
      parameters: [mediaIdParameter, ifMatchParameter],
      responses: {
        204: { description: "The Media Asset and its bytes were deleted." },
        ...documentProblems(
          notFoundProblem(),
          mediaReferencedProblem(),
          ...conditionalWriteProblems(),
        ),
      },
    },
    handle(ctx) {
      const ifMatch = requireIfMatch(ctx.request);
      const id = ctx.params.id ?? "";
      runConditionalWrite(ctx.database, {
        ifMatch,
        read: () => readMediaAssetProjection(ctx.database, ctx.collectionId, id),
        write: (asset) => {
          const result = executePublicApiCommand(ctx, {
            type: "media_asset.delete",
            payload: { id: asset.id },
          });
          if (result.ok) return;
          // The asset was read in this transaction, so a reference is the only expected refusal.
          if (result.code === "INVARIANT_VIOLATION") throw mediaReferencedProblem();
          throw new Error(`media_asset.delete failed with ${result.code}.`);
        },
      });
      // Remove the bytes only after the commit, so a rolled-back delete never loses them.
      // The row is gone, so a file left behind by a failed unlink is unreachable.
      try {
        rmSync(resolveMediaAssetFilePath(ctx.database.paths.mediaDir, ctx.collectionId, id), {
          force: true,
        });
      } catch {
        // Ignore cleanup errors, as `deleteMediaAsset` does.
      }
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    },
  },
];
