export { readAnkiArchive } from "./archive-reader";
export * from "./types";

export const ANKI_ARCHIVE_EXTENSIONS = [".apkg", ".colpkg"] as const;

export function isAnkiArchiveFilename(filename: string): boolean {
  const normalized = filename.toLowerCase();
  return ANKI_ARCHIVE_EXTENSIONS.some((ext) => normalized.endsWith(ext));
}
