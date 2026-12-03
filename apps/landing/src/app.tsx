import { Button } from "@openstudy/ui";

export function LandingPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-start justify-center gap-6 px-6 py-16">
      <span className="rounded-md bg-secondary px-3 py-1 text-xs font-medium text-secondary-foreground">
        AGPL-3.0 Open Source
      </span>
      <h1 className="text-4xl font-semibold tracking-tight">OpenStudy</h1>
      <p className="text-lg text-muted-foreground">
        Self-hostable, multi-user spaced repetition powered by FSRS-6 and built for offline-ready
        study across every device.
      </p>
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => window.location.assign("https://github.com/soodoh/openstudy")}>
          View on GitHub
        </Button>
        <Button variant="outline" disabled>
          Documentation coming soon
        </Button>
      </div>
    </main>
  );
}
