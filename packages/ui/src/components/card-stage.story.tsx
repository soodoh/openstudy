import { grade, listCards, type PreparedCard, prepare } from "@openstudy/card-runtime";
import {
  CLOZE_BUILTIN_NOTE_TYPE,
  type NoteType,
  STANDARD_BUILTIN_NOTE_TYPES,
  type StandardBuiltInNoteTypeKind,
} from "@openstudy/domain";
import { useEffect, useState } from "react";
import { Button } from "./button";
import { CardStage, type CardStageSide } from "./card-stage";
import { ThemeProvider } from "./theme-provider";
import { ThemeSwitcher } from "./theme-switcher";

function makeStandardNoteType(kind: StandardBuiltInNoteTypeKind): NoteType {
  const spec = STANDARD_BUILTIN_NOTE_TYPES.find((item) => item.builtInKind === kind);
  if (!spec) {
    throw new Error(`Unknown built-in kind: ${kind}`);
  }
  const id = `nt_${kind}`;
  return {
    id,
    collectionId: "col_story",
    name: spec.name,
    kind: "standard",
    builtInKind: spec.builtInKind,
    css: spec.css,
    fields: spec.fields.map((field, ordinal) => ({
      id: `${id}_f_${ordinal}`,
      name: field.name,
      kind: field.kind,
      ordinal,
      sticky: field.sticky,
      rtl: field.rtl,
      isSortField: field.isSortField,
    })),
    cardTemplates: spec.cardTemplates.map((tpl, ordinal) => ({
      id: `${id}_tpl_${ordinal}`,
      noteTypeId: id,
      name: tpl.name,
      ordinal,
      frontTemplate: tpl.frontTemplate,
      backTemplate: tpl.backTemplate,
      deckOverrideId: null,
    })),
    createdAt: 0,
    updatedAt: 0,
  };
}

const STORY_NOTE_TYPES: Record<StandardBuiltInNoteTypeKind, NoteType> = {
  basic: makeStandardNoteType("basic"),
  basic_reversed: makeStandardNoteType("basic_reversed"),
  basic_optional_reversed: makeStandardNoteType("basic_optional_reversed"),
  basic_type_in: makeStandardNoteType("basic_type_in"),
};

