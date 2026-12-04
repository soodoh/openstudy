interface ShellSectionPageProps {
  readonly title: string;
  readonly description: string;
}

export function ShellSectionPage({ title, description }: ShellSectionPageProps) {
  return (
    <section className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="rounded-xl border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">
        This section is wired into the authenticated App Shell and ready for upcoming Collection
        features.
      </div>
    </section>
  );
}
