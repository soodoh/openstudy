import { describe, expect, test } from "bun:test";
import {
  type DomainCommandErrorCode,
  type DomainCommandReceipt,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
} from "@openstudy/domain";
import {
  collectionId,
  noteResolution,
  PENDING_FIXTURES,
  pendingFixtures,
  receiptFor,
  syncEpoch,
} from "./pending-fixtures";
import { type UploadPort, uploadPendingChange } from "./pending-upload";
import type { OfflinePendingChange, OfflineSyncLedger, PendingChangeProblem } from "./sync-ledger";

// The upload status contract (docs/web-runtime/offline-pending-changes.md):
// which Instance answers hold a Pending Change in Sync Hub, which leave it queued for retry,
// and what each hold says.

type Effect =
  | { readonly hold: PendingChangeProblem }
  | { readonly pull: DomainCommandReceipt | undefined }
  | { readonly stillBlocked: string };

interface Answer {
  readonly status: number;
  readonly body?: unknown;
}

interface Run {
  readonly result: boolean;
  readonly effects: readonly Effect[];
  readonly bodyRead: boolean;
  readonly sent: readonly unknown[];
}

const prerequisite = PENDING_FIXTURES[OFFLINE_RATING_VERSION];

async function upload(
  entry: OfflinePendingChange,
  answer: Answer,
  options: {
    readonly pull?: boolean;
    readonly stillBlocked?: boolean;
    readonly grant?: () => boolean;
    readonly blob?: Blob;
    readonly ledger?: OfflineSyncLedger;
  } = {},
): Promise<Run> {
  const effects: Effect[] = [];
  const sent: unknown[] = [];
  let response: Response | undefined;
  const respond = () => {
    response = new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "content-type": "application/json" },
    });
    return Promise.resolve(response);
  };
  const port: UploadPort = {
    transport: {
      pull: () => Promise.reject(new Error("The upload step never pulls directly.")),
      postChange: (_userId, payload) => {
        sent.push(payload);
        return respond();
      },
      postMedia: (_userId, change) => {
        sent.push(change);
        return respond();
      },
      postSnapshot: () => Promise.reject(new Error("The upload step never reseeds.")),
    },
    userId: "learner",
    cursor: { collectionId, syncEpoch },
    grantCurrent: options.grant ?? (() => true),
    pendingMedia: async () => ("blob" in options ? options.blob : new Blob(["data"])),
    hold: async (operationId, problem) => {
      expect(operationId).toBe(entry.edit.operationId);
      effects.push({ hold: problem });
    },
    pull: async (receipt) => {
      effects.push({ pull: receipt });
      return options.pull ?? true;
    },
    stillBlocked: async (id) => {
      effects.push({ stillBlocked: id });
      return options.stillBlocked ?? false;
    },
  };
  const ledger = options.ledger ?? {
    pending: [entry],
    // Prerequisites are verified, so the change is sent.
    verified: entry.requires.map((id) => ({
      id,
      label: "Prerequisite",
      receipt: receiptFor(prerequisite.edit, { operationId: id }),
      releasesDependents: true,
    })),
  };
  const result = await uploadPendingChange(ledger, entry, port);
  return { result, effects, bodyRead: response?.bodyUsed ?? false, sent };
}

function held(message: string): Effect {
  return { hold: { kind: "held", message, revision: undefined, rejectedResolution: false } };
}

function conflict(message: string, revision: number, rejectedResolution = false): Effect {
  return { hold: { kind: "conflict", message, revision, rejectedResolution } };
}

const pull: Effect = { pull: undefined };

