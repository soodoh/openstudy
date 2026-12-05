import { describe, expect, test } from "bun:test";
import type { NoteType } from "@openstudy/domain";
import {
  extractMediaAssetIds,
  OPENSTUDY_MEDIA_SCHEME,
  sanitizeNoteFieldHtml,
  sanitizeNoteFields,
} from "./sanitize";

describe("sanitizeNoteFieldHtml", () => {
  test("preserves allowlisted formatting, lists, tables, ruby, sup/sub, safe inline styles, and data-*", () => {
    const input = [
      '<p data-cue="primary" style="color: #1a2b3c; text-align: center;">',
      "<strong>Bold</strong> <em>Italic</em> <sup>2</sup> <sub>0</sub> ",
      "<ruby>日本語<rp>(</rp><rt>にほんご</rt><rp>)</rp></ruby>",
      "</p>",
      "<ul><li>One</li><li>Two</li></ul>",
      '<table><thead><tr><th colspan="2">Header</th></tr></thead><tbody><tr><td>A</td><td>B</td></tr></tbody></table>',
    ].join("");

    const result = sanitizeNoteFieldHtml(input);

    expect(result).toContain('data-cue="primary"');
    expect(result).toContain("color: #1a2b3c");
    expect(result).toContain("text-align: center");
    expect(result).toContain("<strong>Bold</strong>");
    expect(result).toContain("<em>Italic</em>");
    expect(result).toContain("<sup>2</sup>");
    expect(result).toContain("<sub>0</sub>");
    expect(result).toContain("<ruby>日本語<rp>(</rp><rt>にほんご</rt><rp>)</rp></ruby>");
    expect(result).toContain("<ul><li>One</li><li>Two</li></ul>");
    expect(result).toContain('<th colspan="2">Header</th>');
    expect(result).toContain("<td>A</td><td>B</td>");
  });

  test("strips dangerous elements (<script>, <iframe>, <style>, <svg>, <object>) and on* event handlers", () => {
    const input = [
      '<div onclick="alert(1)" ONMOUSEOVER="steal()" data-ok="yes">',
      "Safe text",
      "<script>window.pwned = true;</script>",
      '<iframe src="https://evil.example">fallback</iframe>',
      "<style>body { display: none; }</style>",
      '<svg onload="alert(2)"><circle r="5"/></svg>',
      '<img src="openstudy-media://img-1" onerror="alert(3)" alt="Diagram">',
      "</div>",
    ].join("");

    const result = sanitizeNoteFieldHtml(input);

    expect(result).toContain("Safe text");
    expect(result).toContain('data-ok="yes"');
    expect(result).toContain('<img src="openstudy-media://img-1" alt="Diagram">');
    expect(result).not.toContain("<script");
    expect(result).not.toContain("window.pwned");
    expect(result).not.toContain("<iframe");
    expect(result).not.toContain("fallback");
    expect(result).not.toContain("<style");
    expect(result).not.toContain("<svg");
    expect(result).not.toContain("onclick");
    expect(result).not.toContain("ONMOUSEOVER");
    expect(result).not.toContain("onerror");
  });

  test("allows openstudy-media:// on media tags and safe link schemes while stripping unsafe URLs and CSS", () => {
    const input = [
      '<a href="https://example.org/docs">Docs</a>',
      '<a href="mailto:study@example.org">Email</a>',
      '<a href="javascript:alert(1)">BadJS</a>',
      '<a href="data:text/html,<script>alert(1)</script>">BadData</a>',
      '<img src="https://tracker.example/pixel.gif" alt="Tracker">',
      '<video controls poster="openstudy-media://poster-1" src="openstudy-media://vid-1"></video>',
      '<span style="color: red; background-image: url(https://evil.example/x); position: fixed; width: expression(alert(1));">Styled</span>',
    ].join("");

    const result = sanitizeNoteFieldHtml(input);

    expect(result).toContain('<a href="https://example.org/docs">Docs</a>');
    expect(result).toContain('<a href="mailto:study@example.org">Email</a>');
    expect(result).toContain("<a>BadJS</a>");
    expect(result).toContain("<a>BadData</a>");
    expect(result).not.toContain("javascript:");
    expect(result).not.toContain("tracker.example");
    expect(result).toContain(
      '<video controls poster="openstudy-media://poster-1" src="openstudy-media://vid-1"></video>',
    );
    expect(result).toContain('style="color: red"');
    expect(result).not.toContain("background-image");
    expect(result).not.toContain("position");
    expect(result).not.toContain("expression");
  });

  test("preserves inline background layers with canonical Media Asset URLs only", () => {
    const input = [
      '<p style="background: url(openstudy-media://one) center/cover no-repeat, url(openstudy-media://two)">Layers</p>',
      '<p style="background: url(openstudy-media://one), url(https://outside.invalid/pixel)">Mixed</p>',
      "<p style=\"background-image: image-set('https://outside.invalid/pixel' 1x)\">External</p>",
    ].join("");
    expect(sanitizeNoteFieldHtml(input)).toBe(
      '<p style="background: url(openstudy-media://one) center/cover no-repeat, url(openstudy-media://two)">Layers</p><p>Mixed</p><p>External</p>',
    );
  });

  test("handles malformed tags, HTML comments, and entity-encoded javascript: URLs safely", () => {
    const input = [
      "<!-- secret comment -->",
      '<a href="&#106;&#97;vascript:alert(1)">Obfuscated</a>',
      '<div data-x="1" onfocus=alert(1)>Hello <b title="a &quot;b&quot;">world</b>',
    ].join("");

    const result = sanitizeNoteFieldHtml(input);

    expect(result).not.toContain("secret comment");
    expect(result).not.toContain("javascript");
    expect(result).not.toContain("onfocus");
    expect(result).toContain("<a>Obfuscated</a>");
    expect(result).toContain('<b title="a &quot;b&quot;">world</b>');
  });
  test("preserves math inequalities and mhchem equilibrium arrows (<, <=, <=>) as escaped text", () => {
    const input = "\\(a < b \\text{ and } c > d\\) and \\(\\ce{A <=> B}\\) and \\(x <= y\\)";
    const result = sanitizeNoteFieldHtml(input);

    expect(result).toBe(
      "\\(a &lt; b \\text{ and } c &gt; d\\) and \\(\\ce{A &lt;=&gt; B}\\) and \\(x &lt;= y\\)",
    );
  });
});

