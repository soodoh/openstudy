import type {
  AnkiImportMode,
  AnkiImportPreflight,
  AnkiImportReport,
} from "@openstudy/anki-interop/import-report";
import { AnkiImport, type AnkiImportActionResult } from "@openstudy/ui/components/anki-import";
import { createFileRoute } from "@tanstack/react-router";
import { useCollection } from "../../components/collection-context";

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

function ImportExportPage() {
  const { refreshOverview } = useCollection();
  return (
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
  );
}

export const Route = createFileRoute("/app/import-export")({ component: ImportExportPage });
