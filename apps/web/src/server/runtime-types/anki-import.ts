import type {
  AnkiImportMode,
  AnkiImportPreflight,
  AnkiImportReport,
} from "@openstudy/anki-interop/import-report";
import type { CollectionQueryResult } from "./collection";

export interface AnkiImportInput {
  readonly filename: string;
  readonly mode: AnkiImportMode;
  readonly overwriteScheduling?: boolean;
  readonly body: ReadableStream<Uint8Array>;
}

export type AnkiImportPreflightResult = CollectionQueryResult<AnkiImportPreflight>;
export type AnkiImportReportResult = CollectionQueryResult<AnkiImportReport>;