const CODES = {
  INVALID_COMMAND: true,
  COLLECTION_NOT_FOUND: true,
  FORBIDDEN: true,
  STALE_BASE_REVISION: true,
  OFFLINE_NOTE_CONFLICT: true,
  OFFLINE_REVIEW_CONFLICT: true,
  OFFLINE_SETTINGS_CONFLICT: true,
  OFFLINE_TRASH_CONFLICT: true,
  OFFLINE_DECK_CONFLICT: true,
  OFFLINE_DEPENDENCY_UNVERIFIED: true,
  IDEMPOTENCY_CONFLICT: true,
  ENTITY_NOT_FOUND: true,
  ENTITY_ALREADY_EXISTS: true,
  INVARIANT_VIOLATION: true,
  ORPHAN_CONFIRMATION_REQUIRED: true,
} as const satisfies Record<DomainCommandErrorCode, true>;

const codes = [...(Object.keys(CODES) as DomainCommandErrorCode[]), undefined];
const changeHoldStatuses = [400, 403, 404, 409, 422];
const statuses = [400, 403, 404, 409, 413, 415, 422, 500, 502, 503];
const error = "The Instance explains why.";
const revision = 14;

const changeKinds = [
  ...pendingFixtures.filter(([version]) => version !== OFFLINE_MEDIA_UPLOAD_VERSION),
  ["resolution", noteResolution] as const,
];

/**
 * The special cases, each with its exact effects in order. A hold status with any other code
 * is a generic hold that continues the pass.
 */
function expectedHold(
  entry: OfflinePendingChange,
  code: DomainCommandErrorCode | undefined,
  currentRevision: number | undefined,
): { readonly effects: readonly Effect[]; readonly result: boolean } {
  const version = entry.edit.version;
  const conflictThenPull = (message: string) =>
    currentRevision === undefined
      ? undefined
      : { effects: [conflict(message, currentRevision), pull], result: true };
  const special = (() => {
    if (
      (version === OFFLINE_RATING_VERSION || version === OFFLINE_REVIEW_UNDO_VERSION) &&
      code === "OFFLINE_REVIEW_CONFLICT"
    )
      return conflictThenPull(error);
    if (
      (version === OFFLINE_RATING_VERSION || version === OFFLINE_REVIEW_UNDO_VERSION) &&
      code === "ENTITY_ALREADY_EXISTS"
    )
      return conflictThenPull(
        "A Review with this ID already exists, but the Instance could not verify its receipt.",
      );
    if (version === OFFLINE_STUDY_SETTINGS_VERSION && code === "OFFLINE_SETTINGS_CONFLICT")
      return conflictThenPull(`${error} Your attempted settings were kept.`);
    if (version === OFFLINE_TRASH_VERSION && code === "OFFLINE_TRASH_CONFLICT")
      return conflictThenPull(error);
    if (code === "OFFLINE_NOTE_CONFLICT")
      return conflictThenPull(
        version === OFFLINE_NOTE_AUTHOR_VERSION
          ? "The Note or its Card generation inputs changed on the Instance. The entire attempted change was kept."
          : "The Note changed on the Instance. Compare the values before resolving.",
      );
    if (version === OFFLINE_DECK_CHANGE_VERSION && code === "OFFLINE_DECK_CONFLICT")
      return conflictThenPull(`${error} The whole Deck change was kept for resolution.`);
    if (version === OFFLINE_DECK_CHANGE_VERSION && code === "ENTITY_ALREADY_EXISTS")
      return {
        effects: [
          held(
            "A Deck with this ID already exists, but the Instance could not verify this change's receipt.",
          ),
        ],
        result: true,
      };
    if (entry === noteResolution && code === "INVARIANT_VIOLATION" && currentRevision !== undefined)
      return {
        effects: [
          conflict(
            "This resolution is not valid. Try a different merged edit or keep the Instance value.",
            currentRevision,
            true,
          ),
          pull,
        ],
        result: true,
      };
    if (version === OFFLINE_NOTE_AUTHOR_VERSION && code === "OFFLINE_DEPENDENCY_UNVERIFIED")
      return {
        effects: [pull, { stillBlocked: entry.id }, held(error)],
        result: true,
      };
    return undefined;
  })();
  if (special) return special;
  if (code === "STALE_BASE_REVISION")
    return {
      effects: [
        pull,
        held(
          "The saved checkpoint is no longer valid. This Pending Change remains on this device.",
        ),
      ],
      result: true,
    };
  return {
    effects: [
      held(
        code === "OFFLINE_DEPENDENCY_UNVERIFIED"
          ? error
          : "The Instance could not apply this Pending Change.",
      ),
    ],
    result: true,
  };
}

