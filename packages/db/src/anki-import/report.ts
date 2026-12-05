import type {
  AnkiImportCategory,
  AnkiImportEntity,
  AnkiImportReportEntry,
} from "@openstudy/anki-interop";

const SAMPLE_COUNT = 10;

export function createImportReport() {
  const groups = new Map<
    string,
    AnkiImportReportEntry & { count: number; items: Array<{ id: string; label: string }> }
  >();
  return {
    add(
      category: AnkiImportCategory,
      entity: AnkiImportEntity,
      reason: string,
      id: string,
      label = id,
    ): void {
      const key = JSON.stringify([category, entity, reason]);
      let group = groups.get(key);
      if (!group) {
        group = { category, entity, reason, count: 0, items: [] };
        groups.set(key, group);
      }
      group.count += 1;
      if (group.items.length < SAMPLE_COUNT)
        group.items.push({ id: id.slice(0, 200), label: label.slice(0, 200) });
    },
    entries(): readonly AnkiImportReportEntry[] {
      return [...groups.values()];
    },
  };
}

export type ImportReportBuilder = ReturnType<typeof createImportReport>;
