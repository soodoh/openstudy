import type { AnkiExportOptions, AnkiExportReport } from "@openstudy/anki-interop/export-report";
import type {
  AnkiImportMode,
  AnkiImportPreflight,
  AnkiImportReport,
} from "@openstudy/anki-interop/import-report";
import { AnkiExport, type PreparedAnkiExport } from "@openstudy/ui/components/anki-export";
import { AnkiImport, type AnkiImportActionResult } from "@openstudy/ui/components/anki-import";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCollection } from "../../components/collection-context";
import { formatPageTitle } from "../../lib/page-title";

async function requestImport<T>(
  method: "POST" | "PUT" | "DELETE",
  params: Record<string, string>,
  body?: File,
): Promise<AnkiImportActionResult<T>> {
  const response = await fetch(`/api/collection/anki-import?${new URLSearchParams(params)}`, {
    method,
    body,
    credentials: "same-origin",
  });
  if (response.ok) return { ok: true, data: (await response.json()) as T };
  const failure = (await response.json().catch(() => null)) as { error?: string } | null;
  return {
    ok: false,
    status: response.status,
    error: failure?.error ?? "The Import request failed.",
  };
}

async function prepareAnkiExport({
  scope,
  includeMedia,
  includeScheduling,
}: AnkiExportOptions): Promise<PreparedAnkiExport> {
  const response = await fetch("/api/collection/anki-export", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ ...scope, includeMedia, includeScheduling }),
  });
  if (!response.ok) {
    const failure = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(failure?.error ?? "Could not prepare the Anki export.");
  }
  const form = await response.formData();
  const report = form.get("report");
  const archive = form.get("archive");
  if (typeof report !== "string" || !(archive instanceof Blob))
    throw new Error("The Instance did not return a complete Anki export.");
  return { report: JSON.parse(report) as AnkiExportReport, archive };
}

function ImportExportPage() {
  const { refreshOverview, overview } = useCollection();
  const { panel, deckId } = Route.useSearch();
  const isExport = panel === "export";
  return (
    <div className="space-y-4">
      <nav
        aria-label="Import and Export"
        className="flex gap-4 border-b border-border text-sm font-medium"
      >
        <Link
          to="/app/import-export"
          search={{ panel: "import" }}
          aria-current={isExport ? undefined : "page"}
          className="px-2 py-3 aria-[current=page]:border-b-2 aria-[current=page]:border-primary"
        >
          Import
        </Link>
        <Link
          to="/app/import-export"
          search={{ panel: "export" }}
          aria-current={isExport ? "page" : undefined}
          className="px-2 py-3 aria-[current=page]:border-b-2 aria-[current=page]:border-primary"
        >
          Export
        </Link>
      </nav>
      {isExport ? (
        <AnkiExport
          key={deckId ?? "export"}
          initialDeckId={deckId}
          decks={overview?.decks ?? []}
          onPrepare={prepareAnkiExport}
        />
      ) : (
        <AnkiImport
          onStage={(file: File, mode: AnkiImportMode, overwriteScheduling) =>
            requestImport<AnkiImportPreflight>(
              "POST",
              {
                filename: file.name,
                mode,
                ...(overwriteScheduling ? { overwriteScheduling: "true" } : {}),
              },
              file,
            )
          }
          onConfirm={async (sessionId, confirmReplacement) => {
            const result = await requestImport<AnkiImportReport>("PUT", {
              sessionId,
              ...(confirmReplacement ? { confirmReplacement: "true" } : {}),
            });
            if (result.ok) void refreshOverview().catch(() => undefined);
            return result;
          }}
          onCancel={(sessionId) => requestImport<null>("DELETE", { sessionId })}
        />
      )}
    </div>
  );
}

export const Route = createFileRoute("/app/import-export")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { panel?: "import" | "export"; deckId?: string } => ({
    ...(search.panel === "export" && { panel: "export" }),
    ...(search.panel === "export" &&
      typeof search.deckId === "string" && { deckId: search.deckId }),
  }),
  head: () => ({ meta: [{ title: formatPageTitle("Import / Export") }] }),
  component: ImportExportPage,
});
