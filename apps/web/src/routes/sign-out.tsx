import { Button } from "@openstudy/ui";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

export const Route = createFileRoute("/sign-out")({
  component: SignOutPage,
});

function SignOutPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function performSignOut() {
      try {
        await fetch("/api/auth/sign-out", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({}),
        });
        if (active) {
          await navigate({ to: "/sign-in", replace: true });
        }
      } catch {
        if (active) {
          setError("Could not complete sign-out. Please try again.");
        }
      }
    }
    void performSignOut();
    return () => {
      active = false;
    };
  }, [navigate]);

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Signing out…</h1>
      {error ? (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          <Button type="button" onClick={() => navigate({ to: "/sign-in" })}>
            Go to sign in
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Ending your OpenStudy session.</p>
      )}
    </main>
  );
}
