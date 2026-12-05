import { AnkiExport } from "./anki-export";

const decks = [
  { id: "parent", path: "Parent" },
  { id: "child", path: "Parent::Child" },
];

export function InteractiveExport() {
  return (
    <AnkiExport
      decks={decks}
      onPrepare={async ({ includeMedia, includeScheduling }) => ({
        archive: new Blob(["example archive"]),
        report: {
          decks: 2,
          notes: 1,
          cards: 1,
          reviews: includeScheduling ? 2 : 0,
          mediaAssets: includeMedia ? 1 : 0,
          findings: [
            { kind: "notice", count: 1, reason: "Anki may regenerate missing Sibling Cards." },
            ...(!includeMedia
              ? [
                  {
                    kind: "omission" as const,
                    count: 1,
                    reason: "Media Assets intentionally omitted.",
                  },
                ]
              : []),
          ],
        },
      })}
    />
  );
}
