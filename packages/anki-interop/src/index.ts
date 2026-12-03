import type { DeckId } from "@openstudy/domain";

export const ANKI_ARCHIVE_EXTENSIONS = [".apkg", ".colpkg"] as const;

export type AnkiArchiveFormat = "v1" | "v2" | "v3";

export interface AnkiImportSummary {
  format: AnkiArchiveFormat;
  deckIds: DeckId[];
}

export function isAnkiArchiveFilename(filename: string): boolean {
  const normalized = filename.toLowerCase();
  return ANKI_ARCHIVE_EXTENSIONS.some((ext) => normalized.endsWith(ext));
}