describe("a Pending Change upload answered with an error status", () => {
  for (const [kind, entry] of changeKinds) {
    for (const status of statuses) {
      if (!changeHoldStatuses.includes(status)) {
        test(`kind ${kind} stays queued on ${status} without reading the answer`, async () => {
          const run = await upload(entry, { status, body: { code: "FORBIDDEN", error } });
          expect(run).toMatchObject({ result: false, effects: [], bodyRead: false });
        });
        continue;
      }
      for (const currentRevision of [revision, undefined]) {
        test.each(codes.map((code) => [code ?? "no code"] as const))(
          `kind ${kind}, status ${status}, revision ${currentRevision ?? "absent"}: %s`,
          async (name) => {
            const code = name === "no code" ? undefined : (name as DomainCommandErrorCode);
            const run = await upload(entry, {
              status,
              body: { code, error, currentRevision },
            });
            expect({ result: run.result, effects: run.effects }).toEqual(
              expectedHold(entry, code, currentRevision),
            );
            expect(run.bodyRead).toBe(true);
            const holds = run.effects.flatMap((effect) => ("hold" in effect ? [effect.hold] : []));
            for (const hold of holds) {
              // A conflict carries the answer's revision and is followed by a pull.
              if (hold.kind === "conflict") {
                expect(hold.revision).toBe(currentRevision as number);
                expect(run.effects.at(-1)).toEqual(pull);
              }
              expect(hold.rejectedResolution).toBe(
                entry === noteResolution &&
                  code === "INVARIANT_VIOLATION" &&
                  hold.kind === "conflict",
              );
            }
          },
        );
      }
    }
  }
});

test.each([
  [
    OFFLINE_RATING_VERSION,
    "OFFLINE_REVIEW_CONFLICT",
    "The Instance could not replay this Review change.",
  ],
  [
    OFFLINE_STUDY_SETTINGS_VERSION,
    "OFFLINE_SETTINGS_CONFLICT",
    "These settings changed on the Instance. Your attempted settings were kept.",
  ],
  [
    OFFLINE_TRASH_VERSION,
    "OFFLINE_TRASH_CONFLICT",
    "The Instance could not apply this Trash change.",
  ],
  [
    OFFLINE_DECK_CHANGE_VERSION,
    "OFFLINE_DECK_CONFLICT",
    "This Deck changed on the Instance. The whole Deck change was kept for resolution.",
  ],
] as const)(
  "kind %p explains %s when the Instance gives no reason",
  async (version, code, message) => {
    const run = await upload(PENDING_FIXTURES[version], {
      status: 409,
      body: { code, currentRevision: revision },
    });
    expect(run.effects).toEqual([conflict(message, revision), pull]);
  },
);

test("a dependency the Instance cannot verify holds with a default explanation", async () => {
  const run = await upload(PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION], {
    status: 409,
    body: { code: "OFFLINE_DEPENDENCY_UNVERIFIED" },
  });
  expect(run.effects).toEqual([held("A required Pending Change has not been verified.")]);
});

test("a Note authoring change whose collected upload was queued again stays queued", async () => {
  const entry = PENDING_FIXTURES[OFFLINE_NOTE_AUTHOR_VERSION];
  const run = await upload(
    entry,
    { status: 409, body: { code: "OFFLINE_DEPENDENCY_UNVERIFIED", error } },
    { stillBlocked: true },
  );
  expect(run).toMatchObject({ result: true, effects: [pull, { stillBlocked: entry.id }] });
});

