import { HIERARCHY_DELIMITER } from "@openstudy/domain";
import { MATURE_INTERVAL_DAYS } from "@openstudy/scheduler";
import { Button } from "@openstudy/ui";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { formatPageTitle } from "../lib/page-title";

export const Route = createFileRoute("/")({
  head: () => ({ meta: [{ title: formatPageTitle("Home") }] }),
  component: HomePage,
});

function HomePage() {
  const [checks, setChecks] = useState(0);

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-start justify-center gap-6 px-6 py-16">
      <span className="rounded-md bg-secondary px-3 py-1 text-xs font-medium text-secondary-foreground">
        OpenStudy Instance
      </span>
      <h1 className="text-4xl font-semibold tracking-tight">OpenStudy</h1>
      <p className="text-base text-muted-foreground">
        Self-hostable spaced repetition application (deck delimiter{" "}
        <code>{HIERARCHY_DELIMITER}</code>, mature threshold {MATURE_INTERVAL_DAYS} days).
      </p>
      <div className="flex items-center gap-4">
        <Button onClick={() => setChecks((count) => count + 1)}>Verify hydration</Button>
        <Link
          to="/sign-in"
          className="text-sm font-medium underline underline-offset-4 hover:text-foreground"
        >
          Sign in
        </Link>
        <span data-testid="hydration-count" className="text-sm text-muted-foreground">
          Checks: {checks}
        </span>
      </div>
    </main>
  );
}
