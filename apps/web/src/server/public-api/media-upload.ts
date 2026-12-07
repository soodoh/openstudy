import { createHash, randomUUID } from "node:crypto";
import { MediaStorageError, storeMediaAsset } from "@openstudy/db";
import {
  ALLOWED_MEDIA_MIME_TYPES,
  normalizeMediaFilename,
  normalizeMediaMimeType,
} from "@openstudy/domain";
import { DEFAULT_API_MAX_UPLOAD_BYTES } from "../config";
import { idempotencyKeyParameter, idempotencyProblems, withIdempotencyKey } from "./idempotency";
import { MEDIA_ASSET_EXAMPLE, readMediaAssetProjection } from "./media";
import { multipartBoundary, parseMultipartFormData } from "./multipart";
import {
  documentProblems,
  documentResource,
  type PublicApiSchemaGroup,
  schemaRef,
} from "./openapi";
import type { PublicApiContext, PublicApiOperation } from "./operation";
import {
  PublicApiProblem,
  type PublicApiValidationError,
  validationFailedProblem,
} from "./problem";
import { memberPointer, readBoundedBody } from "./request-body";
import { resourceResponse } from "./responses";

/** The operation ID; #121's per-User upload sublimit applies to this operation. */
export const UPLOAD_MEDIA_ASSET_OPERATION_ID = "uploadMediaAsset";

/**
 * How far the whole multipart body may exceed the per-file cap: room for the boundaries
 * and part headers, never for a second file.
 */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/**
 * How long a keyed upload holds its `Idempotency-Key`. The body is fully read before
 * the key is claimed, so this covers writing up to the cap to disk and publishing it.
 */
const UPLOAD_LEASE_MS = 5 * 60_000;

const FILE_PART = "file";
const FILE_POINTER = memberPointer(FILE_PART);
const MISSING_FILE = 'Send the Media Asset as one "file" part with a filename.';
const MULTIPLE_FILES = 'Send exactly one "file" part.';
const EMPTY_FILE = "The file must not be empty.";
const INVALID_FILENAME = "The file part's filename must be a non-empty filename.";
const UNSUPPORTED_MIME =
  "The file part's Content-Type must be one of the Media Asset MIME types listed in this API's documentation.";

/** The `413` for an upload over the public API cap (`OPENSTUDY_API_MAX_UPLOAD_BYTES`). */
export function uploadTooLargeProblem(maxBytes: number): PublicApiProblem {
  return new PublicApiProblem("payload_too_large", {
    detail: `The upload exceeds the ${maxBytes}-byte limit for Media Assets.`,
  });
}

function notMultipartProblem(): PublicApiProblem {
  return validationFailedProblem([
    {
      parameter: "Content-Type",
      detail: "The request must be multipart/form-data with a boundary.",
    },
  ]);
}

function malformedMultipartProblem(): PublicApiProblem {
  return validationFailedProblem([
    { pointer: "", detail: "The request body is not well-formed multipart/form-data." },
  ]);
}

