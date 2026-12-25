import {
  API_ACTIONS,
  API_RESOURCE_ACTIONS,
  API_RESOURCES,
  type ApiAction,
  type ApiResource,
  type ApiScope,
} from "@openstudy/domain";
import { Button } from "@openstudy/ui";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { formatPageTitle } from "../../lib/page-title";
import {
  getPersonalAccessTokensPageData,
  type PersonalAccessTokensPageData,
} from "../../server/auth-fns";
import type {
  PersonalAccessTokenStatus,
  PersonalAccessTokenSummary,
} from "../../server/runtime-registry";

export const Route = createFileRoute("/app/tokens")({
  loader: async (): Promise<Extract<PersonalAccessTokensPageData, { status: "ok" }>> => {
    const data = await getPersonalAccessTokensPageData();
    if (data.status === "unauthenticated") throw redirect({ to: "/sign-in" });
    return data;
  },
  head: () => ({ meta: [{ title: formatPageTitle("API Tokens") }] }),
  component: PersonalAccessTokensPage,
});

const RESOURCE_LABELS: Record<ApiResource, string> = {
  decks: "Decks",
  notes: "Notes",
  cards: "Cards",
  "note-types": "Note Types",
  "deck-presets": "Deck Presets",
  media: "Media Assets",
};

const ACTION_LABELS: Record<ApiAction, string> = {
  read: "Read",
  write: "Write",
  delete: "Delete",
};

const STATUS_LABELS: Record<PersonalAccessTokenStatus, string> = {
  active: "Active",
  expired: "Expired",
  revoked: "Revoked",
};

const DEFAULT_EXPIRY_DAYS = "90";
const MAX_EXPIRY_DAYS = 365;
const INPUT_CLASS =
  "min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring";

// Locale/timezone differ between SSR and the browser, so date cells suppress hydration warnings.
function formatDateTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

interface CreatedSecret {
  readonly label: string;
  readonly secret: string;
}

function PersonalAccessTokensPage() {
  const initial = Route.useLoaderData();
  const [tokens, setTokens] = useState<readonly PersonalAccessTokenSummary[]>(initial.tokens);
  const [created, setCreated] = useState<CreatedSecret | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  function handleCreated(token: PersonalAccessTokenSummary, secret: string) {
    setTokens((prev) => [token, ...prev]);
    setCreated({ label: token.label, secret });
    setStatusMessage(null);
  }

  function handleRevoked(token: PersonalAccessTokenSummary) {
    setTokens((prev) => prev.map((item) => (item.id === token.id ? token : item)));
    setStatusMessage(`Revoked “${token.label}”. Requests using it are now rejected.`);
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">API Tokens</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Personal access tokens (PATs) let scripts act as your User on your Collection through the
          OpenStudy public REST API. To rotate a PAT, create a replacement, switch your integration
          to it, then revoke the old PAT.
        </p>
      </header>

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {errorMessage}
        </div>
      ) : null}
      {statusMessage ? (
        <output className="block rounded-md border border-border bg-card px-4 py-3 text-sm">
          {statusMessage}
        </output>
      ) : null}

      {created ? <CreatedSecretPanel created={created} onDismiss={() => setCreated(null)} /> : null}

      <CreateTokenForm onCreated={handleCreated} onError={setErrorMessage} />

      <TokenList tokens={tokens} onRevoked={handleRevoked} onError={setErrorMessage} />
    </div>
  );
}

function CreatedSecretPanel({
  created,
  onDismiss,
}: {
  readonly created: CreatedSecret;
  readonly onDismiss: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <section
      aria-labelledby="pat-secret-heading"
      className="space-y-3 rounded-xl border border-primary/40 bg-card p-5"
    >
      <h2 id="pat-secret-heading" className="text-sm font-semibold text-card-foreground">
        Copy your new PAT for “{created.label}”
      </h2>
      <p className="text-sm text-muted-foreground">
        This secret is shown only once. Store it somewhere safe; OpenStudy cannot show it again.
      </p>
      <code
        data-testid="pat-secret"
        className="block rounded-md bg-muted px-3 py-2 font-mono text-xs break-all"
      >
        {created.secret}
      </code>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(created.secret);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? "Copied" : "Copy PAT"}
        </Button>
        <Button type="button" variant="secondary" size="sm" onClick={onDismiss}>
          Done
        </Button>
      </div>
    </section>
  );
}

