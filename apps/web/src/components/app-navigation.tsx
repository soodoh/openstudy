import type { AppShellLinkProps } from "@openstudy/ui";
import { Link } from "@tanstack/react-router";

export function renderAppRouterLink({ to, children, ...rest }: AppShellLinkProps) {
  return (
    <Link to={to as never} {...rest}>
      {children}
    </Link>
  );
}