export function StandardNoteTypes() {
  const [kind, setKind] = useState<StandardBuiltInNoteTypeKind>("basic");
  const [addReverse, setAddReverse] = useState(false);
  const [cardIndex, setCardIndex] = useState(0);
  const [side, setSide] = useState<CardStageSide>("front");
  const [cardCount, setCardCount] = useState(0);
  const [prepared, setPrepared] = useState<PreparedCard | null>(null);
  const [typedValue, setTypedValue] = useState("");
  const [gradedBackHtml, setGradedBackHtml] = useState<string | null>(null);
  const [gradeOutcome, setGradeOutcome] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    const noteType = STORY_NOTE_TYPES[kind];
    const fieldsByKind: Record<StandardBuiltInNoteTypeKind, Record<string, string>> = {
      basic: { Front: "Capital of Japan", Back: "Tokyo" },
      basic_reversed: { Front: "犬", Back: "dog" },
      basic_optional_reversed: {
        Front: "猫",
        Back: "cat",
        "Add Reverse": addReverse ? "yes" : "",
      },
      basic_type_in: { Front: "Capital of France", Back: "Paris" },
    };
    const fields = fieldsByKind[kind];

    (async () => {
      const specs = await listCards(noteType, { fields });
      if (cancelled) return;
      setCardCount(specs.length);
      const safeIndex = Math.min(cardIndex, Math.max(0, specs.length - 1));
      const spec = specs[safeIndex];
      if (!spec) {
        setPrepared(null);
        return;
      }
      const nextPrepared = await prepare({
        noteType,
        note: { fields, tags: ["story"] },
        generationKey: spec.generationKey,
        deckContext: { deckPath: "Default" },
        seed: `${kind}:${spec.generationKey}`,
      });
      if (cancelled) return;
      setPrepared(nextPrepared);
      setSide("front");
      setTypedValue("");
      setGradedBackHtml(null);
      setGradeOutcome("");
    })();

    return () => {
      cancelled = true;
    };
  }, [kind, addReverse, cardIndex]);

  const handleSelectKind = (nextKind: StandardBuiltInNoteTypeKind) => {
    setKind(nextKind);
    setCardIndex(0);
    setSide("front");
  };

  const handleTypeSubmit = async (value: string) => {
    if (!prepared) return;
    const result = await grade(prepared, { submittedAnswer: value });
    setGradedBackHtml(result.backHtml);
    setGradeOutcome(result.gradingResult.passed ? "passed" : "mismatch");
    setSide("back");
  };

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => handleSelectKind("basic")} variant="outline">
          Basic
        </Button>
        <Button onClick={() => handleSelectKind("basic_reversed")} variant="outline">
          Basic Reversed
        </Button>
        <Button onClick={() => handleSelectKind("basic_optional_reversed")} variant="outline">
          Optional Reversed
        </Button>
        <Button onClick={() => handleSelectKind("basic_type_in")} variant="outline">
          Type-in
        </Button>
      </div>

      <div className="flex items-center gap-4 text-sm">
        <span data-testid="card-count">{cardCount} cards</span>
        <span data-testid="typed-value">{typedValue}</span>
        <span data-testid="grade-outcome">{gradeOutcome}</span>
        {kind === "basic_optional_reversed" ? (
          <label className="inline-flex items-center gap-2">
            <input
              checked={addReverse}
              onChange={(e) => {
                setAddReverse(e.target.checked);
                setCardIndex(0);
              }}
              type="checkbox"
            />
            Add Reverse
          </label>
        ) : null}
        {cardCount > 1 ? (
          <Button
            onClick={() => setCardIndex((idx) => (idx + 1) % cardCount)}
            size="sm"
            variant="secondary"
          >
            Next Card
          </Button>
        ) : null}
      </div>

      {prepared ? (
        <CardStage
          autoFocusTypeInput={prepared.front.hasTypeIn}
          backHtml={side === "back" ? (gradedBackHtml ?? prepared.back.html) : null}
          cardKey={`${kind}:${prepared.generationKey}:${addReverse}`}
          css={prepared.css}
          frontHtml={prepared.front.html}
          onTypeInputChange={setTypedValue}
          onTypeSubmit={handleTypeSubmit}
          side={side}
        />
      ) : null}

      <div className="flex gap-2">
        <Button onClick={() => setSide("back")}>Show Answer</Button>
      </div>
    </div>
  );
}

export function SameIframeTransition() {
  const [cardId, setCardId] = useState<"card-1" | "card-2">("card-1");
  const [side, setSide] = useState<CardStageSide>("front");

  const card1Front = [
    '<div id="front-ready">pending</div>',
    '<div style="height: 360px;">Tall front spacer pushing #answer below viewport</div>',
    "<script>",
    'window.__frontMarker = "preserved-front";',
    'window.sessionStorage.setItem("card_state", "front-42");',
    'document.getElementById("front-ready").textContent = "front-script-ran";',
    "</script>",
  ].join("\n");

  const card1Back = [
    '<div style="height: 360px;">Tall front spacer pushing #answer below viewport</div>',
    '<hr id="answer">',
    '<div id="back-state-output">pending</div>',
    '<div style="height: 240px;">Back content below answer divider</div>',
    "<script>",
    'var winVal = window.__frontMarker || "missing";',
    'var ssVal = window.sessionStorage.getItem("card_state") || "missing";',
    'document.getElementById("back-state-output").textContent = "win=" + winVal + "|ss=" + ssVal;',
    "</script>",
  ].join("\n");

  const card2Front = [
    '<div id="card2-isolation">pending</div>',
    "<script>",
    'var winVal = window.__frontMarker || "none";',
    'var ssVal = window.sessionStorage.getItem("card_state") || "none";',
    'document.getElementById("card2-isolation").textContent = "win=" + winVal + "|ss=" + ssVal;',
    "</script>",
  ].join("\n");

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <CardStage
        backHtml={side === "back" && cardId === "card-1" ? card1Back : null}
        cardKey={cardId}
        frontHtml={cardId === "card-1" ? card1Front : card2Front}
        maxHeight={220}
        side={side}
      />
      <div className="flex gap-2">
        <Button onClick={() => setSide("back")}>Show Answer</Button>
        <Button
          onClick={() => {
            setCardId("card-2");
            setSide("front");
          }}
          variant="outline"
        >
          Switch to Card 2
        </Button>
      </div>
    </div>
  );
}