interface MediaUpload {
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

/**
 * Validates the parts with the same filename and MIME rules as the web upload, before
 * anything is written or an `Idempotency-Key` is claimed.
 */
function readMediaUpload(body: Uint8Array, boundary: string, maxBytes: number): MediaUpload {
  const parts = parseMultipartFormData(body, boundary);
  if (!parts) throw malformedMultipartProblem();

  const errors: PublicApiValidationError[] = parts
    .filter((part) => part.name !== FILE_PART)
    .map((part) => ({
      pointer: memberPointer(part.name),
      detail: `"${part.name}" is not a part of this request.`,
    }));
  const files = parts.filter((part) => part.name === FILE_PART);
  const file = files[0];
  if (files.length > 1) errors.push({ pointer: FILE_POINTER, detail: MULTIPLE_FILES });
  else if (!file || file.filename === null) {
    errors.push({ pointer: FILE_POINTER, detail: MISSING_FILE });
  }
  if (errors.length > 0 || !file || file.filename === null) throw validationFailedProblem(errors);

  if (file.body.byteLength > maxBytes) throw uploadTooLargeProblem(maxBytes);
  const originalFilename = normalizeMediaFilename(file.filename);
  const mimeType = normalizeMediaMimeType(file.contentType ?? "");
  const fileErrors = [
    ...(file.body.byteLength === 0 ? [EMPTY_FILE] : []),
    ...(originalFilename ? [] : [INVALID_FILENAME]),
    ...(mimeType ? [] : [UNSUPPORTED_MIME]),
  ].map((detail) => ({ pointer: FILE_POINTER, detail }));
  if (fileErrors.length > 0 || !originalFilename || !mimeType) {
    throw validationFailedProblem(fileErrors);
  }
  return { originalFilename, mimeType, bytes: file.body };
}

/** Maps storage rejections the up-front checks should already have caught. */
function storageProblem(error: MediaStorageError, maxBytes: number): PublicApiProblem | null {
  switch (error.code) {
    case "FILE_TOO_LARGE":
      return uploadTooLargeProblem(maxBytes);
    case "EMPTY_FILE":
      return validationFailedProblem([{ pointer: FILE_POINTER, detail: EMPTY_FILE }]);
    case "INVALID_FILENAME":
      return validationFailedProblem([{ pointer: FILE_POINTER, detail: INVALID_FILENAME }]);
    case "UNSUPPORTED_MIME_TYPE":
      return validationFailedProblem([{ pointer: FILE_POINTER, detail: UNSUPPORTED_MIME }]);
    default:
      return null;
  }
}

/**
 * Writes the bytes and publishes them with `media_asset.create`, the web upload's
 * write-before-publish command. A failed publish removes the written file.
 */
async function storeUpload(
  context: PublicApiContext,
  upload: MediaUpload,
  reservation: { readonly mediaAssetId: string; readonly operationId: string },
): Promise<void> {
  const maxBytes = context.config.limits.apiMaxUploadBytes;
  let stored: Awaited<ReturnType<typeof storeMediaAsset>>;
  try {
    stored = await storeMediaAsset(context.database, {
      id: reservation.mediaAssetId,
      operationId: reservation.operationId,
      collectionId: context.collectionId,
      actorUserId: context.principal.userId,
      originalFilename: upload.originalFilename,
      mimeType: upload.mimeType,
      bytes: upload.bytes,
      maxBytes,
      now: context.now,
    });
  } catch (error) {
    const problem = error instanceof MediaStorageError ? storageProblem(error, maxBytes) : null;
    throw problem ?? error;
  }
  if (!stored.ok) throw new Error(`Media Asset upload failed with ${stored.code}.`);
}

function recordedMediaAssetId(body: string): string {
  const parsed = JSON.parse(body) as { readonly id?: unknown };
  return typeof parsed.id === "string" ? parsed.id : "";
}

function mediaLocation(id: string): string {
  return `/api/v1/media/${encodeURIComponent(id)}`;
}

/** `components.schemas` for the upload; registered in `operations.ts`. */
export const mediaUploadSchemas: PublicApiSchemaGroup = {
  MediaAssetUpload: {
    type: "object",
    description:
      "Exactly one `file` part and no other parts. The part's `filename` becomes `originalFilename`, and its `Content-Type` must be an allowed Media Asset MIME type.",
    additionalProperties: false,
    required: [FILE_PART],
    properties: {
      [FILE_PART]: {
        type: "string",
        format: "binary",
        description: "The Media Asset bytes.",
      },
    },
  },
};

export const mediaUploadOperations: readonly PublicApiOperation[] = [
  {
    operationId: UPLOAD_MEDIA_ASSET_OPERATION_ID,
    method: "POST",
    path: "/media",
    requiredScopes: ["media:write"],
    openapi: {
      summary: "Upload a Media Asset",
      description: [
        "Uploads one new, immutable Media Asset as `multipart/form-data` with the same filename and MIME rules as the web app. There is no in-place replacement: to change a Media Asset, upload a new one and update the references.",
        "",
        "The file may be at most the Instance's public API upload cap (`OPENSTUDY_API_MAX_UPLOAD_BYTES`, 50 MiB by default; the whole body may exceed it only by a small allowance for the multipart framing). The body is counted as it is read and the upload fails with `413` as soon as it exceeds the cap; nothing is stored.",
        "",
        "In `422` errors, `pointer` names the multipart part (e.g. `/file`). Reference the asset from Note fields as `openstudy-media://{id}`. A Media Asset that no Note or Note Type references is deleted by the Collection's unused-media cleanup once its grace window has passed.",
      ].join("\n"),
      tags: ["Media"],
      parameters: [idempotencyKeyParameter],
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: schemaRef("MediaAssetUpload"),
            encoding: { [FILE_PART]: { contentType: [...ALLOWED_MEDIA_MIME_TYPES].join(", ") } },
          },
        },
      },
      responses: {
        ...documentResource({
          status: 201,
          location: true,
          optionalHeaders: ["Idempotent-Replayed"],
          description:
            "The uploaded Media Asset's metadata, or the recorded response replayed for a retry with the same `Idempotency-Key`.",
          schema: schemaRef("MediaAsset"),
          example: MEDIA_ASSET_EXAMPLE,
        }),
        ...documentProblems(
          uploadTooLargeProblem(DEFAULT_API_MAX_UPLOAD_BYTES),
          validationFailedProblem([{ pointer: FILE_POINTER, detail: UNSUPPORTED_MIME }]),
          validationFailedProblem([{ pointer: FILE_POINTER, detail: MULTIPLE_FILES }]),
          notMultipartProblem(),
          ...idempotencyProblems(),
        ),
      },
    },
    async handle(context) {
      const boundary = multipartBoundary(context.request.headers.get("content-type"));
      if (!boundary) throw notMultipartProblem();
      const maxBytes = context.config.limits.apiMaxUploadBytes;
      const body = await readBoundedBody(context.request, maxBytes + MULTIPART_OVERHEAD_BYTES, () =>
        uploadTooLargeProblem(maxBytes),
      );
      const upload = readMediaUpload(body, boundary, maxBytes);
      const sha256 = createHash("sha256").update(upload.bytes).digest("hex");
      return withIdempotencyKey(
        context,
        {
          operation: UPLOAD_MEDIA_ASSET_OPERATION_ID,
          request: {
            sha256,
            byteSize: upload.bytes.byteLength,
            originalFilename: upload.originalFilename,
            mimeType: upload.mimeType,
          },
          reserveIds: () => ({ mediaAssetId: randomUUID() }),
          leaseMs: UPLOAD_LEASE_MS,
          // Unused-media cleanup may delete an unreferenced upload inside the key's
          // 24 hours; never replay metadata for an asset that no longer exists.
          isReplayCurrent: (recorded) =>
            readMediaAssetProjection(
              context.database,
              context.collectionId,
              recordedMediaAssetId(recorded.body),
            ) !== null,
        },
        async ({ operationId, ids }) => {
          await storeUpload(context, upload, { mediaAssetId: ids.mediaAssetId, operationId });
          const asset = readMediaAssetProjection(
            context.database,
            context.collectionId,
            ids.mediaAssetId,
          );
          if (!asset) throw new Error("The uploaded Media Asset could not be read back.");
          return resourceResponse(asset, {
            status: 201,
            headers: { location: mediaLocation(asset.id) },
          });
        },
      );
    },
  },
];
