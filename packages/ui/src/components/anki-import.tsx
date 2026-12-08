import type {
  AnkiImportCategory,
  AnkiImportMode,
  AnkiImportPreflight,
  AnkiImportReport,
} from "@openstudy/anki-interop/import-report";
import { type FormEvent, useId, useState, useSyncExternalStore } from "react";
import { Button } from "./button";

export type AnkiImportActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string };

interface AnkiImportProps {
  readonly onStage: (
    file: File,
    mode: AnkiImportMode,
    overwriteScheduling: boolean,
  ) => Promise<AnkiImportActionResult<AnkiImportPreflight>>;
  readonly onConfirm: (
    sessionId: string,
    confirmReplacement: boolean,
  ) => Promise<AnkiImportActionResult<AnkiImportReport>>;
  readonly onCancel: (sessionId: string) => Promise<AnkiImportActionResult<null>>;
}

const MODES: Record<AnkiImportMode, string> = {
  additive: "Additive merge",
  skip_existing: "Skip existing",
  copies: "Import as copies",
  replace: "Replace my entire Collection",
};

const CATEGORIES: Record<AnkiImportCategory, string> = {
  create: "Creates",
  update: "Updates",
  preserve: "Preserved",
  skip: "Skipped",
  degradation: "Degradations",
  omission: "Omissions",
};