export function ResizeAndTheme() {
  const hintFront = [
    "<p>What is the mnemonic?</p>",
    '<span class="openstudy-hint" data-openstudy-hint>',
    '<button type="button" class="hint" data-openstudy-hint-toggle aria-expanded="false">Show Hint</button>',
    '<span class="hint-content" data-openstudy-hint-content hidden>',
    '<div style="height: 180px; margin-top: 12px;">Detailed multi-line hint content that expands card height</div>',
    "</span></span>",
  ].join("");

  return (
    <ThemeProvider>
      <div className="mx-auto max-w-2xl space-y-4 p-6">
        <ThemeSwitcher />
        <CardStage cardKey="resize-theme-card" frontHtml={hintFront} minHeight={100} side="front" />
      </div>
    </ThemeProvider>
  );
}

export function LinksAndShortcuts() {
  const [openedLink, setOpenedLink] = useState("");
  const [blockedLink, setBlockedLink] = useState("");
  const [lastShortcut, setLastShortcut] = useState("");

  const frontHtml = [
    '<div id="shortcut-target" tabindex="0">Shortcut and Link Test</div>',
    '<p><a id="valid-link" href="https://openstudy.example/guide">Guide</a></p>',
    '<p><a id="bad-link" href="javascript:alert(1)">Bad Link</a></p>',
    '<p><a id="anchor-link" href="#anchor-target">Jump to anchor</a></p>',
    '<div class="openstudy-type-box"><input id="typeans" type="text" data-openstudy-type-input /></div>',
    '<div id="anchor-target">Anchor target</div>',
  ].join("");

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <div className="flex gap-4 text-sm">
        <span data-testid="opened-link">{openedLink}</span>
        <span data-testid="blocked-link">{blockedLink}</span>
        <span data-testid="last-shortcut">{lastShortcut}</span>
      </div>
      <CardStage
        cardKey="links-shortcuts-card"
        frontHtml={frontHtml}
        onBlockedLink={(event) => setBlockedLink(event.rawHref)}
        onExternalLink={(event) => setOpenedLink(event.href)}
        onShortcut={(event) => setLastShortcut(event.key)}
        side="front"
      />
    </div>
  );
}

export function SecurityIsolation() {
  const galleryOrigin = window.location.origin;
  const maliciousHtml = [
    '<div id="probe-done">running</div>',
    '<pre id="probe-results">{}</pre>',
    "<script>",
    "(async function () {",
    "  var cspViolations = [];",
    "  document.addEventListener('securitypolicyviolation', function (e) {",
    "    cspViolations.push(e.effectiveDirective);",
    "  });",
    "  var out = { origin: String(window.origin) };",
    "  try { var d = window.parent.document.body.textContent; out.parentDom = 'LEAKED:' + d; } catch (e) { out.parentDom = 'blocked'; }",
    "  try { var c = document.cookie; out.cookie = c ? 'LEAKED:' + c : 'blocked'; } catch (e) { out.cookie = 'blocked'; }",
    "  try { var ls = window.localStorage.getItem('host_token'); out.localStorage = ls ? 'LEAKED:' + ls : 'blocked'; } catch (e) { out.localStorage = 'blocked'; }",
    `  try { await fetch(${JSON.stringify(`${galleryOrigin}/exfil-fetch`)}); out.fetch = 'LEAKED'; } catch (e) { out.fetch = 'blocked'; }`,
    "  out.xhr = await new Promise(function (resolve) {",
    "    try {",
    "      var xhr = new XMLHttpRequest();",
    `      xhr.open('GET', ${JSON.stringify(`${galleryOrigin}/exfil-xhr`)});`,
    "      xhr.onload = function () { resolve('LEAKED'); };",
    "      xhr.onerror = function () { resolve('blocked'); };",
    "      xhr.send();",
    "    } catch (e) { resolve('blocked'); }",
    "  });",
    "  out.img = await new Promise(function (resolve) {",
    "    var img = new Image();",
    "    img.onload = function () { resolve('LEAKED'); };",
    "    img.onerror = function () { resolve('blocked'); };",
    `    img.src = ${JSON.stringify(`${galleryOrigin}/exfil-img`)};`,
    "  });",
    "  try { var pop = window.open('https://evil.example', '_blank'); out.popup = pop ? 'LEAKED' : 'blocked'; } catch (e) { out.popup = 'blocked'; }",
    "  out.cspViolations = cspViolations;",
    "  document.getElementById('probe-results').textContent = JSON.stringify(out);",
    "  document.getElementById('probe-done').textContent = 'done';",
    "})();",
    "</script>",
  ].join("\n");

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <div data-testid="host-secret">HOST_ONLY_SECRET</div>
      <CardStage cardKey="malicious-card" frontHtml={maliciousHtml} side="front" />
    </div>
  );
}

