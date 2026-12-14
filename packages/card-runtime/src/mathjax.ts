import { findHtmlTagEnd } from "./html-utils";

export const MATHJAX_SKIP_HTML_TAGS = [
  "script",
  "noscript",
  "style",
  "textarea",
  "pre",
  "code",
  "annotation",
  "annotation-xml",
] as const;

const MATHJAX_SKIP_TAGS = new Set<string>(MATHJAX_SKIP_HTML_TAGS);

const LATEX_BEGIN_ENV_PATTERN = /^\\begin\{([A-Za-z*]+)\}/;

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isEscapedBackslash(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findUnescapedSequence(text: string, sequence: string, fromIndex: number): number {
  let pos = text.indexOf(sequence, fromIndex);
  while (pos !== -1) {
    if (!isEscapedBackslash(text, pos)) {
      return pos;
    }
    pos = text.indexOf(sequence, pos + 1);
  }
  return -1;
}

function textContainsMathJax(text: string): boolean {
  const len = text.length;
  let i = 0;

  while (i < len) {
    const slash = text.indexOf("\\", i);
    if (slash === -1 || slash + 1 >= len) {
      return false;
    }

    if (isEscapedBackslash(text, slash)) {
      i = slash + 1;
      continue;
    }

    const next = text[slash + 1];
    if (next === "(") {
      const close = findUnescapedSequence(text, "\\)", slash + 2);
      if (close !== -1) {
        if (text.slice(slash + 2, close).trim().length > 0) {
          return true;
        }
        i = close + 2;
        continue;
      }
      i = slash + 2;
      continue;
    }

    if (next === "[") {
      const close = findUnescapedSequence(text, "\\]", slash + 2);
      if (close !== -1) {
        if (text.slice(slash + 2, close).trim().length > 0) {
          return true;
        }
        i = close + 2;
        continue;
      }
      i = slash + 2;
      continue;
    }

    if (next === "b" && text.startsWith("\\begin{", slash)) {
      const match = LATEX_BEGIN_ENV_PATTERN.exec(text.slice(slash));
      const envName = match?.[1];
      if (envName) {
        const endToken = `\\end{${envName}}`;
        const close = findUnescapedSequence(text, endToken, slash + match[0].length);
        if (close !== -1) {
          return true;
        }
      }
    }

    i = slash + 2;
  }

  return false;
}

/**
 * Detects whether an HTML card face contains Anki-standard MathJax expressions:
 * inline `\(...\)`, display `\[...\]`, or standalone LaTeX environments `\begin{...}...\end{...}`.
 *
 * Strictly ignores `$` / `$$` (disabled to prevent currency misfires), HTML comments,
 * tag attributes, and MathJax-skipped tags (`<script>`, `<style>`, `<code>`, `<pre>`, etc.).
 */
export function containsMathJax(html: string): boolean {
  if (!html?.includes("\\")) {
    return false;
  }

  const len = html.length;
  let i = 0;
  let visibleText = "";
  let skipTagName: string | null = null;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      if (!skipTagName) {
        visibleText += html.slice(i);
      }
      break;
    }

    if (!skipTagName && lt > i) {
      visibleText += html.slice(i, lt);
    }

    // HTML comment
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    const nextCode = html.charCodeAt(lt + 1);
    const isClosingTag =
      html[lt + 1] === "/" && lt + 2 < len && isAsciiAlpha(html.charCodeAt(lt + 2));
    const isOpeningTag = lt + 1 < len && isAsciiAlpha(nextCode);
    const isDeclaration = html[lt + 1] === "!" || html[lt + 1] === "?";

    if (!isOpeningTag && !isClosingTag && !isDeclaration) {
      if (!skipTagName) {
        visibleText += "<";
      }
      i = lt + 1;
      continue;
    }

    if (isDeclaration) {
      const gt = html.indexOf(">", lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    const gt = findHtmlTagEnd(html, lt + 1);
    if (gt === -1) {
      if (!skipTagName) {
        visibleText += html.slice(lt);
      }
      break;
    }

    const inside = html.slice(lt + 1, gt);
    i = gt + 1;

    if (isClosingTag) {
      const closeMatch = /^\/([a-zA-Z][a-zA-Z0-9-]*)/.exec(inside);
      const closeTag = closeMatch?.[1]?.toLowerCase() ?? "";
      if (skipTagName && closeTag === skipTagName) {
        skipTagName = null;
      }
      continue;
    }

    const openMatch = /^([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*)$/.exec(inside);
    const openTag = openMatch?.[1]?.toLowerCase() ?? "";
    const selfClosing = (openMatch?.[2] ?? "").trimEnd().endsWith("/");

    if (!skipTagName && MATHJAX_SKIP_TAGS.has(openTag)) {
      // Flush visible text before entering a skipped tag so adjacent text around skipped tags
      // cannot accidentally merge a `\(` before `<code>` with a `\)` after `</code>`.
      if (textContainsMathJax(visibleText)) {
        return true;
      }
      visibleText = "";
      if (!selfClosing) {
        skipTagName = openTag;
      }
    }
  }

  return textContainsMathJax(visibleText);
}
