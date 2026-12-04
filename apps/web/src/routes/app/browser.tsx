import { createFileRoute } from "@tanstack/react-router";
import { ShellSectionPage } from "../../components/shell-section-page";

export const Route = createFileRoute("/app/browser")({
  component: () => (
    <ShellSectionPage
      title="Browser"
      description="Search, filter, inspect, and bulk-edit Cards and Notes across your Collection."
    />
  ),
});
