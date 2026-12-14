import { cardRuntime, grade, listCards, type PreparedCard, prepare } from "@openstudy/card-runtime";
import {
  CLOZE_BUILTIN_NOTE_TYPE,
  IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE,
  type ImageOcclusionPayload,
  type NoteType,
  STANDARD_BUILTIN_NOTE_TYPES,
  type StandardBuiltInNoteTypeKind,
  serializeImageOcclusionPayload,
} from "@openstudy/domain";
import { useEffect, useState } from "react";
import {
  ActiveReview,
  type ActiveReviewCardFront,
  type ActiveReviewRatingPreviews,
  type ActiveReviewRevealState,
} from "./active-review";
import { ThemeProvider } from "./theme-provider";

const VISUAL_STUDY_DAY = "2026-01-15";

const DETERMINISTIC_RATING_PREVIEWS: ActiveReviewRatingPreviews = {
  1: {
    rating: 1,
    label: "1m",
    intervalKind: "intraday",
    delayMs: 60_000,
    intervalDays: null,
    dueAt: null,
    dueDay: null,
  },
  2: {
    rating: 2,
    label: "6m",
    intervalKind: "intraday",
    delayMs: 360_000,
    intervalDays: null,
    dueAt: null,
    dueDay: null,
  },
  3: {
    rating: 3,
    label: "10m",
    intervalKind: "intraday",
    delayMs: 600_000,
    intervalDays: null,
    dueAt: null,
    dueDay: null,
  },
  4: {
    rating: 4,
    label: "4d",
    intervalKind: "interday",
    delayMs: null,
    intervalDays: 4,
    dueAt: null,
    dueDay: "2026-01-19",
  },
};

