import type { CardId } from "@openstudy/domain";

export type CardSide = "front" | "back";

export interface CardRenderInput {
  cardId: CardId;
  side: CardSide;
  fields: Readonly<Record<string, string>>;
}

export interface CardRenderOutput {
  html: string;
  css: string;
}

export interface CardRuntime {
  render(input: CardRenderInput): CardRenderOutput;
}

/**
 * Sandbox attribute for the opaque iframe hosting rendered cards (ADR-0010).
 */
export const CARD_SANDBOX_POLICY = "allow-scripts";
