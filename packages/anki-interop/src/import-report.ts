export type AnkiPackageVersion = 1 | 2 | 3;

export type AnkiImportMode = "additive" | "skip_existing" | "copies" | "replace";
export type AnkiImportCategory =
  | "create"
  | "update"
  | "preserve"
  | "skip"
  | "degradation"
  | "omission";
export type AnkiImportEntity =
  | "Archive"
  | "Note Type"
  | "Note"
  | "Card"
  | "Deck"
  | "Deck Preset"
  | "Filtered Deck"
  | "Review"
  | "Media Asset";

export interface AnkiImportReportEntry {
  readonly category: AnkiImportCategory;
  readonly entity: AnkiImportEntity;
  readonly reason: string;
  readonly count: number;
  /** A bounded list of affected items; count includes items not listed here. */
  readonly items: readonly { readonly id: string; readonly label: string }[];
}

export interface AnkiImportReport {
  readonly packageVersion: AnkiPackageVersion;
  readonly mode: AnkiImportMode;
  readonly overwriteScheduling?: boolean;
  readonly entries: readonly AnkiImportReportEntry[];
}

export interface AnkiImportPreflight {
  readonly sessionId: string;
  readonly expiresAt: number;
  readonly report: AnkiImportReport;
}
