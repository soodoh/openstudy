import { describe, expect, test } from "bun:test";
import { CLOZE_BUILTIN_NOTE_TYPE, type NoteType } from "@openstudy/domain";
import {
  cardRuntime,
  grade,
  listCards,
  listCardsSync,
  listClozeCards,
  prepare,
  resolveCardTemplateName,
} from "./index";

function makeClozeNoteType(overrides?: Partial<NoteType>): NoteType {
  const noteTypeId = overrides?.id ?? "nt_cloze";
  return {
    id: noteTypeId,
    collectionId: "col_test",
    name: CLOZE_BUILTIN_NOTE_TYPE.name,
    kind: "cloze",
    builtInKind: "cloze",
    css: CLOZE_BUILTIN_NOTE_TYPE.css,
    fields: CLOZE_BUILTIN_NOTE_TYPE.fields.map((field, ordinal) => ({
      id: `${noteTypeId}_f_${ordinal}`,
      name: field.name,
      kind: field.kind,
      ordinal,
      sticky: field.sticky,
      rtl: field.rtl,
      ...(field.isSortField !== undefined ? { isSortField: field.isSortField } : {}),
    })),
    cardTemplates: CLOZE_BUILTIN_NOTE_TYPE.cardTemplates.map((tpl, ordinal) => ({
      id: `${noteTypeId}_tpl_${ordinal}`,
      noteTypeId,
      name: tpl.name,
      ordinal,
      frontTemplate: tpl.frontTemplate,
      backTemplate: tpl.backTemplate,
      deckOverrideId: null,
    })),
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe("@openstudy/card-runtime Cloze listCards", () => {
  test("returns zero cards when Text has no valid positive cloze deletions", async () => {
    const noteType = makeClozeNoteType();

    expect(await listCards(noteType, { fields: { Text: "", "Back Extra": "" } })).toEqual([]);
    expect(
      await listCards(noteType, { fields: { Text: "Just plain text", "Back Extra": "" } }),
    ).toEqual([]);
    expect(
      await listCards(noteType, {
        fields: { Text: "{{c0::zero}} {{c-1::negative}} {{cabc::invalid}}", "Back Extra": "" },
      }),
    ).toEqual([]);
    expect(
      await listCards(noteType, {
        fields: { Text: "{{c1::unclosed deletion", "Back Extra": "" },
      }),
    ).toEqual([]);
    expect(
      await listCards(noteType, {
        fields: { Text: "{{c1::   }}", "Back Extra": "" },
      }),
    ).toEqual([]);
    // Cloze syntax only in Back Extra (not referenced via cloze: on front) does not emit cards
    expect(
      await listCards(noteType, {
        fields: { Text: "Plain text", "Back Extra": "{{c1::hidden in extra}}" },
      }),
    ).toEqual([]);
  });

  test("emits one deterministic CardSpec per distinct positive ordinal sorted ascending with stable generationKey", async () => {
    const noteType = makeClozeNoteType({
      cardTemplates: [
        {
          id: "tpl_cloze_primary",
          noteTypeId: "nt_cloze",
          name: "Cloze",
          ordinal: 0,
          frontTemplate: "{{cloze:Text}}",
          backTemplate: "{{cloze:Text}}<br>\n{{Back Extra}}",
          deckOverrideId: "deck_override_1",
        },
      ],
    });

    const specs = await cardRuntime.listCards(noteType, {
      fields: {
        Text: "{{c3::Paris}} is in {{c1::France::country}}, and {{c1::French}} is spoken there.",
        "Back Extra": "Europe",
      },
    });

    expect(specs).toEqual([
      {
        generationKey: "c1",
        templateId: "tpl_cloze_primary",
        templateName: "Cloze 1",
        ordinal: 1,
        deckOverrideId: "deck_override_1",
      },
      {
        generationKey: "c3",
        templateId: "tpl_cloze_primary",
        templateName: "Cloze 3",
        ordinal: 3,
        deckOverrideId: "deck_override_1",
      },
    ]);
    expect(listCardsSync(noteType, { fields: { Text: "{{c1::a}} {{c3::b}}" } })).toEqual(specs);
    expect(listClozeCards(noteType, { fields: { Text: "{{c1::a}} {{c3::b}}" } })).toEqual(specs);
  });

  test("supports nested clozes, hints, and multi-card ordinals ({{c1,2::...}})", async () => {
    const noteType = makeClozeNoteType();
    const specs = await listCards(noteType, {
      fields: {
        Text: "{{c1::The {{c2::mitochondria::organelle}} produces {{c2,4::ATP::energy}}::cell biology}}",
        "Back Extra": "",
      },
    });

    expect(specs.map((spec) => spec.generationKey)).toEqual(["c1", "c2", "c4"]);
    expect(specs.map((spec) => spec.ordinal)).toEqual([1, 2, 4]);
    expect(specs.map((spec) => spec.templateName)).toEqual(["Cloze 1", "Cloze 2", "Cloze 4"]);
  });

  test("handles Cloze-inside-MathJax braces and media-only clozes accurately", async () => {
    const noteType = makeClozeNoteType();

    const mathSpecs = await listCards(noteType, {
      fields: {
        Text: "\\({{c1::\\frac{1}{\\sqrt{2}}}}\\) and \\[\\ce{2H_{2} + O_{2} -> {{c2::2H_{2}O::product}}}\\] and \\({{c3::\\{a, b\\}}}\\)",
        "Back Extra": "",
      },
    });
    expect(mathSpecs.map((spec) => spec.generationKey)).toEqual(["c1", "c2", "c3"]);

    const mediaSpecs = await listCards(noteType, {
      fields: {
        Text: 'Identify: {{c1::<img src="openstudy-media://img-cell" alt="cell">}}',
        "Back Extra": "",
      },
    });
    expect(mediaSpecs.map((spec) => spec.generationKey)).toEqual(["c1"]);
  });

  test("discovers ordinals across type:cloze:, cloze-only:, and multi-field cloze templates", async () => {
    const noteType = makeClozeNoteType({
      fields: [
        { id: "f0", name: "Text", kind: "cloze_text", ordinal: 0, sticky: false, rtl: false },
        { id: "f1", name: "Text2", kind: "cloze_text", ordinal: 1, sticky: false, rtl: false },
      ],
      cardTemplates: [
        {
          id: "tpl_typed_cloze",
          noteTypeId: "nt_cloze",
          name: "Typed Cloze",
          ordinal: 0,
          frontTemplate: "{{type:ci:nc:cloze:Text}}<br>{{cloze-only:Text2}}",
          backTemplate: "{{cloze:Text}}<br>{{type:ci:nc:cloze:Text}}",
          deckOverrideId: null,
        },
      ],
    });

    const specs = await listCards(noteType, {
      fields: {
        Text: "Capital: {{c2::Tokyo}}",
        Text2: "River: {{c1::Sumida}}",
      },
    });
    expect(specs.map((spec) => spec.generationKey)).toEqual(["c1", "c2"]);
    expect(specs.map((spec) => spec.templateName)).toEqual(["Typed Cloze 1", "Typed Cloze 2"]);
  });
});

describe("@openstudy/card-runtime Cloze prepare & grade", () => {
  test("renders single, duplicate, and hinted clozes with strict Front/Back answer separation", async () => {
    const noteType = makeClozeNoteType();
    const note = {
      fields: {
        Text: "{{c1::Paris::capital city}} is the capital of {{c1::France}}, while {{c2::Tokyo}} is in Japan.",
        "Back Extra": "Geography note",
      },
      tags: ["geo::europe"],
    };

    const c1 = await prepare({
      noteType,
      note,
      generationKey: "c1",
      deckContext: { deckPath: "World::Europe" },
      seed: "c1:0",
    });

    expect(c1.noteTypeKind).toBe("cloze");
    expect(c1.templateName).toBe("Cloze 1");
    expect(c1.front.hasTypeIn).toBe(false);
    expect(c1.typeIn).toBeNull();

    // Front masks c1 (with hint for first, [...] for second) and reveals inactive c2 ("Tokyo")
    expect(c1.front.html).toBe(
      '<span class="cloze" data-ordinal="1">[capital city]</span> is the capital of <span class="cloze" data-ordinal="1">[...]</span>, while Tokyo is in Japan.',
    );

    // STRICT Front/Back separation: active cloze answers & Back Extra MUST NOT appear anywhere in front payload
    const frontSerialized = JSON.stringify(c1.front);
    expect(frontSerialized).not.toContain("Paris");
    expect(frontSerialized).not.toContain("France");
    expect(frontSerialized).not.toContain("Geography note");

    // Back reveals both c1 spans and Back Extra
    expect(c1.back.html).toContain('<span class="cloze" data-ordinal="1">Paris</span>');
    expect(c1.back.html).toContain('<span class="cloze" data-ordinal="1">France</span>');
    expect(c1.back.html).toContain("Tokyo is in Japan.");
    expect(c1.back.html).toContain("Geography note");

    // c2 masks only Tokyo and reveals Paris & France
    const c2 = await prepare({
      noteType,
      note,
      generationKey: "c2",
      deckContext: { deckPath: "World::Europe" },
    });
    expect(c2.front.html).toBe(
      'Paris is the capital of France, while <span class="cloze" data-ordinal="2">[...]</span> is in Japan.',
    );
    expect(JSON.stringify(c2.front)).not.toContain("Tokyo");
    expect(c2.back.html).toContain('<span class="cloze" data-ordinal="2">Tokyo</span>');
  });

  test("renders nested clozes and multi-card ordinals without leaking inner answers on outer front", async () => {
    const noteType = makeClozeNoteType();
    const note = {
      fields: {
        Text: "{{c1::The {{c2::mitochondria::organelle}} produces {{c1,3::ATP}}::cell energy}}",
        "Back Extra": "Cellular respiration",
      },
      tags: [],
    };

    // c1 active: outer c1 hides everything inside (no mitochondria, organelle, ATP leak!)
    const c1 = await prepare({
      noteType,
      note,
      generationKey: "c1",
      deckContext: { deckPath: "Biology" },
    });
    expect(c1.front.html).toBe('<span class="cloze" data-ordinal="1">[cell energy]</span>');
    const c1FrontJson = JSON.stringify(c1.front);
    expect(c1FrontJson).not.toContain("mitochondria");
    expect(c1FrontJson).not.toContain("organelle");
    expect(c1FrontJson).not.toContain("ATP");
    expect(c1.back.html).toContain(
      '<span class="cloze" data-ordinal="1">The mitochondria produces ATP</span>',
    );

    // c2 active: outer c1 unwraps (dropping c1 hint), inner c2 masks with its own hint, c1,3 unwraps to ATP
    const c2 = await prepare({
      noteType,
      note,
      generationKey: "c2",
      deckContext: { deckPath: "Biology" },
    });
    expect(c2.front.html).toBe(
      'The <span class="cloze" data-ordinal="2">[organelle]</span> produces ATP',
    );
    const c2FrontJson = JSON.stringify(c2.front);
    expect(c2FrontJson).not.toContain("mitochondria");
    expect(c2FrontJson).not.toContain("cell energy");
    expect(c2.back.html).toContain(
      'The <span class="cloze" data-ordinal="2">mitochondria</span> produces ATP',
    );

    // c3 active: outer c1 unwraps, inner c2 unwraps, multi-card c1,3 masks ATP!
    const c3 = await prepare({
      noteType,
      note,
      generationKey: "c3",
      deckContext: { deckPath: "Biology" },
    });
    expect(c3.front.html).toBe(
      'The mitochondria produces <span class="cloze" data-ordinal="3">[...]</span>',
    );
    expect(JSON.stringify(c3.front)).not.toContain("ATP");
    expect(c3.back.html).toContain(
      'The mitochondria produces <span class="cloze" data-ordinal="3">ATP</span>',
    );
  });

  test("evaluates cloze-only: and ordinal conditionals ({{#c1}} / {{^c1}}) plus {{Card}}", async () => {
    const noteType = makeClozeNoteType({
      cardTemplates: [
        {
          id: "tpl_cond",
          noteTypeId: "nt_cloze",
          name: "Cloze",
          ordinal: 0,
          frontTemplate:
            "{{#c1}}[First card]{{/c1}}{{^c1}}[Later card]{{/c1}} ({{Card}}) {{cloze:Text}} | only: {{cloze-only:Text}}",
          backTemplate:
            "{{#c2}}[Second back]{{/c2}}{{^c2}}[Not second]{{/c2}} {{cloze:Text}} | answer: {{cloze-only:Text}}",
          deckOverrideId: null,
        },
      ],
    });

    const note = {
      fields: {
        Text: "{{c1::Hydrogen::H}} and {{c1::Oxygen::O}} make {{c2::water}}.",
        "Back Extra": "",
      },
      tags: [],
    };

    const c1 = await prepare({
      noteType,
      note,
      generationKey: "c1",
      deckContext: { deckPath: "Chemistry" },
    });
    expect(c1.front.html).toContain("[First card]");
    expect(c1.front.html).not.toContain("[Later card]");
    expect(c1.front.html).toContain("(Cloze 1)");
    // cloze-only: on Front must never leak expected answers
    expect(JSON.stringify(c1.front)).not.toContain("Hydrogen");
    expect(JSON.stringify(c1.front)).not.toContain("Oxygen");
    expect(c1.front.html).toContain(
      'only: <span class="cloze" data-ordinal="1">[H]</span>, <span class="cloze" data-ordinal="1">[O]</span>',
    );
    expect(c1.back.html).toContain("[Not second]");
    expect(c1.back.html).not.toContain("[Second back]");
    expect(c1.back.html).toContain("answer: Hydrogen, Oxygen");

    const c2 = await prepare({
      noteType,
      note,
      generationKey: "c2",
      deckContext: { deckPath: "Chemistry" },
    });
    expect(c2.front.html).toContain("[Later card]");
    expect(c2.front.html).not.toContain("[First card]");
    expect(c2.front.html).toContain("(Cloze 2)");
    expect(JSON.stringify(c2.front)).not.toContain("water");
    expect(c2.back.html).toContain("[Second back]");
    expect(c2.back.html).not.toContain("[Not second]");
    expect(c2.back.html).toContain("answer: water");
  });

  test("supports type:cloze: combined with nc: and ci: modifiers and produces character-level Attempt diffs", async () => {
    const noteType = makeClozeNoteType({
      cardTemplates: [
        {
          id: "tpl_type_cloze",
          noteTypeId: "nt_cloze",
          name: "Typed Cloze",
          ordinal: 0,
          frontTemplate: "{{cloze:Text}}\n{{type:ci:nc:cloze:Text}}",
          backTemplate: "{{cloze:Text}}<br>\n{{type:ci:nc:cloze:Text}}<br>\n{{Back Extra}}",
          deckOverrideId: null,
        },
      ],
    });

    const note = {
      fields: {
        Text: "Order a {{c1::<b>Café</b>::coffee}} in {{c2::São Paulo}}.",
        "Back Extra": "Accent-insensitive typed cloze",
      },
      tags: [],
    };

    const prepared = await prepare({
      noteType,
      note,
      generationKey: "c1",
      deckContext: { deckPath: "Languages" },
      seed: "typed-cloze:0",
    });

    expect(prepared.front.hasTypeIn).toBe(true);
    expect(prepared.front.html).toContain("data-openstudy-type-input");
    // Expected answer strictly absent from front payload!
    expect(JSON.stringify(prepared.front)).not.toContain("Café");
    expect(JSON.stringify(prepared.front)).not.toContain("Cafe");

    expect(prepared.typeIn).toEqual({
      fieldName: "Text",
      expectedAnswer: "Café",
      ignoreCase: true,
      ignoreCombining: true,
    });

    // Exact match ignoring case & combining diacritics passes
    const passGrade = await grade(prepared, { submittedAnswer: "cafe" });
    expect(passGrade.gradingResult.passed).toBe(true);
    expect(passGrade.diffHtml).toContain("typeGood");
    expect(passGrade.backHtml).toContain('<span class="cloze" data-ordinal="1"><b>Café</b></span>');
    expect(passGrade.backHtml).toContain("typeGood");

    // Typo produces character-level .typeGood / .typeBad / .typeMissed diff
    const failGrade = await grade(prepared, { submittedAnswer: "Cafi" });
    expect(failGrade.gradingResult.passed).toBe(false);
    expect(failGrade.diffHtml).toContain("typeGood");
    expect(failGrade.diffHtml).toContain("typeBad");
    expect(failGrade.diffHtml).toContain("typeMissed");
    expect(failGrade.backHtml).toContain("typeBad");
  });

  test("renders Cloze-inside-MathJax without splitting MathJax delimiters and keeps media inside active cloze off front", async () => {
    const noteType = makeClozeNoteType();

    // 1. Cloze INSIDE MathJax: no <span> tags splitting \(...\) or \[...\]
    const mathInner = await prepare({
      noteType,
      note: {
        fields: {
          Text: "\\(\\frac{1}{{{c1::\\sqrt{2}::denom}}}\\) and \\[\\ce{2H_{2} + O_{2} -> {{c2::2H_{2}O}}}\\]",
          "Back Extra": "",
        },
        tags: [],
      },
      generationKey: "c1",
      deckContext: { deckPath: "Math" },
    });
    expect(mathInner.front.html).toBe(
      "\\(\\frac{1}{[denom]}\\) and \\[\\ce{2H_{2} + O_{2} -> 2H_{2}O}\\]",
    );
    expect(JSON.stringify(mathInner.front)).not.toContain("\\sqrt{2}");
    expect(mathInner.back.html).toContain(
      "\\(\\frac{1}{\\sqrt{2}}\\) and \\[\\ce{2H_{2} + O_{2} -> 2H_{2}O}\\]",
    );

    // 2. MathJax INSIDE Cloze (cloze outside MathJax): wrapped cleanly in <span class="cloze">
    const mathOuter = await prepare({
      noteType,
      note: {
        fields: {
          Text: "Water is {{c1::\\(\\ce{H_{2}O}\\)::formula}}.",
          "Back Extra": "",
        },
        tags: [],
      },
      generationKey: "c1",
      deckContext: { deckPath: "Chemistry" },
    });
    expect(mathOuter.front.html).toBe(
      'Water is <span class="cloze" data-ordinal="1">[formula]</span>.',
    );
    expect(JSON.stringify(mathOuter.front)).not.toContain("H_{2}O");
    expect(mathOuter.back.html).toContain(
      'Water is <span class="cloze" data-ordinal="1">\\(\\ce{H_{2}O}\\)</span>.',
    );

    // 3. Media & audio inside active cloze do not leak into front.mediaAssetIds or front.audio
    const mediaCloze = await prepare({
      noteType,
      note: {
        fields: {
          Text: 'Answer: {{c1::<img src="openstudy-media://ans-img">[sound:openstudy-media://ans-aud]}}',
          "Back Extra": "",
        },
        tags: [],
      },
      generationKey: "c1",
      deckContext: { deckPath: "Media" },
    });
    expect(mediaCloze.front.mediaAssetIds).toEqual([]);
    expect(mediaCloze.front.audio).toEqual([]);
    expect(mediaCloze.back.mediaAssetIds).toEqual(["ans-img", "ans-aud"]);
    expect(mediaCloze.back.audio).toHaveLength(1);
    expect(mediaCloze.back.audio[0]?.kind).toBe("sound");
    if (mediaCloze.back.audio[0]?.kind === "sound") {
      expect(mediaCloze.back.audio[0].mediaAssetId).toBe("ans-aud");
    }
  });

  test("integrates Cloze prepare() with mediaMimeTypes video/audio cues, tts:cloze filters, and FrontSide control stripping", async () => {
    const noteType = makeClozeNoteType({
      cardTemplates: [
        {
          id: "tpl-cloze-av",
          noteTypeId: "nt_cloze",
          name: "Cloze AV",
          ordinal: 0,
          frontTemplate: "{{cloze:Text}}\n{{tts en_US:cloze:Text}}\n{{type:cloze:Text}}",
          backTemplate:
            "{{FrontSide}}<hr id=answer>{{cloze:Text}}\n{{tts en_US speed=0.9:cloze-only:Text}}\n{{type:cloze:Text}}\n{{Back Extra}}",
          deckOverrideId: null,
        },
      ],
    });

    const prepared = await prepare({
      noteType,
      note: {
        fields: {
          Text: "Watch [sound:openstudy-media://vid-front] Listen [sound:openstudy-media://aud-front] Capital is {{c1::Paris::city}}",
          "Back Extra": "Answer audio [sound:openstudy-media://aud-back]",
        },
        tags: [],
      },
      generationKey: "c1",
      deckContext: { deckPath: "Media" },
      mediaMimeTypes: {
        "vid-front": "video/webm",
        "aud-front": "audio/wav",
        "aud-back": "audio/mpeg",
      },
    });

    // Front: video rendered inline, audio + TTS extracted without leaking active cloze answer
    expect(prepared.front.html).toContain("<video ");
    expect(prepared.front.html).toContain('data-openstudy-media-id="vid-front"');
    expect(prepared.front.html).toContain("data-openstudy-type-input");
    expect(JSON.stringify(prepared.front)).not.toContain("Paris");
    expect(prepared.front.audio).toEqual([
      {
        kind: "sound",
        index: 0,
        src: "openstudy-media://aud-front",
        mediaAssetId: "aud-front",
      },
      {
        kind: "tts",
        index: 1,
        text: "Watch Listen Capital is [city]",
        lang: "en-US",
        voices: [],
        speed: 1,
      },
    ]);

    // Back: FrontSide strips front type input & front replay buttons; Back extracts its own cues including tts:cloze-only
    expect(prepared.back.html).not.toContain("data-openstudy-type-input");
    expect(prepared.back.audio).toEqual([
      {
        kind: "sound",
        index: 0,
        src: "openstudy-media://aud-front",
        mediaAssetId: "aud-front",
      },
      {
        kind: "tts",
        index: 1,
        text: "Paris",
        lang: "en-US",
        voices: [],
        speed: 0.9,
      },
      {
        kind: "sound",
        index: 2,
        src: "openstudy-media://aud-back",
        mediaAssetId: "aud-back",
      },
    ]);
  });

  test("resolves Cloze card display names and rejects invalid Cloze generation keys", async () => {
    const noteType = makeClozeNoteType();
    expect(resolveCardTemplateName(noteType, "c1")).toBe("Cloze 1");
    expect(resolveCardTemplateName(noteType, "c12")).toBe("Cloze 12");

    await expect(
      prepare({
        noteType,
        note: { fields: { Text: "{{c1::ok}}", "Back Extra": "" }, tags: [] },
        generationKey: "c0",
        deckContext: { deckPath: "Default" },
      }),
    ).rejects.toThrow(/Cloze generationKey/);
  });
});
