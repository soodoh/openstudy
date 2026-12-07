import type { CollectionSnapshot } from "@openstudy/domain";
import type { StudySettingsRow } from "./study-settings";

export type SettingsNameLookup = (id: string) => string | undefined;

/** Shows Deck and Deck Preset names instead of their IDs. */
export function settingsNames(snapshot: CollectionSnapshot): SettingsNameLookup {
  const names = new Map<string, string>([
    ...snapshot.decks.map(({ id, name }) => [id, name] as const),
    ...snapshot.deckPresets.map(({ id, name }) => [id, name] as const),
  ]);
  return (id) => names.get(id);
}

function formatValue(value: unknown, nameOf?: SettingsNameLookup): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "string") return nameOf?.(value) ?? value;
  if (Array.isArray(value))
    return value.map((item) => formatValue(item, nameOf)).join(", ") || "None";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function StudySettingsValues({
  rows,
  nameOf,
}: {
  readonly rows: readonly StudySettingsRow[];
  readonly nameOf?: SettingsNameLookup;
}) {
  return (
    <dl>
      {rows.map(({ label, value }) => (
        <div key={label}>
          <dt className="inline font-medium">{nameOf?.(label) ?? label}: </dt>
          <dd className="inline">{formatValue(value, nameOf)}</dd>
        </div>
      ))}
    </dl>
  );
}
