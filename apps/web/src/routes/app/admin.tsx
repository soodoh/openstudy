import { Button, ScrollRegion } from "@openstudy/ui";
import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { getHttpErrorStatus } from "../../lib/http-error";
import { type AdminPageData, getAdminPageData } from "../../server/auth-fns";
import type {
  AdminInvitationSummary,
  AdminUserSummary,
  RuntimeUserRole,
} from "../../server/runtime-registry";

export const Route = createFileRoute("/app/admin")({
  loader: async (): Promise<AdminPageData> => {
    try {
      const data = await getAdminPageData();
      if (data.status === "unauthenticated") {
        throw redirect({ to: "/sign-in" });
      }
      return data;
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) {
        return { status: "forbidden" };
      }
      throw error;
    }
  },
  component: InstanceAdminPage,
});

interface CreatedInvitationBanner {
  readonly email: string;
  readonly invitePath: string;
  readonly expiresAt: string;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function InstanceAdminPage() {
  const initialData = Route.useLoaderData();

  if (initialData.status !== "ok") {
    return (
      <section aria-labelledby="forbidden-heading" className="space-y-4">
        <div className="rounded-xl border border-border bg-card p-6">
          <span className="inline-block rounded-md bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground">
            403 Forbidden
          </span>
          <h1 id="forbidden-heading" className="mt-3 text-2xl font-semibold tracking-tight">
            Instance Admin access required
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Your User does not have permission to view or administer this OpenStudy Instance.
          </p>
          <div className="mt-5">
            <Link
              to="/app"
              className="inline-flex min-h-11 items-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Return to Decks
            </Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <AdminDashboard
      mode={initialData.mode}
      currentUserId={initialData.currentUserId}
      initialUsers={initialData.users}
      initialInvitations={initialData.invitations}
    />
  );
}

function AdminDashboard({
  mode,
  currentUserId,
  initialUsers,
  initialInvitations,
}: {
  readonly mode: "local" | "oidc";
  readonly currentUserId: string;
  readonly initialUsers: readonly AdminUserSummary[];
  readonly initialInvitations: readonly AdminInvitationSummary[];
}) {
  const router = useRouter();
  const [users, setUsers] = useState<readonly AdminUserSummary[]>(initialUsers);
  const [invitations, setInvitations] =
    useState<readonly AdminInvitationSummary[]>(initialInvitations);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [busyInvitationId, setBusyInvitationId] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteHours, setInviteHours] = useState("72");
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [createdInvite, setCreatedInvite] = useState<CreatedInvitationBanner | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activeAdminCount = users.filter(
    (item) => item.role === "admin" && item.status === "active",
  ).length;

  async function refreshInvitations() {
    if (mode !== "local") {
      return;
    }
    const response = await fetch("/api/admin/invitations", {
      credentials: "same-origin",
    });
    if (response.ok) {
      const data = (await response.json()) as { invitations: AdminInvitationSummary[] };
      setInvitations(data.invitations);
    }
  }

  async function handleRoleChange(target: AdminUserSummary, nextRole: RuntimeUserRole) {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyUserId(target.id);
    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(target.id)}/role`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ role: nextRole }),
      });
      const payload = (await response.json().catch(() => null)) as {
        user?: AdminUserSummary;
        error?: string;
      } | null;

      if (!response.ok || !payload?.user) {
        setErrorMessage(payload?.error ?? "Unable to update User role.");
        return;
      }

      const updatedUser = payload.user;
      setUsers((prev) => prev.map((item) => (item.id === updatedUser.id ? updatedUser : item)));
      setStatusMessage(
        updatedUser.role === "admin"
          ? `Promoted ${updatedUser.email} to Instance Admin.`
          : `Demoted ${updatedUser.email} to ordinary User.`,
      );

      if (updatedUser.id === currentUserId && updatedUser.role !== "admin") {
        await router.invalidate();
      }
    } catch {
      setErrorMessage("Network error while updating User role.");
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleStatusChange(target: AdminUserSummary, disabled: boolean) {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyUserId(target.id);
    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(target.id)}/status`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ disabled }),
      });
      const payload = (await response.json().catch(() => null)) as {
        user?: AdminUserSummary;
        error?: string;
      } | null;

      if (!response.ok || !payload?.user) {
        setErrorMessage(payload?.error ?? "Unable to update User status.");
        return;
      }

      const updatedUser = payload.user;
      setUsers((prev) => prev.map((item) => (item.id === updatedUser.id ? updatedUser : item)));
      setStatusMessage(
        disabled
          ? `Disabled ${updatedUser.email} and revoked all active sessions.`
          : `Re-enabled ${updatedUser.email}. They must sign in again to start a new session.`,
      );

      if (updatedUser.id === currentUserId && disabled) {
        await router.invalidate();
      }
    } catch {
      setErrorMessage("Network error while updating User status.");
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleCreateInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    setCreatedInvite(null);
    setCopiedInvite(false);
    setCreatingInvite(true);

    try {
      const parsedHours = Number.parseInt(inviteHours, 10);
      const response = await fetch("/api/admin/invitations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          email: inviteEmail.trim(),
          expiresInHours: Number.isFinite(parsedHours) ? parsedHours : 72,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        invitation?: CreatedInvitationBanner;
        error?: string;
      } | null;

      if (!response.ok || !payload?.invitation) {
        setErrorMessage(payload?.error ?? "Unable to generate invitation.");
        return;
      }

      setCreatedInvite(payload.invitation);
      setInviteEmail("");
      setStatusMessage(`Generated single-use invitation for ${payload.invitation.email}.`);
      await refreshInvitations();
    } catch {
      setErrorMessage("Network error while creating invitation.");
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleRevokeInvitation(invitation: AdminInvitationSummary) {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyInvitationId(invitation.id);

    try {
      const response = await fetch(
        `/api/admin/invitations/${encodeURIComponent(invitation.id)}/revoke`,
        {
          method: "POST",
          credentials: "same-origin",
        },
      );
      const payload = (await response.json().catch(() => null)) as {
        invitation?: AdminInvitationSummary;
        error?: string;
      } | null;

      if (!response.ok || !payload?.invitation) {
        setErrorMessage(payload?.error ?? "Unable to revoke invitation.");
        return;
      }

      const updated = payload.invitation;
      setInvitations((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setStatusMessage(`Revoked invitation for ${updated.email}.`);
    } catch {
      setErrorMessage("Network error while revoking invitation.");
    } finally {
      setBusyInvitationId(null);
    }
  }

  async function handleCopyInviteLink() {
    if (!createdInvite || typeof window === "undefined") {
      return;
    }
    const fullUrl = `${window.location.origin}${createdInvite.invitePath}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedInvite(true);
    } catch {
      setCopiedInvite(false);
    }
  }

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Instance Admin</h1>
          <span className="rounded-md bg-secondary px-2.5 py-0.5 text-xs font-medium text-secondary-foreground">
            {mode === "oidc" ? "OIDC mode" : "Local invite-only mode"}
          </span>
        </div>
        <p className="text-sm text-muted-foreground">
          Manage User access, roles, and local invitations. Admins have zero access to other
          Users&apos; Collections and cannot impersonate Users.
        </p>
      </header>

      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-card-foreground"
        >
          {statusMessage}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {errorMessage}
        </div>
      ) : null}

      {/* Users management */}
      <section aria-labelledby="admin-users-heading" className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="admin-users-heading" className="text-lg font-semibold">
            Users ({users.length})
          </h2>
          <p className="text-xs text-muted-foreground">
            Active Instance Admins: {activeAdminCount} (at least 1 active Admin is strictly
            protected)
          </p>
        </div>

        <ScrollRegion
          aria-labelledby="admin-users-heading"
          className="rounded-xl border border-border bg-card"
        >
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/60 text-xs font-medium text-muted-foreground uppercase">
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Identity</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {users.map((item) => {
                const isLastActiveAdmin =
                  item.role === "admin" && item.status === "active" && activeAdminCount <= 1;
                const isBusy = busyUserId === item.id;
                const isSelf = item.id === currentUserId;

                return (
                  <tr key={item.id} data-testid={`admin-user-row-${item.email}`}>
                    <td className="px-4 py-3 align-top">
                      <div className="font-medium text-card-foreground">
                        {item.name}
                        {isSelf ? (
                          <span className="ml-2 rounded-sm bg-secondary px-1.5 py-0.5 text-xs font-medium text-secondary-foreground">
                            You
                          </span>
                        ) : null}
                      </div>
                      <div className="text-xs text-muted-foreground">{item.email}</div>
                      <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                        {item.id}
                      </div>
                    </td>
                    <td className="px-4 py-3 align-top">
                      <span
                        data-testid={`user-role-${item.email}`}
                        className="inline-flex rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground"
                      >
                        {item.role === "admin" ? "Admin" : "User"}
                      </span>
                    </td>
                    <td className="px-4 py-3 align-top">
                      <span
                        data-testid={`user-status-${item.email}`}
                        className={
                          item.status === "active"
                            ? "inline-flex rounded-md bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground"
                            : "inline-flex rounded-md bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive-text"
                        }
                      >
                        {item.status === "active" ? "Active" : "Disabled"}
                      </span>
                    </td>
                    <td className="px-4 py-3 align-top text-xs text-muted-foreground uppercase">
                      {item.identityProvider}
                    </td>
                    <td className="px-4 py-3 align-top text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        {item.role === "admin" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isBusy || isLastActiveAdmin}
                            title={
                              isLastActiveAdmin
                                ? "Cannot demote the last active Instance Admin."
                                : undefined
                            }
                            onClick={() => handleRoleChange(item, "user")}
                          >
                            Demote
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => handleRoleChange(item, "admin")}
                          >
                            Promote to Admin
                          </Button>
                        )}

                        {item.status === "active" ? (
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            disabled={isBusy || isLastActiveAdmin}
                            title={
                              isLastActiveAdmin
                                ? "Cannot disable the last active Instance Admin."
                                : undefined
                            }
                            onClick={() => handleStatusChange(item, true)}
                          >
                            Disable
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => handleStatusChange(item, false)}
                          >
                            Re-enable
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollRegion>
      </section>

      {/* Invitations management */}
      <section aria-labelledby="admin-invitations-heading" className="space-y-4">
        <h2 id="admin-invitations-heading" className="text-lg font-semibold">
          Local Invitations
        </h2>

        {mode === "oidc" ? (
          <div className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
            This Instance uses OpenID Connect. Admission is managed at your identity provider; local
            invitations are unavailable in OIDC mode.
          </div>
        ) : (
          <div className="space-y-4">
            <form
              onSubmit={handleCreateInvitation}
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-end"
            >
              <div className="flex-1 space-y-1.5">
                <label htmlFor="admin-invite-email" className="block text-sm font-medium">
                  Invitee email
                </label>
                <input
                  id="admin-invite-email"
                  name="email"
                  type="email"
                  required
                  placeholder="learner@example.com"
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.target.value)}
                  className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>

              <div className="w-full space-y-1.5 sm:w-40">
                <label htmlFor="admin-invite-hours" className="block text-sm font-medium">
                  Expires (hours)
                </label>
                <input
                  id="admin-invite-hours"
                  name="expiresInHours"
                  type="number"
                  min={1}
                  max={168}
                  required
                  value={inviteHours}
                  onChange={(event) => setInviteHours(event.target.value)}
                  className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>

              <Button type="submit" className="min-h-11" disabled={creatingInvite}>
                {creatingInvite ? "Generating…" : "Generate invitation"}
              </Button>
            </form>

            {createdInvite ? (
              <div className="space-y-2 rounded-xl border border-border bg-card p-4">
                <p className="text-sm font-medium text-card-foreground">
                  Single-use invitation link for {createdInvite.email}
                </p>
                <p className="text-xs text-muted-foreground">
                  Share this link directly with the recipient. For security, the raw token is shown
                  only once and expires {formatDateTime(createdInvite.expiresAt)}.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    readOnly
                    aria-label="Generated invitation link"
                    data-testid="generated-invite-url"
                    value={
                      typeof window !== "undefined"
                        ? `${window.location.origin}${createdInvite.invitePath}`
                        : createdInvite.invitePath
                    }
                    className="min-h-11 flex-1 rounded-md border border-input bg-muted px-3 py-2 font-mono text-xs text-foreground"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    onClick={handleCopyInviteLink}
                  >
                    {copiedInvite ? "Copied" : "Copy link"}
                  </Button>
                </div>
              </div>
            ) : null}

            <ScrollRegion
              aria-labelledby="admin-invitations-heading"
              className="rounded-xl border border-border bg-card"
            >
              {invitations.length === 0 ? (
                <p className="p-5 text-sm text-muted-foreground">
                  No invitations have been generated yet.
                </p>
              ) : (
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/60 text-xs font-medium text-muted-foreground uppercase">
                      <th className="px-4 py-3">Email</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Expires</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {invitations.map((inv) => (
                      <tr key={inv.id} data-testid={`admin-invite-row-${inv.email}`}>
                        <td className="px-4 py-3 font-medium text-card-foreground">{inv.email}</td>
                        <td className="px-4 py-3">
                          <span
                            data-testid={`invite-status-${inv.email}`}
                            className="inline-flex rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground capitalize"
                          >
                            {inv.status}
                          </span>
                        </td>
                        <td
                          className="px-4 py-3 text-xs text-muted-foreground"
                          suppressHydrationWarning
                        >
                          {formatDateTime(inv.expiresAt)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {inv.status === "pending" ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busyInvitationId === inv.id}
                              onClick={() => handleRevokeInvitation(inv)}
                            >
                              Revoke
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </ScrollRegion>
          </div>
        )}
      </section>
    </div>
  );
}
