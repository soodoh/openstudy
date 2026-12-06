import { resolveDeckPath } from "@openstudy/domain";
import { Button } from "@openstudy/ui";
import { type FormEvent, useEffect, useId, useState } from "react";
import {
  browserMediaCeiling,
  deckMediaErrorMessage,
  prepareDeckMedia,
  reclaimDownloadedMedia,
  setDownloadedMediaBudget,
} from "./deck-media";
import { deckMediaCount, deckMediaSectionId, deckMediaSectionPrefix } from "./deck-media-display";
import { downloadedMediaBytes, MIB } from "./downloaded-media-store";
import type { OfflineReplicaView } from "./replica";
import type { DeckMediaView } from "./use-deck-media";

function mib(bytes: number) {
  return `${(bytes / MIB).toLocaleString(undefined, { maximumFractionDigits: 2 })} MiB`;
}

export function DeckMediaPanel({
  replica,
  media,
  online,
}: {
  readonly replica: OfflineReplicaView;
  readonly media: DeckMediaView;
  readonly online: boolean;
}) {
  const prefix = useId();
  const { state, readiness } = media;
  const used = downloadedMediaBytes(state);
  const [ceiling, setCeiling] = useState(Infinity);
  const [budgetInput, setBudgetInput] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const limit = Math.min(state.budgetBytes, ceiling);
  const decks = new Map(replica.snapshot.decks.map((deck) => [deck.id, deck]));

  useEffect(() => {
    const fragment = window.location.hash.slice(1);
    if (fragment.startsWith(deckMediaSectionPrefix)) document.getElementById(fragment)?.focus();
  }, []);

  useEffect(() => {
    let active = true;
    void browserMediaCeiling(used).then((value) => {
      if (active) setCeiling(value);
    });
    return () => {
      active = false;
    };
  }, [used]);

  async function run(action: string, execute: () => Promise<void>) {
    if (busy) return;
    setBusy(action);
    setError(undefined);
    try {
      await execute();
    } catch (failure) {
      setError(deckMediaErrorMessage(failure));
    } finally {
      setBusy(undefined);
    }
  }

  function saveBudget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget).get("budget");
    if (typeof input !== "string" || !input.trim()) return;
    void run("budget", async () => {
      await setDownloadedMediaBudget(replica, Math.floor(Number(input) * MIB));
      setBudgetInput(undefined);
    });
  }

  return (
    <section
      className="max-w-xl space-y-3 rounded-xl border border-border bg-card p-5"
      aria-labelledby={`${prefix}-title`}
    >
      <h2 id={`${prefix}-title`} className="font-semibold">
        Deck media · seven Study Days
      </h2>
      <p className="text-sm text-muted-foreground">
        Prepare today and the next six Study Days while online. You can edit Notes offline without
        preparing a Deck.
      </p>
      <div className="space-y-2">
        <label htmlFor={`${prefix}-meter`} className="font-medium">
          Downloaded Media Budget
        </label>
        <meter
          id={`${prefix}-meter`}
          className="block w-full"
          min={0}
          max={Math.max(1, limit)}
          value={Math.min(used, limit)}
          aria-valuetext={`${mib(used)} of ${mib(limit)}`}
        />
        <p role="status" className="text-sm">
          {mib(used)} used / {mib(limit)}
          {used > limit ? " · Over budget" : ""}
        </p>
        {limit < state.budgetBytes ? (
          <p className="text-sm">Available budget is limited by browser storage.</p>
        ) : null}
        <form onSubmit={saveBudget} className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-sm">
            Budget (MiB)
            <input
              className="w-28 rounded border border-input bg-background px-2 py-1"
              name="budget"
              type="number"
              min={0}
              max={Number.isFinite(ceiling) ? ceiling / MIB : undefined}
              step="any"
              required
              value={budgetInput ?? String(limit / MIB)}
              onChange={(event) => setBudgetInput(event.currentTarget.value)}
            />
          </label>
          <Button type="submit" size="sm" variant="outline" disabled={Boolean(busy)}>
            Save budget
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={Boolean(busy) || state.copies.size === 0}
            onClick={() => void run("reclaim", () => reclaimDownloadedMedia(replica))}
          >
            Reclaim unused downloads
          </Button>
        </form>
        <p className="text-sm text-muted-foreground">
          Reclaiming removes only downloaded copies. It does not remove Pending Changes or pending
          uploads.
        </p>
      </div>
      {!online ? <p className="text-sm">Reconnect to prepare or resume Deck downloads.</p> : null}
      {replica.sync.needsReseed ? (
        <p className="text-sm">Refresh the offline Collection before preparing a Deck.</p>
      ) : null}
      {error ? (
        <p role="status" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <ul className="divide-y divide-border">
        {[...readiness].map(([id, deck]) => {
          const name = resolveDeckPath(id, decks) ?? decks.get(id)?.name;
          const ready = deck.available === deck.required;
          return (
            <li key={id} className="py-3">
              <section
                id={deckMediaSectionId(id)}
                tabIndex={-1}
                aria-labelledby={`${prefix}-${id}`}
                className="space-y-1"
              >
                <h3 id={`${prefix}-${id}`} className="font-medium">
                  {name}
                </h3>
                <div role="status" className="text-sm">
                  <p>{deckMediaCount(deck)}</p>
                  {busy === `prepare-${id}` ? (
                    <p>Preparing Deck…</p>
                  ) : ready ? (
                    <p>Ready for seven Study Days</p>
                  ) : null}
                  {deck.budgetPaused ? (
                    <p>Budget paused · {deck.budgetPaused} to download</p>
                  ) : null}
                  {deck.incomplete ? (
                    <p>Incomplete downloads · {deck.incomplete} to download</p>
                  ) : null}
                  {deck.newlyEligible ? (
                    <p>
                      {deck.newlyEligible} newly eligible{" "}
                      {deck.newlyEligible === 1 ? "Card" : "Cards"} missing media
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy) || !online || Boolean(replica.sync.needsReseed)}
                    onClick={() => void run(`prepare-${id}`, () => prepareDeckMedia(replica, id))}
                  >
                    {deck.prepared
                      ? ready
                        ? "Refresh preparation"
                        : "Resume preparation"
                      : "Prepare Deck"}
                  </Button>
                  {deck.prepared ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={Boolean(busy)}
                      onClick={() =>
                        void run(`reclaim-${id}`, () => reclaimDownloadedMedia(replica, id))
                      }
                    >
                      Reclaim Deck downloads
                    </Button>
                  ) : null}
                </div>
              </section>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