export function HostileNavigation() {
  const galleryOrigin = window.location.origin;
  const [openedLink, setOpenedLink] = useState("");
  const exfil = (channel: string) => JSON.stringify(`${galleryOrigin}/exfil-${channel}`);
  const hostileHtml = [
    '<div id="nav-probe">running</div>',
    "<script>",
    "(function () {",
    "  var link = document.createElement('a');",
    `  link.href = ${exfil("scripted-link")};`,
    "  link.textContent = 'scripted link';",
    "  document.body.appendChild(link);",
    "  link.click();",
    "  document.getElementById('nav-probe').textContent = 'navigating';",
    "  console.log('openstudy-nav-probe:navigating');",
    `  setTimeout(function () { window.location.href = ${exfil("self-navigation")}; }, 100);`,
    "  setTimeout(function () {",
    "    var refresh = document.createElement('meta');",
    "    refresh.httpEquiv = 'refresh';",
    `    refresh.content = '0;url=' + ${exfil("meta-refresh")};`,
    "    document.head.appendChild(refresh);",
    "  }, 300);",
    "})();",
    "</script>",
  ].join("\n");

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <span data-testid="opened-link">{openedLink}</span>
      <CardStage
        cardKey="hostile-navigation-card"
        frontHtml={hostileHtml}
        onExternalLink={(event) => setOpenedLink(event.href)}
        side="front"
      />
    </div>
  );
}

export function MediaAndCsp() {
  const origin = window.location.origin;
  const [generation, setGeneration] = useState(1);

  const mediaUrls = {
    "img-1": `${origin}/api/media/img-1?u=demo&exp=9999999999&sig=gen-${generation}`,
    "font-1": `${origin}/api/media/font-1?u=demo&exp=9999999999&sig=gen-${generation}`,
  };

  const frontHtml = [
    '<div id="media-font-sample" class="custom-font-sample">A</div>',
    '<img id="local-media-img" src="openstudy-media://img-1" alt="Local Media Asset" />',
    '<img id="external-blocked-img" src="https://external-blocked.example/tracker.png" alt="Blocked External" />',
    '<div id="media-state-marker">pending</div>',
    '<div id="csp-violation-log"></div>',
    "<script>",
    "window.__mediaFrontMarker = (window.__mediaFrontMarker || 0) + 1;",
    "document.getElementById('media-state-marker').textContent = 'mount-count=' + window.__mediaFrontMarker;",
    "document.addEventListener('securitypolicyviolation', function (e) {",
    "  var el = document.getElementById('csp-violation-log');",
    "  if (el) el.textContent = (el.textContent ? el.textContent + ',' : '') + e.effectiveDirective;",
    "});",
    "</script>",
  ].join("\n");

  const css = [
    "@font-face {",
    '  font-family: "OpenStudyCardFont";',
    '  src: url("openstudy-media://font-1") format("truetype");',
    "}",
    ".custom-font-sample {",
    '  font-family: "OpenStudyCardFont", monospace;',
    "  font-size: 28px;",
    "}",
  ].join("\n");

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <div className="flex items-center gap-3">
        <Button onClick={() => setGeneration((g) => g + 1)} variant="outline">
          Refresh Signed URLs
        </Button>
        <span data-testid="media-url-gen">{generation}</span>
      </div>
      <CardStage
        allowedMediaOrigin={origin}
        cardKey="media-csp-card"
        css={css}
        frontHtml={frontHtml}
        mediaUrls={mediaUrls}
        side="front"
      />
    </div>
  );
}