function subscribeToNetwork(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

function ImportReport({ report }: { report: AnkiImportReport }) {
  const categories = Object.entries(CATEGORIES);
  return (
    <div className="space-y-3 break-words">
      <p className="text-sm text-muted-foreground">
        Anki package V{report.packageVersion} · {MODES[report.mode]}
        {report.overwriteScheduling && " · Scheduling overwrite requested"}
      </p>
      {report.entries.length === 0 && <p>No importable items found.</p>}
      {categories.map(([key, title]) => {
        const entries = report.entries.filter((entry) => entry.category === key);
        if (!entries.length) return null;
        return (
          <section key={key} className="space-y-2">
            <h3 className="font-medium">{title}</h3>
            <ul className="space-y-2 pl-4 text-sm">
              {entries.map((entry) => (
                <li key={`${entry.entity}:${entry.reason}`}>
                  <p>
                    {entry.count} {entry.entity}
                    {entry.count > 1 ? "s" : ""}: {entry.reason}
                  </p>
                  {entry.items.length > 0 && (
                    <p className="text-muted-foreground">
                      {entry.items.map((item) => item.label).join(", ")}
                      {entry.count > entry.items.length
                        ? ` and ${entry.count - entry.items.length} more`
                        : ""}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

export function AnkiImport({ onStage, onConfirm, onCancel }: AnkiImportProps) {
  const fileId = useId();
  const modeId = useId();
  const online = useSyncExternalStore(
    subscribeToNetwork,
    () => navigator.onLine,
    () => true,
  );
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<AnkiImportMode>("additive");
  const [overwriteScheduling, setOverwriteScheduling] = useState(false);
  const [preflight, setPreflight] = useState<AnkiImportPreflight | null>(null);
  const [completed, setCompleted] = useState<AnkiImportReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [replacementAcknowledged, setReplacementAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = !online || busy;
  const replacing = preflight?.report.mode === "replace";
  const canReplace = file?.name.toLowerCase().endsWith(".colpkg") === true;

  async function run(action: () => Promise<void>) {
    if (disabled) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch {
      setError("Could not reach the Instance. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function stage() {
    if (!file) return;
    void run(async () => {
      const result = await onStage(file, mode, mode === "additive" && overwriteScheduling);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setPreflight(result.data);
      setReplacementAcknowledged(false);
      setStale(false);
      setCompleted(null);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    stage();
  }

  function confirm() {
    if (!preflight || stale || (replacing && !replacementAcknowledged)) return;
    void run(async () => {
      const result = await onConfirm(preflight.sessionId, replacing && replacementAcknowledged);
      if (!result.ok) {
        setError(result.error);
        setStale(result.status === 409 || result.status === 404);
        return;
      }
      setPreflight(null);
      setCompleted(result.data);
      setFile(null);
      if (replacing) setMode("additive");
      setOverwriteScheduling(false);
    });
  }

  function cancel() {
    if (!preflight) return;
    void run(async () => {
      const result = await onCancel(preflight.sessionId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setPreflight(null);
      setStale(false);
    });
  }

  return (
    <section className="space-y-4" aria-busy={busy}>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Import / Export</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Import Notes and Cards from an Anki .apkg or .colpkg. Review the changes before they are
          applied to your Collection.
        </p>
      </div>
      {!online && <p role="status">Import requires a connection to the Instance.</p>}
      {error && (
        <p role="alert" className="text-sm text-destructive-text">
          {error}
        </p>
      )}
      {preflight ? (
        <div className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6">
          <h2 className="text-lg font-semibold">Preflight report</h2>
          <ImportReport report={preflight.report} />
          {replacing && (
            <div className="space-y-2 rounded-md border border-destructive p-3 text-sm">
              <h3 className="font-semibold">Confirm destructive Collection replacement</h3>
              <p>
                This replaces all active study data for your User only and permanently removes Exam
                Deadlines, Trash, and Orphaned Cards. This is not an Instance restore or a
                full-fidelity OpenStudy backup.
              </p>
              <label className="flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={replacementAcknowledged}
                  disabled={disabled || stale}
                  onChange={(event) => setReplacementAcknowledged(event.currentTarget.checked)}
                />
                I understand that my current study data will be permanently replaced.
              </label>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant={replacing ? "destructive" : "default"}
              onClick={confirm}
              disabled={disabled || stale || (replacing && !replacementAcknowledged)}
            >
              {replacing ? "Confirm Collection replacement" : "Confirm import"}
            </Button>
            {stale && (
              <Button variant="secondary" onClick={stage} disabled={disabled}>
                Refresh preflight
              </Button>
            )}
            <Button variant="outline" onClick={cancel} disabled={disabled}>
              Cancel import
            </Button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={submit}
          className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <div className="space-y-1">
            <label className="block text-sm font-medium" htmlFor={fileId}>
              Anki archive
            </label>
            <input
              id={fileId}
              type="file"
              accept=".apkg,.colpkg"
              disabled={disabled}
              onChange={(event) => {
                setFile(event.currentTarget.files?.[0] ?? null);
                if (mode === "replace") setMode("additive");
              }}
              className="block max-w-full text-sm"
            />
            {file && (
              <p className="break-words text-sm text-muted-foreground">Selected: {file.name}</p>
            )}
          </div>
          <div className="space-y-1">
            <label className="block text-sm font-medium" htmlFor={modeId}>
              Import mode
            </label>
            <select
              id={modeId}
              className="rounded-md border border-input bg-background p-2 text-sm"
              value={mode}
              disabled={disabled}
              onChange={(event) => {
                setMode(event.currentTarget.value as AnkiImportMode);
                setOverwriteScheduling(false);
              }}
            >
              {Object.entries(MODES)
                .filter(([value]) => value !== "replace" || canReplace)
                .map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
            </select>
            <p className="text-sm text-muted-foreground">
              Additive merge keeps local Scheduling State and Reviews by default. Existing Cards
              always keep their Home Decks.
            </p>
          </div>
          {mode === "additive" && (
            <div className="space-y-1">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={overwriteScheduling}
                  disabled={disabled}
                  onChange={(event) => setOverwriteScheduling(event.currentTarget.checked)}
                />
                Overwrite Scheduling State when safe
              </label>
              <p className="text-sm text-muted-foreground">
                Update matched Cards only when the source history does not conflict with local
                scheduling.
              </p>
            </div>
          )}
          <Button type="submit" disabled={disabled || !file}>
            Review archive
          </Button>
        </form>
      )}
      {completed && (
        <div className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6">
          <div role="status">
            <h2 className="text-lg font-semibold">Import complete</h2>
          </div>
          <ImportReport report={completed} />
        </div>
      )}
    </section>
  );
}
