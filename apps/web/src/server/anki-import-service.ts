import { AnkiArchiveError, isAnkiArchiveFilename, readAnkiArchive } from "@openstudy/anki-interop";
import { cancelAnkiImport, confirmAnkiImport, stageAnkiImport } from "@openstudy/db";
import { type CollectionContext, openCollectionContext } from "./collection-context";
import type {
  AnkiImportInput,
  AnkiImportPreflightResult,
  AnkiImportReportResult,
} from "./runtime-types/anki-import";

const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
const UPLOAD_TOO_LARGE = {
  ok: false,
  status: 413,
  error: "Anki archive exceeds the 32 MiB upload limit.",
} as const;

export async function stageCollectionAnkiImport(
  ctx: CollectionContext,
  input: AnkiImportInput,
  now?: number,
): Promise<AnkiImportPreflightResult> {
  if (!isAnkiArchiveFilename(input.filename))
    return { ok: false, status: 400, error: "Choose an Anki .apkg or .colpkg archive." };
  const archiveKind = input.filename.toLowerCase().endsWith(".colpkg") ? "colpkg" : "apkg";
  if (input.mode === "replace" && archiveKind !== "colpkg")
    return { ok: false, status: 400, error: "Collection replacement requires a .colpkg archive." };
  const reader = input.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_ARCHIVE_BYTES) {
        await reader.cancel().catch(() => undefined);
        return UPLOAD_TOO_LARGE;
      }
      chunks.push(chunk.value);
    }
  } catch {
    return { ok: false, status: 400, error: "Upload could not be read." };
  } finally {
    reader.releaseLock();
  }
  try {
    using archive = readAnkiArchive(Buffer.concat(chunks, size), {
      limits: {
        maxArchiveBytes: MAX_ARCHIVE_BYTES,
        maxDatabaseExpandedBytes: 64 * 1024 * 1024,
        maxTotalExpandedBytes: 128 * 1024 * 1024,
      },
    });
    // Reading the upload awaited: resolve again, so a User disabled meanwhile is refused.
    const current = openCollectionContext(ctx.database, ctx.userId);
    if (!current.ok) return { ok: false, status: 403, error: current.message };
    const { database, collectionId } = current.context;
    return stageAnkiImport(database, collectionId, archive, input.mode, now ?? Date.now(), {
      overwriteScheduling: input.overwriteScheduling,
      archiveKind,
    });
  } catch (error) {
    if (error instanceof AnkiArchiveError && error.code === "MEDIA_FILENAME_COLLISION") {
      return { ok: false, status: 422, error: error.message };
    }
    if (error instanceof AnkiArchiveError)
      return {
        ok: false,
        status: 422,
        error: `Could not read Anki archive (${error.code.toLowerCase().replaceAll("_", " ")}).`,
      };
    throw error;
  }
}

export function confirmCollectionAnkiImport(
  ctx: CollectionContext,
  sessionId: string,
  now = ctx.now,
  confirmReplacement = false,
): AnkiImportReportResult {
  try {
    return confirmAnkiImport(
      ctx.database,
      ctx.collectionId,
      sessionId,
      ctx.userId,
      now,
      confirmReplacement,
    );
  } catch (error) {
    console.error("Anki import commit rolled back", error);
    return {
      ok: false,
      status: 500,
      error: "Import failed. No Collection changes were committed.",
    };
  }
}

export function cancelCollectionAnkiImport(ctx: CollectionContext, sessionId: string) {
  cancelAnkiImport(ctx.database, ctx.collectionId, sessionId);
  return { ok: true, data: null } as const;
}
