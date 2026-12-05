import { describe, expect, test } from "bun:test";
import {
  classifyUploadableMediaFile,
  findClozeRangesInText,
  findCurrentClozeOrdinal,
  findNextClozeOrdinal,
  findSoundCueRangesInText,
  formatUploadedMediaSnippet,
  insertMathJaxDelimiters,
  normalizeEditorHtml,
  wrapTextInCloze,
} from "./note-editor-helpers";

describe("note-editor-helpers", () => {
  describe("normalizeEditorHtml", () => {
    test("normalizes empty TipTap paragraph wrappers to empty string", () => {
      expect(normalizeEditorHtml("")).toBe("");
      expect(normalizeEditorHtml("<p></p>")).toBe("");
      expect(normalizeEditorHtml("<p><br></p>")).toBe("");
      expect(normalizeEditorHtml("<p>   </p>")).toBe("");
      expect(normalizeEditorHtml("<p>\u00a0</p>")).toBe("");
    });

    test("preserves canonical rich HTML and openstudy-media:// references while sanitizing disallowed tags/attrs", () => {
      const input =
        '<p><strong>H<sub>2</sub>O</strong> and E=mc<sup>2</sup></p><p><img src="openstudy-media://asset-1" alt="diagram" onerror="alert(1)"></p><script>alert(2)</script>';
      const output = normalizeEditorHtml(input);
      expect(output).toContain("<strong>H<sub>2</sub>O</strong>");
      expect(output).toContain("E=mc<sup>2</sup>");
      expect(output).toContain('<img src="openstudy-media://asset-1" alt="diagram">');
      expect(output).not.toContain("onerror");
      expect(output).not.toContain("<script>");
    });

    test("keeps non-empty media-only HTML (img or [sound:])", () => {
      expect(normalizeEditorHtml('<p><img src="openstudy-media://img-1" alt="photo"></p>')).toBe(
        '<p><img src="openstudy-media://img-1" alt="photo"></p>',
      );
      expect(normalizeEditorHtml("<p>[sound:openstudy-media://aud-1]</p>")).toBe(
        "<p>[sound:openstudy-media://aud-1]</p>",
      );
    });
  });

  describe("Cloze ordinal helpers and range scanning", () => {
    test("computes next and current cloze ordinals across single, multi-ordinal, and nested clozes", () => {
      expect(findNextClozeOrdinal("Plain text")).toBe(1);
      expect(findCurrentClozeOrdinal("Plain text")).toBe(1);

      expect(findNextClozeOrdinal("{{c1::Paris}} is the capital")).toBe(2);
      expect(findCurrentClozeOrdinal("{{c1::Paris}} is the capital")).toBe(1);

      const nested = "{{c1::The {{c2::mitochondria::organelle}} produces {{c1,4::ATP}}}}";
      expect(findNextClozeOrdinal(nested)).toBe(5);
      expect(findCurrentClozeOrdinal(nested)).toBe(4);
    });

    test("wraps selected text cleanly into canonical cloze syntax", () => {
      expect(wrapTextInCloze("mitochondria", 1)).toBe("{{c1::mitochondria}}");
      expect(wrapTextInCloze("mitochondria", 2, "organelle")).toBe(
        "{{c2::mitochondria::organelle}}",
      );
      expect(wrapTextInCloze("", 1)).toBe("{{c1::}}");
    });

    test("finds cloze ranges in text including nested clozes and MathJax closing braces", () => {
      const text = "Formula {{c1::\\(\\frac{1}{2}\\)::half}} and {{c2,3::water}}.";
      const ranges = findClozeRangesInText(text);
      expect(ranges).toEqual([
        {
          start: 8,
          end: 37,
          ordinals: [1],
          label: "c1",
          depth: 0,
        },
        {
          start: 42,
          end: 57,
          ordinals: [2, 3],
          label: "c2,3",
          depth: 0,
        },
      ]);
      expect(text.slice(ranges[0]?.start, ranges[0]?.end)).toBe("{{c1::\\(\\frac{1}{2}\\)::half}}");
      expect(text.slice(ranges[1]?.start, ranges[1]?.end)).toBe("{{c2,3::water}}");

      const nested = "{{c1::Outer {{c2::Inner}}}}";
      const nestedRanges = findClozeRangesInText(nested);
      expect(nestedRanges).toHaveLength(2);
      expect(nestedRanges[0]).toMatchObject({
        start: 0,
        end: nested.length,
        label: "c1",
        depth: 0,
      });
      expect(nestedRanges[1]).toMatchObject({ start: 12, end: 25, label: "c2", depth: 1 });
    });
  });

  describe("Sound cue range scanning", () => {
    test("finds canonical [sound:openstudy-media://<id>] tokens in text", () => {
      const text =
        "Listen [sound:openstudy-media://clip-1] then [sound:openstudy-media://vid_2.mp4]!";
      const ranges = findSoundCueRangesInText(text);
      expect(ranges).toEqual([
        { start: 7, end: 39, mediaAssetId: "clip-1" },
        { start: 45, end: 80, mediaAssetId: "vid_2.mp4" },
      ]);
    });
  });

  describe("Media upload classification and snippet formatting", () => {
    test("classifies allowed raster images, audio, and video while rejecting SVG and unsupported MIME types", () => {
      expect(classifyUploadableMediaFile({ type: "image/png", name: "photo.png" })).toEqual({
        ok: true,
        category: "image",
        mimeType: "image/png",
      });
      expect(classifyUploadableMediaFile({ type: "image/jpg", name: "photo.jpg" })).toEqual({
        ok: true,
        category: "image",
        mimeType: "image/jpeg",
      });
      expect(classifyUploadableMediaFile({ type: "audio/wav", name: "pronunciation.wav" })).toEqual(
        {
          ok: true,
          category: "audio",
          mimeType: "audio/wav",
        },
      );
      expect(classifyUploadableMediaFile({ type: "video/webm", name: "clip.webm" })).toEqual({
        ok: true,
        category: "video",
        mimeType: "video/webm",
      });
      expect(classifyUploadableMediaFile({ type: "image/svg+xml", name: "vector.svg" }).ok).toBe(
        false,
      );
      expect(classifyUploadableMediaFile({ type: "application/pdf", name: "doc.pdf" }).ok).toBe(
        false,
      );
    });

    test("formats uploaded Media Assets as canonical <img> or [sound:openstudy-media://<id>]", () => {
      expect(
        formatUploadedMediaSnippet({
          mediaAssetId: "img-42",
          mimeType: "image/png",
          originalFilename: 'cell "diagram".png',
        }),
      ).toBe('<img src="openstudy-media://img-42" alt="cell &quot;diagram&quot;.png">');

      expect(
        formatUploadedMediaSnippet({
          mediaAssetId: "aud-9",
          mimeType: "audio/mpeg",
          originalFilename: "pronounce.mp3",
        }),
      ).toBe("[sound:openstudy-media://aud-9]");

      expect(
        formatUploadedMediaSnippet({
          mediaAssetId: "vid-3",
          mimeType: "video/webm",
          originalFilename: "demo.webm",
        }),
      ).toBe("[sound:openstudy-media://vid-3]");
    });
  });

  describe("MathJax delimiter helper", () => {
    test("wraps selected text or creates empty cursor-ready inline/display delimiters", () => {
      expect(insertMathJaxDelimiters("x^2 + y^2", "inline")).toEqual({
        text: "\\(x^2 + y^2\\)",
        cursorOffsetFromEnd: 0,
      });
      expect(insertMathJaxDelimiters("", "inline")).toEqual({
        text: "\\(\\)",
        cursorOffsetFromEnd: 2,
      });
      expect(insertMathJaxDelimiters("\\ce{H2O}", "display")).toEqual({
        text: "\\[\\ce{H2O}\\]",
        cursorOffsetFromEnd: 0,
      });
      expect(insertMathJaxDelimiters("", "display")).toEqual({
        text: "\\[\\]",
        cursorOffsetFromEnd: 2,
      });
    });
  });
});
