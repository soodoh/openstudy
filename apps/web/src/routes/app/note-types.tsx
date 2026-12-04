import { createFileRoute } from "@tanstack/react-router";
import { ShellSectionPage } from "../../components/shell-section-page";

export const Route = createFileRoute("/app/note-types")({
  component: () => (
    <ShellSectionPage
      title="Note Types"
      description="Manage field schemas, Card Templates, and shared card styling for your Collection."
    />
  ),
});
