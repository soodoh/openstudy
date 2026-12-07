import { describe, expect, test } from "bun:test";
import { listCards, prepare } from "@openstudy/card-runtime";
import { type NoteType, STANDARD_BUILTIN_NOTE_TYPES } from "@openstudy/domain";
import { markUnavailableAudio } from "./card-media";

const basic = STANDARD_BUILTIN_NOTE_TYPES.find(({ builtInKind }) => builtInKind === "basic");
if (!basic) throw new Error("Basic Note Type spec missing");

const noteType: NoteType = {
  id: "nt_basic",
  collectionId: "col",
  name: basic.name,
  kind: "standard",
  builtInKind: "basic",
  css: basic.css,
  fields: basic.fields.map((field, ordinal) => ({
    id: `f${ordinal}`,
    name: field.name,
    kind: field.kind,
    ordinal,
    sticky: field.sticky,
    rtl: field.rtl,
    isSortField: field.isSortField,
  })),
  cardTemplates: basic.cardTemplates.map((template, ordinal) => ({
    id: `t${ordinal}`,
    noteTypeId: "nt_basic",
    name: template.name,
    ordinal,
    frontTemplate: template.frontTemplate,
    backTemplate: template.backTemplate,
    deckOverrideId: null,
  })),
  createdAt: 0,
  updatedAt: 0,
};

describe("markUnavailableAudio", () => {
  test("swaps only the replay buttons of missing downloaded audio for the offline placeholder", async () => {
    const fields = {
      Front:
        "[sound:openstudy-media://kept] [anki:tts lang=en_US]Hi[/anki:tts] [sound:openstudy-media://gone]",
      Back: "",
    };
    const [spec] = await listCards(noteType, { fields });
    if (!spec) throw new Error("Basic Note did not generate a Card");
    const prepared = await prepare({
      noteType,
      note: { fields, tags: [] },
      deckContext: { deckPath: "Deck" },
      generationKey: spec.generationKey,
    });
    const html = markUnavailableAudio(prepared.front.html, prepared.front.audio, {
      blobs: { kept: new Blob(["x"]) },
    });

    expect(html).toContain('aria-label="Replay audio 1"');
    expect(html).toContain('aria-label="Replay speech 2"');
    expect(html).not.toContain('aria-label="Replay audio 3"');
    expect(html.match(/data-openstudy-missing-media/g)).toHaveLength(1);
  });
});
