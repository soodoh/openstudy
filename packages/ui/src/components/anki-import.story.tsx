import type { AnkiImportReport } from "@openstudy/anki-interop/import-report";
import { useRef } from "react";
import { AnkiImport } from "./anki-import";

export function InteractiveImport() {
  const preflight = useRef(0);
  const report = useRef<AnkiImportReport | null>(null);
  return (
    <AnkiImport
      onStage={async (_file, mode) => {
        preflight.current += 1;
        const result: AnkiImportReport = {
          packageVersion: 3,
          mode,
          entries: [
            {
              category: "create",
              entity: "Note",
              reason: mode === "copies" ? "Independent Note copy" : "New Note GUID",
              count: 1,
              items: [
                { id: "example", label: "<script>window.importPreviewExecuted=true</script>" },
              ],
            },
          ],
        };
        report.current = result;
        return {
          ok: true,
          data: {
            sessionId: String(preflight.current),
            expiresAt: Date.now() + 60_000,
            report: result,
          },
        };
      }}
      onConfirm={async (sessionId) => {
        if (sessionId === "1" || !report.current)
          return { ok: false, status: 409, error: "Refresh preflight before confirming." };
        return { ok: true, data: report.current };
      }}
      onCancel={async () => ({ ok: true, data: null })}
    />
  );
}
