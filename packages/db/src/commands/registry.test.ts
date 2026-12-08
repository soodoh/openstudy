import { describe, expect, test } from "bun:test";
import type { ReplicaChanges } from "../collection-sync";
import { replicaRecorderFor } from "./registry";

describe("replicaRecorderFor", () => {
  test("passes a tracked command's replica changes through", () => {
    const recorded: ReplicaChanges[] = [];
    replicaRecorderFor("note.create", (changes) => recorded.push(changes))({ noteIds: ["n"] });
    expect(recorded).toEqual([{ noteIds: ["n"] }]);
  });

  test("passes a partially tracked command's replica changes through", () => {
    const recorded: ReplicaChanges[] = [];
    replicaRecorderFor("trash.empty", (changes) => recorded.push(changes))({ cardIds: ["c"] });
    expect(recorded).toEqual([{ cardIds: ["c"] }]);
  });

  test("rejects replica changes from a command the catalog declares untracked", () => {
    const recorded: ReplicaChanges[] = [];
    const record = replicaRecorderFor("note_type.create", (changes) => recorded.push(changes));
    expect(() => record({ noteIds: ["n"] })).toThrow(
      'Command "note_type.create" recorded replica changes but COMMAND_CATALOG declares it untracked.',
    );
    expect(recorded).toEqual([]);
  });
});
