const workerPath = "/service-worker.js";

function waitForActivation(registration: ServiceWorkerRegistration): Promise<void> {
  const worker = registration.active ?? registration.installing ?? registration.waiting;
  if (!worker) return Promise.reject(new Error("Offline shell could not be installed."));
  return new Promise((resolve, reject) => {
    const check = () => {
      if (worker.state !== "activated" && worker.state !== "redundant") return;
      worker.removeEventListener("statechange", check);
      if (worker.state === "activated") resolve();
      else reject(new Error("Offline shell could not be installed."));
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
  if (!navigator.serviceWorker) throw new Error("This browser does not support offline setup.");
  const registration = await navigator.serviceWorker.register(workerPath, { type: "module" });
  await waitForActivation(registration);
  if (!(await isOfflineShellReady())) throw new Error("Offline shell did not finish downloading.");
}
