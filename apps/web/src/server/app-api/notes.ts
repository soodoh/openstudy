import type { CardTemplateInput, NoteFieldDefinition, NoteTypeKind } from "@openstudy/domain";
import { mutationOp, queryOp, readOperation, reject, stringArray } from "./operation";

/** A Note's field values: an object of strings, or a thrown 400 naming the bad member. */
function noteFields(value: unknown, objectError: string): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) reject(400, objectError);
  const fields: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry !== "string") reject(400, `Field "${key}" must be a string.`);
    fields[key] = entry;
  }
  return fields;
}

/** Notes (create, read, edit, Trash, duplicate check) and Note Types. */
export const NOTE_OPERATIONS = [
  mutationOp({
    method: "POST",
    path: "/api/collection/notes",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      if (typeof body.noteTypeId !== "string" || body.noteTypeId.trim().length === 0) {
        reject(400, "noteTypeId is required.");
      }
      if (typeof body.deckId !== "string" || body.deckId.trim().length === 0) {
        reject(400, "deckId is required.");
      }
      const fields = noteFields(body.fields, "fields object is required.");
      return {
        id: typeof body.id === "string" ? body.id : undefined,
        noteTypeId: body.noteTypeId as string,
        deckId: body.deckId as string,
        fields,
        tags: stringArray(body.tags, "tags") ?? [],
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.createStandardNote(input),
    body: (data) => ({ note: data }),
    status: "result",
    views: () => ["overview"],
  }),
  queryOp({
    method: "GET",
    path: "/api/collection/notes/$noteId",
    gate: "session",
    parse: (request) => request.param("noteId"),
    run: (caller, noteId) => caller.collection.getNoteDetail(noteId),
    key: "noteDetail",
  }),
  mutationOp({
    method: "PATCH",
    path: "/api/collection/notes/$noteId",
    gate: "session",
    async parse(request) {
      const noteId = request.param("noteId");
      const body = await request.json();
      const fields =
        body.fields === undefined
          ? undefined
          : noteFields(body.fields, "fields must be an object.");
      return {
        noteId,
        fields,
        tags: stringArray(body.tags, "tags"),
        defaultDeckId: typeof body.defaultDeckId === "string" ? body.defaultDeckId : undefined,
        confirmOrphanCards: body.confirmOrphanCards === true,
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.updateNote(input),
    body: (_data, input) => ({ noteId: input.noteId }),
    status: 200,
    views: (input) => [{ noteDetail: input.noteId }, "trash", "overview"],
  }),
  mutationOp({
    method: "DELETE",
    path: "/api/collection/notes/$noteId",
    gate: "session",
    async parse(request) {
      const noteId = request.param("noteId");
      const body = await request.json({ whenDeclared: true });
      return { noteId, ...readOperation(body) };
    },
    run: (caller, input) => caller.collection.trashNote(input),
    body: (_data, input) => ({ noteId: input.noteId }),
    status: 200,
    views: () => ["overview"],
  }),
  queryOp({
    method: "GET",
    path: "/api/collection/notes/duplicate-check",
    gate: "session",
    parse({ url }) {
      const noteTypeId = url.searchParams.get("noteTypeId") ?? "";
      const value = url.searchParams.get("value") ?? "";
      const excludeNoteId = url.searchParams.get("excludeNoteId")?.trim() || undefined;
      if (!noteTypeId) reject(400, "noteTypeId query parameter is required.");
      return { noteTypeId, sortFieldValue: value, excludeNoteId };
    },
    run: (caller, input) => caller.collection.checkNoteDuplicate(input),
    key: "duplicate",
  }),
  queryOp({
    method: "GET",
    path: "/api/collection/note-types",
    gate: "session",
    parse: () => undefined,
    run: (caller) => caller.collection.getNoteTypesOverview(),
    key: "overview",
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/note-types",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      if (typeof body.name !== "string" || body.name.trim().length === 0) {
        reject(400, "name is required.");
      }
      if (typeof body.kind !== "string") reject(400, "kind is required.");
      if (typeof body.css !== "string") reject(400, "css must be a string.");
      if (!Array.isArray(body.fields)) reject(400, "fields must be an array.");
      if (!Array.isArray(body.cardTemplates)) reject(400, "cardTemplates must be an array.");
      return {
        id: typeof body.id === "string" ? body.id : undefined,
        name: body.name as string,
        kind: body.kind as NoteTypeKind,
        css: body.css as string,
        fields: body.fields as readonly NoteFieldDefinition[],
        cardTemplates: body.cardTemplates as readonly CardTemplateInput[],
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.createNoteType(input),
    body: (data) => ({ noteTypeId: data.noteTypeId }),
    status: "result",
    views: () => ["noteTypes", "overview"],
  }),
  mutationOp({
    method: "PATCH",
    path: "/api/collection/note-types/$noteTypeId",
    gate: "session",
    async parse(request) {
      const noteTypeId = request.param("noteTypeId");
      const body = await request.json();
      if (body.fields !== undefined && !Array.isArray(body.fields)) {
        reject(400, "fields must be an array.");
      }
      if (body.cardTemplates !== undefined && !Array.isArray(body.cardTemplates)) {
        reject(400, "cardTemplates must be an array.");
      }
      return {
        noteTypeId,
        name: typeof body.name === "string" ? body.name : undefined,
        css: typeof body.css === "string" ? body.css : undefined,
        fields: body.fields as readonly NoteFieldDefinition[] | undefined,
        cardTemplates: body.cardTemplates as readonly CardTemplateInput[] | undefined,
        confirmOrphanCards: body.confirmOrphanCards === true,
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.updateNoteType(input),
    body: (_data, input) => ({ noteTypeId: input.noteTypeId }),
    status: 200,
    views: () => ["noteTypes", "overview"],
  }),
  mutationOp({
    method: "DELETE",
    path: "/api/collection/note-types/$noteTypeId",
    gate: "session",
    async parse(request) {
      const noteTypeId = request.param("noteTypeId");
      const body = await request.json({ whenDeclared: true });
      return { noteTypeId, ...readOperation(body) };
    },
    run: (caller, input) => caller.collection.deleteNoteType(input),
    body: (_data, input) => ({ noteTypeId: input.noteTypeId }),
    status: 200,
    views: () => ["noteTypes", "overview"],
  }),
] as const;
