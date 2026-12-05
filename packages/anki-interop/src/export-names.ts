import { LEGACY_IO_SUFFIX } from "./io-enhanced-import";

export function ankiNameKey(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

export function allocateAnkiNames(
  records: readonly { id: string; name: string }[],
  maxLength?: number,
) {
  const reserved = new Set(records.map(({ name }) => ankiNameKey(name)));
  const used = new Set<string>();
  const names = new Map<string, string>();
  for (const { id, name } of records) {
    let allocated = name;
    if (used.has(ankiNameKey(allocated))) {
      // Keep the importer's legacy IO marker at the end of the name.
      const legacy = name.endsWith(LEGACY_IO_SUFFIX) ? LEGACY_IO_SUFFIX : "";
      const base = legacy ? name.slice(0, -legacy.length) : name;
      let index = 2;
      do {
        const suffix = ` (${index++})${legacy}`;
        allocated = `${maxLength === undefined ? base : base.slice(0, maxLength - suffix.length)}${suffix}`;
      } while (used.has(ankiNameKey(allocated)) || reserved.has(ankiNameKey(allocated)));
    }
    used.add(ankiNameKey(allocated));
    names.set(id, allocated);
  }
  return names;
}
