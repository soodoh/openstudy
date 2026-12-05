import { createHash } from "node:crypto";
import {
  decodeHtmlEntities,
  formatMediaAssetUri,
  parseHtmlTagAttributes,
  parseMediaAssetUri,
  rewriteMediaReferencesInCss,
  rewriteMediaReferencesInHtml,
} from "@openstudy/card-runtime";
import { normalizeMediaFilename, normalizeMediaMimeType } from "@openstudy/domain";
import { imageSize } from "image-size";
import {
  canRasterizeIoEnhancedMask,
  inspectFlatIoEnhancedMask,
  rasterizeIoEnhancedMask,
} from "./io-enhanced-masks";
import type { AnkiOcclusionImage } from "./native-image-occlusion";
import type { AnkiMediaPayloadMetadata, AnkiNotetype, StagedAnkiArchive } from "./types";

// Recognize common media access patterns, not JavaScript expressions or guessed filenames.
const SCRIPT_MEDIA_HINT =
  /\b(?:new\s+(?:Audio|Image|FontFace)\s*\(|(?:src|poster|backgroundImage)\s*=|setAttribute\s*\(\s*["'](?:src|data|poster)["']|url\s*\()/i;
const NETWORK_URL = /^(?:[a-z][a-z\d+.-]*:)?[/\\]{2}/i;
const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;
const NO_MEDIA = "about:blank";
const MAX_IMAGE_PIXELS = 32 * 1024 * 1024;
const MAX_ARCHIVE_MASK_PIXELS = 64 * 1024 * 1024;
const MISSING_IO_MASK = { ok: false, reason: "Missing IO Enhanced mask Media Asset" } as const;
const UNSUPPORTED_IO_MASK = {
  ok: false,
  reason: "Unsafe, unsupported, or oversized IO Enhanced mask",
} as const;
type IoEnhancedMaskResolution =
  | { readonly ok: true; readonly uri: string; readonly hasPaint: boolean }
  | { readonly ok: false; readonly reason: string };
const RASTER_IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};

function singleImageSource(html: string): string | undefined {
  const match = /^\s*<img\s+([^<>]+?)\s*\/?>\s*$/i.exec(html);
  if (!match?.[1]) return undefined;
  const attributes = parseHtmlTagAttributes(match[1]);
  if (attributes.some(({ name, hasValue }) => !hasValue || !["src", "alt", "title"].includes(name)))
    return undefined;
  const sources = attributes.filter(({ name }) => name === "src");
  return sources.length === 1 ? decodeHtmlEntities(sources[0]?.value ?? "") : undefined;
}

const MIME_ALIASES: Readonly<Record<string, string>> = {
  "audio/x-aac": "audio/aac",
  "audio/x-flac": "audio/flac",
  "image/x-ms-bmp": "image/bmp",
  "video/x-m4v": "video/mp4",
};

export interface AnkiImportMediaCandidate extends AnkiMediaPayloadMetadata {
  readonly zipEntryName: string;
  readonly originalFilename: string;
  readonly mimeType: string;
}

export function createAnkiMediaMapper(
  archive: StagedAnkiArchive,
  assetId: (candidate: AnkiImportMediaCandidate, derivedBytes?: Uint8Array) => string,
  report: (reason: string, label: string) => void,
) {
  const byFilename = new Map<string, string>();
  for (const entry of archive.decoded.mediaManifest) {
    if (archive.mediaPayloads.has(entry.zipEntryName) || !byFilename.has(entry.filename)) {
      byFilename.set(entry.filename, entry.zipEntryName);
    }
  }
  const resolutions = new Map<string, string>();
  const referencedFilenames = new Set<string>();
  const imageInfo = new Map<string, AnkiOcclusionImage | null>();
  const masks = new Map<string, IoEnhancedMaskResolution>();
  const flatMasks = new Map<string, ReturnType<typeof inspectFlatIoEnhancedMask>>();
  let rasterizedPixels = 0;

  function resolve(raw: string): string | undefined {
    if (!raw || raw.startsWith("#") || /^data:/i.test(raw)) return undefined;
    if (NETWORK_URL.test(raw) || /^(?:https?|ftp):/i.test(raw)) {
      report("External media URL blocked", raw);
      return NO_MEDIA;
    }
    if (raw.includes("{{") || raw.includes("${")) {
      report("Unresolved dynamic media reference", raw);
      return undefined;
    }
    const filename = raw.normalize("NFC");
    if (URL_SCHEME.test(raw) || /[/\\]/.test(raw)) {
      report("Unresolved media reference", raw);
      return NO_MEDIA;
    }
    referencedFilenames.add(filename);
    const resolved = resolutions.get(filename);
    if (resolved !== undefined) return resolved;
    const zipEntryName = byFilename.get(filename);
    const metadata =
      zipEntryName === undefined ? undefined : archive.mediaPayloads.get(zipEntryName);
    if (zipEntryName === undefined || !metadata) {
      report("Media filename or payload missing from archive", filename);
    } else {
      const originalFilename = normalizeMediaFilename(filename);
      const inferred = Bun.file(filename).type;
      const mimeType = normalizeMediaMimeType(MIME_ALIASES[inferred] ?? inferred);
      if (originalFilename && mimeType && metadata.byteSize > 0) {
        const uri = formatMediaAssetUri(
          assetId({ ...metadata, zipEntryName, originalFilename, mimeType }),
        );
        resolutions.set(filename, uri);
        return uri;
      }
      report("Unsupported or empty Media Asset", filename);
    }
    resolutions.set(filename, NO_MEDIA);
    return NO_MEDIA;
  }

  function inspectImage(html: string): AnkiOcclusionImage | null {
    const filename = singleImageSource(html)?.normalize("NFC");
    if (!filename) return null;
    const cached = imageInfo.get(filename);
    if (cached !== undefined) return cached;
    let image: AnkiOcclusionImage | null = null;
    const uri = resolve(filename);
    const id = uri && parseMediaAssetUri(uri);
    const zipName = byFilename.get(filename);
    if (id && zipName) {
      try {
        const { width, height, type, orientation } = imageSize(archive.readMediaPayload(zipName));
        if (
          type &&
          RASTER_IMAGE_TYPES[type] === Bun.file(filename).type &&
          (orientation === undefined || orientation === 1) &&
          width > 0 &&
          height > 0 &&
          width * height <= MAX_IMAGE_PIXELS
        ) {
          image = { assetId: id, width, height };
        }
      } catch {
        // An unreadable image cannot substantiate an Image Occlusion conversion.
      }
    }
    imageInfo.set(filename, image);
    return image;
  }

  function resolveIoEnhancedMask(
    filename: string,
    width: number,
    height: number,
  ): IoEnhancedMaskResolution {
    referencedFilenames.add(filename);
    const key = `${filename}:${width}:${height}`;
    const cached = masks.get(key);
    if (cached) return cached;
    const zipEntryName = byFilename.get(filename);
    const metadata = zipEntryName && archive.mediaPayloads.get(zipEntryName);
    if (!zipEntryName || !metadata) {
      masks.set(key, MISSING_IO_MASK);
      return MISSING_IO_MASK;
    }
    masks.set(key, UNSUPPORTED_IO_MASK);
    const originalFilename = normalizeMediaFilename(filename.replace(/\.svg$/, ".png"));
    const pixels = width * height;
    if (
      !originalFilename ||
      !canRasterizeIoEnhancedMask(metadata.byteSize, width, height) ||
      rasterizedPixels + pixels > MAX_ARCHIVE_MASK_PIXELS
    )
      return UNSUPPORTED_IO_MASK;
    rasterizedPixels += pixels;
    const rendered = rasterizeIoEnhancedMask(archive.readMediaPayload(zipEntryName), width, height);
    if (!rendered) return UNSUPPORTED_IO_MASK;
    const { bytes, hasPaint } = rendered;
    const id = assetId(
      {
        zipEntryName,
        originalFilename,
        mimeType: "image/png",
        byteSize: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      bytes,
    );
    const verified = { ok: true, uri: formatMediaAssetUri(id), hasPaint } as const;
    masks.set(key, verified);
    return verified;
  }

  return {
    inspectImage,
    inspectIoEnhancedMask(html: string, filename: string, { width, height }: AnkiOcclusionImage) {
      if (singleImageSource(html)?.normalize("NFC") !== filename) return null;
      const key = `${filename}:${width}:${height}`;
      const cached = flatMasks.get(key);
      if (cached !== undefined) return cached;
      const zipEntryName = byFilename.get(filename);
      const metadata = zipEntryName && archive.mediaPayloads.get(zipEntryName);
      const mask =
        zipEntryName && metadata && canRasterizeIoEnhancedMask(metadata.byteSize, width, height)
          ? inspectFlatIoEnhancedMask(archive.readMediaPayload(zipEntryName), width, height)
          : null;
      flatMasks.set(key, mask);
      return mask;
    },
    rewriteIoEnhancedMask(html: string, filename: string, image: AnkiOcclusionImage) {
      if (singleImageSource(html)?.normalize("NFC") !== filename)
        return {
          ok: false,
          reason: "IO Enhanced mask field does not reference its expected packaged Media Asset",
        } as const;
      const mask = resolveIoEnhancedMask(filename, image.width, image.height);
      if (!mask.ok) return mask;
      return { ...mask, html: rewriteMediaReferencesInHtml(html, () => mask.uri) };
    },
    rewriteNoteField(html: string): string {
      return rewriteMediaReferencesInHtml(html, resolve);
    },
    rewriteNoteType(source: AnkiNotetype): AnkiNotetype {
      const inspectScript = (script: string) => {
        if (SCRIPT_MEDIA_HINT.test(script))
          report("Unresolved script media dependency", source.name);
      };
      return {
        ...source,
        css: rewriteMediaReferencesInCss(source.css, resolve),
        templates: source.templates.map((template) => ({
          ...template,
          questionFormat: rewriteMediaReferencesInHtml(
            template.questionFormat,
            resolve,
            inspectScript,
          ),
          answerFormat: rewriteMediaReferencesInHtml(template.answerFormat, resolve, inspectScript),
        })),
      };
    },
    reportUnused(): void {
      for (const [filename, zipEntryName] of byFilename) {
        if (!referencedFilenames.has(filename) && archive.mediaPayloads.has(zipEntryName)) {
          report("Media filename not referenced by imported content", filename);
        }
      }
    },
  };
}
