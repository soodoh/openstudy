import {
  AppShell,
  type CommandPaletteDeckTarget,
  type CommandPaletteFilteredDeckTarget,
  useTheme,
} from "@openstudy/ui";
import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { postSignOut, renderAppRouterLink } from "../components/app-navigation";
import { CollectionProvider, useCollection } from "../components/collection-context";
import { getHttpErrorStatus } from "../lib/http-error";
import { discardStaleOfflineCollection } from "../offline/replica";
import { OfflineUrgentBanner } from "../offline/sync-status";
import { OfflineReplicaContext, useOfflineReplica } from "../offline/use-offline-replica";
import { getServerAuthState } from "../server/auth-fns";
import { getCollectionOverviewFn } from "../server/collection-fns";
import type { ActiveSessionInfo } from "../server/runtime-registry";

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
  const [signingOut, setSigningOut] = useState(false);
  const replica = useOfflineReplica(session.user.id);
  const hasConflicts =
    replica?.sync.pending.some(({ problem }) => problem?.kind === "conflict") ?? false;
  const showSyncBanner =
    hasConflicts &&
    (activePath === "/app" || activePath === "/app/" || activePath.startsWith("/app/decks/"));
  const { overview, openAddNote, distractionFree, contextualPaletteActions } = useCollection();
  const { preference: themePreference, setPreference: setThemePreference } = useTheme();

  const effectiveDistractionFree =
    activePath === "/app/study" ? (distractionFree ?? ssrStudyDistractionFree) : false;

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

  const handleSignOut = useCallback(async () => {
    setSigningOut(true);
    try {
      await postSignOut();
      await navigate({ to: "/sign-in", replace: true });
    } finally {
      setSigningOut(false);
    }
  }, [navigate]);

  const handleAddNote = useCallback(() => {
    openAddNote();
  }, [openAddNote]);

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
      signingOut={signingOut}
      syncCount={replica?.sync.pending.length}
      syncHasConflicts={hasConflicts}
    >
      <OfflineReplicaContext.Provider value={replica ?? null}>
        {showSyncBanner ? (
          <div className="mb-4">
            <OfflineUrgentBanner>
              <Link to="/app/sync" className="underline">
                Open Sync Hub
              </Link>
            </OfflineUrgentBanner>
          </div>
        ) : null}
        <Outlet />
      </OfflineReplicaContext.Provider>
    </AppShell>
  );
}

function AuthenticatedAppLayout() {
  const { session, initialOverview } = Route.useLoaderData();
  const userId = session.user.id;
  useEffect(() => {
    // A different User's sign-in changes the browser grant. The old data is
    // already inaccessible and can be removed without fetching the snapshot.
    void discardStaleOfflineCollection(userId).catch(() => {});
  }, [userId]);

  return (
    <CollectionProvider initialOverview={initialOverview}>
      <AuthenticatedAppShellFrame session={session} />
    </CollectionProvider>
  );
}
