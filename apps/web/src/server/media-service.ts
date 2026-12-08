import { formatMediaAssetUri } from "@openstudy/card-runtime";
import {
  deleteMediaAsset,
  getCollectionByUserId,
  getMediaAssetById,
  getMediaAssetsByIds,
  MediaStorageError,
  type OpenStudyDatabase,
  resolveMediaAssetFilePath,
  storeMediaAsset,
} from "@openstudy/db";
import { isSupportedPendingChange, OFFLINE_MEDIA_UPLOAD_VERSION } from "@openstudy/domain";
import {
  isUserActive,
  resolveMutationCollectionId,
  resolveUserCollectionId,
} from "./collection-access";
import type { InstanceConfig } from "./config";
import {
  MEDIA_CAPABILITY_TTL_SECONDS,
  parseByteRangeHeader,
  signMediaCapabilityUrl,
  verifyMediaCapabilityRequest,
} from "./media-capability";
import { jsonNoStore, mapCommandFailure } from "./route-helpers";
import type {
  CollectionMutationResult,
  CollectionQueryResult,
  DeleteMediaAssetRequest,
  SignedMediaUrlsData,
  UploadMediaAssetData,
  UploadMediaAssetRequest,
} from "./runtime-registry";

const MAX_BATCH_SIGN_IDS = 200;

/**
 * The signed-in browser session a signed Media Asset capability is minted for. Signing out of
 * that session, its expiry, or disabling the User ends the capability (ADR-0010). Internal: the
 * session-bound handles pass their admitted `SessionActor`, so no route names a viewer.
 */
export interface MediaViewer {
  readonly userId: string;
  readonly sessionId: string;
}

export type UploadMediaAssetInput = UploadMediaAssetRequest & {
  readonly expected?: { readonly byteSize: number; readonly sha256: string };
};

function mapMediaStorageErrorStatus(error: MediaStorageError): {
  readonly status: number;
  readonly code: "INVALID_COMMAND" | "ENTITY_ALREADY_EXISTS" | "INVARIANT_VIOLATION";
} {
  switch (error.code) {
    case "FILE_TOO_LARGE":
      return { status: 413, code: "INVARIANT_VIOLATION" };
    case "UNSUPPORTED_MIME_TYPE":
      return { status: 415, code: "INVARIANT_VIOLATION" };
    case "ASSET_ALREADY_EXISTS":
      return { status: 409, code: "ENTITY_ALREADY_EXISTS" };
    case "CONTENT_MISMATCH":
      return { status: 422, code: "INVALID_COMMAND" };
    case "EMPTY_FILE":
    case "INVALID_FILENAME":
    case "INVALID_ASSET_ID":
      return { status: 400, code: "INVALID_COMMAND" };
  }
}

export async function uploadCollectionMediaAsset(
  database: OpenStudyDatabase,
  config: InstanceConfig,
  viewer: MediaViewer,
  input: UploadMediaAssetInput,
): Promise<CollectionMutationResult<UploadMediaAssetData>> {
  const { userId } = viewer;
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  let stored: Awaited<ReturnType<typeof storeMediaAsset>>;
  try {
    stored = await storeMediaAsset(database, {
      id: input.id,
      collectionId: resolved.collectionId,
      actorUserId: userId,
      originalFilename: input.originalFilename,
      mimeType: input.mimeType,
      bytes: input.bytes,
      maxBytes: config.limits.maxUploadBytes,
      isStaticTemplateAsset: input.isStaticTemplateAsset,
      operationId: input.operationId,
      baseRevision: input.baseRevision,
      now: input.now,
      expected: input.expected,
    });
  } catch (error) {
    if (error instanceof MediaStorageError) {
      const mapped = mapMediaStorageErrorStatus(error);
      return {
        ok: false,
        status: mapped.status,
        code: mapped.code,
        error: error.message,
      };
    }
    throw error;
  }

  if (!stored.ok) {
    return mapCommandFailure(stored);
  }

  const signed = signMediaCapabilityUrl({
    ...mediaSigning(config, viewer),
    userId,
    mediaAssetId: stored.mediaAsset.id,
    now: input.now,
  });

  return {
    ok: true,
    status: stored.receipt.replayed ? 200 : 201,
    data: {
      mediaAsset: stored.mediaAsset,
      uri: formatMediaAssetUri(stored.mediaAsset.id),
      url: signed.url,
      expiresAt: signed.expiresAt,
    },
    receipt: stored.receipt,
  };
}

