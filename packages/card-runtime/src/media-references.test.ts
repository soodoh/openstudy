import { describe, expect, test } from "bun:test";
import type { NoteType } from "@openstudy/domain";
import {
  extractMediaAssetIds,
  extractMediaAssetIdsFromCss,
  extractMediaAssetIdsFromHtml,
  extractMediaAssetIdsFromImageOcclusion,
  extractMediaAssetIdsFromNote,
  extractMediaAssetIdsFromNoteType,
  formatMediaAssetUri,
  OPENSTUDY_MEDIA_SCHEME,
  parseMediaAssetUri,
  rewriteAudioCues,
  rewriteMediaAssetUris,
  rewriteMediaReferencesInHtml,
} from "./media-references";

describe("media reference URI formatting and parsing", () => {
  test("formats and parses valid canonical openstudy-media:// URIs and rejects unsafe values", () => {
    expect(OPENSTUDY_MEDIA_SCHEME).toBe("openstudy-media://");
    expect(formatMediaAssetUri("asset_01-abc.png")).toBe("openstudy-media://asset_01-abc.png");
    expect(parseMediaAssetUri("openstudy-media://asset_01-abc.png")).toBe("asset_01-abc.png");
    expect(parseMediaAssetUri("  openstudy-media://asset-1  ")).toBe("asset-1");

    expect(parseMediaAssetUri("https://example.com/a.png")).toBeNull();
    expect(parseMediaAssetUri("openstudy-media://")).toBeNull();
    expect(parseMediaAssetUri("openstudy-media://../etc/passwd")).toBeNull();
    expect(parseMediaAssetUri("openstudy-media://a/b")).toBeNull();
    expect(parseMediaAssetUri("openstudy-media://..")).toBeNull();
    expect(parseMediaAssetUri("openstudy-media://.")).toBeNull();
  });
});

describe("extractMediaAssetIdsFromHtml", () => {
  test("extracts openstudy-media:// IDs from src, data, poster attributes, [sound:], and inline CSS", () => {
    const html = [
      '<img SRC="openstudy-media://img-double" alt="a">',
      "<img src='openstudy-media://img-single'>",
      "<img src=openstudy-media://img-unquoted>",
      '<video controls poster="openstudy-media://poster-1" src="openstudy-media://vid-1">',
      '  <source src="openstudy-media://vid-source-1" type="video/mp4">',
      "</video>",
      '<audio src="openstudy-media://aud-tag-1"></audio>',
      '<object data="openstudy-media://obj-data-1"></object>',
      "<p>[sound:openstudy-media://aud-cue-1] and [SOUND: openstudy-media://aud-cue-2 ]</p>",
      '<style>.bg { background: url("openstudy-media://inline-style-1"); }</style>',
      "<div style=\"background-image: url('openstudy-media://attr-style-1')\"></div>",
      "<!-- <img src='openstudy-media://commented-out'> -->",
      "<p>Documentation mention: openstudy-media://not-a-real-reference</p>",
      '<img src="https://evil.example/external.png">',
    ].join("\n");

    expect(extractMediaAssetIdsFromHtml(html)).toEqual([
      "img-double",
      "img-single",
      "img-unquoted",
      "poster-1",
      "vid-1",
      "vid-source-1",
      "aud-tag-1",
      "obj-data-1",
      "aud-cue-1",
      "aud-cue-2",
      "inline-style-1",
      "attr-style-1",
    ]);
  });

  test("decodes HTML entities inside media attributes", () => {
    const html = '<img src="openstudy-media&#58;//entity-img-1">';
    expect(extractMediaAssetIdsFromHtml(html)).toEqual(["entity-img-1"]);
  });
});

describe("extractMediaAssetIdsFromCss", () => {
  test("extracts quoted, single-quoted, and unquoted url(...) references while ignoring comments", () => {
    const css = `
      /* @font-face { src: url("openstudy-media://commented-font"); } */
      @font-face {
        font-family: "CardFont";
        src: url('openstudy-media://font-woff2') format("woff2"),
             URL( openstudy-media://font-ttf ) format("truetype");
      }
      .card {
        background-image: url("openstudy-media://bg-1"), url("https://external.example/bg.png");
      }
    `;

    expect(extractMediaAssetIdsFromCss(css)).toEqual(["font-woff2", "font-ttf", "bg-1"]);
  });
});

