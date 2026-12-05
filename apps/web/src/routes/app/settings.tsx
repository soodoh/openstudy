import { type CleanupPreferences, DEFAULT_CLEANUP_PREFERENCES } from "@openstudy/domain";
import {
  BluetoothKeepAwakeSwitch,
  CleanupSettingsCard,
  ThemeSwitcher,
  useTheme,
} from "@openstudy/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { createOperationId } from "../../lib/operation-id";
import type { CollectionOverviewData } from "../../server/runtime-registry";
import { Route as AppRoute } from "../app";

export const Route = createFileRoute("/app/settings")({
  component: SettingsPage,
});

function SettingsPage() {
  const { session, metadata, initialOverview } = AppRoute.useLoaderData();
  const { overview, setOverview } = useCollection();
  const { preference, resolvedTheme } = useTheme();
  const [savingCleanup, setSavingCleanup] = useState(false);
  const [cleanupStatus, setCleanupStatus] = useState<string | null>(null);
  const [cleanupError, setCleanupError] = useState<string | null>(null);

  const activeCollection = (overview ?? initialOverview)?.collection;
  const cleanupPrefs: CleanupPreferences = activeCollection
    ? {
        trashRetentionDays: activeCollection.trashRetentionDays,
        unusedMediaCleanupEnabled: activeCollection.unusedMediaCleanupEnabled,
        unusedMediaCleanupHour: activeCollection.unusedMediaCleanupHour,
        unusedMediaGraceHours: activeCollection.unusedMediaGraceHours,
      }
    : DEFAULT_CLEANUP_PREFERENCES;

  const handleSaveCleanup = useCallback(
    async (next: CleanupPreferences) => {
      setSavingCleanup(true);
      setCleanupStatus(null);
      setCleanupError(null);
      try {
        const response = await fetch("/api/collection/preferences", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ...next,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;
        if (!response.ok) {
          throw new Error(body?.error ?? "Could not save cleanup settings.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setCleanupStatus("Cleanup preferences saved.");
      } catch (error) {
        setCleanupError(
          error instanceof Error ? error.message : "Could not save cleanup settings.",
        );
      } finally {
        setSavingCleanup(false);
      }
    },
    [setOverview],
  );

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Manage your appearance, study audio, scheduled Trash and Media Asset cleanup preferences,
          and OpenStudy User identity.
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

      <CleanupSettingsCard
        preferences={cleanupPrefs}
        timezone={activeCollection?.timezone ?? "UTC"}
        busy={savingCleanup}
        statusMessage={cleanupStatus}
        errorMessage={cleanupError}
        onSave={handleSaveCleanup}
      />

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
