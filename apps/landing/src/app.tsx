import { buttonVariants } from "@openstudy/ui/components/button";

const REPOSITORY_URL = "https://github.com/soodoh/openstudy";

const FEATURES = [
  {
    title: "Self-hosted",
    body: "Run one container with one data volume on your own server, behind your own HTTPS proxy. Sign in with local passwords or your OIDC provider.",
  },
  {
    title: "Offline study",
    body: "Install it as an app and keep studying without a connection. Changes made offline sync when you reconnect, each applied exactly once.",
  },
  {
    title: "FSRS-6 scheduling",
    body: "Reviews are scheduled with FSRS-6, the open-source spaced-repetition algorithm.",
  },
  {
    title: "Anki interop",
    body: "Import .apkg and .colpkg packages with their review history and media, and export back to Anki.",
  },
];

export function LandingPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-start justify-center gap-6 px-6 py-16">
      <span className="rounded-md bg-secondary px-3 py-1 text-xs font-medium text-secondary-foreground">
        AGPL-3.0 open source · v0
      </span>
      <h1 className="text-4xl font-semibold tracking-tight">OpenStudy</h1>
      <p className="text-lg text-muted-foreground">
        Self-hostable, multi-user spaced repetition: flashcards you study on any device, online or
        off, on a server you run.
      </p>
      <ul className="grid gap-4 sm:grid-cols-2">
        {FEATURES.map((feature) => (
          <li key={feature.title}>
            <h2 className="font-medium">{feature.title}</h2>
            <p className="text-sm text-muted-foreground">{feature.body}</p>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-3">
        <a className={buttonVariants()} href={REPOSITORY_URL}>
          View on GitHub
        </a>
        <a
          className={buttonVariants({ variant: "outline" })}
          href="https://github.com/soodoh/openstudy/blob/main/docs/self-hosting.md"
        >
          Self-hosting guide
        </a>
      </div>
      <p className="text-sm text-muted-foreground">
        OpenStudy is v0: minor releases may include breaking changes, with upgrade notes in the
        changelog.
      </p>
    </main>
  );
}
