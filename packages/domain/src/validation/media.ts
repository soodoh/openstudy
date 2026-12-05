import {
  isValidMediaAssetIdentifier,
  isValidSha256Hex,
  normalizeMediaFilename,
  normalizeMediaMimeType,
} from "../media";
import type { CommandValidatorMap } from "./primitives";

export const mediaCommandValidators: CommandValidatorMap<
  "media_asset.create" | "media_asset.delete"
> = {
  "media_asset.create"(payload, issues) {
    if (!isValidMediaAssetIdentifier(payload.id)) {
      issues.push({
        path: "command.payload.id",
        message: "Media Asset ID must match safe identifier characters without path traversal.",
      });
    }
    if (!normalizeMediaFilename(payload.originalFilename)) {
      issues.push({
        path: "command.payload.originalFilename",
        message: "Original filename must be a non-empty valid filename.",
      });
    }
    if (!normalizeMediaMimeType(payload.mimeType)) {
      issues.push({
        path: "command.payload.mimeType",
        message: `Unsupported or disallowed Media Asset MIME type "${payload.mimeType}".`,
      });
    }
    if (!Number.isInteger(payload.byteSize) || payload.byteSize <= 0) {
      issues.push({
        path: "command.payload.byteSize",
        message: "byteSize must be a positive integer.",
      });
    }
    if (!isValidSha256Hex(payload.sha256)) {
      issues.push({
        path: "command.payload.sha256",
        message: "sha256 must be a 64-character lowercase hexadecimal digest.",
      });
    }
    if (
      payload.isStaticTemplateAsset !== undefined &&
      typeof payload.isStaticTemplateAsset !== "boolean"
    ) {
      issues.push({
        path: "command.payload.isStaticTemplateAsset",
        message: "isStaticTemplateAsset must be a boolean.",
      });
    }
  },

  "media_asset.delete"(payload, issues) {
    if (!isValidMediaAssetIdentifier(payload.id)) {
      issues.push({
        path: "command.payload.id",
        message: "Invalid Media Asset ID.",
      });
    }
  },
};