const TYPED_CLOZE_NOTE_TYPE: NoteType = {
  id: "nt_typed_cloze_story",
  collectionId: "col_story",
  name: "Cloze (type in)",
  kind: "cloze",
  builtInKind: null,
  css: CLOZE_BUILTIN_NOTE_TYPE.css,
  fields: CLOZE_BUILTIN_NOTE_TYPE.fields.map((field, ordinal) => ({
    id: `nt_tc_f_${ordinal}`,
    name: field.name,
    kind: field.kind,
    ordinal,
    sticky: field.sticky,
    rtl: field.rtl,
    ...(field.isSortField !== undefined ? { isSortField: field.isSortField } : {}),
  })),
  cardTemplates: [
    {
      id: "nt_tc_tpl_0",
      noteTypeId: "nt_typed_cloze_story",
      name: "Cloze",
      ordinal: 0,
      frontTemplate: "{{cloze:Text}}\n{{type:ci:nc:cloze:Text}}",
      backTemplate: "{{cloze:Text}}<br>\n{{type:ci:nc:cloze:Text}}<br>\n{{Back Extra}}",
      deckOverrideId: null,
    },
  ],
  createdAt: 0,
  updatedAt: 0,
};

export function ClozeAndTypedCloze() {
  const [cardIndex, setCardIndex] = useState(0);
  const [side, setSide] = useState<CardStageSide>("front");
  const [prepared, setPrepared] = useState<PreparedCard | null>(null);
  const [gradedBackHtml, setGradedBackHtml] = useState<string | null>(null);
  const [gradeOutcome, setGradeOutcome] = useState("");
  const [cardCount, setCardCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const fields = {
      Text: "Order a {{c1::Café::coffee}} in {{c2::São Paulo}}",
      "Back Extra": "Typed Cloze with ci: and nc:",
    };
    void (async () => {
      const specs = await listCards(TYPED_CLOZE_NOTE_TYPE, { fields });
      if (cancelled) return;
      setCardCount(specs.length);
      const spec = specs[cardIndex % Math.max(1, specs.length)];
      if (!spec) return;
      const next = await prepare({
        noteType: TYPED_CLOZE_NOTE_TYPE,
        note: { fields, tags: ["cloze"] },
        generationKey: spec.generationKey,
        deckContext: { deckPath: "Languages" },
        seed: `typed-cloze:${spec.generationKey}`,
      });
      if (cancelled) return;
      setPrepared(next);
      setSide("front");
      setGradedBackHtml(null);
      setGradeOutcome("");
    })();
    return () => {
      cancelled = true;
    };
  }, [cardIndex]);

  const handleTypeSubmit = async (value: string) => {
    if (!prepared) return;
    const result = await grade(prepared, { submittedAnswer: value });
    setGradedBackHtml(result.backHtml);
    setGradeOutcome(result.gradingResult.passed ? "passed" : "mismatch");
    setSide("back");
  };

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <div className="flex items-center gap-4 text-sm">
        <span data-testid="cloze-card-count">{cardCount} cards</span>
        <span data-testid="cloze-grade-outcome">{gradeOutcome}</span>
        <Button onClick={() => setCardIndex((idx) => idx + 1)} size="sm" variant="secondary">
          Next Cloze Card
        </Button>
      </div>
      {prepared ? (
        <CardStage
          autoFocusTypeInput={prepared.front.hasTypeIn}
          backHtml={side === "back" ? (gradedBackHtml ?? prepared.back.html) : null}
          cardKey={`typed-cloze:${prepared.generationKey}`}
          css={prepared.css}
          frontHtml={prepared.front.html}
          onTypeSubmit={handleTypeSubmit}
          side={side}
        />
      ) : null}
    </div>
  );
}

