export type AnkiExportScope =
  | { readonly format: "apkg"; readonly deckIds: readonly string[] }
  | { readonly format: "colpkg" };

export interface AnkiExportOptions {
  readonly scope: AnkiExportScope;
  readonly includeMedia: boolean;
  readonly includeScheduling?: boolean;
}

export function defaultAnkiExportScheduling(format: AnkiExportScope["format"]): boolean {
  return format === "colpkg";
}

export function includesAnkiExportScheduling(options: AnkiExportOptions): boolean {
  return options.includeScheduling ?? defaultAnkiExportScheduling(options.scope.format);
}

export interface AnkiExportReport {
  readonly decks: number;
  readonly notes: number;
  readonly cards: number;
  readonly reviews: number;
  readonly mediaAssets: number;
  readonly findings: readonly {
    readonly kind: "omission" | "degradation" | "notice";
    readonly reason: string;
    readonly count: number;
  }[];
}
