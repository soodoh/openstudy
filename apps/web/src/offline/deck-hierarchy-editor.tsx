import { type CollectionSnapshot, wouldCreateDeckCycle } from "@openstudy/domain";
import { type FormEvent, useId, useMemo, useState } from "react";
import { enqueuePendingChanges } from "./browser-pending-queue";
import type { OfflineDeckInput } from "./deck-hierarchy";
import { planDeckChange } from "./pending-plans";
import type { OfflineReplicaView } from "./replica";
import { syncOfflineCollection } from "./replica-sync";

const topLevel = "";

function DeckSelect({
  label,
  value,
  onChange,
  options,
  includeTopLevel = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly (readonly [string, string])[];
  readonly includeTopLevel?: boolean;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block">
        {label}
      </label>
      <select
        id={id}
        className="w-full rounded-md border border-border bg-card px-3 py-2"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {includeTopLevel ? <option value={topLevel}>Top level</option> : null}
        {options.map(([id, path]) => (
          <option key={id} value={id}>
            {path}
          </option>
        ))}
      </select>
    </div>
  );
}

function NameInput({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block">
        {label}
      </label>
      <input
        id={id}
        className="w-full rounded-md border border-border bg-card px-3 py-2"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </div>
  );
}

/** Create, rename, and move Decks against the local view; each save is one Pending Change. */
export function OfflineDeckHierarchyEditor({
  replica,
  snapshot,
  deckPaths,
}: {
  readonly replica: OfflineReplicaView;
  readonly snapshot: CollectionSnapshot;
  readonly deckPaths: ReadonlyMap<string, string>;
}) {
  const headingId = useId();
  const options = useMemo(
    () => [...deckPaths].sort(([, a], [, b]) => a.localeCompare(b)),
    [deckPaths],
  );
  const first = options[0]?.[0] ?? topLevel;
  const [createName, setCreateName] = useState("");
  const [createParent, setCreateParent] = useState(topLevel);
  const [renameDeck, setRenameDeck] = useState(first);
  const [renameName, setRenameName] = useState("");
  const [moveDeck, setMoveDeck] = useState(first);
  const [moveParent, setMoveParent] = useState(topLevel);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "saved" | "error"; text: string } | null>(null);
  const decksById = useMemo(
    () => new Map(snapshot.decks.map((deck) => [deck.id, deck])),
    [snapshot],
  );
  const moveTargets = options.filter(([id]) => !wouldCreateDeckCycle(moveDeck, id, decksById));
  const unavailable = busy || Boolean(replica.sync.needsReseed);

  async function save(event: FormEvent<HTMLFormElement>, input: OfflineDeckInput) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await enqueuePendingChanges(
        { generation: replica.generation, cursor: replica.snapshot.cursor },
        planDeckChange(input),
      );
      if (result.status === "stale") {
        setMessage({
          kind: "error",
          text: "The offline Collection changed. Review the Decks and try again.",
        });
      } else if (result.status === "invalid") {
        setMessage({ kind: "error", text: result.message });
      } else if (result.status === "unavailable") {
        setMessage({ kind: "error", text: "The Deck change was not saved. Try again." });
      } else {
        setMessage({ kind: "saved", text: "Deck change saved on this device." });
        if (input.kind === "create") setCreateName("");
        if (input.kind === "rename") setRenameName("");
        if (navigator.onLine) void syncOfflineCollection(undefined, { afterCurrent: true });
      }
    } catch {
      setMessage({ kind: "error", text: "The Deck change was not saved. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const parentOf = (value: string) => (value === topLevel ? null : value);
  return (
    <section aria-labelledby={headingId} className="space-y-4 max-w-xl">
      <h2 id={headingId} className="font-semibold">
        Manage Decks offline
      </h2>
      {message ? <p role={message.kind === "error" ? "alert" : "status"}>{message.text}</p> : null}
      <form
        className="space-y-2"
        aria-label="Create Deck"
        onSubmit={(event) =>
          void save(event, {
            kind: "create",
            name: createName,
            parentDeckId: parentOf(createParent),
          })
        }
      >
        <NameInput label="New Deck name" value={createName} onChange={setCreateName} />
        <DeckSelect
          label="Parent Deck"
          value={createParent}
          onChange={setCreateParent}
          options={options}
          includeTopLevel
        />
        <button type="submit" className="min-h-11 underline" disabled={unavailable}>
          Create Deck offline
        </button>
      </form>
      {options.length ? (
        <>
          <form
            className="space-y-2"
            aria-label="Rename Deck"
            onSubmit={(event) =>
              void save(event, { kind: "rename", deckId: renameDeck, name: renameName })
            }
          >
            <DeckSelect
              label="Deck to rename"
              value={renameDeck}
              onChange={setRenameDeck}
              options={options}
            />
            <NameInput label="New name" value={renameName} onChange={setRenameName} />
            <button type="submit" className="min-h-11 underline" disabled={unavailable}>
              Rename Deck offline
            </button>
          </form>
          <form
            className="space-y-2"
            aria-label="Move Deck"
            onSubmit={(event) =>
              void save(event, {
                kind: "move",
                deckId: moveDeck,
                parentDeckId: parentOf(moveParent),
              })
            }
          >
            <DeckSelect
              label="Deck to move"
              value={moveDeck}
              onChange={(value) => {
                setMoveDeck(value);
                setMoveParent(topLevel);
              }}
              options={options}
            />
            <DeckSelect
              label="New parent Deck"
              value={moveParent}
              onChange={setMoveParent}
              options={moveTargets}
              includeTopLevel
            />
            <p className="text-sm text-muted-foreground">
              Its subdecks, Notes, and Cards move with it.
            </p>
            <button type="submit" className="min-h-11 underline" disabled={unavailable}>
              Move Deck offline
            </button>
          </form>
        </>
      ) : null}
    </section>
  );
}
