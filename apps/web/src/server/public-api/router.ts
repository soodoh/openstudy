import type { PublicApiMethod, PublicApiOperation } from "./operation";

export type PublicApiRouteMatch =
  | {
      readonly kind: "matched";
      readonly operation: PublicApiOperation;
      readonly params: Readonly<Record<string, string>>;
    }
  | { readonly kind: "method_not_allowed"; readonly allow: readonly PublicApiMethod[] }
  | { readonly kind: "not_found" };

type Segment = { readonly literal: string } | { readonly param: string };

interface CompiledRoute {
  readonly segments: readonly Segment[];
  readonly operations: Map<string, PublicApiOperation>;
}

function compileTemplate(path: string): Segment[] {
  return path
    .split("/")
    .slice(1)
    .map((part) => {
      const param = /^\{([A-Za-z][A-Za-z0-9]*)\}$/.exec(part)?.[1];
      return param ? { param } : { literal: part };
    });
}

function matchSegments(
  segments: readonly Segment[],
  parts: readonly string[],
): Record<string, string> | null {
  if (segments.length !== parts.length) return null;
  const params: Record<string, string> = {};
  for (const [index, segment] of segments.entries()) {
    const part = parts[index] ?? "";
    if ("literal" in segment) {
      if (segment.literal !== part) return null;
      continue;
    }
    if (part === "") return null;
    try {
      params[segment.param] = decodeURIComponent(part);
    } catch {
      return null;
    }
  }
  return params;
}

/** Matches `/api/v1`-relative paths against operation path templates. */
export function createPublicApiRouter(operations: readonly PublicApiOperation[]) {
  const routes = new Map<string, CompiledRoute>();
  for (const operation of operations) {
    const route = routes.get(operation.path) ?? {
      segments: compileTemplate(operation.path),
      operations: new Map<string, PublicApiOperation>(),
    };
    if (route.operations.has(operation.method)) {
      throw new Error(`Duplicate public API operation: ${operation.method} ${operation.path}`);
    }
    route.operations.set(operation.method, operation);
    routes.set(operation.path, route);
  }

  return {
    match(method: string, path: string): PublicApiRouteMatch {
      const parts = path.split("/").slice(1);
      for (const route of routes.values()) {
        const params = matchSegments(route.segments, parts);
        if (!params) continue;
        const operation = route.operations.get(method);
        if (operation) return { kind: "matched", operation, params };
        return {
          kind: "method_not_allowed",
          allow: [...route.operations.keys()] as PublicApiMethod[],
        };
      }
      return { kind: "not_found" };
    },
  };
}
