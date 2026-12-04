import type { ReadinessProbeTarget } from "./runtime-registry";

const NO_STORE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

export function handleLivenessProbe(method: string = "GET"): Response {
  const body = method.toUpperCase() === "HEAD" ? null : JSON.stringify({ status: "ok" });
  return new Response(body, {
    status: 200,
    headers: NO_STORE_HEADERS,
  });
}

export function handleReadinessProbe(
  runtime: ReadinessProbeTarget,
  method: string = "GET",
): Response {
  const { ready } = runtime.checkReadiness();
  const isHead = method.toUpperCase() === "HEAD";

  if (ready) {
    return new Response(isHead ? null : JSON.stringify({ status: "ok" }), {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  }

  return new Response(isHead ? null : JSON.stringify({ status: "unavailable" }), {
    status: 503,
    headers: NO_STORE_HEADERS,
  });
}
