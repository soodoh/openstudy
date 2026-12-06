/// <reference lib="webworker" />

const worker = self as unknown as ServiceWorkerGlobalScope;
const cachePrefix = "openstudy-app-";

export function installOfflineWorker(
  build: string,
  shell: string,
  paths: readonly string[],
  offlineShellQuery: string,
): void {
  const name = cachePrefix + build;
  const assets = new Set(paths.map((path) => new URL(path, worker.location.origin).href));

  worker.addEventListener("install", (event) => {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(name);
        // No credentials or redirects; this allowlist is generated solely from build artifacts.
        await cache.addAll(
          [...assets].map(
            (url) =>
              new Request(url, {
                cache: "reload",
                credentials: "omit",
                redirect: "error",
              }),
          ),
        );
        await worker.skipWaiting();
      })(),
    );
  });

  worker.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.startsWith(cachePrefix) && key !== name)
            .map((key) => caches.delete(key)),
        );
        await worker.clients.claim();
      })(),
    );
  });

  worker.addEventListener("message", (event) => {
    const port = event.ports[0];
    if (event.data !== "offline-shell-status" || !port) return;
    event.waitUntil(
      (async () => {
        const cached = new Set((await (await caches.open(name)).keys()).map((key) => key.url));
        port.postMessage([...assets].every((asset) => cached.has(asset)));
      })().catch(() => port.postMessage(false)),
    );
  });

  worker.addEventListener("fetch", (event) => {
    const { request } = event;
    if (request.method !== "GET") return;
    const url = new URL(request.url);
    if (url.origin !== worker.location.origin) return;

    if (
      request.mode === "navigate" &&
      (url.pathname === "/" ||
        url.pathname === "/sign-out" ||
        url.pathname === "/app" ||
        url.pathname.startsWith("/app/"))
    ) {
      event.respondWith(
        (async () => {
          if (!url.searchParams.has(offlineShellQuery) && worker.navigator.onLine) {
            try {
              return await fetch(request);
            } catch {
              // Fall back only when the network fails, never on an HTTP auth or application error.
            }
          }
          return (await caches.match(shell, { cacheName: name })) ?? Response.error();
        })(),
      );
    } else if (assets.has(url.href)) {
      event.respondWith(
        (async () => (await caches.match(request, { cacheName: name })) ?? fetch(request))(),
      );
    }
  });
}
