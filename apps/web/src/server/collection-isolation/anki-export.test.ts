import { afterEach, describe, expect, test } from "bun:test";
import { readAnkiArchive } from "@openstudy/anki-interop";
import type { AnkiExportScope } from "@openstudy/anki-interop/export-report";
import {
  createIsolationWorlds,
  expectIndistinguishableFromMissing,
  type IsolationWorld,
  labelled,
  type SeededLearner,
} from "./fixture";

const worlds = createIsolationWorlds();

afterEach(() => worlds.cleanup());

function exportFor(world: IsolationWorld, learner: SeededLearner, scope: AnkiExportScope) {
  const result = world.harness.runtime.prepareAnkiExport(learner.userId, {
    scope,
    includeMedia: true,
    includeScheduling: true,
  });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

/** Everything the archive holds, as text: Notes, Note Types, Decks, Reviews, and media names. */
function archiveText(bytes: Uint8Array): { text: string; reviewCount: number; media: number } {
  using archive = readAnkiArchive(bytes);
  const text = JSON.stringify(archive.decoded, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
  return {
    text,
    reviewCount: archive.decoded.revlogs.length,
    media: archive.mediaPayloads.size,
  };
}

describe("Anki export", () => {
  test("exporting another User's Deck answers exactly as a missing Deck", async () => {
    const world = await worlds.start();

    for (const [label, deckIds] of [
      ["only theirs", (t: SeededLearner["ids"]) => [t.deckId]],
      ["mixed with own", (t: SeededLearner["ids"]) => [world.alice.ids.deckId, t.deckId]],
    ] as const) {
      const outcome = (await expectIndistinguishableFromMissing(
        world,
        (target) =>
          world.harness.runtime.prepareAnkiExport(world.alice.userId, {
            scope: { format: "apkg", deckIds: deckIds(target) },
            includeMedia: true,
          }),
        label,
      )) as { ok: boolean };
      labelled(label, () => expect(outcome.ok).toBe(false));
    }
  });

  test(".colpkg and .apkg exports contain only the requesting User's data", async () => {
    const world = await worlds.start();
    const exports = {
      colpkg: exportFor(world, world.alice, { format: "colpkg" }),
      apkg: exportFor(world, world.alice, { format: "apkg", deckIds: [world.alice.ids.deckId] }),
    };

    for (const [format, exported] of Object.entries(exports)) {
      const archive = archiveText(exported.bytes);
      labelled(format, () => {
        // The positive control: Alice's own Notes, Reviews, and Media Assets are there.
        expect(archive.text).toContain(world.alice.ids.searchText);
        expect(archive.reviewCount).toBe(1);
        expect(archive.media).toBe(1);
        expect(archive.text).not.toContain(world.bob.ids.searchText);
        const leaked = Object.entries(world.bob.ids).filter(([, id]) => archive.text.includes(id));
        expect(leaked).toEqual([]);
        expect(JSON.stringify(exported.report)).not.toContain(world.bob.ids.searchText);
      });
    }
  });
});
