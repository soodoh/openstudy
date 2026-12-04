import { createFileRoute } from "@tanstack/react-router";
import { ShellSectionPage } from "../../components/shell-section-page";

export const Route = createFileRoute("/app/import-export")({
  component: () => (
    <ShellSectionPage
      title="Import / Export"
      description="Import Anki .apkg decks or export your Collection archives."
    />
  ),
});