describe("extractMediaAssetIdsFromImageOcclusion", () => {
  test("extracts structured imageAssetId from JSON string or object payloads", () => {
    expect(
      extractMediaAssetIdsFromImageOcclusion(
        JSON.stringify({
          imageAssetId: "io-base-1",
          naturalWidth: 800,
          naturalHeight: 600,
          revealMode: "hide-all-guess-one",
          shapes: [],
        }),
      ),
    ).toEqual(["io-base-1"]);

    expect(
      extractMediaAssetIdsFromImageOcclusion({
        imageAssetId: "openstudy-media://io-base-2",
      }),
    ).toEqual(["io-base-2"]);

    expect(extractMediaAssetIdsFromImageOcclusion("not json")).toEqual([]);
    expect(
      extractMediaAssetIdsFromImageOcclusion(JSON.stringify({ imageAssetId: "../bad" })),
    ).toEqual([]);
    expect(extractMediaAssetIdsFromImageOcclusion(null)).toEqual([]);
  });
});

describe("extractMediaAssetIds across Note, NoteType, and unified inputs", () => {
  const noteType: NoteType = {
    id: "nt-mixed",
    collectionId: "col-1",
    name: "Mixed Note Type",
    kind: "image_occlusion",
    builtInKind: "image_occlusion",
    css: "@font-face { font-family: Custom; src: url('openstudy-media://font-1'); }",
    fields: [
      {
        id: "f1",
        name: "Occlusion",
        kind: "image_occlusion",
        ordinal: 0,
        sticky: false,
        rtl: false,
      },
      { id: "f2", name: "Header", kind: "rich_text", ordinal: 1, sticky: false, rtl: false },
      { id: "f3", name: "Cloze", kind: "cloze_text", ordinal: 2, sticky: false, rtl: false },
      { id: "f4", name: "Plain", kind: "plain_text", ordinal: 3, sticky: false, rtl: false },
    ],
    cardTemplates: [
      {
        id: "tpl-1",
        noteTypeId: "nt-mixed",
        name: "Card 1",
        ordinal: 0,
        frontTemplate:
          '<img src="openstudy-media://tpl-logo">{{Header}}<object data="openstudy-media://tpl-obj"></object>',
        backTemplate:
          '{{FrontSide}}[sound:openstudy-media://tpl-chime]<video poster="openstudy-media://tpl-poster"></video>',
        deckOverrideId: null,
      },
    ],
    createdAt: 0,
    updatedAt: 0,
  };

  test("extracts references from Note fields according to field kind", () => {
    const ids = extractMediaAssetIdsFromNote(noteType, {
      Occlusion: JSON.stringify({ imageAssetId: "io-img-1", shapes: [] }),
      Header: '<img src="openstudy-media://rich-img-1">',
      Cloze:
        '{{c1::<img src="openstudy-media://cloze-img-1">}} [sound:openstudy-media://cloze-aud-1]',
      Plain:
        "plain text with [sound:openstudy-media://plain-aud-1] and <img src='openstudy-media://ignored-in-plain'>",
    });

    expect(ids).toEqual(["io-img-1", "rich-img-1", "cloze-img-1", "cloze-aud-1", "plain-aud-1"]);
  });

  test("extracts references from Note Type CSS and all Card Templates", () => {
    expect(extractMediaAssetIdsFromNoteType(noteType)).toEqual([
      "font-1",
      "tpl-logo",
      "tpl-obj",
      "tpl-chime",
      "tpl-poster",
    ]);
  });

  test("deduplicates across all unified extractMediaAssetIds input channels", () => {
    const ids = extractMediaAssetIds({
      noteType,
      note: {
        noteType,
        fields: {
          Occlusion: JSON.stringify({ imageAssetId: "io-img-1" }),
          Header: '<img src="openstudy-media://tpl-logo"><img src="openstudy-media://note-img-1">',
        },
      },
      imageOcclusionPayloads: ['{"imageAssetId":"io-extra-2"}'],
      extraAssetIds: ["io-img-1", "extra-1"],
    });

    expect(ids).toEqual([
      "font-1",
      "tpl-logo",
      "tpl-obj",
      "tpl-chime",
      "tpl-poster",
      "io-img-1",
      "note-img-1",
      "io-extra-2",
      "extra-1",
    ]);
  });
});

