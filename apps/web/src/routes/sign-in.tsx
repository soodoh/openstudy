import { Button } from "@openstudy/ui";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { formatPageTitle } from "../lib/page-title";
import { offlineDecksPath } from "../offline/navigation";
import { notifyReplicaChanged } from "../offline/replica";
import { OfflineAccessLocked } from "../offline/sign-out";
import { useLocalGrant, useOfflineIdentity } from "../offline/use-offline-session";
import { getServerAuthState } from "../server/auth-fns";

interface SignInSearch {
  error?: string;
  unlock?: boolean;
  device?: "discarded" | "cleared";
}

function formatSignInError(code: string | undefined): string | null {
  if (!code) {
    return null;
  }
  switch (code) {
    case "account_not_linked":
      return "This email address is already associated with another OpenStudy User. Contact your Instance Admin.";
    case "USER_DISABLED":
    case "user_disabled":
      return "Your User access has been disabled by an Instance Admin.";
    case "state_mismatch":
    case "state_not_found":
      return "Your sign-in session expired or could not be verified. Please try again.";
    case "unable_to_get_user_info":
    case "invalid_code":
      return "The identity provider did not return a valid verified identity. Please try again.";
    default:
      return `Sign-in could not be completed (${code}).`;
  }
}

export const Route = createFileRoute("/sign-in")({
  validateSearch: (search: Record<string, unknown>): SignInSearch => ({
    error: typeof search.error === "string" ? search.error : undefined,
    unlock: search.unlock === true ? true : undefined,
    device:
      search.device === "discarded" || search.device === "cleared" ? search.device : undefined,
  }),
  beforeLoad: async () => {
    const authState = await getServerAuthState();
    if (authState.session) {
      throw redirect({ to: "/app" });
    }
    return { metadata: authState.metadata };
  },
  loader: ({ context }) => ({ metadata: context.metadata }),
  head: () => ({ meta: [{ title: formatPageTitle("Sign in") }] }),
  component: SignInPage,
});

function SignInPage() {
  const { metadata } = Route.useLoaderData();
  const { error: queryError, unlock, device } = Route.useSearch();
  const offlineIdentity = useOfflineIdentity();
  const hasOfflineCollection = useLocalGrant(offlineIdentity?.grant);
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const displayedError = formError ?? formatSignInError(queryError);

  if (offlineIdentity?.locked && hasOfflineCollection && !unlock && !queryError) {
    return <OfflineAccessLocked grant={offlineIdentity.grant} />;
  }

  async function handleLocalSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          email: email.trim(),
          password,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          message?: string;
          code?: string;
        } | null;
        if (body?.code === "USER_DISABLED") {
          setFormError("Your User access has been disabled by an Instance Admin.");
        } else {
          setFormError(body?.message || "Invalid email or password.");
        }
        return;
      }
      notifyReplicaChanged();
      await navigate({ to: "/app" });
    } catch {
      setFormError("Unable to reach the OpenStudy server. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleOidcSignIn() {
    setFormError(null);
    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/sign-in/social", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          provider: "oidc",
          callbackURL: "/app",
          errorCallbackURL: "/sign-in",
          disableRedirect: true,
        }),
      });
      if (!response.ok) {
        setFormError("Unable to start OIDC sign-in. Verify provider configuration.");
        return;
      }
      const data = (await response.json()) as { url?: string };
      if (!data.url) {
        setFormError("Identity provider did not return an authorization URL.");
        return;
      }
      window.location.assign(data.url);
    } catch {
      setFormError("Unable to reach the OpenStudy server. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-16">
      <div className="space-y-2">
        <span className="inline-block rounded-md bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground">
          OpenStudy
        </span>
        <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-sm text-muted-foreground">
          {metadata.mode === "oidc"
            ? "Sign in with your organization's OpenID Connect identity provider."
            : "Sign in with your OpenStudy email and password."}
        </p>
      </div>

      {device ? (
        <p role="alert">
          {device === "discarded"
            ? "Pending Changes were discarded from this device."
            : "The offline Collection was cleared from this device."}
        </p>
      ) : null}

      {hasOfflineCollection && !offlineIdentity?.signedOut && !offlineIdentity?.locked ? (
        <a href={offlineDecksPath} className="text-sm underline">
          Continue with the offline Collection
        </a>
      ) : null}

      {displayedError ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {displayedError}
        </div>
      ) : null}

      {metadata.mode === "oidc" ? (
        <div className="space-y-4">
          <Button type="button" className="w-full" disabled={submitting} onClick={handleOidcSignIn}>
            {submitting ? "Redirecting…" : "Sign in with OIDC"}
          </Button>
        </div>
      ) : (
        <form onSubmit={handleLocalSignIn} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="sign-in-email" className="block text-sm font-medium">
              Email
            </label>
            <input
              id="sign-in-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="sign-in-password" className="block text-sm font-medium">
              Password
            </label>
            <input
              id="sign-in-password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? "Signing in…" : "Sign in"}
          </Button>

          <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
            <span>Sign-in is invite-only.</span>
            {metadata.passwordResetEnabled ? (
              <Link to="/reset-password" className="underline hover:text-foreground">
                Forgot password?
              </Link>
            ) : (
              <span>Instance CLI recovery required for lost passwords.</span>
            )}
          </div>
        </form>
      )}
    </main>
  );
}
