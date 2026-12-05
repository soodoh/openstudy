import type { AnkiImportEntity, AnkiImportReportEntry } from "./import-report";
import type { AnkiDecodedArchive, AnkiReadDiagnosticEntityKind } from "./types";

const READER_DIAGNOSTIC_ENTITIES: Record<AnkiReadDiagnosticEntityKind, AnkiImportEntity> = {
  archive: "Archive",
  collection: "Archive",
  notetype: "Note Type",
  template: "Note Type",
  field: "Note Type",
  deck: "Deck",
  deck_config: "Deck Preset",
  note: "Note",
  card: "Card",
  revlog: "Review",
  media: "Media Asset",
};

type ArchiveFinding = Pick<AnkiImportReportEntry, "category" | "entity" | "reason"> & {
  readonly id: string;
  readonly label?: string;
};

export function* listAnkiImportArchiveFindings(
  archive: AnkiDecodedArchive,
): Iterable<ArchiveFinding> {
  for (const diagnostic of archive.diagnostics) {
    yield {
      category: diagnostic.severity === "error" ? "omission" : "degradation",
      entity: READER_DIAGNOSTIC_ENTITIES[diagnostic.entityKind],
      reason: diagnostic.code.toLowerCase().replaceAll("_", " "),
      id: diagnostic.entityId ?? "Archive",
    };
  }
  for (const preset of archive.deckConfigs) {
    yield {
      category: "omission",
      entity: "Deck Preset",
      reason: "Source Deck Preset settings are not imported",
      id: String(preset.id),
      label: preset.name,
    };
  }
  for (const review of archive.revlogs) {
    yield {
      category: "omission",
      entity: "Review",
      reason: "Source Review history is not imported",
      id: String(review.id),
    };
  }
  for (const media of archive.mediaManifest) {
    yield {
      category: "omission",
      entity: "Media Asset",
      reason: "Source Media Assets are not imported",
      id: media.zipEntryName,
      label: media.filename,
    };
  }
}
