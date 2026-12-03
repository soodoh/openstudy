import { join } from "node:path";

export const DEFAULT_DATABASE_FILENAME = "openstudy.db";

export function resolveDatabasePath(
  dataDir: string,
  filename: string = DEFAULT_DATABASE_FILENAME,
): string {
  return join(dataDir, filename);
}
