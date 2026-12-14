import { describe, expect, test } from "bun:test";
import { CLOZE_BUILTIN_NOTE_TYPE, type NoteType } from "@openstudy/domain";
import { containsMathJax, MATHJAX_SKIP_HTML_TAGS, prepare } from "./index";

describe("MATHJAX_SKIP_HTML_TAGS", () => {
  test("exports the canonical MathJax skipped HTML tag list", () => {
    expect(MATHJAX_SKIP_HTML_TAGS).toEqual([
      "script",
      "noscript",
      "style",
      "textarea",
      "pre",
      "code",
      "annotation",
      "annotation-xml",
    ]);
  });
});

describe("containsMathJax", () => {
  test("detects inline \\(...\\), display \\[...\\], mhchem, and standalone AMS environments", () => {
    expect(containsMathJax("Inline: \\(E = mc^2\\).")).toBe(true);
    expect(containsMathJax("<p>Display: \\[\\int_0^1 x^2 \\, dx = \\frac{1}{3}\\]</p>")).toBe(true);
    expect(containsMathJax("Chemistry: \\(\\ce{2H2 + O2 -> 2H2O}\\)")).toBe(true);
    expect(
      containsMathJax("<div>\\begin{align} a &= b + c \\\\ d &= e + f \\end{align}</div>"),
    ).toBe(true);
    expect(containsMathJax("\\begin{equation*} x^2 + y^2 = r^2 \\end{equation*}")).toBe(true);
    expect(containsMathJax("\\(\\frac{1}{2}\\) and multiline \\[a +\nb\\]")).toBe(true);
  });

  test("ignores currency strings ($5, $10, $$100) and dollar-delimited TeX because $ / $$ are disabled", () => {
    expect(containsMathJax("Items cost $5 and $10 today.")).toBe(false);
    expect(containsMathJax("Total: $$100 budget.")).toBe(false);
    expect(containsMathJax("Disabled inline $x^2 + y^2$ and display $$E = mc^2$$.")).toBe(false);
    expect(containsMathJax("Plain HTML <p><strong>Hello</strong> world</p>")).toBe(false);
    expect(containsMathJax("")).toBe(false);
  });

  test("ignores unclosed delimiters, escaped delimiters, comments, attributes, and skipped HTML tags", () => {
    expect(containsMathJax("Unclosed \\(x + 1 without end")).toBe(false);
    expect(containsMathJax("Unclosed \\[a + b without end")).toBe(false);
    expect(containsMathJax("Mismatched \\(a + b\\]")).toBe(false);
    expect(containsMathJax("Empty \\(\\) and \\[\\]")).toBe(false);
    expect(containsMathJax("Escaped \\\\(x + 1\\\\) and \\\\[a + b\\\\]")).toBe(false);
    expect(containsMathJax("<!-- \\(commented out\\) -->")).toBe(false);
    expect(containsMathJax('<a title="\\(attr\\)" data-expr="\\[x\\]">link</a>')).toBe(false);
    expect(containsMathJax("<code>\\(code\\)</code>")).toBe(false);
    expect(containsMathJax("<pre>\\[pre\\]</pre>")).toBe(false);
    expect(containsMathJax("<script>var s = '\\\\(x\\\\)';</script>")).toBe(false);
    expect(containsMathJax("<style>/* \\(x\\) */</style>")).toBe(false);
    expect(containsMathJax("<textarea>\\(x\\)</textarea>")).toBe(false);
    expect(containsMathJax("Unmatched \\begin{align} x = 1 \\end{equation}")).toBe(false);
    // Real math AFTER a skipped tag or attribute is still detected
    expect(containsMathJax("<code>\\(ignored\\)</code> then \\(x^2\\)")).toBe(true);
    expect(containsMathJax("Literal backslash before math: \\\\\\(x^2\\)")).toBe(true);
  });

  test("detects MathJax on both Front and Back of Cloze-inside-MathJax prepared cards", async () => {
    const noteType: NoteType = {
      id: "nt_cloze_math",
      collectionId: "col_test",
      name: CLOZE_BUILTIN_NOTE_TYPE.name,
      kind: "cloze",
      builtInKind: "cloze",
      css: CLOZE_BUILTIN_NOTE_TYPE.css,
      fields: CLOZE_BUILTIN_NOTE_TYPE.fields.map((field, ordinal) => ({
        id: `f_${ordinal}`,
        name: field.name,
        kind: field.kind,
        ordinal,
        sticky: field.sticky,
        rtl: field.rtl,
      })),
      cardTemplates: CLOZE_BUILTIN_NOTE_TYPE.cardTemplates.map((tpl, ordinal) => ({
        id: `tpl_${ordinal}`,
        noteTypeId: "nt_cloze_math",
        name: tpl.name,
        ordinal,
        frontTemplate: tpl.frontTemplate,
        backTemplate: tpl.backTemplate,
        deckOverrideId: null,
      })),
      createdAt: 0,
      updatedAt: 0,
    };

    const prepared = await prepare({
      noteType,
      note: {
        fields: {
          Text: "Solve \\begin{align} x &= {{c1::\\frac{-b}{2a}::vertex}} \\end{align}",
          "Back Extra": "Quadratic vertex",
        },
        tags: [],
      },
      generationKey: "c1",
      deckContext: { deckPath: "Math" },
    });

    expect(containsMathJax(prepared.front.html)).toBe(true);
    expect(containsMathJax(prepared.back.html)).toBe(true);
    expect(prepared.front.html).not.toContain("<span");
    expect(prepared.front.html).toContain("[vertex]");
    expect(prepared.front.html).not.toContain("-b");
    expect(prepared.back.html).toContain("\\frac{-b}{2a}");
  });
});
