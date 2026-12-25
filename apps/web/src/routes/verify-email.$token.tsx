import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { formatPageTitle } from "../lib/page-title";
import { getServerAuthState } from "../server/auth-fns";

export const Route = createFileRoute("/verify-email/$token")({
  loader: async () => getServerAuthState(),
  head: () => ({ meta: [{ title: formatPageTitle("Verify email") }] }),
  component: VerifyEmailPage,
});

type VerifyClientOutcome =
  | { readonly status: "verified" }
  | { readonly status: "error"; readonly message: string };

// Deduplicate the in-flight verification request per token so React StrictMode's
// development double-effect does not consume the single-use token twice.
const inFlightVerifications = new Map<string, Promise<VerifyClientOutcome>>();

function verifyEmailOnce(token: string): Promise<VerifyClientOutcome> {
  const existing = inFlightVerifications.get(token);
  if (existing) return existing;

  const request = (async (): Promise<VerifyClientOutcome> => {
    try {
      const response = await fetch(`/api/email-verification/${encodeURIComponent(token)}`, {
        method: "POST",
        credentials: "same-origin",
      });
      const body = (await response.json().catch(() => null)) as {
        verified?: boolean;
        error?: string;
      } | null;
      if (response.ok && body?.verified) {
        return { status: "verified" };
      }
      return {
        status: "error",
        message: body?.error ?? "This verification link is invalid or has expired.",
      };
    } catch {
      return {
        status: "error",
        message: "Unable to reach the OpenStudy server. Please try again.",
      };
    } finally {
      inFlightVerifications.delete(token);
    }
  })();

  inFlightVerifications.set(token, request);
  return request;
}

function VerifyEmailPage() {
  const { token } = Route.useParams();
  const { metadata, session } = Route.useLoaderData();
  const router = useRouter();
  const available = metadata.mode === "local" && metadata.emailVerificationEnabled;

  const [state, setState] = useState<
    | { readonly status: "verifying" }
    | { readonly status: "verified" }
    | { readonly status: "error"; readonly message: string }
  >({ status: "verifying" });

  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    setState({ status: "verifying" });
    void verifyEmailOnce(token).then((outcome) => {
      if (cancelled) return;
      setState(outcome);
      if (outcome.status === "verified") {
        void router.invalidate();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [available, router, token]);

  const returnLink = session ? (
    <Link to="/app/settings" className="text-sm underline">
      Return to Settings
    </Link>
  ) : (
    <Link to="/sign-in" className="text-sm underline">
      Return to sign in
    </Link>
  );

  if (!available) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-16">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">Email verification unavailable</h1>
          <p className="text-sm text-muted-foreground">
            {metadata.mode === "oidc"
              ? "Email addresses are managed by your OpenID Connect identity provider."
              : "SMTP email verification is not configured on this Instance."}
          </p>
        </div>
        {returnLink}
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-16">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">
          {state.status === "verified"
            ? "Email verified"
            : state.status === "error"
              ? "Verification unavailable"
              : "Verify email"}
        </h1>
        {state.status === "verifying" ? (
          <p role="status" className="text-sm text-muted-foreground">
            Verifying your email address…
          </p>
        ) : null}
      </div>

      {state.status === "verified" ? (
        <div
          role="status"
          className="rounded-md border border-border bg-secondary px-4 py-3 text-sm text-secondary-foreground"
        >
          Your email address is now verified. Emailed password resets are now enabled for your User.
        </div>
      ) : null}

      {state.status === "error" ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {state.message}
        </div>
      ) : null}

      {returnLink}
    </main>
  );
}
