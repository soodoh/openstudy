import { randomUUID } from "node:crypto";
import {
  type AnkiNoteTypeBinding,
  type AnkiNotetype,
  mapAnkiNoteType,
  matchAnkiBuiltInNoteType,
  matchAnkiNoteTypeSchema,
} from "@openstudy/anki-interop";
import type { DomainCommand, NoteType, SeededBuiltInNoteTypeKind } from "@openstudy/domain";
import { eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { getNoteTypeById } from "../collection-queries";
import { parseJsonSafe } from "../row-mappers";
import { ankiNoteTypeProvenance } from "../schema";
import { importHash } from "./hash";
import type { planAnkiImportMedia } from "./media";
import type { ImportReportBuilder } from "./report";

export interface PlannedAnkiNoteTypeBinding {
  readonly noteTypeId: string;
  readonly sourceKey: string;
  readonly schema: AnkiNoteTypeBinding;
}

type ProjectedType = Extract<ReturnType<typeof mapAnkiNoteType>, { ok: true }>;

function typeSourceKey(source: AnkiNotetype, mapped: ProjectedType): string {
  return importHash([
    source.id,
    source.originalId?.toString(),
    typeShape(mapped.noteType),
    mapped.schema.fields.map(({ sourceId }) => sourceId),
    mapped.schema.templates.map(({ sourceId }) => sourceId),
  ]);
}

function typeShape(type: NoteType): string {
  return importHash([
    type.name,
    type.kind,
    type.css,
    type.fields.map(({ id: _id, ...field }) => field),
    type.cardTemplates.map(({ id: _id, noteTypeId: _noteTypeId, ...template }) => template),
  ]);
}

function isBindingList(value: unknown): value is AnkiNoteTypeBinding["fields"] {
  return (
    Array.isArray(value) &&
    value.every(
      (member: unknown) =>
        member !== null &&
        typeof member === "object" &&
        "sourceId" in member &&
        (member.sourceId === null || typeof member.sourceId === "string") &&
        "name" in member &&
        typeof member.name === "string" &&
        "ordinal" in member &&
        Number.isInteger(member.ordinal) &&
        "nativeId" in member &&
        typeof member.nativeId === "string",
    )
  );
}

function parseTypeBinding(json: string): AnkiNoteTypeBinding | null {
  const schema = parseJsonSafe<unknown>(json, null);
  if (
    schema === null ||
    typeof schema !== "object" ||
    !("fields" in schema) ||
    !("templates" in schema)
  )
    return null;
  const { fields, templates } = schema;
  return isBindingList(fields) && isBindingList(templates) ? { fields, templates } : null;
}

export function createAnkiNoteTypePlanner({
  connection,
  collectionId,
  now,
  replacing,
  deckIds,
  media,
  report,
  commands,
}: {
  connection: OpenStudyDatabase;
  collectionId: string;
  now: number;
  replacing: boolean;
  deckIds: ReadonlyMap<number, string>;
  media: Pick<ReturnType<typeof planAnkiImportMedia>, "rewriteNoteType">;
  report: ImportReportBuilder;
  commands: DomainCommand[];
}) {
  const typeBindings: PlannedAnkiNoteTypeBinding[] = [];
  const sourceProjections = new Map<
    string,
    { ok: false; reason: string } | (ProjectedType & { sourceKey: string })
  >();
  const reusableTypes = new Map<string, { target: NoteType; schema: AnkiNoteTypeBinding }>();
  const localTypeBindings = replacing
    ? []
    : connection.db
        .select()
        .from(ankiNoteTypeProvenance)
        .where(eq(ankiNoteTypeProvenance.collectionId, collectionId))
        .all()
        .map(({ schemaJson, ...binding }) => ({
          ...binding,
          schema: parseTypeBinding(schemaJson),
        }));
  const bindingsByTypeId = new Map(
    localTypeBindings.map((binding) => [binding.noteTypeId, binding]),
  );
  const bindingsBySourceKey = new Map(
    localTypeBindings
      .filter(({ schema }) => schema !== null)
      .map((binding) => [binding.sourceKey, binding]),
  );
  const registeredTypes = new Set<string>();
  const registeredBuiltInKinds = new Set<SeededBuiltInNoteTypeKind>();
  const representedSourceTypes = new Set<number>();

  function projectType(source: AnkiNotetype, nativeEnhanced: boolean) {
    const key = `${source.id}:${nativeEnhanced}`;
    const cached = sourceProjections.get(key);
    if (cached) return cached;
    const mapped = mapAnkiNoteType(
      media.rewriteNoteType(source),
      {
        collectionId,
        now,
        newId: randomUUID,
        deckIds,
      },
      nativeEnhanced,
    );
    const stock = matchAnkiBuiltInNoteType(source);
    const projected =
      mapped.ok && stock
        ? {
            ...mapped,
            noteType: {
              ...mapped.noteType,
              builtInKind: replacing ? stock.builtInKind : null,
              css: stock.css,
              fields: mapped.noteType.fields.map((field) => ({
                ...field,
                kind: stock.fields[field.ordinal]?.kind ?? field.kind,
              })),
            },
          }
        : mapped;
    const projection = projected.ok
      ? { ...projected, sourceKey: typeSourceKey(source, projected) }
      : projected;
    sourceProjections.set(key, projection);
    if (projection.ok)
      for (const issue of projection.issues)
        report.add("degradation", "Note Type", issue, String(source.id), source.name);
    return projection;
  }

  function registerType(source: AnkiNotetype, projection: ProjectedType & { sourceKey: string }) {
    const { noteType, sourceKey, schema } = projection;
    if (registeredTypes.has(noteType.id)) return;
    registeredTypes.add(noteType.id);
    representedSourceTypes.add(source.id);
    const builtInKind = noteType.builtInKind;
    const registerBuiltIn = builtInKind !== null && !registeredBuiltInKinds.has(builtInKind);
    if (registerBuiltIn) registeredBuiltInKinds.add(builtInKind);
    commands.push({
      type: "note_type.create",
      payload: {
        id: noteType.id,
        name: noteType.name,
        kind: noteType.kind,
        ...(registerBuiltIn ? { builtInKind } : {}),
        css: noteType.css,
        fields: noteType.fields,
        cardTemplates: noteType.cardTemplates,
      },
    });
    typeBindings.push({ noteTypeId: noteType.id, sourceKey, schema });
    report.add("create", "Note Type", "New imported Note Type", noteType.id, noteType.name);
  }

  function matchType(source: AnkiNotetype, nativeEnhanced: boolean, existing?: NoteType) {
    const projection = projectType(source, nativeEnhanced);
    if (!projection.ok) return projection;
    const { sourceKey } = projection;
    let candidate = reusableTypes.get(sourceKey);
    if (!candidate) {
      const saved = bindingsBySourceKey.get(sourceKey);
      const savedType = saved && getNoteTypeById(connection, collectionId, saved.noteTypeId);
      candidate =
        saved?.schema &&
        savedType &&
        typeShape(savedType) === typeShape(projection.noteType) &&
        matchAnkiNoteTypeSchema(source, saved.schema, savedType, nativeEnhanced)
          ? { target: savedType, schema: saved.schema }
          : { target: projection.noteType, schema: projection.schema };
      reusableTypes.set(sourceKey, candidate);
    }
    const noteType = existing ?? candidate.target;
    const savedSchema = existing && bindingsByTypeId.get(noteType.id);
    const mapping = existing
      ? savedSchema?.schema &&
        matchAnkiNoteTypeSchema(source, savedSchema.schema, noteType, nativeEnhanced)
      : matchAnkiNoteTypeSchema(source, candidate.schema, noteType, nativeEnhanced);
    if (!mapping)
      return { ok: false, reason: "Note Type schema conflicts with the matched Note" } as const;
    return {
      ok: true,
      noteType,
      mapping,
      sourceChanged: Boolean(existing && savedSchema?.sourceKey !== sourceKey),
      register() {
        if (noteType.id === projection.noteType.id) registerType(source, projection);
      },
    } as const;
  }

  function registerUnusedTypes(sources: readonly AnkiNotetype[]) {
    for (const source of sources) {
      if (representedSourceTypes.has(source.id)) continue;
      const projection = projectType(source, false);
      if (projection.ok) registerType(source, projection);
      else report.add("omission", "Note Type", projection.reason, String(source.id), source.name);
    }
  }

  return { matchType, registerUnusedTypes, typeBindings };
}
