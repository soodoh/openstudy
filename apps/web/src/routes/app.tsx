import { AppShell } from "@openstudy/ui";
import {
  createFileRoute,
  Outlet,
  redirect,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { postSignOut, renderAppRouterLink } from "../components/app-navigation";
import { CollectionProvider, useCollection } from "../components/collection-context";
import { getHttpErrorStatus } from "../lib/http-error";
import { getServerAuthState } from "../server/auth-fns";
import { getCollectionOverviewFn } from "../server/collection-fns";
import type { ActiveSessionInfo } from "../server/runtime-registry";

export const Route = createFileRoute("/app")({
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
  const { openAddNote, distractionFree } = useCollection();

  const effectiveDistractionFree =
    activePath === "/app/study" ? (distractionFree ?? ssrStudyDistractionFree) : false;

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
      signingOut={signingOut}
    >
      <Outlet />
    </AppShell>
  );
}

function AuthenticatedAppLayout() {
  const { session, initialOverview } = Route.useLoaderData();

  return (
    <CollectionProvider initialOverview={initialOverview}>
      <AuthenticatedAppShellFrame session={session} />
    </CollectionProvider>
  );
}
