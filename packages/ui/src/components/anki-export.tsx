import {
  type AnkiExportOptions,
  type AnkiExportReport,
  type AnkiExportScope,
  defaultAnkiExportScheduling,
} from "@openstudy/anki-interop/export-report";
import { type FormEvent, useId, useState } from "react";
import { Button } from "./button";

export interface PreparedAnkiExport {
  readonly report: AnkiExportReport;
  readonly archive: Blob;
}

interface AnkiExportProps {
  readonly decks: readonly { readonly id: string; readonly path: string }[];
  readonly initialDeckId?: string;
  readonly onPrepare: (options: AnkiExportOptions) => Promise<PreparedAnkiExport>;
}

const FINDING_LABEL = { omission: "Omitted", degradation: "Changed", notice: "Notice" } as const;

export function AnkiExport({ decks, initialDeckId, onPrepare }: AnkiExportProps) {
  const formatId = useId();
  const [format, setFormat] = useState<AnkiExportScope["format"]>("apkg");
  const [deckIds, setDeckIds] = useState<readonly string[]>(initialDeckId ? [initialDeckId] : []);
  const [includeMedia, setIncludeMedia] = useState(true);
  const [schedulingOverride, setSchedulingOverride] = useState<boolean>();
  const includeScheduling = schedulingOverride ?? defaultAnkiExportScheduling(format);
  const [result, setResult] = useState<PreparedAnkiExport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selected = decks.filter(({ id }) => deckIds.includes(id));
  const ready = format === "colpkg" || selected.length > 0;

  function clearReport() {
    setResult(null);
    setError(null);
  }

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    clearReport();
    setBusy(true);
    try {
      const scope: AnkiExportScope =
        format === "colpkg" ? { format } : { format, deckIds: selected.map(({ id }) => id) };
      setResult(await onPrepare({ scope, includeMedia, includeScheduling }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not prepare the Anki export.");
    } finally {
      setBusy(false);
    }
  }

  function download() {
    if (!result) return;
    const url = URL.createObjectURL(result.archive);
    const link = document.createElement("a");
    link.href = url;
    link.download = `openstudy.${format}`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="space-y-4" aria-busy={busy}>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Export</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Create an Anki V3 archive. This is not a full OpenStudy backup.
        </p>
      </div>
      <form
        onSubmit={(event) => void prepare(event)}
        className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
      >
        <fieldset disabled={busy} className="space-y-4">
          <div className="flex flex-col gap-1">
            <label htmlFor={formatId}>Archive format</label>
            <select
              id={formatId}
              className="min-h-11 rounded-md border border-input bg-background px-2"
              value={format}
              onChange={(event) => {
                setFormat(event.target.value === "colpkg" ? "colpkg" : "apkg");
                setSchedulingOverride(undefined);
                clearReport();
              }}
            >
              <option value="apkg">Selected Deck subtrees (.apkg)</option>
              <option value="colpkg">Full active Collection (.colpkg)</option>
            </select>
          </div>
          {format === "apkg" && (
            <fieldset className="space-y-1">
              <legend className="font-medium">Decks to export (including their descendants)</legend>
              <div className="max-h-64 overflow-auto">
                {decks.map(({ id, path }) => (
                  <label key={id} className="flex min-h-11 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={deckIds.includes(id)}
                      onChange={(event) => {
                        setDeckIds(
                          event.target.checked
                            ? [...deckIds, id]
                            : deckIds.filter((deckId) => deckId !== id),
                        );
                        clearReport();
                      }}
                    />
                    <span className="break-all">{path}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={includeScheduling}
              onChange={(event) => {
                setSchedulingOverride(event.target.checked);
                clearReport();
              }}
            />
            Include Scheduling State and Reviews
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={includeMedia}
              onChange={(event) => {
                setIncludeMedia(event.target.checked);
                clearReport();
              }}
            />
            Include Media Assets
          </label>
          <p className="text-sm text-muted-foreground">
            Only Media Assets referenced by exported Notes or Card Templates can be included.
          </p>
        </fieldset>
        <Button type="submit" disabled={!ready || busy}>
          {busy ? "Preparing export…" : "Review export"}
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-destructive-text">
          {error}
        </p>
      )}
      {result && (
        <section className="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-6">
          <h2 className="text-lg font-semibold">Export report</h2>
          <p className="text-sm">
            Decks: {result.report.decks} · Notes: {result.report.notes} · Cards:{" "}
            {result.report.cards} · Reviews: {result.report.reviews} · Media Assets:{" "}
            {result.report.mediaAssets}
          </p>
          <p className="text-sm">
            {includeScheduling
              ? "Only supported Scheduling State and Reviews attached to exported Cards are included. Undone Reviews are not included."
              : "Cards are exported as New; Scheduling State and Reviews are not included."}
          </p>
          <p className="text-sm">
            Exam Deadlines, Attempts, Trash, Orphaned Cards, and Anki flags and marked tags are not
            included.
          </p>
          <p className="text-sm font-medium">
            Retained Card Template code is no longer subject to OpenStudy&apos;s iframe sandbox when
            the archive is opened in Anki.
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {result.report.findings.map(({ kind, count, reason }) => (
              <li key={reason}>
                {FINDING_LABEL[kind]} ({count}): {reason}
              </li>
            ))}
          </ul>
          <Button type="button" onClick={download}>
            Download .{format}
          </Button>
        </section>
      )}
    </section>
  );
}
