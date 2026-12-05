import { readFileSync, statSync } from "node:fs";
import {
  AnkiArchiveError,
  createAnkiExport,
  InvalidAnkiExportScope,
} from "@openstudy/anki-interop";
import {
  type AnkiExportOptions,
  includesAnkiExportScheduling,
} from "@openstudy/anki-interop/export-report";
import {
  getAnkiExportCollection,
  type OpenStudyDatabase,
  resolveMediaAssetFilePath,
} from "@openstudy/db";
import { resolveUserCollectionId } from "./collection-access";
import type { AnkiExportResult } from "./runtime-types/anki-export";

const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
class AnkiExportSizeError extends Error {}

export function prepareCollectionAnkiExport(
  database: OpenStudyDatabase,
  userId: string,
  options: AnkiExportOptions,
  now = Date.now(),
): AnkiExportResult {
  const access = resolveUserCollectionId(database, userId);
  if (!access.ok) return access;
  const snapshot = getAnkiExportCollection(
    database,
    access.collectionId,
    now,
    includesAnkiExportScheduling(options),
  );
  if (!snapshot) return { ok: false, status: 404, error: "Collection not found." };
  let mediaBytes = 0;
  try {
    const result = createAnkiExport(snapshot, options, (asset, includeBytes) => {
      const path = resolveMediaAssetFilePath(
        database.paths.mediaDir,
        access.collectionId,
        asset.id,
      );
      const stat = statSync(path, { throwIfNoEntry: false });
      if (!stat?.isFile() || !stat.size || stat.size !== asset.byteSize) return null;
      if (!includeBytes) return new Uint8Array(0);
      mediaBytes += stat.size;
      if (mediaBytes > MAX_MEDIA_BYTES) throw new AnkiExportSizeError();
      const bytes = readFileSync(path);
      return bytes.length === stat.size ? bytes : null;
    });
    if (result.bytes.length > 32 * 1024 * 1024) throw new AnkiExportSizeError();
    return { ok: true, data: result };
  } catch (error) {
    if (error instanceof InvalidAnkiExportScope)
      return { ok: false, status: 400, error: error.message };
    if (
      error instanceof AnkiExportSizeError ||
      (error instanceof AnkiArchiveError && error.code === "ARCHIVE_SIZE_LIMIT_EXCEEDED")
    )
      return {
        ok: false,
        status: 413,
        error:
          "Export exceeds the archive size limit. Try a smaller Deck selection or omit Media Assets.",
      };
    throw error;
  }
}
