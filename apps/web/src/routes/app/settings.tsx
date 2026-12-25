import {
  type CleanupPreferences,
  type CollectionPreferences,
  DEFAULT_CLEANUP_PREFERENCES,
  DEFAULT_DAY_ROLLOVER_HOUR,
  DEFAULT_STUDY_PREFERENCES,
  DEFAULT_TIMEZONE,
  DEFAULT_TIMEZONE_AUTOMATIC,
  type StudyPreferences,
  type StudyPreferencesPatch,
} from "@openstudy/domain";
import {
  BluetoothKeepAwakeSwitch,
  Button,
  CleanupSettingsCard,
  StudyDaySettingsCard,
  StudyPreferencesSettingsCard,
  ThemeSwitcher,
  useTheme,
} from "@openstudy/ui";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { resolveAutomaticTimezonePreview } from "../../lib/automatic-timezone";
import { createOperationId } from "../../lib/operation-id";
import { formatPageTitle } from "../../lib/page-title";
import type { CollectionOverviewData } from "../../server/runtime-registry";
import { Route as AppRoute } from "../app";

export const Route = createFileRoute("/app/settings")({
  head: () => ({ meta: [{ title: formatPageTitle("Settings") }] }),
  component: SettingsPage,
});

function SettingsPage() {
  const { session, metadata, initialOverview } = AppRoute.useLoaderData();
  const router = useRouter();
  const { overview, setOverview } = useCollection();
  const { preference, resolvedTheme } = useTheme();
  const [savingStudyDay, setSavingStudyDay] = useState(false);
  const [studyDayStatus, setStudyDayStatus] = useState<string | null>(null);
  const [studyDayError, setStudyDayError] = useState<string | null>(null);
  const [savingCleanup, setSavingCleanup] = useState(false);
  const [cleanupStatus, setCleanupStatus] = useState<string | null>(null);
  const [cleanupError, setCleanupError] = useState<string | null>(null);
  const [savingStudyPrefs, setSavingStudyPrefs] = useState(false);
  const [studyPrefsStatus, setStudyPrefsStatus] = useState<string | null>(null);
  const [studyPrefsError, setStudyPrefsError] = useState<string | null>(null);
  const [sendingVerification, setSendingVerification] = useState(false);
  const [verificationStatus, setVerificationStatus] = useState<string | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);

  const showEmailVerification = metadata.mode === "local" && metadata.emailVerificationEnabled;

  const activeOverview = overview ?? initialOverview;
  const activeCollection = activeOverview?.collection;
  const studyPrefs: StudyPreferences =
    activeCollection?.uiPreferences.study ?? DEFAULT_STUDY_PREFERENCES;
  const studyDayPrefs: CollectionPreferences = activeCollection
    ? {
        timezone: activeCollection.timezone,
        timezoneAutomatic: activeCollection.timezoneAutomatic,
        dayRolloverHour: activeCollection.dayRolloverHour,
      }
    : {
        timezone: DEFAULT_TIMEZONE,
        timezoneAutomatic: DEFAULT_TIMEZONE_AUTOMATIC,
        dayRolloverHour: DEFAULT_DAY_ROLLOVER_HOUR,
      };
  const cleanupPrefs: CleanupPreferences = activeCollection
    ? {
        trashRetentionDays: activeCollection.trashRetentionDays,
        unusedMediaCleanupEnabled: activeCollection.unusedMediaCleanupEnabled,
        unusedMediaCleanupHour: activeCollection.unusedMediaCleanupHour,
        unusedMediaGraceHours: activeCollection.unusedMediaGraceHours,
      }
    : DEFAULT_CLEANUP_PREFERENCES;

  const handleSaveStudyDay = useCallback(
    async (next: CollectionPreferences) => {
      setSavingStudyDay(true);
      setStudyDayStatus(null);
      setStudyDayError(null);
      try {
        const response = await fetch("/api/collection/preferences", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ...next,
            baseRevision: activeCollection?.revision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;
        if (!response.ok) {
          throw new Error(body?.error ?? "Could not save Study Day settings.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        const savedCollection = body?.overview?.collection;
        const zoneLabel =
          (savedCollection?.timezoneAutomatic ?? next.timezoneAutomatic)
            ? `Automatic · ${savedCollection?.timezone ?? next.timezone}`
            : (savedCollection?.timezone ?? next.timezone);
        setStudyDayStatus(
          `Study Day settings saved (${zoneLabel}, rollover at ${String(next.dayRolloverHour).padStart(2, "0")}:00).`,
        );
      } catch (error) {
        setStudyDayError(
          error instanceof Error ? error.message : "Could not save Study Day settings.",
        );
      } finally {
        setSavingStudyDay(false);
      }
    },
    [activeCollection?.revision, setOverview],
  );

  const handleUpdateStudyPreferences = useCallback(
    async (patch: StudyPreferencesPatch) => {
      setSavingStudyPrefs(true);
      setStudyPrefsStatus(null);
      setStudyPrefsError(null);
      try {
        const response = await fetch("/api/collection/preferences", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            uiPreferences: { study: patch },
            baseRevision: activeCollection?.revision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;
        if (!response.ok) {
          throw new Error(body?.error ?? "Could not save study preferences.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setStudyPrefsStatus("Study preferences saved.");
      } catch (error) {
        setStudyPrefsError(
          error instanceof Error ? error.message : "Could not save study preferences.",
        );
      } finally {
        setSavingStudyPrefs(false);
      }
    },
    [activeCollection?.revision, setOverview],
  );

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
            baseRevision: activeCollection?.revision,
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
    [activeCollection?.revision, setOverview],
  );

  const handleSendVerificationEmail = useCallback(async () => {
    setSendingVerification(true);
    setVerificationStatus(null);
    setVerificationError(null);
    try {
      const response = await fetch("/api/email-verification", {
        method: "POST",
        credentials: "same-origin",
      });
      const body = (await response.json().catch(() => null)) as {
        sent?: boolean;
        email?: string;
        error?: string;
      } | null;
      if (!response.ok) {
        if (response.status === 409) {
          setVerificationStatus(body?.error ?? "Your email address is already verified.");
          void router.invalidate();
          return;
        }
        setVerificationError(body?.error ?? "Could not send verification email.");
        return;
      }
      setVerificationStatus(
        `Verification email sent to ${body?.email ?? session.user.email}. Open the link in that email to verify your address.`,
      );
    } catch {
      setVerificationError("Unable to reach the OpenStudy server.");
    } finally {
      setSendingVerification(false);
    }
  }, [router, session.user.email]);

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

      <StudyPreferencesSettingsCard
        preferences={studyPrefs}
        busy={savingStudyPrefs}
        statusMessage={studyPrefsStatus}
        errorMessage={studyPrefsError}
        onChange={handleUpdateStudyPreferences}
      />

      <StudyDaySettingsCard
        preferences={studyDayPrefs}
        currentStudyDay={activeOverview?.studyDay}
        resolveAutomaticTimezone={resolveAutomaticTimezonePreview}
        busy={savingStudyDay}
        statusMessage={studyDayStatus}
        errorMessage={studyDayError}
        onSave={handleSaveStudyDay}
      />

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
            <dd className="mt-1 flex flex-wrap items-center gap-2 text-card-foreground">
              <span>{session.user.email}</span>
              {showEmailVerification ? (
                <span
                  data-testid="email-verification-status"
                  className={
                    session.user.emailVerified
                      ? "inline-flex rounded-md bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground"
                      : "inline-flex rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground"
                  }
                >
                  {session.user.emailVerified ? "Verified" : "Unverified"}
                </span>
              ) : null}
            </dd>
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

        {showEmailVerification ? (
          <div className="space-y-3 border-t border-border pt-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted-foreground">
                {session.user.emailVerified
                  ? "Your email address is verified. Emailed password resets are enabled for your User."
                  : "Verify your email address so password reset emails can be sent if you forget your password."}
              </p>
              {!session.user.emailVerified ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 shrink-0"
                  disabled={sendingVerification}
                  onClick={handleSendVerificationEmail}
                >
                  {sendingVerification ? "Sending…" : "Send verification email"}
                </Button>
              ) : null}
            </div>
            {verificationStatus ? (
              <div
                role="status"
                className="rounded-md border border-border bg-secondary px-4 py-3 text-sm text-secondary-foreground"
              >
                {verificationStatus}
              </div>
            ) : null}
            {verificationError ? (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
              >
                {verificationError}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
