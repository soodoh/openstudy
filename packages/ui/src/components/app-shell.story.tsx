import { useState } from "react";
import { AppShell, type AppShellLinkProps, type AppShellUser } from "./app-shell";
import { DecksEmptyState } from "./decks-empty-state";
import { ThemeProvider } from "./theme-provider";

const ADMIN_USER: AppShellUser = {
  id: "user-admin-1",
  name: "Ada Lovelace",
  email: "ada@openstudy.test",
  role: "admin",
};

const ORDINARY_USER: AppShellUser = {
  id: "user-learner-2",
  name: "Grace Hopper",
  email: "grace@openstudy.test",
  role: "user",
};

function InteractiveShellStory({
  user,
  initialPath = "/app",
}: {
  user: AppShellUser;
  initialPath?: string;
}) {
  const [activePath, setActivePath] = useState(initialPath);

  const renderLink = ({ to, children, onClick, ...rest }: AppShellLinkProps) => (
    <a
      href={to}
      onClick={(event) => {
        event.preventDefault();
        setActivePath(to);
        onClick?.();
      }}
      {...rest}
    >
      {children}
    </a>
  );

  return (
    <ThemeProvider>
      <AppShell user={user} activePath={activePath} renderLink={renderLink}>
        <DecksEmptyState renderLink={renderLink} />
      </AppShell>
    </ThemeProvider>
  );
}

export function DesktopAdmin() {
  return <InteractiveShellStory user={ADMIN_USER} />;
}

export function DesktopUser() {
  return <InteractiveShellStory user={ORDINARY_USER} />;
}

export function MobileDecks() {
  return <InteractiveShellStory user={ORDINARY_USER} initialPath="/app" />;
}

export function DistractionFreeStudy() {
  return (
    <ThemeProvider>
      <AppShell user={ORDINARY_USER} activePath="/app/study" distractionFree={true}>
        <div data-testid="study-canvas">Active Study Canvas</div>
      </AppShell>
    </ThemeProvider>
  );
}
