import { Button, TimezoneField, timezoneInputError, usePreselectedTimezone } from "@openstudy/ui";
import { useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { createOperationId } from "../lib/operation-id";

/**
 * Stands in for the whole app until a new User has saved a time zone, because every Review keeps
 * the Study Day it was recorded on. It sends the revision it was shown for, so a tab left open
 * cannot replace a choice saved from another tab or device.
 */
export function TimezoneChoice({ revision }: { readonly revision: number }) {
  const router = useRouter();
  const [timezone, setTimezone] = usePreselectedTimezone();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const chosen = timezone.trim();
    const invalid = timezoneInputError(chosen);
    setError(invalid);
    if (invalid) return;
    setSaving(true);
    try {
      const response = await fetch("/api/collection/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          timezone: chosen,
          baseRevision: revision,
          operationId: createOperationId(),
        }),
      });
      if (!response.ok) {
        setError(
          response.status === 400
            ? "This OpenStudy server does not know that time zone. Choose another."
            : "Could not save your time zone. Please try again.",
        );
      }
      // After a refusal too: it opens the app when another tab has saved a choice, and sign-in
      // when the session has ended.
      await router.invalidate();
    } catch {
      setError("Unable to reach the OpenStudy server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-16">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Choose your time zone</h1>
        <p className="text-sm text-muted-foreground">
          It decides when your Study Day starts, so due Cards, daily limits and streaks roll over
          overnight where you are.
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

      <form onSubmit={handleSubmit} className="space-y-4">
        <TimezoneField
          id="timezone-choice"
          value={timezone}
          onChange={(next) => {
            setTimezone(next);
            setError(null);
          }}
          disabled={saving}
          hint="You can change it later in Settings."
        />
        <Button type="submit" className="w-full" disabled={saving}>
          {saving ? "Saving…" : "Continue"}
        </Button>
      </form>
    </main>
  );
}
