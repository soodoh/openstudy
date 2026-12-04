import { createFileRoute } from "@tanstack/react-router";
import { ShellSectionPage } from "../../components/shell-section-page";

export const Route = createFileRoute("/app/trash")({
  component: () => (
    <ShellSectionPage
      title="Trash"
      description="Restore deleted Notes, Decks, Cards, and Orphaned Cards before scheduled permanent purge."
    />
  ),
});
