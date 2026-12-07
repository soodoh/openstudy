/**
 * Public API (`/api/v1`) personal access token scopes.
 *
 * Scopes are explicit Collection-wide `<resource>:<action>` grants. `write` and
 * `delete` each imply `read` on the same resource only; `write` does not imply
 * `delete`, and nothing expands across resources or via wildcards. PAT
 * management and every `/api/v1` endpoint check scopes through this module.
 */

export const API_RESOURCES = [
  "decks",
  "notes",
  "cards",
  "note-types",
  "deck-presets",
  "media",
] as const;
export type ApiResource = (typeof API_RESOURCES)[number];

export const API_ACTIONS = ["read", "write", "delete"] as const;
export type ApiAction = (typeof API_ACTIONS)[number];

export type ApiScope = `${ApiResource}:${ApiAction}`;

/** Actions each resource supports per the `/api/v1` endpoint table. */
export const API_RESOURCE_ACTIONS: Readonly<Record<ApiResource, readonly ApiAction[]>> = {
  decks: ["read", "write", "delete"],
  notes: ["read", "write", "delete"],
  cards: ["read", "write", "delete"],
  "note-types": ["read"],
  "deck-presets": ["read"],
  media: ["read", "write", "delete"],
};

/** Every grantable scope in canonical (resource, then action) order. */
export const API_SCOPES: readonly ApiScope[] = API_RESOURCES.flatMap((resource) =>
  API_RESOURCE_ACTIONS[resource].map((action): ApiScope => `${resource}:${action}`),
);

const SCOPE_ORDER = new Map<string, number>(API_SCOPES.map((scope, index) => [scope, index]));

export function isApiScope(value: unknown): value is ApiScope {
  return typeof value === "string" && SCOPE_ORDER.has(value);
}

export type ParseApiScopesResult =
  | { readonly ok: true; readonly scopes: readonly ApiScope[] }
  | { readonly ok: false; readonly error: string };

/** Validates a requested scope list, de-duplicating and sorting it canonically. */
export function parseApiScopes(value: unknown): ParseApiScopesResult {
  if (!Array.isArray(value)) {
    return { ok: false, error: "Scopes must be an array of strings." };
  }
  const scopes = new Set<ApiScope>();
  for (const entry of value) {
    if (typeof entry !== "string") {
      return { ok: false, error: "Scopes must be an array of strings." };
    }
    if (!isApiScope(entry)) {
      return { ok: false, error: `Unsupported scope: ${entry}.` };
    }
    scopes.add(entry);
  }
  if (scopes.size === 0) {
    return { ok: false, error: "Select at least one scope." };
  }
  return {
    ok: true,
    scopes: [...scopes].sort((a, b) => (SCOPE_ORDER.get(a) ?? 0) - (SCOPE_ORDER.get(b) ?? 0)),
  };
}

function splitScope(scope: ApiScope): readonly [ApiResource, ApiAction] {
  const separator = scope.lastIndexOf(":");
  return [scope.slice(0, separator) as ApiResource, scope.slice(separator + 1) as ApiAction];
}

/** Whether `granted` authorizes `required` under the same-resource implication rules. */
export function grantsApiScope(granted: Iterable<ApiScope>, required: ApiScope): boolean {
  const [requiredResource, requiredAction] = splitScope(required);
  for (const scope of granted) {
    if (scope === required) return true;
    if (requiredAction === "read") {
      const [resource] = splitScope(scope);
      if (resource === requiredResource) return true;
    }
  }
  return false;
}

/** Required scopes that `granted` does not authorize, in the order requested. */
export function missingApiScopes(
  granted: Iterable<ApiScope>,
  required: readonly ApiScope[],
): ApiScope[] {
  const grantedScopes = [...granted];
  return required.filter((scope) => !grantsApiScope(grantedScopes, scope));
}