test.each([
  ["a conflict", { code: "OFFLINE_NOTE_CONFLICT", currentRevision: revision }],
  ["a stale checkpoint", { code: "STALE_BASE_REVISION" }],
  ["a collected dependency", { code: "OFFLINE_DEPENDENCY_UNVERIFIED" }],
] as const)("a failed pull after %s stops the pass", async (_name, body) => {
  const run = await upload(
    PENDING_FIXTURES[OFFLINE_NOTE_AUTHOR_VERSION],
    { status: 409, body },
    { pull: false },
  );
  expect(run.result).toBe(false);
});

describe("an accepted upload", () => {
  for (const [kind, entry] of [...pendingFixtures, ["resolution", noteResolution] as const]) {
    const { edit } = entry;
    const media = edit.version === OFFLINE_MEDIA_UPLOAD_VERSION;
    const receipt = receiptFor(edit);
    const body = media
      ? { receipt, mediaAsset: { ...edit.command.payload, collectionId, createdAt: 7 } }
      : { receipt };

    test(`kind ${kind} pulls with its receipt`, async () => {
      const run = await upload(entry, { status: 200, body });
      expect(run).toMatchObject({ result: true, effects: [{ pull: receipt }] });
    });

    test.each([
      ["another operation", { receipt: { ...receipt, operationId: "other" } }],
      ["another Collection", { receipt: { ...receipt, collectionId: "other" } }],
      ["another command", { receipt: { ...receipt, commandType: "deck.create" } }],
      ["no resulting revision", { receipt: { ...receipt, resultingRevision: 1.5 } }],
      ["no receipt", { receipt: undefined }],
    ])(`kind ${kind} ignores a receipt for %s`, async (_name, mismatch) => {
      const run = await upload(entry, { status: 200, body: { ...body, ...mismatch } });
      expect(run).toMatchObject({ result: false, effects: [] });
    });
  }

  test.each([
    ["another base revision", { baseRevision: 9 }],
    ["an earlier resulting revision", { resultingRevision: 10 }],
  ])("a change ignores a receipt with %s", async (_name, overrides) => {
    const entry = PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION];
    const run = await upload(entry, {
      status: 200,
      body: { receipt: receiptFor(entry.edit, overrides) },
    });
    expect(run).toMatchObject({ result: false, effects: [] });
  });

  test("a V1 field edit verifies only the next revision", async () => {
    const entry = PENDING_FIXTURES[1];
    const run = await upload(entry, {
      status: 200,
      body: { receipt: receiptFor(entry.edit, { resultingRevision: 12 }) },
    });
    expect(run).toMatchObject({ result: false, effects: [] });
  });

  test.each([
    ["another asset", { id: "other" }],
    ["other bytes", { sha256: "b".repeat(64) }],
    ["another size", { byteSize: 5 }],
    ["another type", { mimeType: "image/jpeg" }],
  ])("a Media Asset upload ignores a receipt for %s", async (_name, overrides) => {
    const entry = PENDING_FIXTURES[OFFLINE_MEDIA_UPLOAD_VERSION];
    const run = await upload(entry, {
      status: 200,
      body: {
        receipt: receiptFor(entry.edit),
        mediaAsset: { ...entry.edit.command.payload, ...overrides },
      },
    });
    expect(run).toMatchObject({ result: false, effects: [] });
  });
});

