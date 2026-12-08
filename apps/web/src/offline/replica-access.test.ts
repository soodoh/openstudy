import { describe, expect, test } from "bun:test";
import { OFFLINE_NOTE_CHANGE_VERSION } from "@openstudy/domain";
import { grantCookies, memoryReplicaHost, seedReadyReplica, testGrant } from "./memory-replica";
import { fixtureSnapshot, PENDING_FIXTURES } from "./pending-fixtures";
import { createReplicaAccess, type OfflineReplicaView } from "./replica-access";
import { type ReplicaStore, replicaStore } from "./replica-store";
import type { OfflineSyncLedger } from "./sync-ledger";

const userId = fixtureSnapshot.collection.userId;
const ledgerKey = [userId, "pending-note-edit"];
const change = PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION];
const quota = () => new DOMException("Storage is full.", "QuotaExceededError");
const png = (bytes: number) => new Blob([new Uint8Array(bytes)], { type: "image/png" });

/** Queues the fixture Note change, the write every test below attempts. */
function queueChange(store: ReplicaStore, { sync }: OfflineReplicaView) {
  store.putLedger(sync, { ...sync, pending: [...sync.pending, change] });
  return "written";
}

async function setup(options: Parameters<typeof seedReadyReplica>[3] = {}) {
  const host = memoryReplicaHost();
  const seeded = await seedReadyReplica(host, fixtureSnapshot, undefined, options);
  return { host, access: createReplicaAccess(host), ...seeded };
}

function savedLedger(host: ReturnType<typeof memoryReplicaHost>) {
  return host.memory.peek(ledgerKey) as OfflineSyncLedger;
}

describe("the ready gate", () => {
  test("opens the current grant's ready replica", async () => {
    const { access, generation, host } = await setup();
    const view = await access.ready("readonly", (_store, view) => view);
    expect(view).toMatchObject({
      generation,
      replicaId: generation,
      grant: host.grant,
      writesAllowed: true,
      snapshot: fixtureSnapshot,
      sync: { pending: [], verified: [] },
    });
  });

  test.each([
    ["the cookie grant changed", (host: Host) => (host.cookieJar = grantCookies(testGrant()))],
    [
      "the User signed out on this device",
      (host: Host) => (host.cookieJar = grantCookies(host.grant, { signedOut: true })),
    ],
    [
      "the grant is locked",
      (host: Host) => (host.cookieJar = grantCookies(host.grant, { locked: true })),
    ],
    ["the origin is different", (host: Host) => (host.location = "https://elsewhere.test")],
  ])("refuses when %s", async (_name, change) => {
    const { access, host } = await setup();
    change(host);
    let ran = false;
    expect(
      await access.ready("readwrite", () => {
        ran = true;
      }),
    ).toBeNull();
    expect(ran).toBe(false);
  });

  test("refuses an old snapshot version and a slot still seeding", async () => {
    const old = memoryReplicaHost();
    await seedReadyReplica(old, { ...fixtureSnapshot, version: 0 as 1 });
    expect(await createReplicaAccess(old).ready("readonly", () => true)).toBeNull();
    const seeding = memoryReplicaHost();
    await seedReadyReplica(seeding, fixtureSnapshot, undefined, { state: "seeding" });
    expect(await createReplicaAccess(seeding).ready("readonly", () => true)).toBeNull();
  });

  test("allows writes only with Web Locks and a writable download", async () => {
    const { access, host } = await setup();
    host.locks = false;
    expect(await access.ready("readonly", (_store, view) => view.writesAllowed)).toBe(false);
    const readOnly = await setup({ writesAllowed: false });
    expect(await readOnly.access.ready("readonly", (_s, view) => view.writesAllowed)).toBe(false);
  });
});

describe("a failed write", () => {
  test("a synchronous throw rejects with that error, not the abort error, and keeps nothing", async () => {
    const { access, host } = await setup();
    const thrown = new Error("planner bug");
    await expect(
      access.ready("readwrite", (store, view) => {
        queueChange(store, view);
        throw thrown;
      }),
    ).rejects.toBe(thrown);
    expect(savedLedger(host).pending).toEqual([]);
  });

  test("a quota error with downloaded copies reclaims them and retries once", async () => {
    const { access, host } = await setup({
      downloadedCopies: new Map([["copy", png(8)]]),
      pendingMedia: new Map([["attached", png(4)]]),
    });
    host.memory.failPut((key) => key[1] === "pending-note-edit", quota());
    let attempts = 0;
    const result = await access.ready("readwrite", (store, view) => {
      attempts++;
      return queueChange(store, view);
    });
    expect(result).toBe("written");
    expect(attempts).toBe(2);
    expect(host.notified.downloadedMedia).toBe(1);
    expect(savedLedger(host).pending).toEqual([change]);
    expect(host.memory.peek([userId, "downloaded-media", "copy"])).toBeUndefined();
    expect(host.memory.peek([userId, "downloaded-media"])).toMatchObject({ copies: new Map() });
    // Bytes attached on this device are never reclaimed.
    expect(host.memory.peek([userId, "pending-media", "attached"])).toBeInstanceOf(Blob);
  });

  test("a quota error at commit retries the same way", async () => {
    const { access, host } = await setup({ downloadedCopies: new Map([["copy", png(8)]]) });
    host.memory.failNextCommit(quota());
    expect(await access.ready("readwrite", queueChange)).toBe("written");
    expect(savedLedger(host).pending).toEqual([change]);
  });

  test("without downloaded copies a quota error rejects and keeps nothing", async () => {
    const { access, host } = await setup();
    const error = quota();
    host.memory.failPut((key) => key[1] === "pending-note-edit", error);
    await expect(access.ready("readwrite", queueChange)).rejects.toBe(error);
    expect(savedLedger(host).pending).toEqual([]);
    expect(host.notified.downloadedMedia).toBe(0);
  });

  test("a second quota error rejects", async () => {
    const { access, host } = await setup({ downloadedCopies: new Map([["copy", png(8)]]) });
    const error = quota();
    host.memory.failPut((key) => key[1] === "pending-note-edit", error, 2);
    await expect(access.ready("readwrite", queueChange)).rejects.toBe(error);
    expect(savedLedger(host).pending).toEqual([]);
  });

  test("the retry writes nothing once the replica's generation changed", async () => {
    const { access, host } = await setup({ downloadedCopies: new Map([["copy", png(8)]]) });
    host.memory.failPut((key) => key[1] === "pending-note-edit", quota());
    host.onDownloadedMediaNotified = () =>
      void host.database.transact("readwrite", (records) => {
        const store = replicaStore(records, userId);
        store.getActive((active) => {
          if (active) store.putActive({ ...active, generation: "refreshed" });
        });
      });
    let attempts = 0;
    expect(
      await access.ready("readwrite", (store, view) => {
        attempts++;
        return queueChange(store, view);
      }),
    ).toBeNull();
    expect(attempts).toBe(1);
    expect(savedLedger(host).pending).toEqual([]);
  });

  test("a read never retries", async () => {
    const { access, host } = await setup({ downloadedCopies: new Map([["copy", png(8)]]) });
    const error = quota();
    let attempts = 0;
    await expect(
      access.ready("readonly", () => {
        attempts++;
        throw error;
      }),
    ).rejects.toBe(error);
    expect(attempts).toBe(1);
    expect(host.memory.peek([userId, "downloaded-media", "copy"])).toBeInstanceOf(Blob);
  });
});

type Host = ReturnType<typeof memoryReplicaHost>;
