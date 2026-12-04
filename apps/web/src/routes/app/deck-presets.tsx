import { createFileRoute } from "@tanstack/react-router";
import { ShellSectionPage } from "../../components/shell-section-page";

export const Route = createFileRoute("/app/deck-presets")({
  component: () => (
    <ShellSectionPage
      title="Deck Presets"
      description="Configure reusable FSRS parameters, daily limits, and Easy Day load-balancing rules."
    />
  ),
});