/**
 * Uploads a Media Asset attached offline. The device's immutable Pending Change names the asset,
 * operation, and exact bytes; a retried upload replays its receipt instead of colliding.
 */
export async function uploadOfflineMediaAsset(
  database: OpenStudyDatabase,
  config: InstanceConfig,
  viewer: MediaViewer,
  change: unknown,
  bytes: UploadMediaAssetRequest["bytes"],
  now?: number,
): Promise<CollectionMutationResult<UploadMediaAssetData>> {
  if (!isSupportedPendingChange(change) || change.version !== OFFLINE_MEDIA_UPLOAD_VERSION) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_COMMAND",
      error: "Unsupported offline Media Asset upload.",
    };
  }
  const access = resolveMutationCollectionId(database, viewer.userId);
  if (!access.ok) return access;
  if (change.collectionId !== access.collectionId) {
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      error: "You do not have access to this Collection.",
    };
  }
  const { id, originalFilename, mimeType, byteSize, sha256 } = change.command.payload;
  return uploadCollectionMediaAsset(database, config, viewer, {
    id,
    originalFilename,
    mimeType,
    bytes,
    operationId: change.operationId,
    expected: { byteSize, sha256 },
    now,
  });
}

export interface MediaSigningCredentials {
  readonly origin: string;
  readonly signingKey: string;
  /** Browser session the capabilities belong to (see `MediaViewer`). */
  readonly sessionId: string;
}

/** Capabilities minted while answering a request belong to the viewer's browser session. */
export function mediaSigning(config: InstanceConfig, viewer: MediaViewer): MediaSigningCredentials {
  return {
    origin: config.origin,
    signingKey: config.secrets.getAppSigningKey(),
    sessionId: viewer.sessionId,
  };
}

/**
 * Signs 15-minute HMAC-SHA256 capability URLs for the subset of `mediaAssetIds`
 * owned by `collectionId` (never signing assets belonging to other Collections).
 */
