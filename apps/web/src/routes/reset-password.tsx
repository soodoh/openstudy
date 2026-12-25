import { Button } from "@openstudy/ui";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { formatPageTitle } from "../lib/page-title";
import { getServerAuthState } from "../server/auth-fns";

interface ResetPasswordSearch {
  token?: string;
}

export const Route = createFileRoute("/reset-password")({
  validateSearch: (search: Record<string, unknown>): ResetPasswordSearch => ({
    token: typeof search.token === "string" ? search.token : undefined,
  }),
  loader: async () => {
    const { metadata } = await getServerAuthState();
    return { metadata };
  },
  head: () => ({ meta: [{ title: formatPageTitle("Reset password") }] }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const { metadata } = Route.useLoaderData();
  const { token } = Route.useSearch();

  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (metadata.mode !== "local" || !metadata.passwordResetEnabled) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-16">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">Password reset unavailable</h1>
          <p className="text-sm text-muted-foreground">
            {metadata.mode === "oidc"
              ? "Passwords are managed by your OpenID Connect identity provider."
              : "SMTP email password reset is not configured on this Instance. Ask your Instance Admin for CLI recovery."}
          </p>
        </div>
        <Link to="/sign-in" className="text-sm underline">
          Return to sign in
        </Link>
      </main>
    );
  }

  async function handleRequestReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setStatusMessage(null);
    const formData = new FormData(event.currentTarget);
    const email = formData.get("email");
    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/request-password-reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          email: typeof email === "string" ? email.trim() : "",
          redirectTo: `${window.location.origin}/reset-password`,
        }),
      });
      if (!response.ok) {
        setError("Could not process password reset request.");
        return;
      }
      setStatusMessage(
        "If an active User with a verified email exists, a password reset link has been sent.",
      );
    } catch {
      setError("Unable to reach the OpenStudy server.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCompleteReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setStatusMessage(null);

    const formData = new FormData(event.currentTarget);
    const newPasswordEntry = formData.get("newPassword");
    const confirmPasswordEntry = formData.get("confirmPassword");
    const newPassword = typeof newPasswordEntry === "string" ? newPasswordEntry : "";
    const confirmPassword = typeof confirmPasswordEntry === "string" ? confirmPasswordEntry : "";

    if (newPassword.length < 12) {
      setError("Password must be at least 12 characters long.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          token,
          newPassword,
        }),
      });
      if (!response.ok) {
        setError("Reset token is invalid or expired.");
        return;
      }
      setStatusMessage("Password updated. You may now sign in with your new password.");
    } catch {
      setError("Unable to reach the OpenStudy server.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-16">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Reset password</h1>
        <p className="text-sm text-muted-foreground">
          {token
            ? "Choose a new password for your OpenStudy User."
            : "Password reset via email is available for Users with a verified email address."}
        </p>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {error}
        </div>
      ) : null}

      {statusMessage ? (
        <div
          role="status"
          className="rounded-md border border-border bg-secondary px-4 py-3 text-sm text-secondary-foreground"
        >
          {statusMessage}
        </div>
      ) : null}

      {token ? (
        <form key="complete" method="post" onSubmit={handleCompleteReset} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="reset-new-password" className="block text-sm font-medium">
              New password
            </label>
            <input
              id="reset-new-password"
              name="newPassword"
              type="password"
              required
              minLength={12}
              autoComplete="new-password"
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="reset-confirm-password" className="block text-sm font-medium">
              Confirm new password
            </label>
            <input
              id="reset-confirm-password"
              name="confirmPassword"
              type="password"
              required
              minLength={12}
              autoComplete="new-password"
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs"
            />
          </div>
          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? "Updating…" : "Update password"}
          </Button>
        </form>
      ) : (
        <form key="request" method="post" onSubmit={handleRequestReset} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="reset-email" className="block text-sm font-medium">
              Email
            </label>
            <input
              id="reset-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs"
            />
          </div>
          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? "Sending…" : "Send reset link"}
          </Button>
        </form>
      )}

      <Link to="/sign-in" className="text-sm underline">
        Back to sign in
      </Link>
    </main>
  );
}
