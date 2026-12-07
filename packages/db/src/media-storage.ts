import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommandErrorCode,
  type DomainCommandReceipt,
  isValidMediaAssetIdentifier,
  type MediaAsset,
  normalizeMediaFilename,
  normalizeMediaMimeType,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { executeCollectionCommand } from "./commands";
import { getMediaAssetById, resolveMediaAssetFilePath, resolveMediaTempDir } from "./media-queries";
import { commandReceipts } from "./schema";

export type MediaStorageErrorCode =
  | "INVALID_ASSET_ID"
  | "INVALID_FILENAME"
  | "UNSUPPORTED_MIME_TYPE"
  | "EMPTY_FILE"
  | "FILE_TOO_LARGE"
  | "ASSET_ALREADY_EXISTS"
  | "CONTENT_MISMATCH";

export class MediaStorageError extends Error {
  readonly code: MediaStorageErrorCode;

  constructor(code: MediaStorageErrorCode, message: string) {
    super(message);
    this.name = "MediaStorageError";
    this.code = code;
  }
}

export type MediaByteSource = Uint8Array | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;

export interface WriteMediaAssetToDiskInput {
  readonly collectionId: string;
  readonly mediaAssetId: string;
  readonly bytes: MediaByteSource;
  readonly maxBytes: number;
}

export interface StoredMediaAssetBytes {
  readonly filePath: string;
  readonly byteSize: number;
  readonly sha256: string;
}

function isReadableStream(source: MediaByteSource): source is ReadableStream<Uint8Array> {
  return (
    !(source instanceof Uint8Array) &&
    typeof (source as ReadableStream<Uint8Array>).getReader === "function"
  );
}

async function* iterateByteSource(source: MediaByteSource): AsyncGenerator<Uint8Array> {
  if (source instanceof Uint8Array) {
    if (source.byteLength > 0) {
      yield source;
    }
    return;
  }

  if (isReadableStream(source)) {
    const reader = source.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value && value.byteLength > 0) {
          yield value;
        }
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }

  for await (const chunk of source) {
    if (chunk && chunk.byteLength > 0) {
      yield chunk;
    }
  }
}

function writeAllBytes(fd: number, chunk: Uint8Array): void {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const written = writeSync(fd, chunk, offset, chunk.byteLength - offset);
    if (written <= 0) {
      throw new Error("Short write while writing Media Asset temp file.");
    }
    offset += written;
  }
}

function safeUnlink(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // Ignore cleanup errors (e.g. ENOENT).
  }
}

/**
 * Streams Media Asset bytes into an unpublished temp file inside `<mediaDir>/.tmp`, fsyncs,
 * and atomically hard-links into the immutable Collection-scoped location `<mediaDir>/<collectionId>/<mediaAssetId>`.
 * Any mid-stream error, size-cap breach, or empty upload removes the temp file and never creates the final file.
 */
export async function writeMediaAssetToDisk(
  mediaDir: string,
  input: WriteMediaAssetToDiskInput,
): Promise<StoredMediaAssetBytes> {
  if (!Number.isInteger(input.maxBytes) || input.maxBytes <= 0) {
    throw new Error("maxBytes must be a positive integer.");
  }

  const finalPath = resolveMediaAssetFilePath(mediaDir, input.collectionId, input.mediaAssetId);
  const tempDir = resolveMediaTempDir(mediaDir);
  mkdirSync(tempDir, { recursive: true, mode: 0o750 });
  mkdirSync(dirname(finalPath), { recursive: true, mode: 0o750 });

  const tempPath = join(tempDir, `${randomUUID()}.part`);
  const hash = createHash("sha256");
  let fd: number | undefined;
  let totalBytes = 0;

  try {
    fd = openSync(tempPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o640);

    for await (const chunk of iterateByteSource(input.bytes)) {
      totalBytes += chunk.byteLength;
      if (totalBytes > input.maxBytes) {
        throw new MediaStorageError(
          "FILE_TOO_LARGE",
          `Media Asset exceeds maximum upload size of ${input.maxBytes} bytes.`,
        );
      }
      writeAllBytes(fd, chunk);
      hash.update(chunk);
    }

    if (totalBytes === 0) {
      throw new MediaStorageError("EMPTY_FILE", "Media Asset upload cannot be empty.");
    }

    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;

    try {
      linkSync(tempPath, finalPath);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") {
        throw new MediaStorageError(
          "ASSET_ALREADY_EXISTS",
          `Media Asset "${input.mediaAssetId}" already exists on disk.`,
        );
      }
      throw error;
    }

    safeUnlink(tempPath);

    return {
      filePath: finalPath,
      byteSize: totalBytes,
      sha256: hash.digest("hex"),
    };
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure during rollback.
      }
    }
    safeUnlink(tempPath);
    throw error;
  }
}

