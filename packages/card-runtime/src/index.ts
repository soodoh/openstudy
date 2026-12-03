export interface CardRenderOutput {
  html: string;
  css: string;
}

/**
 * Sandbox attribute for the opaque iframe hosting rendered cards (ADR-0010).
 */
export const CARD_SANDBOX_POLICY = "allow-scripts";
