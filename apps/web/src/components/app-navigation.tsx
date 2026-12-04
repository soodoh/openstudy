import type { AppShellLinkProps } from "@openstudy/ui";
import { Link } from "@tanstack/react-router";

export function renderAppRouterLink({ to, children, ...rest }: AppShellLinkProps) {
  return (
    <Link to={to as never} {...rest}>
      {children}
    </Link>
  );
}

export async function postSignOut(): Promise<void> {
  await fetch("/api/auth/sign-out", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({}),
  });
}
