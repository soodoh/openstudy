import {
  formatMediaAssetUri,
  rewriteMediaReferencesInCss,
  rewriteMediaReferencesInHtml,
} from "@openstudy/card-runtime";
import { normalizeMediaFilename, normalizeMediaMimeType } from "@openstudy/domain";
import type { AnkiMediaPayloadMetadata, AnkiNotetype, StagedAnkiArchive } from "./types";

// Recognize common media access patterns, not JavaScript expressions or guessed filenames.
const SCRIPT_MEDIA_HINT =
  /\b(?:new\s+(?:Audio|Image|FontFace)\s*\(|(?:src|poster|backgroundImage)\s*=|setAttribute\s*\(\s*["'](?:src|data|poster)["']|url\s*\()/i;
const NETWORK_URL = /^(?:[a-z][a-z\d+.-]*:)?[/\\]{2}/i;
const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;
const NO_MEDIA = "about:blank";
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
  assetId: (candidate: AnkiImportMediaCandidate) => string,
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

  return {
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
