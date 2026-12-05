import { OPENSTUDY_MEDIA_SCHEME, parseMediaAssetUri } from "@openstudy/card-runtime";
import { Extension } from "@tiptap/core";
import Image, { type ImageOptions } from "@tiptap/extension-image";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { findClozeRangesInText, findSoundCueRangesInText } from "./note-editor-helpers";

export interface MediaUrlRegistry {
  getSignedUrl(canonicalUri: string): string | null;
  subscribe(listener: () => void): () => void;
}

export function createMediaUrlRegistry(
  initialUrls: Readonly<Record<string, string>> = {},
): MediaUrlRegistry & {
  update(nextUrls: Readonly<Record<string, string>>): void;
} {
  let urls: Readonly<Record<string, string>> = initialUrls;
  const listeners = new Set<() => void>();

  return {
    getSignedUrl(canonicalUri: string): string | null {
      const assetId = parseMediaAssetUri(canonicalUri);
      if (!assetId) {
        return null;
      }
      return urls[assetId] ?? null;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(nextUrls: Readonly<Record<string, string>>): void {
      urls = nextUrls;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

export interface OpenStudyImageOptions extends ImageOptions {
  readonly mediaUrlRegistry: MediaUrlRegistry | null;
}

/**
 * Custom TipTap Image extension that always stores canonical `openstudy-media://<id>` URIs
 * in ProseMirror / HTML serialization while rendering live signed capability URLs in the editor DOM.
 */
export const OpenStudyImage = Image.extend<OpenStudyImageOptions>({
  addOptions() {
    const parent = this.parent?.();
    return {
      inline: parent?.inline ?? true,
      allowBase64: false,
      HTMLAttributes: parent?.HTMLAttributes ?? {},
      resize: parent?.resize ?? false,
      mediaUrlRegistry: null,
    };
  },

  addNodeView() {
    const registry = this.options.mediaUrlRegistry;

    return ({ node }) => {
      const img = document.createElement("img");
      img.className = "openstudy-editor-image";

      let currentSrc = typeof node.attrs.src === "string" ? node.attrs.src : "";

      const syncDomAttributes = (targetNode: ProseMirrorNode) => {
        currentSrc = typeof targetNode.attrs.src === "string" ? targetNode.attrs.src : "";
        const alt = typeof targetNode.attrs.alt === "string" ? targetNode.attrs.alt : "";
        const title = typeof targetNode.attrs.title === "string" ? targetNode.attrs.title : "";

        img.alt = alt;
        if (title) {
          img.title = title;
        } else {
          img.removeAttribute("title");
        }

        const assetId = parseMediaAssetUri(currentSrc);
        if (assetId) {
          img.dataset.mediaAssetId = assetId;
          img.dataset.canonicalSrc = `${OPENSTUDY_MEDIA_SCHEME}${assetId}`;
          const signedUrl = registry?.getSignedUrl(currentSrc) ?? null;
          if (signedUrl) {
            img.src = signedUrl;
            img.dataset.mediaStatus = "ready";
          } else {
            img.removeAttribute("src");
            img.dataset.mediaStatus = "pending";
          }
        } else {
          // Non-openstudy-media:// images are stripped on save; never fetch arbitrary external URLs
          img.removeAttribute("src");
          img.dataset.mediaStatus = "invalid";
        }
      };

      syncDomAttributes(node);

      const unsubscribe = registry
        ? registry.subscribe(() => {
            const assetId = parseMediaAssetUri(currentSrc);
            if (!assetId) {
              return;
            }
            const signedUrl = registry.getSignedUrl(currentSrc);
            if (signedUrl && img.src !== signedUrl) {
              img.src = signedUrl;
              img.dataset.mediaStatus = "ready";
            }
          })
        : null;

      return {
        dom: img,
        update(updatedNode) {
          if (updatedNode.type.name !== node.type.name) {
            return false;
          }
          syncDomAttributes(updatedNode);
          return true;
        },
        destroy() {
          unsubscribe?.();
        },
      };
    };
  },
});

const CLOZE_DECORATION_KEY = new PluginKey("openstudyClozeHighlight");
const SOUND_DECORATION_KEY = new PluginKey("openstudySoundCueHighlight");

function collectTextBlockSegments(
  node: ProseMirrorNode,
  blockStartPos: number,
): {
  readonly text: string;
  readonly mapOffsetToPos: (offset: number, bias: "start" | "end") => number;
} {
  const chunks: Array<{
    readonly textStart: number;
    readonly docPos: number;
    readonly length: number;
  }> = [];
  let text = "";

  node.descendants((child, relPos) => {
    if (child.isText && child.text) {
      chunks.push({
        textStart: text.length,
        docPos: blockStartPos + 1 + relPos,
        length: child.text.length,
      });
      text += child.text;
    }
    return true;
  });

  const mapOffsetToPos = (offset: number, bias: "start" | "end"): number => {
    for (const chunk of chunks) {
      if (bias === "start") {
        if (offset >= chunk.textStart && offset < chunk.textStart + chunk.length) {
          return chunk.docPos + (offset - chunk.textStart);
        }
      } else if (offset > chunk.textStart && offset <= chunk.textStart + chunk.length) {
        return chunk.docPos + (offset - chunk.textStart);
      }
    }
    const last = chunks[chunks.length - 1];
    return last ? last.docPos + last.length : blockStartPos + 1;
  };

  return { text, mapOffsetToPos };
}

function buildClozeDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (!node.isTextblock) {
      return true;
    }
    const { text, mapOffsetToPos } = collectTextBlockSegments(node, pos);
    const ranges = findClozeRangesInText(text);
    for (const range of ranges) {
      const from = mapOffsetToPos(range.start, "start");
      const to = mapOffsetToPos(range.end, "end");
      if (to > from) {
        decorations.push(
          Decoration.inline(from, to, {
            class: "openstudy-cloze-chip",
            "data-cloze-chip": range.label,
            "data-cloze-depth": String(range.depth),
          }),
        );
      }
    }
    return false;
  });

  return DecorationSet.create(doc, decorations);
}

/**
 * Renders visual cloze chip decorations on `{{cN::...}}` spans inside `cloze_text` fields
 * while preserving lossless canonical cloze syntax in ProseMirror & HTML output.
 */
export const ClozeHighlightExtension = Extension.create({
  name: "openstudyClozeHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: CLOZE_DECORATION_KEY,
        state: {
          init: (_, state) => buildClozeDecorations(state.doc),
          apply: (tr, oldSet) => (tr.docChanged ? buildClozeDecorations(tr.doc) : oldSet),
        },
        props: {
          decorations(state) {
            return CLOZE_DECORATION_KEY.getState(state) as DecorationSet;
          },
        },
      }),
    ];
  },
});

function buildSoundCueDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (!node.isTextblock) {
      return true;
    }
    const { text, mapOffsetToPos } = collectTextBlockSegments(node, pos);
    const ranges = findSoundCueRangesInText(text);
    for (const range of ranges) {
      const from = mapOffsetToPos(range.start, "start");
      const to = mapOffsetToPos(range.end, "end");
      if (to > from) {
        decorations.push(
          Decoration.inline(from, to, {
            class: "openstudy-sound-chip",
            "data-sound-chip": range.mediaAssetId,
          }),
        );
      }
    }
    return false;
  });

  return DecorationSet.create(doc, decorations);
}

/**
 * Highlights canonical `[sound:openstudy-media://<id>]` references as visual media chips
 * inside the WYSIWYG editor without altering the canonical syntax.
 */
export const SoundCueHighlightExtension = Extension.create({
  name: "openstudySoundCueHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: SOUND_DECORATION_KEY,
        state: {
          init: (_, state) => buildSoundCueDecorations(state.doc),
          apply: (tr, oldSet) => (tr.docChanged ? buildSoundCueDecorations(tr.doc) : oldSet),
        },
        props: {
          decorations(state) {
            return SOUND_DECORATION_KEY.getState(state) as DecorationSet;
          },
        },
      }),
    ];
  },
});
