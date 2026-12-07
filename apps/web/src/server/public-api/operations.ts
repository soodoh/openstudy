import { deckOperations } from "./decks";
import type { PublicApiOperation } from "./operation";

/**
 * Every `/api/v1` operation. Add a resource by exporting its operations from a
 * `public-api/<resource>.ts` module and spreading them here; the dispatcher, the
 * OpenAPI document, and the contract test all read this list.
 */
export const PUBLIC_API_OPERATIONS: readonly PublicApiOperation[] = [...deckOperations];
