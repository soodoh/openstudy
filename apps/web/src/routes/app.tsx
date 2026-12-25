import { decideAutomaticTimezoneChange } from "@openstudy/scheduler";
import {
  AppShell,
  type CommandPaletteDeckTarget,
  type CommandPaletteFilteredDeckTarget,
  detectBrowserTimezone,
  useTheme,
} from "@openstudy/ui";
import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { useCallback, useMemo, useRef } from "react";
import { renderAppRouterLink } from "../components/app-navigation";
import { AutomaticTimezoneNotice } from "../components/automatic-timezone-notice";
import { CollectionProvider, useCollection } from "../components/collection-context";
import { TimezoneChoice } from "../components/timezone-choice";
import {
  type AutomaticTimezoneCheckContext,
  useAutomaticTimezoneSync,
} from "../lib/automatic-timezone";
import { getHttpErrorStatus } from "../lib/http-error";
import { createOperationId } from "../lib/operation-id";
import { readOfflineIdentity } from "../offline/identity";
import { signOutPath } from "../offline/navigation";
import { hasPendingCollectionPreferences } from "../offline/pending-kinds/settings";
import { OfflineAccessLocked } from "../offline/sign-out";
import { OfflineUrgentBanner, SessionExpiryNotice } from "../offline/sync-status";
import { OfflineReplicaContext, useOfflineReplica } from "../offline/use-offline-replica";
import {
  OfflineSessionContext,
  useOfflineIdentity,
  useOfflineSession,
} from "../offline/use-offline-session";
import { getServerAuthState } from "../server/auth-fns";
import { getCollectionOverviewFn } from "../server/collection-fns";
import type { ActiveSessionInfo, CollectionOverviewData } from "../server/runtime-registry";

export const Route = createFileRoute("/app")({
  headers: () => ({ "cache-control": "no-store" }),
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
  loader: async ({ context }) => {
    try {
      const collectionResult = await getCollectionOverviewFn();
      if (collectionResult.status === "unauthenticated") {
        throw redirect({ to: "/sign-in" });
      }
      return {
        session: context.session,
        metadata: context.metadata,
        initialOverview: collectionResult.overview,
      };
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) {
        throw redirect({ to: "/sign-in" });
      }
      throw error;
    }
  },
  component: AuthenticatedAppLayout,
});

function identityOwnsSession(
  identity: ReturnType<typeof readOfflineIdentity> | undefined,
  userId: string,
): boolean {
  return (
    identity !== undefined &&
    !identity.signedOut &&
    !identity.locked &&
    (!identity.userId || identity.userId === userId)
  );
}

