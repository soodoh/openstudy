import { type OfflineGrantOwner, readOfflineGrant } from "./identity";
import { notifyReplicaChanged } from "./replica";

export type OfflineSessionStatus = "active" | "expired" | "unreachable" | "unavailable";

export function permitsOfflineSync(
  online: boolean,
  status: OfflineSessionStatus | undefined,
): boolean {
  return online && status === "active";
}

export async function checkOfflineSession({
  grant,
  userId,
}: OfflineGrantOwner): Promise<OfflineSessionStatus> {
  if (grant !== readOfflineGrant()) return "unavailable";
  if (!navigator.onLine) return "unreachable";
  try {
    const response = await fetch("/api/session", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (grant !== readOfflineGrant()) {
      notifyReplicaChanged();
      return "unavailable";
    }
    if (response.status === 401) return "expired";
    if (!response.ok) return "unreachable";
    const body = (await response.json()) as { readonly user?: { readonly id?: string } };
    return body.user?.id === userId && grant === readOfflineGrant() ? "active" : "unavailable";
  } catch {
    return "unreachable";
  }
}
