import { AppShell } from "@openstudy/ui";
import {
  createFileRoute,
  Outlet,
  redirect,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { useCallback, useState } from "react";
import {
  ADD_NOTE_PLACEHOLDER_NOTICE,
  postSignOut,
  renderAppRouterLink,
} from "../components/app-navigation";
import { getServerAuthState } from "../server/auth-fns";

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
  loader: ({ context }) => ({
    session: context.session,
    metadata: context.metadata,
  }),
  component: AuthenticatedAppLayout,
});

function AuthenticatedAppLayout() {
  const { session } = Route.useLoaderData();
  const activePath = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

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
    setStatusNotice(ADD_NOTE_PLACEHOLDER_NOTICE);
  }, []);

  return (
    <AppShell
      user={session.user}
      activePath={activePath}
      renderLink={renderAppRouterLink}
      onSignOut={handleSignOut}
      onAddNote={handleAddNote}
      signingOut={signingOut}
    >
      {statusNotice ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm text-card-foreground"
        >
          <span>{statusNotice}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Dismiss
          </button>
        </div>
      ) : null}
      <Outlet />
    </AppShell>
  );
}