export interface StoreMediaAssetInput {
  readonly id?: string;
  readonly collectionId: string;
  readonly actorUserId?: string;
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly bytes: MediaByteSource;
  readonly maxBytes: number;
  readonly isStaticTemplateAsset?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
  /** Bytes declared by an offline device; a mismatch is rejected before anything is published. */
  readonly expected?: { readonly byteSize: number; readonly sha256: string };
}

export type StoreMediaAssetResult =
  | {
      readonly ok: true;
      readonly mediaAsset: MediaAsset;
      readonly receipt: DomainCommandReceipt;
    }
  | {
      readonly ok: false;
      readonly code: DomainCommandErrorCode;
      readonly message: string;
      readonly currentRevision?: number;
    };

/**
 * Write-before-publish Media Asset ingestion (ADR-0008):
 * 1. Validates filename and MIME type.
 * 2. Writes bytes to an unpublished temp file and atomically places them on the local volume.
 * 3. Publishes the SQLite metadata row via `media_asset.create`.
 * 4. Removes the unpublished file if SQLite publication fails.
 */
export async function storeMediaAsset(
  connection: OpenStudyDatabase,
  input: StoreMediaAssetInput,
): Promise<StoreMediaAssetResult> {
  const mediaAssetId = input.id?.trim() || randomUUID();
  if (!isValidMediaAssetIdentifier(mediaAssetId)) {
    throw new MediaStorageError("INVALID_ASSET_ID", `Invalid Media Asset ID "${mediaAssetId}".`);
  }

  const normalizedFilename = normalizeMediaFilename(input.originalFilename);
  if (!normalizedFilename) {
    throw new MediaStorageError(
      "INVALID_FILENAME",
      "Media Asset original filename must be a valid non-empty filename.",
    );
  }

  const normalizedMime = normalizeMediaMimeType(input.mimeType);
  if (!normalizedMime) {
    throw new MediaStorageError(
      "UNSUPPORTED_MIME_TYPE",
      `Unsupported Media Asset MIME type "${input.mimeType}".`,
    );
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const execute = (bytes: Pick<StoredMediaAssetBytes, "byteSize" | "sha256">) =>
    executeCollectionCommand(
      connection,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId,
        collectionId: input.collectionId,
        baseRevision: input.baseRevision ?? null,
        command: {
          type: "media_asset.create",
          payload: {
            id: mediaAssetId,
            originalFilename: normalizedFilename,
            mimeType: normalizedMime,
            byteSize: bytes.byteSize,
            sha256: bytes.sha256,
            isStaticTemplateAsset: Boolean(input.isStaticTemplateAsset),
          },
        },
      },
      {
        actorUserId: input.actorUserId,
        now: input.now,
      },
    );
  const publishedResult = (cmdResult: ReturnType<typeof executeCollectionCommand>) => {
    if (!cmdResult.ok) return cmdResult;
    const published = getMediaAssetById(connection, input.collectionId, mediaAssetId);
    return published
      ? { ok: true as const, mediaAsset: published, receipt: cmdResult.receipt }
      : {
          ok: false as const,
          code: "INVARIANT_VIOLATION" as const,
          message: `Published Media Asset "${mediaAssetId}" could not be read back.`,
        };
  };

  // A retry after a lost acknowledgement must replay the receipt, not collide with its own file.
  if (input.operationId && hasCommandReceipt(connection, input.collectionId, operationId)) {
    const digest = await digestMediaBytes(input.bytes, input.maxBytes);
    return publishedResult(execute(digest));
  }

  const written = await writeMediaAssetToDisk(connection.paths.mediaDir, {
    collectionId: input.collectionId,
    mediaAssetId,
    bytes: input.bytes,
    maxBytes: input.maxBytes,
  });

  if (
    input.expected &&
    (input.expected.byteSize !== written.byteSize || input.expected.sha256 !== written.sha256)
  ) {
    safeUnlink(written.filePath);
    throw new MediaStorageError(
      "CONTENT_MISMATCH",
      `Media Asset "${mediaAssetId}" bytes do not match the attached file.`,
    );
  }

  let cmdResult: ReturnType<typeof executeCollectionCommand>;
  try {
    cmdResult = execute(written);
  } catch (error) {
    safeUnlink(written.filePath);
    throw error;
  }

  if (!cmdResult.ok) {
    safeUnlink(written.filePath);
    return cmdResult;
  }

  return publishedResult(cmdResult);
}

