import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { type ManagedHttpsOpenStudyServer, startHttpsOpenStudyServer } from "./https-e2e-harness";

const fakeInstance = resolve(import.meta.dir, "fixtures/fake-instance.ts");

type Closable = { stop(force?: boolean): unknown };
const cleanups: (() => Promise<unknown> | unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

function occupyPort(): number {
  const holder: Closable & { port?: number } = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("taken", { status: 404 }),
  });
  cleanups.push(() => holder.stop(true));
  return holder.port ?? 0;
}

function freePort(): number {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = probe.port ?? 0;
  probe.stop(true);
  return port;
}

/** Hands out the queued ports in order, then fresh free ones; records every port it handed out. */
function portQueue(queued: number[]) {
  const handedOut: number[] = [];
  return {
    handedOut,
    queue: queued,
    allocatePort() {
      const port = queued.shift() ?? freePort();
      handedOut.push(port);
      return port;
    },
  };
}

async function start(
  instance: NonNullable<Parameters<typeof startHttpsOpenStudyServer>[0]["instance"]>,
): Promise<ManagedHttpsOpenStudyServer> {
  const server = await startHttpsOpenStudyServer({
    mode: "local",
    instance: { entrypoint: fakeInstance, ...instance },
  });
  cleanups.push(() => server.stop());
  return server;
}

async function readyStatus(server: ManagedHttpsOpenStudyServer): Promise<number> {
  const response = await fetch(`${server.origin}/health/ready`, {
    // The harness serves a self-signed certificate.
    tls: { rejectUnauthorized: false },
  });
  return response.status;
}

describe("startHttpsOpenStudyServer internal port", () => {
  test("retries on another port when the first one is taken before the Instance binds it", async () => {
    const ports = portQueue([occupyPort()]);

    const server = await start({ allocatePort: ports.allocatePort });

    expect(ports.handedOut).toHaveLength(2);
    expect(await readyStatus(server)).toBe(200);
  });

  test("restart() recovers when its port was taken while the Instance was stopped", async () => {
    const ports = portQueue([]);
    const server = await start({ allocatePort: ports.allocatePort });
    const origin = server.origin;
    const spkiHash = server.tlsSpkiHash;

    await server.restart(() => {
      ports.queue.push(occupyPort());
    });

    expect(ports.handedOut).toHaveLength(3);
    expect(server.origin).toBe(origin);
    expect(server.tlsSpkiHash).toBe(spkiHash);
    expect(await readyStatus(server)).toBe(200);
  });

  test("proxy forwards to the port the retried Instance holds", async () => {
    const taken = occupyPort();
    const ports = portQueue([taken]);
    const server = await start({ allocatePort: ports.allocatePort });

    const response = await fetch(`${server.origin}/`, { tls: { rejectUnauthorized: false } });

    expect(await response.text()).toBe(`port ${ports.handedOut[1]}`);
  });

  test("gives up after a bounded number of EADDRINUSE attempts", async () => {
    const taken = occupyPort();
    let attempts = 0;

    await expect(
      startHttpsOpenStudyServer({
        mode: "local",
        instance: {
          entrypoint: fakeInstance,
          maxPortAttempts: 2,
          allocatePort() {
            attempts += 1;
            return taken;
          },
        },
      }),
    ).rejects.toThrow(/after 2 attempts/);
    expect(attempts).toBe(2);
  });

  test("fails at once with the child's stderr on any other startup failure", async () => {
    let attempts = 0;
    const startedAt = Date.now();

    await expect(
      startHttpsOpenStudyServer({
        mode: "local",
        instance: {
          entrypoint: fakeInstance,
          env: { FAKE_INSTANCE_FAILURE: "bad env: OPENSTUDY_ORIGIN is invalid" },
          allocatePort() {
            attempts += 1;
            return freePort();
          },
        },
      }),
    ).rejects.toThrow(/exited before it was ready[\s\S]*bad env: OPENSTUDY_ORIGIN is invalid/);

    expect(attempts).toBe(1);
    // Well below the 15 s readiness timeout: the harness notices the child exited.
    expect(Date.now() - startedAt).toBeLessThan(10_000);
  });
});
