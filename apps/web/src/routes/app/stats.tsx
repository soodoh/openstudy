import { createFileRoute } from "@tanstack/react-router";
import { ShellSectionPage } from "../../components/shell-section-page";

export const Route = createFileRoute("/app/stats")({
  component: () => (
    <ShellSectionPage
      title="Stats"
      description="Review history, True Retention, Study Day workload, and Deck forecasts."
    />
  ),
});
