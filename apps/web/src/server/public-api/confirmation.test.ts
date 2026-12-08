import { afterEach, describe, expect, test } from "bun:test";
import { type OpenStudyDatabase, openDatabase } from "@openstudy/db";
import { loadInstanceConfig } from "../config";
import { createTempDirTracker, createValidLocalEnv } from "../test-helpers";
import { executePublicApiCommand } from "./commands";
import { CONFIRMATION_HEADER, runCascadeConfirmation } from "./confirmation";
import { createPublicApi } from "./index";
import { readNoteProjection } from "./notes";
import type { PublicApiContext, PublicApiMethod, PublicApiOperation } from "./operation";
import { createPublicApiHarnessTracker, PUBLIC_API_TEST_ORIGIN } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-confirmation-");
const tempDirs = createTempDirTracker("openstudy-public-api-confirmation-config-");
const databases: OpenStudyDatabase[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  harnesses.cleanup();
  tempDirs.cleanup();
});

/**
 * A cascading operation on `/probe/{id}` that trashes a Note. Every probe shares one
 * `action`, so a token can only be told apart by method and path.
 */
function probe(
  method: PublicApiMethod,
  path: `/${string}`,
  write: (context: PublicApiContext, noteId: string, operationId: string) => void,
): PublicApiOperation {
  return {
    operationId: `probe${method}${path.length}`,
    method,
    path,
    requiredScopes: ["notes:delete"],
    openapi: { summary: "Probe", tags: ["Test"], responses: {} },
    handle(context) {
      const noteId = context.params.id ?? "";
      runCascadeConfirmation(context, {
        action: "probe",
        read: () => readNoteProjection(context.database, context.collectionId, noteId),
        impact: (note) => ({ decks: [], notes: [note.id], cards: note.cardIds }),
        requiredScopes: () => ["notes:delete"],
        write: (note, { operationId }) => write(context, note.id, operationId),
      });
      return new Response(null, { status: 204 });
    },
  };
}

function trashWith(context: PublicApiContext, noteId: string, operationId?: string): void {
  const result = executePublicApiCommand(
    context,
    { type: "note.trash", payload: { id: noteId } },
    operationId,
  );
  if (!result.ok) throw new Error(result.code);
}

async function setup() {
  const harness = await harnesses.start();
  const userId = await harness.seedUser();
  const overview = harness.actAs(userId).collection.getCollectionOverview();
  if (!overview.ok) throw new Error(overview.error);
  const noteTypeId = overview.data.noteTypes.find((type) => type.builtInKind === "basic")?.id;
  const created = await harness.actAs(userId).collection.createStandardNote({
    id: "note-japan",
    noteTypeId: noteTypeId as string,
    deckId: overview.data.defaultDeckId,
    fields: { Front: "Japan", Back: "Tokyo" },
    tags: [],
  });
  if (!created.ok) throw new Error(created.error);
  const database = openDatabase({ dataDir: harness.dataDir });
  databases.push(database);
  const reported: unknown[] = [];
  const api = createPublicApi({
    database,
    config: loadInstanceConfig(createValidLocalEnv(tempDirs.create())),
    reportError: (error) => reported.push(error),
    operations: [
      probe("DELETE", "/probe/{id}", (context, noteId, operationId) =>
        trashWith(context, noteId, operationId),
      ),
      probe("PATCH", "/probe/{id}", (context, noteId, operationId) =>
        trashWith(context, noteId, operationId),
      ),
      // Ignores the confirmation's operationId, so nothing would make its token single use.
      probe("DELETE", "/probe/{id}/careless", (context, noteId) => trashWith(context, noteId)),
    ],
  });
  const { secret } = harness.mintToken(userId, ["notes:delete"]);
  const send = (method: string, path: string, headers: Record<string, string> = {}) =>
    api.handle(
      new Request(`${PUBLIC_API_TEST_ORIGIN}/api/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${secret}`, ...headers },
      }),
    );
  const isTrashed = () => {
    const detail = harness.actAs(userId).collection.getNoteDetail("note-japan");
    if (!detail.ok) throw new Error(detail.error);
    return detail.data.note.trashedAt !== null;
  };
  return { send, isTrashed, reported };
}

async function previewToken(
  send: Awaited<ReturnType<typeof setup>>["send"],
  method: string,
  path: string,
): Promise<{ etag: string; confirmationToken: string }> {
  const response = await send(method, path);
  expect(response.status).toBe(409);
  return (await response.json()) as { etag: string; confirmationToken: string };
}

describe("runCascadeConfirmation", () => {
  test("a token previewed for one method is refused by another method on the same path", async () => {
    const { send, isTrashed } = await setup();
    const preview = await previewToken(send, "DELETE", "/probe/note-japan");

    const response = await send("PATCH", "/probe/note-japan", {
      "if-match": preview.etag,
      [CONFIRMATION_HEADER]: preview.confirmationToken,
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "confirmation_invalid" });
    expect(isTrashed()).toBe(false);

    const confirmed = await send("DELETE", "/probe/note-japan", {
      "if-match": preview.etag,
      [CONFIRMATION_HEADER]: preview.confirmationToken,
    });
    expect(confirmed.status).toBe(204);
    expect(isTrashed()).toBe(true);
  });

  test("a write that does not record the confirmation's operationId is rolled back as a 500", async () => {
    const { send, isTrashed, reported } = await setup();
    const preview = await previewToken(send, "DELETE", "/probe/note-japan/careless");

    const response = await send("DELETE", "/probe/note-japan/careless", {
      "if-match": preview.etag,
      [CONFIRMATION_HEADER]: preview.confirmationToken,
    });

    expect(response.status).toBe(500);
    expect(reported).toHaveLength(1);
    expect(isTrashed()).toBe(false);
  });
});
