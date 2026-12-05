import type { AnkiExportReport } from "@openstudy/anki-interop/export-report";
import type { CollectionQueryResult } from "./collection";

export type AnkiExportResult = CollectionQueryResult<{
  readonly bytes: Uint8Array;
  readonly report: AnkiExportReport;
}>;