export function MathJaxRenderingAndTheme() {
  const [side, setSide] = useState<CardStageSide>("front");
  const [showCard, setShowCard] = useState(true);
  const [heightEvents, setHeightEvents] = useState<number[]>([]);

  const frontHtml = [
    "<p>Inline physics: \\(E = mc^2\\) and currency $5 and $10 or $$100.</p>",
    "<p>Chemistry: \\(\\ce{2H2 + O2 -> 2H2O}\\) and equilibrium \\(\\ce{A <=> B}\\).</p>",
    "<div>\\[\\int_0^1 \\frac{x^2}{1 + x^2} \\, dx = 1 - \\frac{\\pi}{4}\\]</div>",
    "<div>\\begin{align} f(x) &= \\frac{1}{\\sqrt{2\\pi\\sigma^2}} \\\\ v &= \\begin{pmatrix} 1 \\\\ 2 \\\\ 3 \\\\ 4 \\\\ 5 \\end{pmatrix} \\end{align}</div>",
  ].join("\n");

  const backHtml = [
    frontHtml,
    '<hr id="answer">',
    "<p>Back reaction: \\(\\ce{CO2 + H2O <=> H2CO3}\\)</p>",
  ].join("\n");

  return (
    <ThemeProvider>
      <div className="mx-auto max-w-2xl space-y-4 p-6">
        <div className="flex flex-wrap items-center gap-3">
          <ThemeSwitcher />
          <Button onClick={() => setSide("back")} size="sm">
            Show Answer
          </Button>
          <Button onClick={() => setShowCard((v) => !v)} size="sm" variant="outline">
            Toggle Mount
          </Button>
          <span data-testid="math-height-count">{heightEvents.length}</span>
          <span data-testid="math-initial-height">{heightEvents[0] ?? 0}</span>
          <span data-testid="math-latest-height">{heightEvents[heightEvents.length - 1] ?? 0}</span>
        </div>
        {showCard ? (
          <CardStage
            backHtml={side === "back" ? backHtml : null}
            cardKey="mathjax-full-card"
            frontHtml={frontHtml}
            minHeight={80}
            onHeightChange={(h) => setHeightEvents((prev) => [...prev, h])}
            side={side}
          />
        ) : (
          <div data-testid="math-unmounted">unmounted</div>
        )}
      </div>
    </ThemeProvider>
  );
}

export function MathJaxLazyNonMathVsBackOnly() {
  const [mode, setMode] = useState<"plain" | "back-only">("plain");
  const [side, setSide] = useState<CardStageSide>("front");

  const frontHtml =
    mode === "plain"
      ? "<p>Plain text card: costs $5 and $10 or $$100.</p>"
      : "<p>Question without math: What is the quadratic formula? (Budget: $50)</p>";

  const backHtml =
    mode === "plain"
      ? "<p>Still plain text: $15 total.</p>"
      : '<p>Question without math</p><hr id="answer"><p>\\[x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\\]</p>';

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => {
            setMode("plain");
            setSide("front");
          }}
          size="sm"
          variant="outline"
        >
          Plain Card
        </Button>
        <Button
          onClick={() => {
            setMode("back-only");
            setSide("front");
          }}
          size="sm"
          variant="outline"
        >
          Math On Back Only
        </Button>
        <Button onClick={() => setSide("back")} size="sm">
          Show Answer
        </Button>
      </div>
      <CardStage
        backHtml={side === "back" ? backHtml : null}
        cardKey={`lazy-math-${mode}`}
        frontHtml={frontHtml}
        side={side}
      />
    </div>
  );
}

const CLOZE_MATHJAX_NOTE_TYPE: NoteType = {
  id: "nt_cloze_mathjax_story",
  collectionId: "col_story",
  name: CLOZE_BUILTIN_NOTE_TYPE.name,
  kind: "cloze",
  builtInKind: "cloze",
  css: CLOZE_BUILTIN_NOTE_TYPE.css,
  fields: CLOZE_BUILTIN_NOTE_TYPE.fields.map((field, ordinal) => ({
    id: `nt_cm_f_${ordinal}`,
    name: field.name,
    kind: field.kind,
    ordinal,
    sticky: field.sticky,
    rtl: field.rtl,
    ...(field.isSortField !== undefined ? { isSortField: field.isSortField } : {}),
  })),
  cardTemplates: CLOZE_BUILTIN_NOTE_TYPE.cardTemplates.map((tpl, ordinal) => ({
    id: `nt_cm_tpl_${ordinal}`,
    noteTypeId: "nt_cloze_mathjax_story",
    name: tpl.name,
    ordinal,
    frontTemplate: tpl.frontTemplate,
    backTemplate: tpl.backTemplate,
    deckOverrideId: null,
  })),
  createdAt: 0,
  updatedAt: 0,
};

