import { statSync } from "node:fs";
import { normalizeMediaFilename, normalizeMediaMimeType } from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import { isMediaAssetReferencedInCollection, resolveMediaAssetFilePath } from "../media-queries";
import { mediaAssets } from "../schema";
import { CommandExecutionError, type CommandHandlerMap } from "./shared";

export const mediaCommandHandlers: CommandHandlerMap<"media_asset.create" | "media_asset.delete"> =
  {
    "media_asset.create"(ctx, payload) {
      const { connection, collectionId, now } = ctx;
      const { id, originalFilename, mimeType, byteSize, sha256, isStaticTemplateAsset } = payload;

      const existing = connection.db
        .select({ id: mediaAssets.id })
        .from(mediaAssets)
        .where(eq(mediaAssets.id, id))
        .get();
      if (existing) {
        throw new CommandExecutionError(
          "ENTITY_ALREADY_EXISTS",
          `Media Asset "${id}" already exists.`,
        );
      }

      const normalizedFilename = normalizeMediaFilename(originalFilename);
      if (!normalizedFilename) {
        throw new CommandExecutionError(
          "INVALID_COMMAND",
          "Media Asset originalFilename must be a valid non-empty filename.",
        );
      }

      const normalizedMime = normalizeMediaMimeType(mimeType);
      if (!normalizedMime) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Unsupported Media Asset MIME type "${mimeType}".`,
        );
      }

      // Write-before-publish invariant (ADR-0008): verify bytes already exist on the local volume
      // at the immutable Collection-scoped path with exact matching byte size before publishing.
      let filePath: string;
      try {
        filePath = resolveMediaAssetFilePath(connection.paths.mediaDir, collectionId, id);
      } catch (error) {
        throw new CommandExecutionError(
          "INVALID_COMMAND",
          error instanceof Error ? error.message : "Invalid Media Asset storage path.",
        );
      }

      let fileStat: ReturnType<typeof statSync>;
      try {
        fileStat = statSync(filePath);
      } catch {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Media Asset "${id}" bytes must be written to local storage before publishing its SQLite record.`,
        );
      }

      if (!fileStat.isFile() || fileStat.size !== byteSize) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Media Asset "${id}" on-disk byte size (${fileStat.size}) does not match declared byteSize (${byteSize}).`,
        );
      }

      connection.db
        .insert(mediaAssets)
        .values({
          id,
          collectionId,
          originalFilename: normalizedFilename,
          mimeType: normalizedMime,
          byteSize,
          sha256,
          isStaticTemplateAsset: Boolean(isStaticTemplateAsset),
          createdAt: now,
        })
        .run();
      ctx.recordReplicaChanges({ mediaAssetIds: [id] });

      return [id];
    },

    "media_asset.delete"(ctx, payload) {
      const { connection, collectionId } = ctx;
      const { id } = payload;

      const existing = connection.db
        .select({ id: mediaAssets.id })
        .from(mediaAssets)
        .where(and(eq(mediaAssets.collectionId, collectionId), eq(mediaAssets.id, id)))
        .get();

      if (!existing) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Media Asset "${id}" not found in Collection.`,
        );
      }

      if (isMediaAssetReferencedInCollection(connection, collectionId, id)) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Cannot delete Media Asset "${id}" while it is referenced by an active or trashed Note or Note Type.`,
        );
      }

      connection.db
        .delete(mediaAssets)
        .where(and(eq(mediaAssets.collectionId, collectionId), eq(mediaAssets.id, id)))
        .run();
      ctx.recordReplicaChanges({ mediaAssetIds: [id] });

      return [id];
    },
  };
