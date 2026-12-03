import { join } from "node:path";
import type { CollectionId } from "@openstudy/domain";

export const DEFAULT_DATABASE_FILENAME = "openstudy.db";

export interface DatabaseConfig {
  databasePath: string;
}

export interface CollectionScope {
  collectionId: CollectionId;
}

export function resolveDatabasePath(
  dataDir: string,
  filename: string = DEFAULT_DATABASE_FILENAME,
): string {
  return join(dataDir, filename);
}
