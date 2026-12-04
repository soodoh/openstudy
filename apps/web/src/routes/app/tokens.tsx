import { createFileRoute } from "@tanstack/react-router";
import { ShellSectionPage } from "../../components/shell-section-page";

export const Route = createFileRoute("/app/tokens")({
  component: () => (
    <ShellSectionPage
      title="API Tokens"
      description="Manage personal access tokens for the OpenStudy public REST API."
    />
  ),
});
