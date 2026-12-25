import { buttonVariants } from "@openstudy/ui";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { formatPageTitle } from "../lib/page-title";
import { getServerAuthState } from "../server/auth-fns";

export const Route = createFileRoute("/")({
  headers: () => ({ "cache-control": "no-store" }),
  beforeLoad: async () => {
    const authState = await getServerAuthState();
    if (authState.session) {
      throw redirect({ to: "/app" });
    }
  },
  head: () => ({ meta: [{ title: formatPageTitle("Home") }] }),
  component: HomePage,
});

function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-start justify-center gap-6 px-6 py-16">
      <span className="rounded-md bg-secondary px-3 py-1 text-xs font-medium text-secondary-foreground">
        OpenStudy Instance
      </span>
      <h1 className="text-4xl font-semibold tracking-tight">OpenStudy</h1>
      <p className="text-base text-muted-foreground">
        Self-hostable spaced repetition application.
      </p>
      <Link to="/sign-in" className={buttonVariants()}>
        Sign in
      </Link>
    </main>
  );
}
