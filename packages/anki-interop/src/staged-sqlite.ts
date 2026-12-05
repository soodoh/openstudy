import { Database } from "bun:sqlite";

/** Normalize the header-validated standalone image before staging it. */
export function normalizeStagedWalHeader(image: Uint8Array): Uint8Array {
  // Anki packages contain a checkpointed SQLite image, not a live WAL database.
  // Change only SQLite's write/read format bytes so opening the private copy is
  // read-only and cannot consult or create WAL sidecars on either Bun platform.
  // https://sqlite.org/fileformat2.html#file_format_version_numbers
  if (image[18] !== 2 || image[19] !== 2) return image;
  // Stored ZIP entries can alias the upload Buffer. Never mutate the input.
  const staged = new Uint8Array(image);
  staged[18] = 1;
  staged[19] = 1;
  return staged;
}

export function openStagedSqlite(path: string): Database {
  const db = new Database(path, { readonly: true, create: false, safeIntegers: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA cell_size_check=ON");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