export function signOwnedMediaAssets(
  database: OpenStudyDatabase,
  credentials: MediaSigningCredentials,
  userId: string,
  collectionId: string,
  mediaAssetIds: readonly string[],
  now?: number,
): {
  readonly urls: Readonly<Record<string, string>>;
  readonly mimeTypes: Readonly<Record<string, string>>;
  readonly expiresAt: number | null;
} {
  const uniqueIds = [...new Set(mediaAssetIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) {
    return { urls: {}, mimeTypes: {}, expiresAt: null };
  }

  const owned = getMediaAssetsByIds(database, collectionId, uniqueIds);
  const nowMs = now ?? Date.now();
  const urls: Record<string, string> = {};
  const mimeTypes: Record<string, string> = {};
  let expiresAt: number | null = null;

  for (const id of uniqueIds) {
    const asset = owned.get(id);
    if (!asset) {
      continue;
    }
    const signed = signMediaCapabilityUrl({
      origin: credentials.origin,
      signingKey: credentials.signingKey,
      userId,
      sessionId: credentials.sessionId,
      mediaAssetId: id,
      now: nowMs,
      ttlSeconds: MEDIA_CAPABILITY_TTL_SECONDS,
    });
    urls[id] = signed.url;
    mimeTypes[id] = asset.mimeType;
    expiresAt = signed.expiresAt;
  }

  return { urls, mimeTypes, expiresAt };
}

export function signCollectionMediaAssets(
  database: OpenStudyDatabase,
  config: InstanceConfig,
  viewer: MediaViewer,
  mediaAssetIds: readonly string[],
  now?: number,
): CollectionQueryResult<SignedMediaUrlsData> {
  const resolved = resolveUserCollectionId(database, viewer.userId);
  if (!resolved.ok) {
    return resolved;
  }

  const uniqueIds = [...new Set(mediaAssetIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length > MAX_BATCH_SIGN_IDS) {
    return {
      ok: false,
      status: 400,
      error: `Cannot sign more than ${MAX_BATCH_SIGN_IDS} Media Assets per request.`,
    };
  }

  const signed = signOwnedMediaAssets(
    database,
    mediaSigning(config, viewer),
    viewer.userId,
    resolved.collectionId,
    uniqueIds,
    now,
  );

  return {
    ok: true,
    data: {
      urls: signed.urls,
      mimeTypes: signed.mimeTypes,
      expiresAt: signed.expiresAt,
      allowedMediaOrigin: config.origin,
    },
  };
}

export function deleteCollectionMediaAsset(
  database: OpenStudyDatabase,
  userId: string,
  input: DeleteMediaAssetRequest,
): CollectionMutationResult<{ readonly mediaAssetId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const deleted = deleteMediaAsset(database, {
    collectionId: resolved.collectionId,
    mediaAssetId: input.mediaAssetId,
    actorUserId: userId,
    operationId: input.operationId,
    baseRevision: input.baseRevision,
  });

  if (!deleted.ok) {
    return mapCommandFailure(deleted);
  }

  return {
    ok: true,
    status: 200,
    data: { mediaAssetId: input.mediaAssetId },
    receipt: deleted.receipt,
  };
}

function isSessionLive(
  database: OpenStudyDatabase,
  sessionId: string,
  userId: string,
  now: number,
): boolean {
  const row = database.sqlite
    .query<{ user_id: string; expires_at: number }, [string]>(
      "SELECT user_id, expires_at FROM session WHERE id = ? LIMIT 1",
    )
    .get(sessionId);
  return row !== null && row.user_id === userId && row.expires_at > now;
}

/**
 * Streams a Media Asset via a verified 15-minute HMAC-SHA256 capability URL scoped to
 * `(userId, sessionId, mediaAssetId, exp)`, checking the live active User and browser session in
 * SQLite on every fetch and supporting HTTP Range requests (ADR-0010).
 */
export async function serveSignedMediaAsset(
  database: OpenStudyDatabase,
  config: InstanceConfig,
  mediaAssetId: string,
  request: Request,
  now?: number,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, HEAD, OPTIONS",
        "access-control-allow-headers": "Range",
        "cross-origin-resource-policy": "cross-origin",
        "cache-control": "no-store",
      },
    });
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonNoStore({ error: "Method not allowed." }, 405);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return jsonNoStore({ error: "Invalid request URL." }, 400);
  }

  const verified = verifyMediaCapabilityRequest({
    signingKey: config.secrets.getAppSigningKey(),
    mediaAssetId,
    url: parsedUrl,
    now,
  });

  if (!verified.ok) {
    return jsonNoStore({ error: "Invalid or expired Media Asset capability URL." }, 403);
  }

  // Live active-User and browser-session checks in SQLite on EVERY fetch, so disabling the
  // User or signing out of the session revokes the capability immediately.
  if (!isUserActive(database, verified.userId)) {
    return jsonNoStore({ error: "Active User required." }, 403);
  }
  if (!isSessionLive(database, verified.sessionId, verified.userId, now ?? Date.now())) {
    return jsonNoStore({ error: "Signed-in session required." }, 403);
  }

  const collection = getCollectionByUserId(database, verified.userId);
  if (!collection) {
    return jsonNoStore({ error: "Media Asset access denied." }, 403);
  }

  const asset = getMediaAssetById(database, collection.id, mediaAssetId);
  if (!asset) {
    return jsonNoStore({ error: "Media Asset access denied." }, 403);
  }

  let filePath: string;
  try {
    filePath = resolveMediaAssetFilePath(database.paths.mediaDir, collection.id, asset.id);
  } catch {
    return jsonNoStore({ error: "Invalid Media Asset identifier." }, 400);
  }

  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    return jsonNoStore({ error: "Media Asset bytes not found." }, 404);
  }

  const totalSize = file.size;
  const baseHeaders = new Headers({
    "content-type": asset.mimeType,
    "cache-control": "private, max-age=300",
    "cross-origin-resource-policy": "cross-origin",
    "access-control-allow-origin": "*",
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    etag: `"${asset.sha256}"`,
  });

  const rangeHeader = request.headers.get("range");
  if (rangeHeader) {
    const parsedRange = parseByteRangeHeader(rangeHeader, totalSize);
    if (!parsedRange.ok) {
      return new Response(null, {
        status: 416,
        headers: {
          "content-range": `bytes */${totalSize}`,
          "cache-control": "no-store",
          "cross-origin-resource-policy": "cross-origin",
          "access-control-allow-origin": "*",
        },
      });
    }

    const { start, end } = parsedRange;
    const chunkSize = end - start + 1;
    baseHeaders.set("content-range", `bytes ${start}-${end}/${totalSize}`);
    baseHeaders.set("content-length", String(chunkSize));

    return new Response(request.method === "HEAD" ? null : file.slice(start, end + 1), {
      status: 206,
      headers: baseHeaders,
    });
  }

  baseHeaders.set("content-length", String(totalSize));
  return new Response(request.method === "HEAD" ? null : file, {
    status: 200,
    headers: baseHeaders,
  });
}
