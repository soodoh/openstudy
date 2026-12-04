import { Button } from "@openstudy/ui";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { getServerAuthState } from "../server/auth-fns";

export const Route = createFileRoute("/app")({
  beforeLoad: async () => {
    const authState = await getServerAuthState();
    if (!authState.session) {
      throw redirect({ to: "/sign-in" });
    }
    return {
      session: authState.session,
      metadata: authState.metadata,
    };
  },
  loader: ({ context }) => ({
    session: context.session,
    metadata: context.metadata,
  }),
  component: AuthenticatedAppPage,
});

function AuthenticatedAppPage() {
  const { session, metadata } = Route.useLoaderData();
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

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6 py-16">
      <div className="flex items-center justify-between gap-4">
        <span className="rounded-md bg-secondary px-3 py-1 text-xs font-medium text-secondary-foreground">
          {metadata.mode === "oidc" ? "OIDC Session" : "Local Session"}
        </span>
        <Button type="button" variant="outline" disabled={signingOut} onClick={handleSignOut}>
          {signingOut ? "Signing out…" : "Sign out"}
        </Button>
      </div>

      <div className="space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Welcome, {session.user.name}</h1>
        <p className="text-sm text-muted-foreground">{session.user.email}</p>
      </div>

      <dl className="grid grid-cols-1 gap-3 rounded-lg border border-border p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            User ID
          </dt>
          <dd data-testid="authenticated-user-id" className="mt-1 font-mono text-xs break-all">
            {session.user.id}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Role
          </dt>
          <dd data-testid="authenticated-user-role" className="mt-1 font-medium">
            {session.user.role}
          </dd>
        </div>
      </dl>
    </main>
  );
}
