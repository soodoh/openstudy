import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { ActiveReview } from "./active-review";
import { CardStage } from "./card-stage";

describe("CardStage & ActiveReview SSR determinism", () => {
  test("CardStage renders deterministic SSR HTML without random nonces or srcdoc hydration mismatches", () => {
    const props = {
      cardKey: "card-1:0",
      side: "front" as const,
      frontHtml: "<p>Capital of France?</p>",
      css: ".card { font-size: 18px; }",
      allowedMediaOrigin: "https://study.example.com",
    };

    const html1 = renderToString(createElement(CardStage, props));
    const html2 = renderToString(createElement(CardStage, props));

    expect(html1).toBe(html2);
    expect(html1).toContain('sandbox="allow-scripts"');
    // srcDoc is deferred until client mount so SSR never emits random nonces or races openstudy:ready
    expect(html1).not.toContain("srcdoc=");
  });

  test("ActiveReview renders deterministic SSR HTML for an active Card without browser globals", () => {
    const props = {
      deckName: "Default",
      deckPath: "Default",
      status: "active" as const,
      counts: { newCount: 1, learnCount: 0, dueCount: 0, totalDue: 1 },
      totalCardsInDeck: 1,
      card: {
        cardId: "card-1",
        noteId: "note-1",
        homeDeckId: "deck-1",
        homeDeckName: "Default",
        homeDeckPath: "Default",
        noteTypeName: "Basic",
        templateName: "Card 1",
        seed: "card-1:0",
        frontHtml: "<p>Question</p>",
        css: "",
        hasTypeIn: false,
        maxAnswerSeconds: 60,
      },
      reveal: null,
      nextWaitingLearningDueAt: null,
      waitingLearningCount: 0,
      undoStack: [],
      allowedMediaOrigin: "https://study.example.com",
      onExit: () => {},
      onReveal: () => {},
      onRate: () => {},
      onCardAction: () => {},
      onUndo: () => {},
      onStudyEarly: () => {},
      onOpenCardInfo: () => {},
      onCloseCardInfo: () => {},
    };

    const html1 = renderToString(createElement(ActiveReview, props));
    const html2 = renderToString(createElement(ActiveReview, props));

    expect(html1).toBe(html2);
    expect(html1).toContain("Show Answer");
    expect(html1).not.toContain("srcdoc=");
  });
});
