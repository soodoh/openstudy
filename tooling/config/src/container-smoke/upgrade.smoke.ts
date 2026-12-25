// Adjacent-release upgrade test (#134) and fresh-instance seed test (#313): the latest
// published release and the image built from this commit take turns on one data volume through
// the reference `deploy/compose.yaml`, and a fresh volume running this build runs the same seed
// flow. Needs Docker; run it with `bun run smoke:upgrade` (set OPENSTUDY_SMOKE_IMAGE to skip
// the build).

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Deployment, ensureSmokeImage, migrationsApplied, SMOKE_ORIGIN } from "./deployment";
import { imageReference, PREVIOUS_RELEASE } from "./previous-release";

const previousImage = imageReference(PREVIOUS_RELEASE);
const OFFLINE_SYNC_USER_HEADER = "x-openstudy-offline-sync-user";
const ADMIN_EMAIL = "upgrade-admin@example.test";
const ADMIN_PASSWORD = "upgrade-smoke-password-0001";

interface Receipt {
  readonly operationId: string;
  readonly resultingRevision: number;
  readonly replayed: boolean;
}

interface Cursor {
  readonly collectionId: string;
  readonly revision: number;
  readonly syncEpoch: string;
}

/** Talks to the app port directly as a browser on the canonical origin, or as a PAT client. */
class Client {
  cookie = "";
  constructor(readonly deployment: Deployment) {}

  async request(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { origin: SMOKE_ORIGIN, ...init.headers };
    if (this.cookie && !headers.authorization) headers.cookie = this.cookie;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    return this.deployment.request(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: "manual",
    });
  }

  async json<T>(
    path: string,
    init?: Parameters<Client["request"]>[1],
    ...statuses: number[]
  ): Promise<T> {
    const response = await this.request(path, init);
    const text = await response.text();
    const status = statuses.length ? statuses : [200];
    if (!status.includes(response.status)) {
      throw new Error(`${path}: expected ${status}, got ${response.status}: ${text}`);
    }
    return JSON.parse(text) as T;
  }
}

let currentImage = "";
const deployments: Deployment[] = [];

async function deploy(image: string): Promise<Deployment> {
  const deployment = await Deployment.create({ image });
  deployments.push(deployment);
  return deployment;
}

/**
 * Starts a fresh deployment and seeds a local Admin with a session, time zone choice, PAT,
 * Notes, Reviews, and an offline edit pushed against a replica checkpoint.
 */
async function seedVolume(deployment: Deployment) {
  const browser = new Client(deployment);
  await deployment.up();
  await deployment.waitForProbe("/health/ready", 120_000);
  await deployment.exec(
    ["bun", "run", "admin", "create-local-admin", "--email", ADMIN_EMAIL, "--password-stdin"],
    undefined,
    { stdin: `${ADMIN_PASSWORD}\n` },
  );
  const signIn = await browser.request("/api/auth/sign-in/email", {
    body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(signIn.status).toBe(200);
  browser.cookie = signIn.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0]?.trim())
    .join("; ");
  const { user } = await browser.json<{ user: { id: string } }>("/api/session");
  // Complete the first-sign-in time zone choice required before recording Reviews (since 0.3.18).
  await browser.json("/api/collection/preferences", {
    method: "PATCH",
    body: { timezone: "UTC", operationId: crypto.randomUUID() },
  });

  const { secret } = await browser.json<{ secret: string }>(
    "/api/personal-access-tokens",
    { body: { label: "upgrade", scopes: ["decks:read", "notes:write", "note-types:read"] } },
    201,
  );
  const pat = { authorization: `Bearer ${secret}` };
  const decks = await browser.json<{ items: { id: string }[] }>("/api/v1/decks", {
    headers: pat,
  });
  const deckId = decks.items[0]?.id ?? "";
  const noteTypes = await browser.json<{ items: { id: string; name: string }[] }>(
    "/api/v1/note-types",
    { headers: pat },
  );
  const basic = noteTypes.items.find(({ name }) => name === "Basic");
  if (!basic) throw new Error("No Basic Note Type");
  const notes: { id: string }[] = [];
  for (const front of ["First question", "Second question", "Third question"]) {
    notes.push(
      await browser.json(
        "/api/v1/notes",
        {
          body: {
            homeDeckId: deckId,
            noteTypeId: basic.id,
            fields: { Front: front, Back: "Answer" },
          },
          headers: pat,
        },
        201,
      ),
    );
  }
  const editedNoteId = notes[2]?.id;
  if (!editedNoteId) throw new Error("Expected three seeded Notes");

  /** Rates the next Card in the Deck, as the online study screen does. */
  const rateNextCard = async () => {
    const { session } = await browser.json<{ session: { card: { cardId: string } | null } }>(
      `/api/study/session?deckId=${deckId}`,
    );
    if (!session.card) throw new Error("Nothing to study");
    const body = { deckId, cardId: session.card.cardId, rating: 3, durationMs: 1_000 };
    await browser.json("/api/study/rate", { body }, 201);
    return session.card.cardId;
  };
  await rateNextCard();

  // The replica's checkpoint: the canonical snapshot it downloaded.
  const snapshot = await browser.json<{ cursor: Cursor }>("/api/collection/snapshot");
  const checkpoint = snapshot.cursor;

  // More Reviews after the checkpoint, and an offline edit pushed at it whose response the
  // replica never saw, so it sends the edit again after the upgrade.
  const ratedAfterCheckpoint = await rateNextCard();
  const offlineEdit = {
    operationId: crypto.randomUUID(),
    collectionId: checkpoint.collectionId,
    baseRevision: checkpoint.revision,
    syncEpoch: checkpoint.syncEpoch,
    version: 2,
    command: {
      type: "note.offline_change",
      payload: {
        id: editedNoteId,
        change: { kind: "field", fieldName: "Back", before: "Answer", value: "Edited offline" },
        dependsOn: [],
        resolution: false,
      },
    },
  };
  const syncHeaders = { [OFFLINE_SYNC_USER_HEADER]: user.id };
  const push = async () =>
    (
      await browser.json<{ receipt: Receipt }>("/api/collection/sync", {
        body: offlineEdit,
        headers: syncHeaders,
      })
    ).receipt;
  const editReceipt = await push();
  expect(editReceipt.replayed).toBe(false);
  const seededSnapshot = await browser.json<{ cursor: Cursor }>("/api/collection/snapshot");

  return {
    browser,
    user,
    pat,
    checkpoint,
    editedNoteId,
    ratedAfterCheckpoint,
    editReceipt,
    push,
    seededCursor: seededSnapshot.cursor,
  };
}

