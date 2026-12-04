import { Button, ThemeSwitcher } from "@openstudy/ui";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Route as AppRoute } from "../app";

export const Route = createFileRoute("/app/user")({
  component: UserHubPage,
});

function UserHubPage() {
  const { session } = AppRoute.useLoaderData();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({}),
      });
      await navigate({ to: "/sign-in", replace: true });
    } finally {
      setSigningOut(false);
    }
  }

  const menuLinks = [
    { label: "Settings", to: "/app/settings" },
    { label: "API Tokens", to: "/app/tokens" },
    { label: "Note Types", to: "/app/note-types" },
    { label: "Deck Presets", to: "/app/deck-presets" },
    { label: "Import / Export", to: "/app/import-export" },
    ...(session.user.role === "admin" ? [{ label: "Admin", to: "/app/admin" }] : []),
  ] as const;

  return (
    <div className="space-y-6">
      <header className="rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-card-foreground">
              {session.user.name}
            </h1>
            <p className="text-sm text-muted-foreground">{session.user.email}</p>
          </div>
          <span
            data-testid="authenticated-user-role"
            className="rounded-md bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground"
          >
            {session.user.role}
          </span>
        </div>
        <p
          data-testid="authenticated-user-id"
          className="mt-3 font-mono text-xs break-all text-muted-foreground"
        >
          {session.user.id}
        </p>
      </header>

      <section
        aria-labelledby="user-theme-heading"
        className="space-y-3 rounded-xl border border-border bg-card p-5"
      >
        <h2 id="user-theme-heading" className="text-sm font-semibold text-card-foreground">
          Theme
        </h2>
        <ThemeSwitcher />
      </section>

      <nav
        aria-label="User menu links"
        className="overflow-hidden rounded-xl border border-border bg-card"
      >
        <ul className="divide-y divide-border">
          {menuLinks.map((item) => (
            <li key={item.to}>
              <Link
                to={item.to as never}
                className="flex min-h-12 items-center justify-between px-5 py-3 text-sm font-medium text-card-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span>{item.label}</span>
                <span aria-hidden="true" className="text-muted-foreground">
                  →
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <Button
        type="button"
        variant="outline"
        className="min-h-11 w-full text-destructive-text"
        disabled={signingOut}
        onClick={handleSignOut}
      >
        {signingOut ? "Signing out…" : "Sign out"}
      </Button>
    </div>
  );
}