function AuthenticatedAppShellFrame({ session }: { readonly session: ActiveSessionInfo }) {
  const { activePath, ssrStudyDistractionFree } = useRouterState({
    select: (state) => {
      const studyMatch = state.matches.find((match) => match.routeId === "/app/study");
      const loaderData = studyMatch?.loaderData as
        | { readonly initialSession?: { readonly status?: string } | null }
        | undefined;
      const studyStatus = loaderData?.initialSession?.status;
      return {
        activePath: state.location.pathname,
        ssrStudyDistractionFree:
          state.location.pathname === "/app/study" &&
          (studyStatus === "active" || studyStatus === "waiting_learning"),
      };
    },
  });
  const navigate = useNavigate();
  const router = useRouter();
  const identity = useOfflineIdentity();
  const tabOwnsSession = identityOwnsSession(identity, session.user.id);
  const offlineSession = useOfflineSession(identity, { expectedUserId: session.user.id });
  const loadedReplica = useOfflineReplica(session.user.id);
  const replica = loadedReplica?.grant === identity?.grant ? loadedReplica : null;
  const hasPendingPreferences = hasPendingCollectionPreferences(replica?.sync.pending);
  const expired = offlineSession === "expired" && Boolean(replica);
  const hasConflicts =
    replica?.sync.pending.some(({ problem }) => problem?.kind === "conflict") ?? false;
  const onDecks =
    activePath === "/app" || activePath === "/app/" || activePath.startsWith("/app/decks/");
  const {
    overview,
    setOverview,
    refreshOverview,
    openAddNote,
    distractionFree,
    contextualPaletteActions,
  } = useCollection();
  const { preference: themePreference, setPreference: setThemePreference } = useTheme();
  const overviewRef = useRef(overview);
  overviewRef.current = overview;
  const replicaRevisionRef = useRef(replica?.snapshot.collection.revision ?? -1);
  replicaRevisionRef.current = replica?.snapshot.collection.revision ?? -1;

  const effectiveDistractionFree =
    activePath === "/app/study" ? (distractionFree ?? ssrStudyDistractionFree) : false;

  const checkAutomaticTimezone = useCallback(
    async ({
      trigger,
      shouldDefer,
      isEligible,
    }: AutomaticTimezoneCheckContext): Promise<string | null> => {
      const ownsLiveSession = () => identityOwnsSession(readOfflineIdentity(), session.user.id);
      if (!ownsLiveSession() || shouldDefer()) return null;
      const detected = detectBrowserTimezone();
      if (!detected) return null;
      const replicaAhead =
        replicaRevisionRef.current > (overviewRef.current?.collection.revision ?? -1);
      const currentOverview =
        trigger === "open" && !replicaAhead
          ? overviewRef.current
          : ((await refreshOverview().catch(() => null)) ?? overviewRef.current);
      if (!ownsLiveSession() || shouldDefer()) return null;
      if (
        !currentOverview ||
        currentOverview.collection.userId !== session.user.id ||
        currentOverview.timezoneAwaitingChoice ||
        !currentOverview.collection.timezoneAutomatic
      ) {
        return null;
      }
      const decision = decideAutomaticTimezoneChange(
        Date.now(),
        currentOverview.collection,
        detected,
      );
      if (decision.status !== "apply") return null;

      const response = await fetch("/api/collection/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          timezone: decision.timezone,
          automaticUpdate: true,
          operationId: createOperationId(),
        }),
      });
      if (!response.ok || !ownsLiveSession()) return null;
      const body = (await response.json().catch(() => null)) as {
        collection?: { readonly timezone?: string };
        overview?: CollectionOverviewData;
      } | null;
      if (!ownsLiveSession()) return null;
      if (body?.overview && body.overview.collection.userId === session.user.id) {
        setOverview(body.overview);
      }
      if (
        body?.collection?.timezone === decision.timezone &&
        currentOverview.collection.timezone !== decision.timezone
      ) {
        if (isEligible()) {
          // Refresh loader-backed routes (Stats, Browser, caught-up Study) to the new Study Day,
          // never mid-session so active study state and Edit-in-Review are not reset.
          void router.invalidate();
        }
        return decision.timezone;
      }
      return null;
    },
    [refreshOverview, router, session.user.id, setOverview],
  );

  const { notice: timezoneNotice, dismissNotice: dismissTimezoneNotice } = useAutomaticTimezoneSync(
    {
      enabled:
        Boolean(overview) &&
        tabOwnsSession &&
        loadedReplica !== undefined &&
        !hasPendingPreferences,
      inStudySession: effectiveDistractionFree,
      onCheck: checkAutomaticTimezone,
    },
  );

  const paletteDecks = useMemo<readonly CommandPaletteDeckTarget[]>(
    () =>
      (overview?.decks ?? []).map((deck) => ({
        id: deck.id,
        name: deck.name,
        path: deck.path,
        totalDue: deck.counts.newCount + deck.counts.learnCount + deck.counts.dueCount,
      })),
    [overview?.decks],
  );

  const paletteFilteredDecks = useMemo<readonly CommandPaletteFilteredDeckTarget[]>(
    () =>
      (overview?.filteredDecks ?? []).map((fdeck) => ({
        id: fdeck.id,
        name: fdeck.name,
        reschedule: fdeck.reschedule,
        remainingCount: fdeck.counts.newCount + fdeck.counts.learnCount + fdeck.counts.dueCount,
      })),
    [overview?.filteredDecks],
  );

  const handleNavigate = useCallback(
    (to: string) => {
      void navigate({ to });
    },
    [navigate],
  );

  const handleSelectDeckFromPalette = useCallback(
    (deckId: string) => {
      const target = overview?.decks.find((deck) => deck.id === deckId);
      const totalDue = target
        ? target.counts.newCount + target.counts.learnCount + target.counts.dueCount
        : 0;
      if (totalDue === 0) {
        void navigate({ to: "/app/decks/$deckId", params: { deckId } });
        return;
      }
      void navigate({ to: "/app/study", search: { deckId } });
    },
    [overview?.decks, navigate],
  );

  const handleSelectFilteredDeckFromPalette = useCallback(
    (filteredDeckId: string) => {
      void navigate({ to: "/app/study", search: { filteredDeckId } });
    },
    [navigate],
  );

  const handleSignOut = useCallback(() => {
    window.location.assign(signOutPath(window.location.pathname + window.location.search));
  }, []);

  const handleAddNote = useCallback(() => {
    openAddNote();
  }, [openAddNote]);

  if (identity?.signedOut || (identity?.userId && identity.userId !== session.user.id)) {
    return (
      <main className="p-6">
        <h1 role="status">This tab is no longer signed in as the same User.</h1>
        <a className="underline" href="/app">
          Open the current session
        </a>
      </main>
    );
  }
  if (identity?.locked) return <OfflineAccessLocked grant={identity.grant} />;

  return (
    <AppShell
      user={session.user}
      activePath={activePath}
      distractionFree={effectiveDistractionFree}
      renderLink={renderAppRouterLink}
      onSignOut={handleSignOut}
      onAddNote={handleAddNote}
      onNavigate={handleNavigate}
      decks={paletteDecks}
      filteredDecks={paletteFilteredDecks}
      contextualActions={contextualPaletteActions}
      themePreference={themePreference}
      onSelectDeck={handleSelectDeckFromPalette}
      onSelectFilteredDeck={handleSelectFilteredDeckFromPalette}
      onSelectTheme={setThemePreference}
      userSessionExpired={expired}
      syncCount={replica?.sync.pending.length}
      syncHasConflicts={hasConflicts}
    >
      <OfflineReplicaContext.Provider value={replica ?? null}>
        <AutomaticTimezoneNotice notice={timezoneNotice} onDismiss={dismissTimezoneNotice} />
        {expired && onDecks ? (
          <div className="mb-4">
            <SessionExpiryNotice />
          </div>
        ) : null}
        {hasConflicts && onDecks ? (
          <div className="mb-4">
            <OfflineUrgentBanner>
              <Link to="/app/sync" className="underline">
                Open Sync Hub
              </Link>
            </OfflineUrgentBanner>
          </div>
        ) : null}
        <OfflineSessionContext.Provider value={offlineSession}>
          <Outlet />
        </OfflineSessionContext.Provider>
      </OfflineReplicaContext.Provider>
    </AppShell>
  );
}

function AuthenticatedAppLayout() {
  const { session, initialOverview } = Route.useLoaderData();
  if (initialOverview.timezoneAwaitingChoice) {
    return (
      <TimezoneChoice email={session.user.email} revision={initialOverview.collection.revision} />
    );
  }
  return (
    <CollectionProvider initialOverview={initialOverview}>
      <AuthenticatedAppShellFrame session={session} />
    </CollectionProvider>
  );
}