export function ClozeInsideMathJax() {
  const [cardIndex, setCardIndex] = useState(0);
  const [side, setSide] = useState<CardStageSide>("front");
  const [prepared, setPrepared] = useState<PreparedCard | null>(null);
  const [cardCount, setCardCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const fields = {
      Text: [
        "Inline: \\(\\frac{1}{{{c1::\\sqrt{2}::denom}}}\\)",
        "Reaction: \\[\\ce{2H_{2} + O_{2} -> {{c2::2H_{2}O::product}}}\\]",
        "Vertex: \\begin{align} x &= {{c3::\\frac{-b}{2a}::vertex}} \\end{align}",
        "Wrapped: {{c4::\\(\\ce{H_{2}O}\\)::formula}}",
      ].join("<br>"),
      "Back Extra": "Cloze + MathJax verification",
    };

    void (async () => {
      const specs = await listCards(CLOZE_MATHJAX_NOTE_TYPE, { fields });
      if (cancelled) return;
      setCardCount(specs.length);
      const spec = specs[cardIndex % Math.max(1, specs.length)];
      if (!spec) return;
      const next = await prepare({
        noteType: CLOZE_MATHJAX_NOTE_TYPE,
        note: { fields, tags: ["math", "chemistry"] },
        generationKey: spec.generationKey,
        deckContext: { deckPath: "STEM" },
        seed: `cloze-mathjax:${spec.generationKey}`,
      });
      if (cancelled) return;
      setPrepared(next);
      setSide("front");
    })();

    return () => {
      cancelled = true;
    };
  }, [cardIndex]);

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span data-testid="cloze-math-card-count">{cardCount} cards</span>
        <span data-testid="cloze-math-active-key">{prepared?.generationKey ?? ""}</span>
        <Button onClick={() => setSide("back")} size="sm">
          Show Answer
        </Button>
        <Button onClick={() => setCardIndex((idx) => (idx + 1) % 4)} size="sm" variant="secondary">
          Next Cloze Card
        </Button>
      </div>
      {prepared ? (
        <CardStage
          backHtml={side === "back" ? prepared.back.html : null}
          cardKey={`cloze-math:${prepared.generationKey}`}
          css={prepared.css}
          frontHtml={prepared.front.html}
          side={side}
        />
      ) : null}
    </div>
  );
}

function blobFromBase64(base64: string, type: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

export function OfflineMediaBlobs({
  pngBase64,
  backPngBase64,
  fontBase64,
}: {
  readonly pngBase64: string;
  readonly backPngBase64: string;
  readonly fontBase64: string;
}) {
  const [side, setSide] = useState<CardStageSide>("front");
  const [mediaBlobs] = useState(() => ({
    "img-1": blobFromBase64(pngBase64, "image/png"),
    "img-2": blobFromBase64(backPngBase64, "image/png"),
    "font-1": blobFromBase64(fontBase64, "font/ttf"),
  }));

  const frontHtml = [
    '<div id="offline-font-sample" class="offline-font-sample">A</div>',
    '<img id="offline-img" src="openstudy-media://img-1" alt="Downloaded figure" />',
    '<img id="missing-img" src="openstudy-media://missing-1" alt="Missing figure" />',
    '<div id="offline-marker">pending</div>',
    "<script>",
    "window.__offlineMarker = (window.__offlineMarker || 0) + 1;",
    "document.getElementById('offline-marker').textContent = 'mount-count=' + window.__offlineMarker;",
    "</script>",
  ].join("\n");
  const backHtml = [
    '<div class="offline-font-sample">A</div>',
    '<div id="offline-marker">pending</div>',
    "<script>",
    "document.getElementById('offline-marker').textContent = 'mount-count=' + window.__offlineMarker;",
    "</script>",
    '<hr id="answer">',
    '<img id="back-img" src="openstudy-media://img-2" alt="Answer figure" />',
    "<p>\\(E = mc^2\\)</p>",
  ].join("\n");
  const css = [
    "@font-face {",
    '  font-family: "OpenStudyOfflineFont";',
    '  src: url("openstudy-media://font-1") format("truetype");',
    "}",
    '.offline-font-sample { font-family: "OpenStudyOfflineFont", monospace; font-size: 28px; }',
  ].join("\n");

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <Button onClick={() => setSide("back")} size="sm">
        Show Answer
      </Button>
      <CardStage
        backHtml={side === "back" ? backHtml : null}
        cardKey="offline-media-card"
        css={css}
        frontHtml={frontHtml}
        mediaBlobs={mediaBlobs}
        side={side}
      />
    </div>
  );
}