function makeStandardNoteType(kind: StandardBuiltInNoteTypeKind): NoteType {
  const spec = STANDARD_BUILTIN_NOTE_TYPES.find((item) => item.builtInKind === kind);
  if (!spec) {
    throw new Error(`Unknown built-in kind: ${kind}`);
  }
  const id = `nt-visual-${kind}`;
  return {
    id,
    collectionId: "col-visual",
    name: spec.name,
    kind: "standard",
    builtInKind: spec.builtInKind,
    css: spec.css,
    fields: spec.fields.map((field, ordinal) => ({
      id: `${id}-fld-${ordinal}`,
      name: field.name,
      kind: field.kind,
      ordinal,
      sticky: field.sticky,
      rtl: field.rtl,
      isSortField: field.isSortField,
    })),
    cardTemplates: spec.cardTemplates.map((tpl, ordinal) => ({
      id: `${id}-tpl-${ordinal}`,
      noteTypeId: id,
      name: tpl.name,
      ordinal,
      frontTemplate: tpl.frontTemplate,
      backTemplate: tpl.backTemplate,
      deckOverrideId: null,
    })),
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

const BASIC_NOTE_TYPE = makeStandardNoteType("basic");
const TYPE_IN_NOTE_TYPE = makeStandardNoteType("basic_type_in");

const CLOZE_NOTE_TYPE: NoteType = {
  id: "nt-visual-cloze",
  collectionId: "col-visual",
  name: CLOZE_BUILTIN_NOTE_TYPE.name,
  kind: "cloze",
  builtInKind: "cloze",
  css: CLOZE_BUILTIN_NOTE_TYPE.css,
  fields: CLOZE_BUILTIN_NOTE_TYPE.fields.map((field, ordinal) => ({
    id: `nt-visual-cloze-fld-${ordinal}`,
    name: field.name,
    kind: field.kind,
    ordinal,
    sticky: field.sticky,
    rtl: field.rtl,
    ...(field.isSortField !== undefined ? { isSortField: field.isSortField } : {}),
  })),
  cardTemplates: CLOZE_BUILTIN_NOTE_TYPE.cardTemplates.map((tpl, ordinal) => ({
    id: `nt-visual-cloze-tpl-${ordinal}`,
    noteTypeId: "nt-visual-cloze",
    name: tpl.name,
    ordinal,
    frontTemplate: tpl.frontTemplate,
    backTemplate: tpl.backTemplate,
    deckOverrideId: null,
  })),
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

const IO_NOTE_TYPE: NoteType = {
  id: "nt-visual-io",
  collectionId: "col-visual",
  name: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.name,
  kind: "image_occlusion",
  builtInKind: "image_occlusion",
  css: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.css,
  fields: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.fields.map((field, ordinal) => ({
    id: `nt-visual-io-fld-${ordinal}`,
    ordinal,
    ...field,
  })),
  cardTemplates: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.cardTemplates.map((tpl, ordinal) => ({
    id: `nt-visual-io-tpl-${ordinal}`,
    noteTypeId: "nt-visual-io",
    ordinal,
    deckOverrideId: null,
    ...tpl,
  })),
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

function createDeterministicAnatomyDiagramDataUrl(): string {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500">',
    '  <rect width="800" height="500" fill="#e2e8f0" />',
    '  <rect x="24" y="24" width="752" height="452" rx="16" fill="#f8fafc" stroke="#94a3b8" stroke-width="2" />',
    '  <g stroke="#cbd5e1" stroke-width="1">',
    '    <line x1="24" y1="137" x2="776" y2="137" />',
    '    <line x1="24" y1="250" x2="776" y2="250" />',
    '    <line x1="24" y1="363" x2="776" y2="363" />',
    '    <line x1="212" y1="24" x2="212" y2="476" />',
    '    <line x1="400" y1="24" x2="400" y2="476" />',
    '    <line x1="588" y1="24" x2="588" y2="476" />',
    "  </g>",
    '  <rect x="64" y="68" width="216" height="108" rx="12" fill="#dbeafe" stroke="#2563eb" stroke-width="3" />',
    '  <text x="172" y="130" text-anchor="middle" font-family="sans-serif" font-size="26" font-weight="700" fill="#1e3a8a">Aortic Arch</text>',
    '  <ellipse cx="400" cy="250" rx="108" ry="62" fill="#dcfce7" stroke="#16a34a" stroke-width="3" />',
    '  <text x="400" y="259" text-anchor="middle" font-family="sans-serif" font-size="24" font-weight="700" fill="#14532d">Left Ventricle</text>',
    '  <polygon points="560,92 728,118 660,240" fill="#fef3c7" stroke="#d97706" stroke-width="3" />',
    '  <text x="644" y="162" text-anchor="middle" font-family="sans-serif" font-size="20" font-weight="700" fill="#78350f">Vena Cava</text>',
    '  <rect x="520" y="316" width="210" height="96" rx="12" fill="#ede9fe" stroke="#7c3aed" stroke-width="3" />',
    '  <text x="625" y="372" text-anchor="middle" font-family="sans-serif" font-size="22" font-weight="700" fill="#4c1d95">Pulmonary Vein</text>',
    '  <text x="400" y="454" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#475569">Thoracic Circulatory Schematic (Deterministic Visual Fixture)</text>',
    "</svg>",
  ].join("");
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function noop(): void {}

export function ActiveReviewBasicVisual() {
  const [prepared, setPrepared] = useState<PreparedCard | null>(null);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const fields = {
      Front:
        "<strong>Cellular Respiration</strong><br><br>Which organelle generates most of a eukaryotic cell's supply of adenosine triphosphate (ATP)?",
      Back: "<strong>Mitochondria</strong><br><br>Oxidative phosphorylation across the inner mitochondrial membrane drives ATP synthase.",
    };
    void (async () => {
      const specs = await listCards(BASIC_NOTE_TYPE, { fields });
      const first = specs[0];
      if (!first || cancelled) return;
      const next = await prepare({
        noteType: BASIC_NOTE_TYPE,
        note: {
          fields,
          tags: ["science::biology", "exam"],
        },
        generationKey: first.generationKey,
        deckContext: { deckPath: "Science::Biology" },
        seed: "visual-basic:0",
      });
      if (!cancelled) {
        setPrepared(next);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const card: ActiveReviewCardFront | null = prepared
    ? {
        cardId: "card-visual-basic-1",
        noteId: "note-visual-basic-1",
        homeDeckPath: "Science::Biology",
        noteTypeName: BASIC_NOTE_TYPE.name,
        templateName: prepared.templateName,
        seed: prepared.seed,
        frontHtml: prepared.front.html,
        css: prepared.css,
        hasTypeIn: prepared.front.hasTypeIn,
        maxAnswerSeconds: 60,
      }
    : null;

  const reveal: ActiveReviewRevealState | null =
    card && prepared && revealed
      ? {
          cardId: card.cardId,
          backHtml: prepared.back.html,
          backCss: prepared.back.css,
          attemptId: null,
          gradingResult: null,
          ratingPreviews: DETERMINISTIC_RATING_PREVIEWS,
        }
      : null;

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Biology"
        deckPath="Science::Biology"
        studyDay={VISUAL_STUDY_DAY}
        status="active"
        counts={{ newCount: 5, learnCount: 2, dueCount: 8, totalDue: 15 }}
        totalCardsInDeck={42}
        card={card}
        reveal={reveal}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        undoStack={[]}
        onExit={noop}
        onReveal={() => setRevealed(true)}
        onRate={noop}
        onCardAction={noop}
        onUndo={noop}
        onStudyEarly={noop}
        onOpenCardInfo={noop}
        onCloseCardInfo={noop}
      />
    </ThemeProvider>
  );
}

export function ActiveReviewTypeInVisual() {
  const [prepared, setPrepared] = useState<PreparedCard | null>(null);
  const [reveal, setReveal] = useState<ActiveReviewRevealState | null>(null);

  useEffect(() => {
    let cancelled = false;
    const fields = {
      Front: "Process by which green plants convert sunlight into chemical energy",
      Back: "Photosynthesis",
    };
    void (async () => {
      const specs = await listCards(TYPE_IN_NOTE_TYPE, { fields });
      const first = specs[0];
      if (!first || cancelled) return;
      const next = await prepare({
        noteType: TYPE_IN_NOTE_TYPE,
        note: {
          fields,
          tags: ["science::biology"],
        },
        generationKey: first.generationKey,
        deckContext: { deckPath: "Science::Biology" },
        seed: "visual-type-in:0",
      });
      if (!cancelled) {
        setPrepared(next);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const card: ActiveReviewCardFront | null = prepared
    ? {
        cardId: "card-visual-type-in-1",
        noteId: "note-visual-type-in-1",
        homeDeckPath: "Science::Biology",
        noteTypeName: TYPE_IN_NOTE_TYPE.name,
        templateName: prepared.templateName,
        seed: prepared.seed,
        frontHtml: prepared.front.html,
        css: prepared.css,
        hasTypeIn: prepared.front.hasTypeIn,
        maxAnswerSeconds: 60,
      }
    : null;

  const handleReveal = async ({ submittedAnswer }: { readonly submittedAnswer?: string }) => {
    if (!prepared || !card) return;
    const graded = await grade(prepared, { submittedAnswer: submittedAnswer ?? "" });
    setReveal({
      cardId: card.cardId,
      backHtml: graded.backHtml,
      backCss: prepared.back.css,
      attemptId: "att-visual-type-in-1",
      gradingResult: graded.gradingResult,
      ratingPreviews: DETERMINISTIC_RATING_PREVIEWS,
    });
  };

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Biology"
        deckPath="Science::Biology"
        studyDay={VISUAL_STUDY_DAY}
        status="active"
        counts={{ newCount: 3, learnCount: 1, dueCount: 4, totalDue: 8 }}
        totalCardsInDeck={24}
        card={card}
        reveal={reveal}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        undoStack={[]}
        onExit={noop}
        onReveal={handleReveal}
        onRate={noop}
        onCardAction={noop}
        onUndo={noop}
        onStudyEarly={noop}
        onOpenCardInfo={noop}
        onCloseCardInfo={noop}
      />
    </ThemeProvider>
  );
}

export function CardSandboxClozeVisual() {
  const [prepared, setPrepared] = useState<PreparedCard | null>(null);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const fields = {
      Text: "During aerobic respiration, {{c1::mitochondria::organelle}} synthesize {{c1::ATP}} while {{c2::chloroplasts}} drive photosynthesis.",
      "Back Extra": "Active c1 deletions show both [hint] and [...] placeholders on Front.",
    };
    void (async () => {
      const specs = await listCards(CLOZE_NOTE_TYPE, { fields });
      const first = specs[0];
      if (!first || cancelled) return;
      const next = await prepare({
        noteType: CLOZE_NOTE_TYPE,
        note: { fields, tags: ["science::biology", "cloze"] },
        generationKey: first.generationKey,
        deckContext: { deckPath: "Science::Biology" },
        seed: "visual-cloze:c1",
      });
      if (!cancelled) {
        setPrepared(next);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const card: ActiveReviewCardFront | null = prepared
    ? {
        cardId: "card-visual-cloze-1",
        noteId: "note-visual-cloze-1",
        homeDeckPath: "Science::Biology",
        noteTypeName: CLOZE_NOTE_TYPE.name,
        templateName: prepared.templateName,
        seed: prepared.seed,
        frontHtml: prepared.front.html,
        css: prepared.css,
        hasTypeIn: prepared.front.hasTypeIn,
        maxAnswerSeconds: 60,
      }
    : null;

  const reveal: ActiveReviewRevealState | null =
    card && prepared && revealed
      ? {
          cardId: card.cardId,
          backHtml: prepared.back.html,
          backCss: prepared.back.css,
          attemptId: null,
          gradingResult: null,
          ratingPreviews: DETERMINISTIC_RATING_PREVIEWS,
        }
      : null;

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Biology"
        deckPath="Science::Biology"
        studyDay={VISUAL_STUDY_DAY}
        status="active"
        counts={{ newCount: 2, learnCount: 1, dueCount: 3, totalDue: 6 }}
        totalCardsInDeck={18}
        card={card}
        reveal={reveal}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        undoStack={[]}
        onExit={noop}
        onReveal={() => setRevealed(true)}
        onRate={noop}
        onCardAction={noop}
        onUndo={noop}
        onStudyEarly={noop}
        onOpenCardInfo={noop}
        onCloseCardInfo={noop}
      />
    </ThemeProvider>
  );
}

export function CardSandboxMathJaxVisual() {
  const [prepared, setPrepared] = useState<PreparedCard | null>(null);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const fields = {
      Text: [
        "Inline &amp; Cloze-in-MathJax: \\(E = mc^2\\) and \\(\\frac{1}{{{c1::\\sqrt{2}::denom}}}\\) (budget $5 or $$100).",
        "Display integral: \\[\\int_0^1 \\frac{x^2}{1 + x^2}\\,dx = 1 - \\frac{\\pi}{4}\\]",
        "Chemistry (mhchem): \\(\\ce{2H2 + O2 -> 2H2O}\\) and \\(\\ce{CO2 + H2O <=> H2CO3}\\).",
        "AMS align: \\begin{align} f(x) &= \\frac{1}{\\sqrt{2\\pi\\sigma^2}} \\\\ x &= {{c1::\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}::roots}} \\end{align}",
      ].join("<br>"),
      "Back Extra": "Back equilibrium: \\(\\ce{NH3 + H2O <=> NH4+ + OH-}\\)",
    };
    void (async () => {
      const specs = await listCards(CLOZE_NOTE_TYPE, { fields });
      const first = specs[0];
      if (!first || cancelled) return;
      const next = await prepare({
        noteType: CLOZE_NOTE_TYPE,
        note: { fields, tags: ["stem::math", "stem::chemistry"] },
        generationKey: first.generationKey,
        deckContext: { deckPath: "STEM::Physics & Chemistry" },
        seed: "visual-mathjax:c1",
      });
      if (!cancelled) {
        setPrepared(next);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const card: ActiveReviewCardFront | null = prepared
    ? {
        cardId: "card-visual-mathjax-1",
        noteId: "note-visual-mathjax-1",
        homeDeckPath: "STEM::Physics & Chemistry",
        noteTypeName: CLOZE_NOTE_TYPE.name,
        templateName: prepared.templateName,
        seed: prepared.seed,
        frontHtml: prepared.front.html,
        css: prepared.css,
        hasTypeIn: prepared.front.hasTypeIn,
        maxAnswerSeconds: 60,
      }
    : null;

  const reveal: ActiveReviewRevealState | null =
    card && prepared && revealed
      ? {
          cardId: card.cardId,
          backHtml: prepared.back.html,
          backCss: prepared.back.css,
          attemptId: null,
          gradingResult: null,
          ratingPreviews: DETERMINISTIC_RATING_PREVIEWS,
        }
      : null;

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Physics & Chemistry"
        deckPath="STEM::Physics & Chemistry"
        studyDay={VISUAL_STUDY_DAY}
        status="active"
        counts={{ newCount: 4, learnCount: 1, dueCount: 2, totalDue: 7 }}
        totalCardsInDeck={30}
        card={card}
        reveal={reveal}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        undoStack={[]}
        onExit={noop}
        onReveal={() => setRevealed(true)}
        onRate={noop}
        onCardAction={noop}
        onUndo={noop}
        onStudyEarly={noop}
        onOpenCardInfo={noop}
        onCloseCardInfo={noop}
      />
    </ThemeProvider>
  );
}

const VISUAL_IO_PAYLOAD: ImageOcclusionPayload = {
  imageAssetId: "visual-anatomy-diagram",
  naturalWidth: 800,
  naturalHeight: 500,
  revealMode: "hide-all-guess-one",
  shapes: [
    {
      id: "mask-target-rect",
      groupId: "grp-aorta",
      kind: "rect",
      x: 0.08,
      y: 0.136,
      width: 0.27,
      height: 0.216,
      label: "Aortic Arch",
    },
    {
      id: "mask-target-ellipse",
      groupId: "grp-aorta",
      kind: "ellipse",
      cx: 0.5,
      cy: 0.5,
      rx: 0.135,
      ry: 0.124,
      label: "Left Ventricle",
    },
    {
      id: "mask-sibling-polygon",
      groupId: "grp-vena",
      kind: "polygon",
      points: [
        { x: 0.7, y: 0.184 },
        { x: 0.91, y: 0.236 },
        { x: 0.825, y: 0.48 },
      ],
      label: "Vena Cava",
    },
    {
      id: "mask-sibling-rect",
      groupId: "grp-pulmonary",
      kind: "rect",
      x: 0.65,
      y: 0.632,
      width: 0.2625,
      height: 0.192,
      label: "Pulmonary Vein",
    },
  ],
};

const VISUAL_IO_MEDIA_URLS: Readonly<Record<string, string>> = {
  "visual-anatomy-diagram": createDeterministicAnatomyDiagramDataUrl(),
};

export function CardSandboxImageOcclusionVisual() {
  const [card, setCard] = useState<ActiveReviewCardFront | null>(null);
  const [preparedBack, setPreparedBack] = useState<{ html: string; css: string } | null>(null);
  const [reveal, setReveal] = useState<ActiveReviewRevealState | null>(null);

  useEffect(() => {
    let cancelled = false;
    void cardRuntime
      .prepare({
        noteType: IO_NOTE_TYPE,
        note: {
          fields: {
            Occlusion: serializeImageOcclusionPayload(VISUAL_IO_PAYLOAD),
            Header: "Identify the highlighted systemic circulation structures",
            "Back Extra": "The left ventricle pumps oxygenated blood into the aortic arch.",
            Comments: "Non-target Occlusion Groups remain masked on Back.",
          },
          tags: ["medicine::anatomy"],
        },
        generationKey: "grp-aorta",
        deckContext: { deckPath: "Medicine::Anatomy" },
        seed: "visual-io:grp-aorta",
      })
      .then((prepared) => {
        if (cancelled) return;
        setCard({
          cardId: "card-visual-io-1",
          noteId: "note-visual-io-1",
          homeDeckPath: "Medicine::Anatomy",
          noteTypeName: IO_NOTE_TYPE.name,
          templateName: prepared.templateName,
          seed: prepared.seed,
          frontHtml: prepared.front.html,
          css: prepared.css,
          hasTypeIn: false,
          maxAnswerSeconds: 60,
        });
        setPreparedBack({
          html: prepared.back.html,
          css: prepared.back.css,
        });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Anatomy"
        deckPath="Medicine::Anatomy"
        studyDay={VISUAL_STUDY_DAY}
        status="active"
        counts={{ newCount: 3, learnCount: 0, dueCount: 2, totalDue: 5 }}
        totalCardsInDeck={16}
        card={card}
        reveal={reveal}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        undoStack={[]}
        mediaUrls={VISUAL_IO_MEDIA_URLS}
        onExit={noop}
        onReveal={() => {
          if (!card || !preparedBack) return;
          setReveal({
            cardId: card.cardId,
            backHtml: preparedBack.html,
            backCss: preparedBack.css,
            attemptId: null,
            gradingResult: null,
            ratingPreviews: DETERMINISTIC_RATING_PREVIEWS,
          });
        }}
        onRate={noop}
        onCardAction={noop}
        onUndo={noop}
        onStudyEarly={noop}
        onOpenCardInfo={noop}
        onCloseCardInfo={noop}
      />
    </ThemeProvider>
  );
}
