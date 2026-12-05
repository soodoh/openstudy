import { BluetoothKeepAwakeSwitch, ThemeSwitcher, useTheme } from "@openstudy/ui";
import { createFileRoute } from "@tanstack/react-router";
import { Route as AppRoute } from "../app";

export const Route = createFileRoute("/app/settings")({
  component: SettingsPage,
});

function SettingsPage() {
  const { session, metadata } = AppRoute.useLoaderData();
  const { preference, resolvedTheme } = useTheme();

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Manage your appearance and study audio preferences, and inspect your OpenStudy User
          identity.
        </p>
      </header>

      <section
        aria-labelledby="appearance-heading"
        className="space-y-4 rounded-xl border border-border bg-card p-6"
      >
        <div className="space-y-1">
          <h2 id="appearance-heading" className="text-base font-semibold text-card-foreground">
            Appearance
          </h2>
          <p className="text-sm text-muted-foreground">
            Choose System (default), Light, or Dark theme. Active theme:{" "}
            <span className="font-medium text-foreground capitalize">
              {preference === "system" ? `System (${resolvedTheme})` : resolvedTheme}
            </span>
            .
          </p>
        </div>
        <ThemeSwitcher />
      </section>

      <section
        aria-labelledby="audio-heading"
        className="space-y-4 rounded-xl border border-border bg-card p-6"
      >
        <div className="space-y-1">
          <h2 id="audio-heading" className="text-base font-semibold text-card-foreground">
            Study audio
          </h2>
        </div>
        <BluetoothKeepAwakeSwitch />
      </section>

      <section
        aria-labelledby="identity-heading"
        className="space-y-4 rounded-xl border border-border bg-card p-6"
      >
        <div className="space-y-1">
          <h2 id="identity-heading" className="text-base font-semibold text-card-foreground">
            User identity
          </h2>
          <p className="text-sm text-muted-foreground">
            Collection ownership is permanently bound to your immutable OpenStudy User ID.
          </p>
        </div>

        <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Name
            </dt>
            <dd className="mt-1 font-medium text-card-foreground">{session.user.name}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Email
            </dt>
            <dd className="mt-1 text-card-foreground">{session.user.email}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              User ID
            </dt>
            <dd
              data-testid="authenticated-user-id"
              className="mt-1 font-mono text-xs break-all text-card-foreground"
            >
              {session.user.id}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Role
            </dt>
            <dd
              data-testid="authenticated-user-role"
              className="mt-1 font-medium text-card-foreground"
            >
              {session.user.role}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Authentication mode
            </dt>
            <dd className="mt-1 text-card-foreground uppercase">{metadata.mode}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