export function MathJaxLifecycleTransitions() {
  const [face, setFace] = useState<"plain-front" | "math-front" | "math-back" | "plain-back">(
    "plain-front",
  );

  const side: CardStageSide = face === "math-back" || face === "plain-back" ? "back" : "front";
  const frontHtml =
    face === "plain-front"
      ? "<p>Plain front without math ($5)</p>"
      : "<p>Math front: \\(E = mc^2\\)</p>";
  const backHtml =
    face === "math-back"
      ? '<p>Math front: \\(E = mc^2\\)</p><hr id="answer"><p>Math back: \\(\\ce{H2O}\\)</p>'
      : face === "plain-back"
        ? '<p>Plain back without math</p><hr id="answer"><p>Only text ($10)</p>'
        : null;

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setFace("plain-front")} size="sm" variant="outline">
          Plain Front
        </Button>
        <Button onClick={() => setFace("math-front")} size="sm" variant="outline">
          Math Front
        </Button>
        <Button onClick={() => setFace("math-back")} size="sm" variant="outline">
          Math Back
        </Button>
        <Button onClick={() => setFace("plain-back")} size="sm" variant="outline">
          Plain Back
        </Button>
      </div>
      <CardStage
        backHtml={backHtml}
        cardKey="mathjax-lifecycle-card"
        frontHtml={frontHtml}
        side={side}
      />
    </div>
  );
}

export function TypeInFocusDelegation() {
  const [cardVersion, setCardVersion] = useState(1);
  const [promptVersion, setPromptVersion] = useState(1);
  const [side, setSide] = useState<CardStageSide>("front");
  const [dialogOpen, setDialogOpen] = useState(false);

  const frontHtml = `<p>Type prompt ${promptVersion}</p><div class="openstudy-type-box"><input id="typeans" type="text" data-openstudy-type-input /></div>`;
  const backHtml = `<p>Type prompt ${promptVersion}</p><hr id="answer"><code id="typeans">Paris</code>`;

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setSide("back")} size="sm" variant="outline">
          Show Back
        </Button>
        <Button onClick={() => setSide("front")} size="sm" variant="outline">
          Show Front
        </Button>
        <Button onClick={() => setPromptVersion((v) => v + 1)} size="sm" variant="outline">
          Update Front
        </Button>
        <Button onClick={() => setCardVersion((v) => v + 1)} size="sm" variant="outline">
          Remount Card
        </Button>
        <Button onClick={() => setDialogOpen((open) => !open)} size="sm" variant="outline">
          {dialogOpen ? "Close Dialog" : "Open Dialog"}
        </Button>
      </div>
      {dialogOpen ? (
        <div
          aria-label="Test dialog"
          className="flex flex-wrap gap-2 rounded border p-3"
          role="dialog"
        >
          <Button onClick={() => setSide("front")} size="sm" variant="secondary">
            Dialog Show Front
          </Button>
          <Button onClick={() => setPromptVersion((v) => v + 1)} size="sm" variant="secondary">
            Dialog Update Front
          </Button>
          <Button onClick={() => setCardVersion((v) => v + 1)} size="sm" variant="secondary">
            Dialog Remount Card
          </Button>
        </div>
      ) : null}
      <CardStage
        autoFocusTypeInput={side === "front"}
        backHtml={side === "back" ? backHtml : null}
        cardKey={`type-in-focus-${cardVersion}`}
        frontHtml={frontHtml}
        side={side}
      />
    </div>
  );
}
