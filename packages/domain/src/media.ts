const MEDIA_ASSET_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const MAX_MEDIA_FILENAME_LENGTH = 255;

/**
 * Canonical allowlist of safe Media Asset MIME types (images, audio, video, template fonts).
 * Deliberately excludes active document/script formats such as `text/html` and `image/svg+xml`.
 */
export const ALLOWED_MEDIA_MIME_TYPES: ReadonlySet<string> = new Set([
  // Raster images
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  // Audio
  "audio/mpeg",
  "audio/mp4",
  "audio/ogg",
  "audio/webm",
  "audio/wav",
  "audio/flac",
  "audio/aac",
  // Video
  "video/mp4",
  "video/webm",
  "video/ogg",
  // Template fonts
  "font/woff2",
  "font/woff",
  "font/ttf",
  "font/otf",
]);

const MIME_TYPE_ALIASES: Readonly<Record<string, string>> = {
  "image/jpg": "image/jpeg",
  "audio/mp3": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/x-m4a": "audio/mp4",
  "application/font-woff2": "font/woff2",
  "application/font-woff": "font/woff",
  "application/x-font-woff": "font/woff",
  "application/x-font-ttf": "font/ttf",
  "application/x-font-truetype": "font/ttf",
  "application/x-font-otf": "font/otf",
  "application/x-font-opentype": "font/otf",
  "application/vnd.ms-fontobject": "font/otf",
};

export function isValidMediaAssetIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    MEDIA_ASSET_ID_PATTERN.test(value) &&
    value !== "." &&
    value !== ".." &&
    !value.includes("..")
  );
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX_PATTERN.test(value);
}

/**
 * Normalizes a raw `Content-Type` / MIME string against the Media Asset allowlist.
 * Strips parameters (e.g. `; charset=...`), lowercases, maps known font/media aliases,
 * and returns `null` for disallowed or active content types.
 */
export function normalizeMediaMimeType(rawMime: string): string | null {
  if (typeof rawMime !== "string") {
    return null;
  }
  const base = (rawMime.split(";")[0] ?? "").trim().toLowerCase();
  if (!base) {
    return null;
  }
  const canonical = MIME_TYPE_ALIASES[base] ?? base;
  return ALLOWED_MEDIA_MIME_TYPES.has(canonical) ? canonical : null;
}

export function isAllowedMediaMimeType(rawMime: string): boolean {
  return normalizeMediaMimeType(rawMime) !== null;
}

/**
 * NFC-normalizes a Media Asset's original filename for archive export retention,
 * stripping directory prefixes and control characters and rejecting empty or dot-only names.
 */
export function normalizeMediaFilename(rawFilename: string): string | null {
  if (typeof rawFilename !== "string") {
    return null;
  }
  const withoutControls = Array.from(rawFilename)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("");

  const segments = withoutControls.split(/[/\\]/);
  const basename = (segments[segments.length - 1] ?? "").trim().normalize("NFC");
  if (!basename || basename === "." || basename === "..") {
    return null;
  }
  if (basename.length > MAX_MEDIA_FILENAME_LENGTH) {
    return basename.slice(0, MAX_MEDIA_FILENAME_LENGTH);
  }
  return basename;
}