beforeAll(async () => {
  currentImage = await ensureSmokeImage();
});

afterEach(async () => {
  for (const deployment of deployments.splice(0)) {
    await deployment.down();
  }
});

describe(`adjacent-release upgrade from ${PREVIOUS_RELEASE.tag}`, () => {
  test("carries sessions, PATs, and replicas onto this build, and the previous image refuses a volume this build migrated", async () => {
    const deployment = await deploy(previousImage);

    // --- The previous release: seed a User with a session, a PAT, Reviews, and a replica. ---
    const {
      browser,
      user,
      pat,
      checkpoint,
      editedNoteId,
      ratedAfterCheckpoint,
      editReceipt,
      push,
      seededCursor,
    } = await seedVolume(deployment);

    expect(await deployment.stop()).toBe(0);

    // --- The current build on the same volume. ---
    await deployment.up({ image: currentImage, forceRecreate: true });
    await deployment.waitForProbe("/health/ready", 120_000);
    const migrated = migrationsApplied(await deployment.logs()) > 0;

    expect((await browser.json<{ user: { id: string } }>("/api/session")).user.id).toBe(user.id);
    expect((await browser.request("/api/v1/decks", { headers: pat })).status).toBe(200);

    const pullFromCheckpoint = new URLSearchParams({
      collectionId: checkpoint.collectionId,
      revision: String(checkpoint.revision),
      syncEpoch: checkpoint.syncEpoch,
      version: "2",
    });
    const pull = await browser.json<{
      kind: string;
      cursor?: Cursor;
      notes?: { upserts: { id: string }[] };
      cards?: { upserts: { id: string }[] };
    }>(`/api/collection/sync?${pullFromCheckpoint}`);
    expect(pull.kind).toBe("changes");
    expect(pull.cursor).toEqual(seededCursor);
    expect(pull.notes?.upserts.map(({ id }) => id)).toContain(editedNoteId);
    expect(pull.cards?.upserts.map(({ id }) => id)).toContain(ratedAfterCheckpoint);

    // The replay answers with the original receipt and changes nothing.
    expect(await push()).toEqual({ ...editReceipt, replayed: true });
    expect((await browser.json<{ cursor: Cursor }>("/api/collection/snapshot")).cursor).toEqual(
      seededCursor,
    );

    expect(await deployment.stop()).toBe(0);

    // A release with no new migration leaves a volume the previous image can still serve.
    if (!migrated) return;

    // --- The previous image refuses the migrated volume. ---
    const downgrade = await deployment.run([], { image: previousImage });
    const output = `${downgrade.stdout}${downgrade.stderr}`;
    expect(downgrade.exitCode).toBe(1);
    expect(output).toContain("[openstudy] Startup aborted (fail-closed)");
    expect(output).toMatch(
      /Database (PRAGMA user_version|schema_version) \(\d+\) is newer than this OpenStudy build supports \(\d+\)\. Refusing to start; restore a pre-upgrade backup or run a newer OpenStudy image\./,
    );
    expect(output).not.toContain("Instance ready");
  });
});

describe("fresh instance seed flow", () => {
  test("seeds a fresh volume running this build", async () => {
    const deployment = await deploy(currentImage);
    await seedVolume(deployment);
  });
});
