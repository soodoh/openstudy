import { linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { StagedAnkiArchive } from "@openstudy/anki-interop";
import { isValidMediaAssetIdentifier } from "@openstudy/domain";
import { resolveMediaAssetFilePath, resolveMediaTempDir } from "../media-queries";
import type { AnkiImportMediaPlan } from "./media";

function sessionMediaDir(mediaDir: string, sessionId: string): string {
  if (!isValidMediaAssetIdentifier(sessionId)) throw new Error("Invalid Anki import session ID");
  return join(resolveMediaTempDir(mediaDir), `anki-${sessionId}`);
}

export function stageAnkiMedia(
  mediaDir: string,
  sessionId: string,
  archive: StagedAnkiArchive,
  assets: AnkiImportMediaPlan["newAssets"],
  derivedPayloads: ReadonlyMap<string, Uint8Array>,
): void {
  if (assets.length === 0) return;
  const dir = sessionMediaDir(mediaDir, sessionId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const { zipEntryName, payload } of assets) {
    writeFileSync(
      join(dir, payload.id),
      derivedPayloads.get(payload.id) ?? archive.readMediaPayload(zipEntryName),
      {
        flag: "wx",
        flush: true,
        mode: 0o600,
      },
    );
  }
}

export function promoteAnkiMediaAsset(
  mediaDir: string,
  collectionId: string,
  sessionId: string,
  assetId: string,
): string {
  const path = resolveMediaAssetFilePath(mediaDir, collectionId, assetId);
  mkdirSync(dirname(path), { recursive: true, mode: 0o750 });
  // Only the live SQLite row makes the private hard-link available to media delivery.
  linkSync(join(sessionMediaDir(mediaDir, sessionId), assetId), path);
  return path;
}

export function removeStagedAnkiMedia(mediaDir: string, sessionId: string): void {
  rmSync(sessionMediaDir(mediaDir, sessionId), { recursive: true, force: true });
}
