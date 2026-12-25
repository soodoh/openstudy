import {
  Button,
  formatInitialAutomaticTimezoneDescription,
  resolveInitialTimezoneChoice,
  TimezoneModeField,
  timezoneInputError,
  usePreselectedTimezone,
} from "@openstudy/ui";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { formatPageTitle } from "../lib/page-title";
import { getInvitationPreviewFn } from "../server/auth-fns";
import type { InvitationInvalidReason } from "../server/runtime-registry";

export const Route = createFileRoute("/invite/$token")({
  loader: async ({ params }) => getInvitationPreviewFn({ data: params.token }),
  head: ({ loaderData }) => ({
    meta: [
      {
        title: formatPageTitle(
          !loaderData
            ? "Invitation"
            : loaderData.metadata.mode === "local" && loaderData.preview.valid
              ? "Accept invitation"
              : "Invitation unavailable",
        ),
      },
    ],
  }),
  component: InviteRedemptionPage,
});

function formatInvalidReason(reason: InvitationInvalidReason): string {
  switch (reason) {
    case "expired":
      return "This invitation has expired. Ask an Instance Admin for a new invitation.";
    case "used":
      return "This invitation has already been redeemed.";
    case "revoked":
      return "This invitation has been revoked by an Instance Admin.";
    case "unsupported_mode":
      return "Invitations are only available on local-mode OpenStudy Instances.";
    default:
      return "This invitation link is invalid or could not be found.";
  }
}

function InviteRedemptionPage() {
  const { token } = Route.useParams();
  const { metadata, preview } = Route.useLoaderData();
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const { automatic, setAutomatic, timezone, setTimezone, detectedTimezone } =
    usePreselectedTimezone("invite-timezone");
  const formRef = useRef<HTMLFormElement>(null);

  // Keep what the User or a password manager entered before hydration: the first re-render would
  // otherwise reset these controlled inputs to "".
  useEffect(() => {
    const entered = formRef.current ? new FormData(formRef.current) : null;
    const value = (field: string) => String(entered?.get(field) ?? "");
    setName(value("name"));
    setPassword(value("password"));
    setConfirmPassword(value("confirmPassword"));
  }, []);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (metadata.mode !== "local" || !preview.valid) {
    const reason =
      metadata.mode !== "local"
        ? "unsupported_mode"
        : !preview.valid
          ? preview.reason
          : "not_found";
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-16">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">Invitation unavailable</h1>
          <p role="alert" className="text-sm text-muted-foreground">
            {formatInvalidReason(reason)}
          </p>
        </div>
        <Link to="/sign-in" className="text-sm underline">
          Return to sign in
        </Link>
      </main>
    );
  }

  async function handleRedeem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (password.length < 12) {
      setError("Password must be at least 12 characters long.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    const { timezone: chosenTimezone, error: timezoneError } = resolveInitialTimezoneChoice({
      automatic,
      detectedTimezone,
      timezone,
    });
    if (timezoneError) {
      setError(timezoneError);
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch(`/api/invitations/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          name: name.trim(),
          password,
          timezone: chosenTimezone,
          timezoneAutomatic: automatic,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error || "Could not redeem invitation.");
        return;
      }
      await navigate({ to: "/app" });
    } catch {
      setError("Unable to reach the OpenStudy server. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-16">
      <div className="space-y-2">
        <span className="inline-block rounded-md bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground">
          OpenStudy Invitation
        </span>
        <h1 className="text-3xl font-semibold tracking-tight">Accept invitation</h1>
        <p className="text-sm text-muted-foreground">
          Create your password for{" "}
          <span className="font-medium text-foreground">{preview.email}</span>.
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

      <form ref={formRef} method="post" onSubmit={handleRedeem} className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="invite-email" className="block text-sm font-medium">
            Invited email
          </label>
          <input
            id="invite-email"
            type="email"
            readOnly
            value={preview.email}
            className="w-full rounded-md border border-input bg-muted px-3 py-2 text-sm text-muted-foreground"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="invite-name" className="block text-sm font-medium">
            Display name
          </label>
          <input
            id="invite-name"
            name="name"
            type="text"
            required
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="invite-password" className="block text-sm font-medium">
            Password (minimum 12 characters)
          </label>
          <input
            id="invite-password"
            name="password"
            type="password"
            required
            minLength={12}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="invite-confirm-password" className="block text-sm font-medium">
            Confirm password
          </label>
          <input
            id="invite-confirm-password"
            name="confirmPassword"
            type="password"
            required
            minLength={12}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <TimezoneModeField
          id="invite-timezone"
          automatic={automatic}
          onAutomaticChange={(nextAutomatic) => {
            setAutomatic(nextAutomatic);
            setError((current) =>
              current && current === timezoneInputError(timezone.trim()) ? null : current,
            );
          }}
          value={timezone}
          onChange={(next) => {
            setTimezone(next);
            setError((current) =>
              current && current === timezoneInputError(timezone.trim()) ? null : current,
            );
          }}
          automaticDescription={formatInitialAutomaticTimezoneDescription(detectedTimezone)}
          disabled={submitting}
          hint="Decides when your Study Day starts. You can change it later in Settings."
        />

        <Button type="submit" className="w-full" disabled={submitting}>
          {submitting ? "Activating access…" : "Set password & sign in"}
        </Button>
      </form>
    </main>
  );
}