describe("a Media Asset upload", () => {
  const entry = PENDING_FIXTURES[OFFLINE_MEDIA_UPLOAD_VERSION];
  const messages: Record<number, string> = {
    400: "The Instance rejected this file. It remains on this device.",
    409: "A different file already uses this Media Asset ID. It remains on this device.",
    413: "This file is larger than the Instance accepts. It remains on this device.",
    415: "The Instance does not accept this file type. It remains on this device.",
    422: "The uploaded bytes did not match the file saved on this device. Try syncing again.",
  };

  test.each(statuses)(
    "answered %p holds or stays queued without reading the answer",
    async (status) => {
      const run = await upload(entry, { status, body: { code: "STALE_BASE_REVISION", error } });
      const message = messages[status];
      expect(run).toEqual({
        result: message !== undefined,
        effects: message ? [held(message)] : [],
        bodyRead: false,
        sent: [entry.edit],
      });
    },
  );

  test("whose bytes are gone is held without sending", async () => {
    const run = await upload(entry, { status: 200 }, { blob: undefined });
    expect(run).toEqual({
      result: true,
      effects: [held("The attached file is no longer saved on this device.")],
      bodyRead: false,
      sent: [],
    });
  });

  test("whose bytes are gone after the grant changed stops the pass", async () => {
    const run = await upload(entry, { status: 200 }, { blob: undefined, grant: () => false });
    expect(run).toMatchObject({ result: false, effects: [], sent: [] });
  });
});

test.each(pendingFixtures)(
  "kind %p is not sent after the grant changed",
  async (_version, entry) => {
    const run = await upload(entry, { status: 200 }, { grant: () => false });
    expect(run).toMatchObject({ result: false, effects: [], sent: [] });
  },
);

test.each([
  ["another Collection", { collectionId: "other" }],
  ["another sync epoch", { syncEpoch: "other" }],
  ["an unsupported shape", { version: 99 }],
])("a change saved for %s is held without sending", async (_name, overrides) => {
  const entry = PENDING_FIXTURES[OFFLINE_TRASH_VERSION];
  const run = await upload(
    { ...entry, edit: { ...entry.edit, ...overrides } as OfflinePendingChange["edit"] },
    { status: 200 },
  );
  expect(run).toEqual({
    result: true,
    effects: [held("This Pending Change cannot be replayed by this version of OpenStudy.")],
    bodyRead: false,
    sent: [],
  });
});

test("a change waiting on an unverified prerequisite is skipped without sending", async () => {
  const entry = { ...PENDING_FIXTURES[OFFLINE_TRASH_VERSION], requires: [prerequisite.id] };
  const run = await upload(
    entry,
    { status: 200 },
    { ledger: { pending: [prerequisite, entry], verified: [] } },
  );
  expect(run).toEqual({ result: true, effects: [], bodyRead: false, sent: [] });
});

test("a change sends its verified prerequisites' operation IDs", async () => {
  const entry = { ...PENDING_FIXTURES[OFFLINE_TRASH_VERSION], requires: ["earlier"] };
  const ledger: OfflineSyncLedger = {
    pending: [entry],
    verified: [
      {
        id: "earlier",
        label: "Rename Deck",
        receipt: receiptFor(PENDING_FIXTURES[OFFLINE_DECK_CHANGE_VERSION].edit, {
          operationId: "earlier-operation",
        }),
        releasesDependents: true,
      },
    ],
  };
  const run = await upload(entry, { status: 500 }, { ledger });
  expect(run.sent).toEqual([
    {
      ...entry.edit,
      command: {
        ...entry.edit.command,
        payload: { ...entry.edit.command.payload, dependsOn: ["earlier-operation"] },
      },
    },
  ]);
});

test.each(["not json", "null"])("an unreadable answer (%p) rejects", async (body) => {
  const entry = PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION];
  const effects: Effect[] = [];
  const port: UploadPort = {
    transport: {
      pull: () => Promise.reject(new Error("unused")),
      postChange: async () => new Response(body, { status: 409 }),
      postMedia: () => Promise.reject(new Error("unused")),
      postSnapshot: () => Promise.reject(new Error("unused")),
    },
    userId: "learner",
    cursor: { collectionId, syncEpoch },
    grantCurrent: () => true,
    pendingMedia: async () => undefined,
    hold: async (_id, problem) => {
      effects.push({ hold: problem });
    },
    pull: async () => true,
    stillBlocked: async () => false,
  };
  await expect(
    uploadPendingChange({ pending: [entry], verified: [] }, entry, port),
  ).rejects.toThrow();
  expect(effects).toEqual([]);
});