function CreateTokenForm({
  onCreated,
  onError,
}: {
  readonly onCreated: (token: PersonalAccessTokenSummary, secret: string) => void;
  readonly onError: (message: string | null) => void;
}) {
  const [label, setLabel] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(DEFAULT_EXPIRY_DAYS);
  const [scopes, setScopes] = useState<ReadonlySet<ApiScope>>(new Set());
  const [submitting, setSubmitting] = useState(false);

  function toggleScope(scope: ApiScope, checked: boolean) {
    setScopes((prev) => {
      const next = new Set(prev);
      if (checked) next.add(scope);
      else next.delete(scope);
      return next;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onError(null);
    if (scopes.size === 0) {
      onError("Select at least one scope.");
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch("/api/personal-access-tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          label,
          scopes: [...scopes],
          expiresInDays: Number(expiresInDays),
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        token?: PersonalAccessTokenSummary;
        secret?: string;
        error?: string;
      } | null;
      if (!response.ok || !payload?.token || !payload.secret) {
        onError(payload?.error ?? "Unable to create the PAT.");
        return;
      }
      onCreated(payload.token, payload.secret);
      setLabel("");
      setScopes(new Set());
      setExpiresInDays(DEFAULT_EXPIRY_DAYS);
    } catch {
      onError("Network error while creating the PAT. PAT management requires a connection.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section aria-labelledby="pat-create-heading" className="space-y-3">
      <h2 id="pat-create-heading" className="text-lg font-semibold">
        Create a PAT
      </h2>
      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-xl border border-border bg-card p-5"
      >
        <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
          <div className="space-y-1.5">
            <label htmlFor="pat-label" className="block text-sm font-medium">
              Label
            </label>
            <input
              id="pat-label"
              required
              maxLength={100}
              placeholder="e.g. Vocabulary import script"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="pat-expiry" className="block text-sm font-medium">
              Expires in (days)
            </label>
            <input
              id="pat-expiry"
              type="number"
              required
              min={1}
              max={MAX_EXPIRY_DAYS}
              step={1}
              value={expiresInDays}
              onChange={(event) => setExpiresInDays(event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Scopes</legend>
          <p className="text-xs text-muted-foreground">
            Scopes apply to your whole Collection. Write and Delete each include Read on the same
            resource; Write does not include Delete.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[20rem] text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Resource
                  </th>
                  {API_ACTIONS.map((action) => (
                    <th key={action} scope="col" className="px-3 py-1 text-center font-medium">
                      {ACTION_LABELS[action]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {API_RESOURCES.map((resource) => (
                  <tr key={resource} className="border-t border-border">
                    <th scope="row" className="py-2 pr-3 text-left font-normal">
                      {RESOURCE_LABELS[resource]}
                    </th>
                    {API_ACTIONS.map((action) => {
                      const scope: ApiScope = `${resource}:${action}`;
                      return (
                        <td key={action} className="px-3 py-2 text-center">
                          {API_RESOURCE_ACTIONS[resource].includes(action) ? (
                            <input
                              type="checkbox"
                              aria-label={`${RESOURCE_LABELS[resource]}: ${ACTION_LABELS[action]}`}
                              checked={scopes.has(scope)}
                              onChange={(event) => toggleScope(scope, event.target.checked)}
                              className="size-4"
                            />
                          ) : (
                            <span className="text-muted-foreground" title="Read-only resource">
                              —
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </fieldset>

        <Button type="submit" className="min-h-11" disabled={submitting}>
          {submitting ? "Creating…" : "Create PAT"}
        </Button>
      </form>
    </section>
  );
}

function TokenList({
  tokens,
  onRevoked,
  onError,
}: {
  readonly tokens: readonly PersonalAccessTokenSummary[];
  readonly onRevoked: (token: PersonalAccessTokenSummary) => void;
  readonly onError: (message: string | null) => void;
}) {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function revoke(token: PersonalAccessTokenSummary) {
    onError(null);
    setBusyId(token.id);
    try {
      const response = await fetch(
        `/api/personal-access-tokens/${encodeURIComponent(token.id)}/revoke`,
        { method: "POST", credentials: "same-origin" },
      );
      const payload = (await response.json().catch(() => null)) as {
        token?: PersonalAccessTokenSummary;
        error?: string;
      } | null;
      if (!response.ok || !payload?.token) {
        onError(payload?.error ?? "Unable to revoke the PAT.");
        return;
      }
      onRevoked(payload.token);
      setConfirmingId(null);
    } catch {
      onError("Network error while revoking the PAT. PAT management requires a connection.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section aria-labelledby="pat-list-heading" className="space-y-3">
      <h2 id="pat-list-heading" className="text-lg font-semibold">
        Your PATs
      </h2>
      {tokens.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border bg-card p-5 text-sm text-muted-foreground">
          You have no PATs yet.
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {tokens.map((token) => (
            <li
              key={token.id}
              data-testid={`pat-row-${token.label}`}
              className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium break-all">{token.label}</span>
                  <span
                    data-testid="pat-status"
                    className={
                      token.status === "active"
                        ? "rounded-md bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground"
                        : "rounded-md bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive-text"
                    }
                  >
                    {STATUS_LABELS[token.status]}
                  </span>
                </div>
                <p className="font-mono text-xs break-words text-muted-foreground">
                  {token.scopes.join(" ")}
                </p>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                  <dt>Created</dt>
                  <dd suppressHydrationWarning>{formatDateTime(token.createdAt)}</dd>
                  <dt>Expires</dt>
                  <dd suppressHydrationWarning>{formatDateTime(token.expiresAt)}</dd>
                  <dt>Last used</dt>
                  <dd data-testid="pat-last-used" suppressHydrationWarning>
                    {token.lastUsedAt ? formatDateTime(token.lastUsedAt) : "Never"}
                  </dd>
                  {token.revokedAt ? (
                    <>
                      <dt>Revoked</dt>
                      <dd suppressHydrationWarning>{formatDateTime(token.revokedAt)}</dd>
                    </>
                  ) : null}
                </dl>
              </div>
              {token.status === "revoked" ? null : confirmingId === token.id ? (
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  <span className="text-xs text-muted-foreground">This cannot be undone.</span>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={busyId === token.id}
                    onClick={() => revoke(token)}
                  >
                    Revoke permanently
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busyId === token.id}
                    onClick={() => setConfirmingId(null)}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirmingId(token.id)}
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
