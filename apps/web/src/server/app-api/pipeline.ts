import { jsonNoStore } from "../route-helpers";
import { getGlobalInstanceRuntime } from "../runtime-registry";
import {
  type AppApiCaller,
  type AppApiGate,
  type AppApiOperation,
  AppApiRejection,
  createAppApiRequest,
} from "./operation";

const BEARER_REFUSED =
  "This endpoint requires a signed-in browser session; Bearer credentials are not accepted.";

/**
 * Admits the caller `gate` names. Not ready answers 503 before the origin (403) or session (401)
 * is checked: offline sync keeps Pending Changes queued on 503, but not on 403. A
 * `browser_session` gate refuses any `Authorization` header (a PAT Bearer) before all of that.
 */
async function admitCaller(
  gate: AppApiGate,
  request: Request,
  verifyOrigin: boolean,
): Promise<AppApiCaller<AppApiGate> | Response> {
  const runtime = getGlobalInstanceRuntime();
  if (gate === "none") return { runtime };
  if (gate === "browser_session" && request.headers.has("authorization")) {
    return jsonNoStore({ error: BEARER_REFUSED }, 401);
  }
  const admission = await runtime.admit(request.headers, { verifyOrigin });
  switch (admission.status) {
    case "not_ready":
      return jsonNoStore({ error: "Instance not ready" }, 503);
    case "cross_origin":
      return jsonNoStore({ error: "Cross-origin request rejected." }, 403);
    case "unauthenticated":
      return jsonNoStore({ error: "unauthorized" }, 401);
    case "admitted": {
      const { session, collection, account, admin } = admission;
      if (gate === "admin" && session.user.role !== "admin") {
        return jsonNoStore({ error: "forbidden" }, 403);
      }
      return { runtime, session, collection, account, admin };
    }
  }
}

/**
 * Runs one operation: gate, then `guard`, then `parse` (an `AppApiRejection` answers its own
 * status and body), then the operation's work and response. Any other exception propagates, as
 * it would from a route handler.
 */
export async function runAppApiOperation(
  op: AppApiOperation,
  request: Request,
  params: Readonly<Record<string, string>>,
): Promise<Response> {
  const caller = await admitCaller(op.gate, request, op.verifyOrigin);
  if (caller instanceof Response) return caller;
  const refused = op.guard?.(caller, request);
  if (refused) return refused;
  try {
    return await op.serve(caller, createAppApiRequest(request, params));
  } catch (error) {
    if (error instanceof AppApiRejection) return jsonNoStore(error.body, error.status);
    throw error;
  }
}
