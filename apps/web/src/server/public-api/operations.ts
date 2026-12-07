import { cardOperations, cardSchemas } from "./cards";
import { deckPresetOperations, deckPresetSchemas } from "./deck-presets";
import { deckOperations, deckSchemas } from "./decks";
import { deckTrashOperations } from "./decks-trash";
import { mediaOperations, mediaSchemas } from "./media";
import { mediaUploadOperations, mediaUploadSchemas } from "./media-upload";
import { noteTypeOperations, noteTypeSchemas } from "./note-types";
import { noteOperations, noteSchemas } from "./notes";
import { notePatchOperations, notePatchSchemas } from "./notes-patch";
import { noteTrashOperations } from "./notes-trash";
import type { PublicApiSchemaGroup } from "./openapi";
import type { PublicApiOperation } from "./operation";

/**
 * Every `/api/v1` operation. Add a resource by exporting its operations (each with its
 * `openapi` documentation) from a `public-api/<resource>.ts` module and spreading them
 * here; the dispatcher, the OpenAPI document, and the contract test all read this list.
 */
export const PUBLIC_API_OPERATIONS: readonly PublicApiOperation[] = [
  ...deckOperations,
  ...deckTrashOperations,
  ...mediaOperations,
  ...mediaUploadOperations,
  ...noteTypeOperations,
  ...deckPresetOperations,
  ...cardOperations,
  ...noteOperations,
  ...noteTrashOperations,
  ...notePatchOperations,
];

/**
 * `components.schemas` groups, one per resource module. A schema name used by two
 * groups fails at startup.
 */
export const PUBLIC_API_SCHEMAS: readonly PublicApiSchemaGroup[] = [
  deckSchemas,
  mediaSchemas,
  mediaUploadSchemas,
  noteTypeSchemas,
  deckPresetSchemas,
  cardSchemas,
  noteSchemas,
  notePatchSchemas,
];
