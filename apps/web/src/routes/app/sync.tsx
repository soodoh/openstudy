import { createFileRoute } from "@tanstack/react-router";
import { ShellSectionPage } from "../../components/shell-section-page";

export const Route = createFileRoute("/app/sync")({
  component: () => (
    <ShellSectionPage
      title="Sync Hub"
      description="Inspect Pending Changes on this device, offline media readiness, and sync status."
    />
  ),
});
