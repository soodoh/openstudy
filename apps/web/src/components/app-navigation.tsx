import type { AppShellLinkProps } from "@openstudy/ui";
import { Link } from "@tanstack/react-router";
import { clearOfflineCollection, discardStaleOfflineCollection } from "../offline/replica";

export function renderAppRouterLink({ to, children, ...rest }: AppShellLinkProps) {
  return (
    <Link to={to as never} {...rest}>
      {children}
    </Link>
  );
}

export async function postSignOut(): Promise<void> {
  // The server also invalidates the browser grant, even if storage is unavailable.
  await clearOfflineCollection().catch(() => {});
  const response = await fetch("/api/auth/sign-out", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({}),
  });
  if (!response.ok) throw new Error("Could not complete sign-out.");
  await discardStaleOfflineCollection().catch(() => {});
}
