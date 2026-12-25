import { THEME_INIT_SCRIPT, ThemeProvider } from "@openstudy/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { DOCUMENT_HEAD_LINKS, DOCUMENT_HEAD_META } from "../lib/document-head";
import { APP_TITLE } from "../lib/page-title";
import { createAppQueryClient } from "../router";
import appCss from "../styles/app.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [...DOCUMENT_HEAD_META, { title: APP_TITLE }],
    links: [{ rel: "stylesheet", href: appCss }, ...DOCUMENT_HEAD_LINKS],
  }),
  component: RootComponent,
});

function RootComponent() {
  const [queryClient] = useState(createAppQueryClient);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RootDocument>
          <Outlet />
        </RootDocument>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: Static no-flash theme init IIFE from @openstudy/ui */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body className="min-h-screen bg-background text-foreground antialiased">
        {children}
        <Scripts />
      </body>
    </html>
  );
}