test("rewrites supported markup without editing script text, comments, or other attributes", () => {
  const script = `<script>const markup = '<img src="caf&#233;.png"> [sound:clip.wav]';</script>`;
  const comment = '<!-- <img src="café.png"> -->';
  const input = [
    script,
    comment,
    `1 < 2 <img alt='caf&#233;.png' SRC='caf&#233;.png'>`,
    `<object data=café.png></object>`,
    `<video poster="café.png"><source src="movie.webm"></video>`,
    `<div style="color: red; background-image: url(&quot;café.png&quot;)"></div>`,
    `[sound: clip.wav]`,
    `<style>/* url(café.png) */ .icon { background-image: url(café.png) }</style>`,
  ].join("\n");
  const visited: string[] = [];
  const rewritten = rewriteMediaReferencesInHtml(input, (url) => {
    visited.push(url);
    return url === "café.png" ? "openstudy-media://image" : undefined;
  });
  expect(visited).toEqual([
    "café.png",
    "café.png",
    "café.png",
    "movie.webm",
    "café.png",
    "clip.wav",
    "café.png",
  ]);
  expect(rewritten).toContain(script);
  expect(rewritten).toContain(comment);
  expect(rewritten).toContain(`alt='caf&#233;.png' SRC="openstudy-media://image"`);
  expect(rewritten).toContain(`<object data="openstudy-media://image">`);
  expect(rewritten).toContain(`<video poster="openstudy-media://image">`);
  expect(rewritten).toContain(`<source src="movie.webm">`);
  expect(rewritten).toContain(`background-image: url(&quot;openstudy-media://image&quot;)`);
  expect(rewritten).toContain(
    `/* url(café.png) */ .icon { background-image: url("openstudy-media://image") }`,
  );
  expect(extractMediaAssetIdsFromHtml(rewritten)).toEqual(["image"]);
});

describe("rewriteMediaAssetUris and rewriteAudioCues", () => {
  test("rewrites openstudy-media:// URIs in HTML, CSS, and audio cues while leaving unresolved URIs intact", () => {
    const map: Record<string, string> = {
      "img-1": "https://study.example.com/api/media/img-1?u=u1&exp=999&sig=abc",
      "font-1": "https://study.example.com/api/media/font-1?u=u1&exp=999&sig=def",
      "aud-1": "https://study.example.com/api/media/aud-1?u=u1&exp=999&sig=ghi",
    };
    const resolver = (id: string) => map[id] ?? null;

    const rewrittenHtml = rewriteMediaAssetUris(
      '<img src="openstudy-media://img-1"><img src="openstudy-media://missing-1">',
      resolver,
    );
    expect(rewrittenHtml).toBe(
      '<img src="https://study.example.com/api/media/img-1?u=u1&exp=999&sig=abc"><img src="openstudy-media://missing-1">',
    );

    const rewrittenCss = rewriteMediaAssetUris(
      `@font-face { src: url("openstudy-media://font-1"); }`,
      resolver,
    );
    expect(rewrittenCss).toBe(
      `@font-face { src: url("https://study.example.com/api/media/font-1?u=u1&exp=999&sig=def"); }`,
    );

    const rewrittenAudio = rewriteAudioCues(
      [
        { kind: "sound", index: 0, src: "openstudy-media://aud-1", mediaAssetId: "aud-1" },
        {
          kind: "sound",
          index: 1,
          src: "openstudy-media://missing-aud",
          mediaAssetId: "missing-aud",
        },
        { kind: "sound", index: 2, src: "legacy.mp3", mediaAssetId: null },
        {
          kind: "tts",
          index: 3,
          text: "Bonjour",
          lang: "fr-FR",
          voices: ["Thomas"],
          speed: 1,
        },
      ],
      resolver,
    );
    expect(rewrittenAudio).toEqual([
      {
        kind: "sound",
        index: 0,
        src: "https://study.example.com/api/media/aud-1?u=u1&exp=999&sig=ghi",
        mediaAssetId: "aud-1",
      },
      {
        kind: "sound",
        index: 1,
        src: "openstudy-media://missing-aud",
        mediaAssetId: "missing-aud",
      },
      { kind: "sound", index: 2, src: "legacy.mp3", mediaAssetId: null },
      {
        kind: "tts",
        index: 3,
        text: "Bonjour",
        lang: "fr-FR",
        voices: ["Thomas"],
        speed: 1,
      },
    ]);
  });
});
