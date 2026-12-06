import { OfflineSetupError } from "./setup-error";

const workerPath = "/service-worker.js";

function waitForActivation(registration: ServiceWorkerRegistration): Promise<void> {
  const worker = registration.active ?? registration.installing ?? registration.waiting;
  if (!worker) return Promise.reject(new OfflineSetupError("precache"));
  return new Promise((resolve, reject) => {
    const check = () => {
      if (worker.state !== "activated" && worker.state !== "redundant") return;
      worker.removeEventListener("statechange", check);
      if (worker.state === "activated") resolve();
      else reject(new OfflineSetupError("precache"));
    };
    worker.addEventListener("statechange", check);
    check();
  });
}

export function isOfflineShellReady(): Promise<boolean> {
  const worker = navigator.serviceWorker?.controller;
  if (!worker || new URL(worker.scriptURL).pathname !== workerPath) return Promise.resolve(false);

  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (ready: boolean) => {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(ready);
    };
    const timeout = setTimeout(() => finish(false), 5_000);
    channel.port1.onmessage = ({ data }) => finish(data === true);
    worker.postMessage("offline-shell-status", [channel.port2]);
  });
}

export async function prepareOfflineShell(): Promise<void> {
  const registration = await navigator.serviceWorker
    ?.register(workerPath, { type: "module" })
    .catch(() => null);
  if (!registration) throw new OfflineSetupError("registration");
  await waitForActivation(registration);
  if (!(await isOfflineShellReady().catch(() => false))) throw new OfflineSetupError("precache");
}
