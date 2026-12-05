import { createHash } from "node:crypto";
import {
  extractMediaAssetIdsFromNote,
  extractMediaAssetIdsFromNoteType,
  parseMediaAssetUri,
  rewriteMediaReferencesInCss,
  rewriteMediaReferencesInHtml,
} from "@openstudy/card-runtime";
import {
  type MediaAsset,
  type Note,
  type NoteType,
  normalizeMediaFilename,
} from "@openstudy/domain";

export type ExportFinding = (
  kind: "omission" | "degradation" | "notice",
  reason: string,
  count?: number,
) => void;
// When bytes are not requested, an empty array confirms that the asset exists.
export type ReadExportMedia = (asset: MediaAsset, includeBytes: boolean) => Uint8Array | null;

const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/webm": "weba",
  "audio/wav": "wav",
  "audio/flac": "flac",
  "audio/aac": "aac",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/ogg": "ogv",
  "font/woff2": "woff2",
  "font/woff": "woff",
  "font/ttf": "ttf",
  "font/otf": "otf",
};

const MAX_FILENAME_BYTES = 120;
const NO_MEDIA = "about:blank";
const SCRIPT_MEDIA_HINT =
  /\b(?:new\s+(?:Audio|Image|FontFace)\s*\(|(?:src|poster|backgroundImage)\s*=|setAttribute\s*\(\s*["'](?:src|data|poster)["']|url\s*\()/i;

function fitFilename(base: string, suffix: string): string {
  const budget = MAX_FILENAME_BYTES - Buffer.byteLength(suffix);
  let prefix = "";
  let length = 0;
  for (const char of base) {
    length += Buffer.byteLength(char);
    if (length > budget) break;
    prefix += char;
  }
  return `${prefix}${suffix}`.normalize("NFC");
}

function preferredName(asset: MediaAsset, isStatic: boolean): string {
  const original = normalizeMediaFilename(asset.originalFilename);
  const ext = original?.split(".").at(-1)?.toLowerCase() ?? "";
  const inferred = Bun.file(`file.${ext}`).type;
  const usable =
    original &&
    Buffer.byteLength(original) <= MAX_FILENAME_BYTES &&
    !/^[.]|[. ]$|[<>:"/\\|?*%#[\]]/.test(original) &&
    !/^(?:con|nul|aux|prn|com[1-9]|lpt[1-9])(?:\.|$)/i.test(original) &&
    (inferred === asset.mimeType || ext === EXTENSIONS[asset.mimeType]);
  const extension = EXTENSIONS[asset.mimeType];
  const digest = () => createHash("sha256").update(asset.id).digest("hex").slice(0, 16);
  if (!usable) return `${isStatic ? "_" : ""}media-${digest()}${extension ? `.${extension}` : ""}`;
  if (!isStatic || original.startsWith("_")) return original;
  return fitFilename(`_${original.slice(0, -(ext.length + 1))}`, original.slice(-(ext.length + 1)));
}

export function planAnkiExportMedia(
  notes: readonly Note[],
  types: ReadonlyMap<string, NoteType>,
  assets: readonly MediaAsset[],
  includeMedia: boolean,
  read: ReadExportMedia,
  finding: ExportFinding,
) {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const staticIds = new Set(
    [...types.values()].flatMap((type) =>
      type.kind === "image_occlusion" ? [] : extractMediaAssetIdsFromNoteType(type),
    ),
  );
  const ids = new Set(staticIds);
  for (const note of notes) {
    const type = types.get(note.noteTypeId);
    if (type) for (const id of extractMediaAssetIdsFromNote(type, note.fields)) ids.add(id);
  }
  const requested = [...ids].sort().flatMap((id) => {
    const asset = byId.get(id);
    return asset
      ? [
          {
            asset,
            original: preferredName(asset, asset.isStaticTemplateAsset || staticIds.has(id)),
          },
        ]
      : [];
  });
  finding(
    "omission",
    "Missing Media Asset references could not be packaged.",
    ids.size - requested.length,
  );
  const key = (name: string) => name.normalize("NFC").toLowerCase();
  const reserved = new Set(requested.map(({ original }) => key(original)));
  const used = new Set<string>();
  const filenames = new Map<string, string>();
  const entries: { filename: string; bytes: Uint8Array }[] = [];
  const available = new Set<string>();
  let intentionallyOmitted = 0;
  for (const { asset, original } of requested) {
    let filename = original;
    const dot = original.lastIndexOf(".");
    const base = dot > 0 ? original.slice(0, dot) : original;
    const ext = dot > 0 ? original.slice(dot) : "";
    for (let index = 2; used.has(key(filename)); index++) {
      filename = fitFilename(base, `-${index}${ext}`);
      while (reserved.has(key(filename))) filename = fitFilename(base, `-${++index}${ext}`);
    }
    used.add(key(filename));
    filenames.set(asset.id, filename);
    if (normalizeMediaFilename(asset.originalFilename) !== filename)
      finding("notice", "Media Asset filenames were adjusted for flat, safe Anki packaging.");
    const bytes = read(asset, includeMedia);
    if (!bytes) finding("omission", "Missing Media Asset bytes could not be packaged.");
    else {
      available.add(asset.id);
      if (includeMedia) entries.push({ filename, bytes });
      else intentionallyOmitted++;
    }
  }
  finding(
    "omission",
    "Media Assets intentionally omitted; archive references still use their export filenames.",
    intentionallyOmitted,
  );
  const resolve = (reference: string) => {
    const id = parseMediaAssetUri(reference);
    if (id) return filenames.get(id) ?? NO_MEDIA;
    if (!reference || reference.startsWith("#") || /^data:/i.test(reference)) return undefined;
    if (/^(?:[a-z][a-z\d+.-]*:)?[/\\]{2}|^(?:https?|ftp):/i.test(reference))
      finding(
        "degradation",
        "External media URLs were retained without downloading them; they may load in Anki.",
      );
    else
      finding(
        "degradation",
        "Some media references could not be resolved and were retained as written.",
      );
    return undefined;
  };
  return {
    filenames,
    available,
    entries,
    rewriteHtml: (html: string) =>
      rewriteMediaReferencesInHtml(html, resolve, (script) => {
        if (SCRIPT_MEDIA_HINT.test(script))
          finding("degradation", "Media references computed in template code were not rewritten.");
      }),
    rewriteCss: (css: string) => rewriteMediaReferencesInCss(css, resolve),
  };
}
