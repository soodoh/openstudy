export type AnkiExportScope =
  | { readonly format: "apkg"; readonly deckIds: readonly string[] }
  | { readonly format: "colpkg" };

export interface AnkiExportOptions {
  readonly scope: AnkiExportScope;
  readonly includeMedia: boolean;
}

export interface AnkiExportReport {
  readonly decks: number;
  readonly notes: number;
  readonly cards: number;
  readonly mediaAssets: number;
  readonly findings: readonly {
    readonly kind: "omission" | "degradation" | "notice";
    readonly reason: string;
    readonly count: number;
  }[];
}