function hasCommandReceipt(
  connection: OpenStudyDatabase,
  collectionId: string,
  operationId: string,
): boolean {
  return Boolean(
    connection.db
      .select({ operationId: commandReceipts.operationId })
      .from(commandReceipts)
      .where(
        and(
          eq(commandReceipts.collectionId, collectionId),
          eq(commandReceipts.operationId, operationId),
        ),
      )
      .get(),
  );
}

/** Hashes a retried upload without touching the published file. */
async function digestMediaBytes(
  source: MediaByteSource,
  maxBytes: number,
): Promise<Pick<StoredMediaAssetBytes, "byteSize" | "sha256">> {
  const hash = createHash("sha256");
  let byteSize = 0;
  for await (const chunk of iterateByteSource(source)) {
    byteSize += chunk.byteLength;
    if (byteSize > maxBytes) {
      throw new MediaStorageError(
        "FILE_TOO_LARGE",
        `Media Asset exceeds maximum upload size of ${maxBytes} bytes.`,
      );
    }
    hash.update(chunk);
  }
  return { byteSize, sha256: hash.digest("hex") };
}

export interface DeleteMediaAssetInput {
  readonly collectionId: string;
  readonly mediaAssetId: string;
  readonly actorUserId?: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export type DeleteMediaAssetResult =
  | {
      readonly ok: true;
      readonly receipt: DomainCommandReceipt;
    }
  | {
      readonly ok: false;
      readonly code: DomainCommandErrorCode;
      readonly message: string;
      readonly currentRevision?: number;
    };

/**
 * Deletes an unreferenced Media Asset by executing `media_asset.delete` in SQLite first
 * (which refuses deletion if referenced by any active/trashed Note or Note Type), and only
 * unlinks the private local-volume file after SQLite commit succeeds.
 */
export function deleteMediaAsset(
  connection: OpenStudyDatabase,
  input: DeleteMediaAssetInput,
): DeleteMediaAssetResult {
  const operationId = input.operationId?.trim() || randomUUID();
  const cmdResult = executeCollectionCommand(
    connection,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: input.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "media_asset.delete",
        payload: {
          id: input.mediaAssetId,
        },
      },
    },
    {
      actorUserId: input.actorUserId,
      now: input.now,
    },
  );

  if (!cmdResult.ok) {
    return cmdResult;
  }

  try {
    const filePath = resolveMediaAssetFilePath(
      connection.paths.mediaDir,
      input.collectionId,
      input.mediaAssetId,
    );
    safeUnlink(filePath);
  } catch {
    // Path validation already succeeded for published assets; ignore post-commit cleanup errors.
  }

  return {
    ok: true,
    receipt: cmdResult.receipt,
  };
}
