import { describe, expect, test } from "bun:test";
import {
  type NoteType,
  STANDARD_BUILTIN_NOTE_TYPES,
  type StandardBuiltInNoteTypeKind,
} from "@openstudy/domain";
import { prepare } from "./runtime";

function buildStandardNoteType(
  kind: StandardBuiltInNoteTypeKind,
  overrides?: Partial<NoteType>,
): NoteType {
  const spec = STANDARD_BUILTIN_NOTE_TYPES.find((item) => item.builtInKind === kind);
  if (!spec) {
    throw new Error(`Missing built-in spec for ${kind}`);
  }
  const noteTypeId = `nt_${kind}`;
  return {
    id: noteTypeId,
    collectionId: "col_1",
    name: spec.name,
    kind: "standard",
    builtInKind: spec.builtInKind,
    css: spec.css,
    fields: spec.fields.map((field, ordinal) => ({
      id: `${noteTypeId}_f_${ordinal}`,
      name: field.name,
      kind: field.kind,
      ordinal,
      sticky: field.sticky,
      rtl: field.rtl,
      isSortField: field.isSortField,
    })),
    cardTemplates: spec.cardTemplates.map((tpl, ordinal) => ({
      id: `${noteTypeId}_tpl_${ordinal}`,
      noteTypeId,
      name: tpl.name,
      ordinal,
      frontTemplate: tpl.frontTemplate,
      backTemplate: tpl.backTemplate,
      deckOverrideId: null,
    })),
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("prepare — Mustache, special fields, chained filters & strict Front/Back separation", () => {
  test("renders Basic front and back strictly separated with FrontSide and <hr id=answer>", async () => {
    const basic = buildStandardNoteType("basic");
    const prepared = await prepare({
      noteType: basic,
      note: {
        fields: { Front: "What is 2 + 2?", Back: "SECRET_BACK_4" },
        tags: ["math"],
      },
      generationKey: "nt_basic_tpl_0",
      deckContext: { deckPath: "STEM::Math" },
      seed: "seed-1",
    });

    expect(prepared.front.html).toContain("What is 2 + 2?");
    expect(prepared.front.hasTypeIn).toBe(false);
    expect(JSON.stringify(prepared.front)).not.toContain("SECRET_BACK_4");
    expect(JSON.stringify(prepared.front)).not.toContain("id=answer");

    expect(prepared.back.html).toContain("What is 2 + 2?");
    expect(prepared.back.html).toContain("<hr id=answer>");
    expect(prepared.back.html).toContain("SECRET_BACK_4");
  });

  test("evaluates special fields (Deck, Subdeck, Tags, Type, Card, CardFlag -> '') and conditionals", async () => {
    const custom = buildStandardNoteType("basic", {
      name: "Vocabulary",
      cardTemplates: [
        {
          id: "tpl_meta",
          noteTypeId: "nt_basic",
          name: "Recognition",
          ordinal: 0,
          frontTemplate: [
            "{{FrontSide}}",
            "{{Front}}",
            '<div class="meta">{{Deck}} | {{Subdeck}} | {{Tags}} | {{Type}} | {{Card}} | [{{CardFlag}}]</div>',
            "{{#Tags}}<span class='has-tags'>tagged</span>{{/Tags}}",
            "{{^Back}}<span class='no-back'>missing</span>{{/Back}}",
          ].join("\n"),
          backTemplate: "{{FrontSide}}<hr id=answer>{{#Back}}<em>{{Back}}</em>{{/Back}}",
          deckOverrideId: null,
        },
      ],
    });

    const prepared = await prepare({
      noteType: custom,
      note: {
        fields: { Front: "Bonjour", Back: "Hello" },
        tags: ["french", "greetings::basic"],
      },
      generationKey: "tpl_meta",
      deckContext: { deckPath: "Languages::French::Core" },
    });

    // {{FrontSide}} on front must render empty
    expect(prepared.front.html).toContain(
      '<div class="meta">Languages::French::Core | Core | french greetings::basic | Vocabulary | Recognition | []</div>',
    );
    expect(prepared.front.html).toContain("<span class='has-tags'>tagged</span>");
    expect(prepared.front.html).not.toContain("missing");
    expect(JSON.stringify(prepared.front)).not.toContain("Hello");

    expect(prepared.back.html).toContain("<em>Hello</em>");
    expect(prepared.back.html).toContain("Bonjour");
  });

  test("evaluates text:, hint:, furigana:, kanji:, kana: and right-to-left filter chaining", async () => {
    const custom = buildStandardNoteType("basic", {
      cardTemplates: [
        {
          id: "tpl_filters",
          noteTypeId: "nt_basic",
          name: "Filters",
          ordinal: 0,
          frontTemplate: [
            '<div id="t">{{text:Front}}</div>',
            '<div id="f">{{furigana:Front}}</div>',
            '<div id="kj">{{kanji:Front}}</div>',
            '<div id="kn">{{kana:Front}}</div>',
            '<div id="ft">{{furigana:text:Front}}</div>',
            '<div id="tf">{{text:furigana:Front}}</div>',
            '<div id="hk">{{hint:kana:Front}}</div>',
            '<div id="he">{{hint:EmptyField}}</div>',
          ].join(""),
          backTemplate: "{{Back}}",
          deckOverrideId: null,
        },
      ],
    });

    const prepared = await prepare({
      noteType: custom,
      note: {
        fields: {
          Front: "<b>食[た]べる</b> &amp; 日本語[にほんご]",
          Back: "to eat & Japanese",
          EmptyField: "",
        },
        tags: [],
      },
      generationKey: "tpl_filters",
      deckContext: { deckPath: "Default" },
    });

    const html = prepared.front.html;
    // text: strips <b> and decodes &amp; then escapes safely
    expect(html).toContain('<div id="t">食[た]べる &amp; 日本語[にほんご]</div>');
    // furigana: transforms outside tags
    expect(html).toContain(
      '<div id="f"><b><ruby>食<rt>た</rt></ruby>べる</b> &amp;<ruby>日本語<rt>にほんご</rt></ruby></div>',
    );
    expect(html).toContain('<div id="kj"><b>食べる</b> &amp;日本語</div>');
    expect(html).toContain('<div id="kn"><b>たべる</b> &amp;にほんご</div>');
    // Right-to-left: text: first strips <b>, then furigana: adds <ruby>
    expect(html).toContain(
      '<div id="ft"><ruby>食<rt>た</rt></ruby>べる &amp;<ruby>日本語<rt>にほんご</rt></ruby></div>',
    );
    // Right-to-left: furigana: adds <ruby>, then text: strips all tags leaving text
    expect(html).toContain('<div id="tf">食たべる &amp;日本語にほんご</div>');
    // hint: wraps kana output in accessible reveal toggle
    expect(html).toContain("data-openstudy-hint-toggle");
    expect(html).toContain("Show Front");
    expect(html).toContain("<b>たべる</b> &amp;にほんご");
    // Empty hint renders nothing
    expect(html).toContain('<div id="he"></div>');
  });

  test("Type-in cards keep expected answer completely absent from front payload and support nc:/ci:/chained filters", async () => {
    const typeIn = buildStandardNoteType("basic_type_in", {
      cardTemplates: [
        {
          id: "tpl_type_mods",
          noteTypeId: "nt_basic_type_in",
          name: "Card 1",
          ordinal: 0,
          frontTemplate: "{{Front}}\n\n{{type:nc:ci:kana:Back}}\n\n{{type:Front}}",
          backTemplate: "{{FrontSide}}\n\n<hr id=answer>\n\n{{type:nc:ci:kana:Back}}",
          deckOverrideId: null,
        },
      ],
    });

    const prepared = await prepare({
      noteType: typeIn,
      note: {
        fields: { Front: "Japanese word for coffee", Back: "珈琲[café]" },
        tags: [],
      },
      generationKey: "tpl_type_mods",
      deckContext: { deckPath: "Default" },
    });

    expect(prepared.front.hasTypeIn).toBe(true);
    expect(prepared.front.controls).toEqual([
      {
        kind: "type_in",
        fieldName: "Back",
        ignoreCase: true,
        ignoreCombining: true,
      },
    ]);
    // Max 1 type: input rendered on front
    const inputCount = (prepared.front.html.match(/data-openstudy-type-input/g) ?? []).length;
    expect(inputCount).toBe(1);

    // STRICT separation: expected answer MUST NOT appear anywhere in prepared.front!
    expect(JSON.stringify(prepared.front)).not.toContain("café");
    expect(JSON.stringify(prepared.front)).not.toContain("珈琲");

    // Host-side grading spec has the resolved expected answer
    expect(prepared.typeIn).toEqual({
      fieldName: "Back",
      expectedAnswer: "café",
      ignoreCase: true,
      ignoreCombining: true,
    });

    // Back expands {{FrontSide}} WITHOUT duplicating the front <input>
    expect(prepared.back.html).not.toContain("data-openstudy-type-input");
    expect(prepared.back.html).toContain("<hr id=answer>");
  });

  test("does not turn untrusted Anki sound references into host audio requests", async () => {
    const prepared = await prepare({
      noteType: buildStandardNoteType("basic"),
      note: {
        fields: {
          Front:
            "Listen [sound:clip.wav] [sound:https://example.invalid/clip.wav] [sound:/private/clip]",
          Back: "Answer",
        },
        tags: [],
      },
      generationKey: "nt_basic_tpl_0",
      deckContext: { deckPath: "Default" },
    });
    expect(prepared.front.html).toContain("Listen");
    expect(prepared.front.audio).toEqual([]);
  });

  test("extracts frontAudio and backAudio separately (no FrontSide audio replay) and collects mediaAssetIds", async () => {
    const basic = buildStandardNoteType("basic", {
      css: ".card { background-image: url('openstudy-media://bg-1'); }",
    });

    const prepared = await prepare({
      noteType: basic,
      note: {
        fields: {
          Front: 'Listen [sound:openstudy-media://aud-front] <img src="openstudy-media://img-1">',
          Back: "Answer [sound:openstudy-media://aud-back]",
        },
        tags: [],
      },
      generationKey: "nt_basic_tpl_0",
      deckContext: { deckPath: "Default" },
    });

    expect(prepared.front.audio).toEqual([
      {
        kind: "sound",
        index: 0,
        src: "openstudy-media://aud-front",
        mediaAssetId: "aud-front",
      },
    ]);
    expect(prepared.back.audio).toEqual([
      {
        kind: "sound",
        index: 0,
        src: "openstudy-media://aud-back",
        mediaAssetId: "aud-back",
      },
    ]);
    expect(prepared.front.html).not.toContain("[sound:");
    expect(prepared.back.html).not.toContain("[sound:");
    expect(prepared.front.html).toContain('data-openstudy-audio-index="0"');
    expect(prepared.back.html).toContain('data-openstudy-audio-index="0"');
    expect(prepared.mediaAssetIds).toEqual(["aud-front", "img-1", "aud-back", "bg-1"]);
  });

  test("parses {{tts ...}} filters and [anki:tts] tags into ordered cues alongside [sound:] with FrontSide non-replay isolation", async () => {
    const ttsType = buildStandardNoteType("basic", {
      cardTemplates: [
        {
          id: "tpl_tts",
          noteTypeId: "nt_basic",
          name: "Card 1",
          ordinal: 0,
          frontTemplate:
            "{{Front}} {{tts ja_JP voices=Apple_Kyoko,Google_Japanese speed=0.85:kana:Front}} {{tts en_US:Empty}}",
          backTemplate:
            '{{FrontSide}}<hr id=answer>{{Back}} {{tts en-US speed=1.2 voices="Google US English,Samantha":Back}}',
          deckOverrideId: null,
        },
      ],
    });

    const prepared = await prepare({
      noteType: ttsType,
      note: {
        fields: {
          Front:
            "[sound:openstudy-media://aud-1] 食[た]べる [anki:tts lang=fr_FR voices=Thomas speed=0.9]<b>Bonjour</b> &amp; salut[/anki:tts]",
          Back: "[anki:tts lang=es_ES]Hola mundo[/anki:tts] [sound:openstudy-media://aud-2] Good morning",
          Empty: "   ",
        },
        tags: [],
      },
      generationKey: "tpl_tts",
      deckContext: { deckPath: "Default" },
    });

    // Front has 3 ordered cues: sound -> inline [anki:tts] -> template {{tts ...:kana:Front}}
    // Empty {{tts en_US:Empty}} emits no cue.
    expect(prepared.front.audio).toEqual([
      {
        kind: "sound",
        index: 0,
        src: "openstudy-media://aud-1",
        mediaAssetId: "aud-1",
      },
      {
        kind: "tts",
        index: 1,
        text: "Bonjour & salut",
        lang: "fr-FR",
        voices: ["Thomas"],
        speed: 0.9,
      },
      {
        kind: "tts",
        index: 2,
        text: "たべる",
        lang: "ja-JP",
        voices: ["Apple_Kyoko", "Google_Japanese"],
        speed: 0.85,
      },
    ]);

    // Front renders accessible in-frame replay trigger buttons for all 3 cues, with raw tags removed
    expect(prepared.front.html).not.toContain("[sound:");
    expect(prepared.front.html).not.toContain("[anki:tts");
    expect(prepared.front.html).toContain('data-openstudy-audio-index="0"');
    expect(prepared.front.html).toContain('data-openstudy-audio-index="1"');
    expect(prepared.front.html).toContain('data-openstudy-audio-index="2"');

    // Back has ONLY its own 3 cues (no Front audio or Front TTS replayed via {{FrontSide}})
    expect(prepared.back.audio).toEqual([
      {
        kind: "tts",
        index: 0,
        text: "Hola mundo",
        lang: "es-ES",
        voices: [],
        speed: 1,
      },
      {
        kind: "sound",
        index: 1,
        src: "openstudy-media://aud-2",
        mediaAssetId: "aud-2",
      },
      {
        kind: "tts",
        index: 2,
        text: "Good morning",
        lang: "en-US",
        voices: ["Google US English", "Samantha"],
        speed: 1.2,
      },
    ]);

    // FrontSide replay buttons are stripped from Back so Back's in-frame buttons match Back indices 1:1
    const backReplayIndices = Array.from(
      prepared.back.html.matchAll(/data-openstudy-audio-index="(\d+)"/g),
      (m) => Number(m[1]),
    );
    expect(backReplayIndices).toEqual([0, 1, 2]);
    expect(prepared.back.html).not.toContain("[anki:tts");
  });

  test("renders video/* [sound:openstudy-media://<id>] assets as inline <video controls> while keeping audio/* host-owned", async () => {
    const basic = buildStandardNoteType("basic");

    const prepared = await prepare({
      noteType: basic,
      note: {
        fields: {
          Front:
            "Watch [sound:openstudy-media://vid-front-1] and listen [sound:openstudy-media://aud-front-1]",
          Back: "Clip [sound:openstudy-media://vid-back-1]",
        },
        tags: [],
      },
      generationKey: "nt_basic_tpl_0",
      deckContext: { deckPath: "Default" },
      mediaMimeTypes: {
        "vid-front-1": "video/webm",
        "aud-front-1": "audio/wav",
        "vid-back-1": "video/mp4",
      },
    });

    // Video assets render inline <video controls> inside card HTML and are NOT host audio cues
    expect(prepared.front.html).toContain("<video ");
    expect(prepared.front.html).toContain("controls");
    expect(prepared.front.html).toContain('src="openstudy-media://vid-front-1"');
    expect(prepared.front.audio).toEqual([
      {
        kind: "sound",
        index: 0,
        src: "openstudy-media://aud-front-1",
        mediaAssetId: "aud-front-1",
      },
    ]);
    expect(prepared.front.mediaAssetIds).toEqual(["vid-front-1", "aud-front-1"]);

    // Back has inline <video> for vid-back-1 and 0 host audio cues (front audio never replays)
    expect(prepared.back.html).toContain('src="openstudy-media://vid-back-1"');
    expect(prepared.back.audio).toEqual([]);
    expect(prepared.back.mediaAssetIds).toContain("vid-front-1");
    expect(prepared.back.mediaAssetIds).toContain("vid-back-1");
    expect(prepared.mediaAssetIds).toEqual(["vid-front-1", "aud-front-1", "vid-back-1"]);
  });
});
