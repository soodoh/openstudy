import { Database } from "bun:sqlite";
import { pathToFileURL } from "node:url";

/** Open the private, standalone archive image without consulting or creating WAL sidecars. */
export function openStagedSqlite(path: string): Database {
  // Anki exports checkpointed images that can retain a WAL-mode header. A regular read-only
  // open may require a WAL sidecar even though all the data is in the archive image itself.
  const url = pathToFileURL(path);
  url.searchParams.set("immutable", "1");
  const db = new Database(url.href, { readonly: true, create: false, safeIntegers: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA cell_size_check=ON");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