describe("sanitizeNoteFields", () => {
  const sampleNoteType: NoteType = {
    id: "nt_1",
    collectionId: "col_1",
    name: "Basic (type in the answer)",
    kind: "standard",
    builtInKind: "basic_type_in",
    css: "",
    fields: [
      { id: "f1", name: "Front", kind: "rich_text", ordinal: 0, sticky: false, rtl: false },
      { id: "f2", name: "Back", kind: "plain_text", ordinal: 1, sticky: false, rtl: false },
    ],
    cardTemplates: [],
    createdAt: 0,
    updatedAt: 0,
  };

  test("sanitizes rich_text fields and preserves plain_text fields verbatim", () => {
    const sanitized = sanitizeNoteFields(sampleNoteType, {
      Front: '<p onclick="bad()"><b>Question</b><script>evil()</script></p>',
      Back: "a < b && c > d",
    });

    expect(sanitized.Front).toBe("<p><b>Question</b></p>");
    expect(sanitized.Back).toBe("a < b && c > d");
  });
});

describe("extractMediaAssetIds", () => {
  test("extracts deduplicated openstudy-media:// IDs from HTML, [sound:] tags, and CSS", () => {
    expect(OPENSTUDY_MEDIA_SCHEME).toBe("openstudy-media://");

    const ids = extractMediaAssetIds({
      htmlSnippets: [
        '<img src="openstudy-media://asset-img-1"><audio src="openstudy-media://asset-aud-1"></audio>',
        "[sound:openstudy-media://asset-aud-2] [sound:openstudy-media://asset-img-1]",
      ],
      cssSnippets: [
        "@font-face { src: url('openstudy-media://asset-font-1'); }",
        '.bg { background-image: url("openstudy-media://asset-img-2"); }',
      ],
    });

    expect(ids).toEqual([
      "asset-img-1",
      "asset-aud-1",
      "asset-aud-2",
      "asset-font-1",
      "asset-img-2",
    ]);
  });
});
