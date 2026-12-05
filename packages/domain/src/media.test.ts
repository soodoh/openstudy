import { describe, expect, test } from "bun:test";
import {
  ALLOWED_MEDIA_MIME_TYPES,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  isAllowedMediaMimeType,
  normalizeMediaFilename,
  normalizeMediaMimeType,
  validateDomainCommandEnvelope,
} from "./index";

describe("@openstudy/domain Media Asset helpers & command validation", () => {
  test("NFC-normalizes original filenames, strips directory segments, and rejects invalid names", () => {
    const nfdName = "cafe\u0301-diagram.png";
    const normalized = normalizeMediaFilename(nfdName);
    expect(normalized).toBe("caf\u00e9-diagram.png");
    expect(normalized).toBe(normalized ? normalized.normalize("NFC") : null);

    expect(normalizeMediaFilename("/etc/passwd")).toBe("passwd");
    expect(normalizeMediaFilename("C:\\Users\\demo\\audio.mp3")).toBe("audio.mp3");
    expect(normalizeMediaFilename("  _custom-font.woff2  ")).toBe("_custom-font.woff2");

    expect(normalizeMediaFilename("")).toBeNull();
    expect(normalizeMediaFilename("   ")).toBeNull();
    expect(normalizeMediaFilename(".")).toBeNull();
    expect(normalizeMediaFilename("..")).toBeNull();
    expect(normalizeMediaFilename("../")).toBeNull();
  });

  test("normalizes allowed Media Asset MIME types and rejects active or unsupported types", () => {
    expect(ALLOWED_MEDIA_MIME_TYPES.has("image/png")).toBe(true);
    expect(ALLOWED_MEDIA_MIME_TYPES.has("font/woff2")).toBe(true);
    expect(ALLOWED_MEDIA_MIME_TYPES.has("audio/mpeg")).toBe(true);
    expect(ALLOWED_MEDIA_MIME_TYPES.has("video/mp4")).toBe(true);

    expect(normalizeMediaMimeType("IMAGE/PNG; charset=binary")).toBe("image/png");
    expect(normalizeMediaMimeType("image/jpg")).toBe("image/jpeg");
    expect(normalizeMediaMimeType("audio/mp3")).toBe("audio/mpeg");
    expect(normalizeMediaMimeType("application/font-woff2")).toBe("font/woff2");
    expect(normalizeMediaMimeType("application/font-woff")).toBe("font/woff");
    expect(normalizeMediaMimeType("application/x-font-ttf")).toBe("font/ttf");
    expect(normalizeMediaMimeType("application/x-font-otf")).toBe("font/otf");

    expect(isAllowedMediaMimeType("image/png")).toBe(true);
    expect(isAllowedMediaMimeType("font/woff2")).toBe(true);
    expect(isAllowedMediaMimeType("text/html")).toBe(false);
    expect(isAllowedMediaMimeType("image/svg+xml")).toBe(false);
    expect(isAllowedMediaMimeType("application/javascript")).toBe(false);
    expect(isAllowedMediaMimeType("application/octet-stream")).toBe(false);
    expect(normalizeMediaMimeType("image/svg+xml")).toBeNull();
    expect(normalizeMediaMimeType("text/html")).toBeNull();
  });

  test("validates media_asset.create and media_asset.delete command envelopes", () => {
    const validSha = "a".repeat(64);

    const createOk = validateDomainCommandEnvelope({
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-media-1",
      collectionId: "col-1",
      command: {
        type: "media_asset.create",
        payload: {
          id: "asset-01",
          originalFilename: "diagram.png",
          mimeType: "image/png",
          byteSize: 128,
          sha256: validSha,
          isStaticTemplateAsset: false,
        },
      },
    });
    expect(createOk.ok).toBe(true);

    const createBad = validateDomainCommandEnvelope({
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-media-2",
      collectionId: "col-1",
      command: {
        type: "media_asset.create",
        payload: {
          id: "../escape",
          originalFilename: "..",
          mimeType: "image/svg+xml",
          byteSize: 0,
          sha256: "not-hex",
        },
      },
    });
    expect(createBad.ok).toBe(false);
    if (!createBad.ok) {
      const paths = createBad.issues.map((i) => i.path);
      expect(paths).toContain("command.payload.id");
      expect(paths).toContain("command.payload.originalFilename");
      expect(paths).toContain("command.payload.mimeType");
      expect(paths).toContain("command.payload.byteSize");
      expect(paths).toContain("command.payload.sha256");
    }

    const deleteOk = validateDomainCommandEnvelope({
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "op-media-3",
      collectionId: "col-1",
      command: {
        type: "media_asset.delete",
        payload: { id: "asset-01" },
      },
    });
    expect(deleteOk.ok).toBe(true);
  });
});
