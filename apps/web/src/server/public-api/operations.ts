import { deckOperations, deckSchemas } from "./decks";
import { mediaOperations, mediaSchemas } from "./media";
import { mediaUploadOperations, mediaUploadSchemas } from "./media-upload";
import type { PublicApiSchemaGroup } from "./openapi";
import type { PublicApiOperation } from "./operation";

/**
 * Every `/api/v1` operation. Add a resource by exporting its operations (each with its
 * `openapi` documentation) from a `public-api/<resource>.ts` module and spreading them
 * here; the dispatcher, the OpenAPI document, and the contract test all read this list.
 */
export const PUBLIC_API_OPERATIONS: readonly PublicApiOperation[] = [
  ...deckOperations,
  ...mediaOperations,
  ...mediaUploadOperations,
];

/**
 * `components.schemas` groups, one per resource module. A schema name used by two
 * groups fails at startup.
 */
export const PUBLIC_API_SCHEMAS: readonly PublicApiSchemaGroup[] = [
  deckSchemas,
  mediaSchemas,
  mediaUploadSchemas,
];
