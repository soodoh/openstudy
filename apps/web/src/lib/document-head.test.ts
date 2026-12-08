import { describe, expect, test } from "bun:test";
import { renderDocumentHeadHtml } from "./document-head";

describe("renderDocumentHeadHtml", () => {
  test("renders the offline shell's head tags", () => {
    expect(renderDocumentHeadHtml("OpenStudy offline")).toBe(
      `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="frame-src 'none'"><meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content"><meta name="theme-color" content="#1c2430"><title>OpenStudy offline</title><link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icons/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">`,
    );
  });
});
