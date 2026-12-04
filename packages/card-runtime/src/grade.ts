import type { AttemptDiffSegment, AttemptGradingResult } from "@openstudy/domain";
import { escapeHtmlText } from "./html-utils";
import type { TypeInGradingSpec } from "./types";

const UNIT_PATTERN = /\P{Mn}\p{Mn}*|\p{Mn}+/gu;
const MAX_LCS_CELLS = 250_000;

export function normalizeTypeInText(raw: string): string {
  return raw.normalize("NFC").replace(/\r?\n/g, " ").trim();
}

function splitUnits(text: string): string[] {
  if (!text) {
    return [];
  }
  return text.match(UNIT_PATTERN) ?? Array.from(text);
}

function comparisonKey(unit: string, ignoreCase: boolean, ignoreCombining: boolean): string {
  let key = unit.normalize("NFC");
  if (ignoreCombining) {
    key = key
      .normalize("NFD")
      .replace(/\p{Mn}/gu, "")
      .normalize("NFC");
  }
  if (ignoreCase) {
    key = key.toLowerCase();
  }
  return key;
}

interface AlignedUnit {
  kind: "good" | "bad" | "missed";
  submittedText: string;
  expectedText: string;
}

function alignUnitsLcs(
  subUnits: readonly string[],
  expUnits: readonly string[],
  subKeys: readonly string[],
  expKeys: readonly string[],
): AlignedUnit[] {
  const m = subUnits.length;
  const n = expUnits.length;

  if (m === 0 && n === 0) {
    return [];
  }
  if (m === 0) {
    return expUnits.map((text) => ({ kind: "missed", submittedText: "", expectedText: text }));
  }
  if (n === 0) {
    return subUnits.map((text) => ({ kind: "bad", submittedText: text, expectedText: "" }));
  }

  // Fallback for very large inputs to avoid quadratic memory blowup
  if (m * n > MAX_LCS_CELLS) {
    let prefix = 0;
    while (prefix < m && prefix < n && subKeys[prefix] === expKeys[prefix]) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < m - prefix &&
      suffix < n - prefix &&
      subKeys[m - 1 - suffix] === expKeys[n - 1 - suffix]
    ) {
      suffix += 1;
    }
    const aligned: AlignedUnit[] = [];
    for (let i = 0; i < prefix; i += 1) {
      aligned.push({
        kind: "good",
        submittedText: subUnits[i] ?? "",
        expectedText: expUnits[i] ?? "",
      });
    }
    for (let i = prefix; i < m - suffix; i += 1) {
      aligned.push({ kind: "bad", submittedText: subUnits[i] ?? "", expectedText: "" });
    }
    for (let j = prefix; j < n - suffix; j += 1) {
      aligned.push({ kind: "missed", submittedText: "", expectedText: expUnits[j] ?? "" });
    }
    for (let k = 0; k < suffix; k += 1) {
      aligned.push({
        kind: "good",
        submittedText: subUnits[m - suffix + k] ?? "",
        expectedText: expUnits[n - suffix + k] ?? "",
      });
    }
    return aligned;
  }

  // Bottom-up LCS length table stored as flat Int32Array
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (subKeys[i] === expKeys[j]) {
        dp[i * cols + j] = (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1;
      } else {
        const down = dp[(i + 1) * cols + j] ?? 0;
        const right = dp[i * cols + (j + 1)] ?? 0;
        dp[i * cols + j] = Math.max(down, right);
      }
    }
  }

  const aligned: AlignedUnit[] = [];
  let i = 0;
  let j = 0;

  while (i < m && j < n) {
    if (subKeys[i] === expKeys[j]) {
      aligned.push({
        kind: "good",
        submittedText: subUnits[i] ?? "",
        expectedText: expUnits[j] ?? "",
      });
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + (j + 1)] ?? 0)) {
      aligned.push({ kind: "bad", submittedText: subUnits[i] ?? "", expectedText: "" });
      i += 1;
    } else {
      aligned.push({ kind: "missed", submittedText: "", expectedText: expUnits[j] ?? "" });
      j += 1;
    }
  }

  while (i < m) {
    aligned.push({ kind: "bad", submittedText: subUnits[i] ?? "", expectedText: "" });
    i += 1;
  }
  while (j < n) {
    aligned.push({ kind: "missed", submittedText: "", expectedText: expUnits[j] ?? "" });
    j += 1;
  }

  return aligned;
}

function mergeSegments(aligned: readonly AlignedUnit[]): AttemptDiffSegment[] {
  const segments: Array<{ kind: "good" | "bad" | "missed"; text: string }> = [];

  for (const unit of aligned) {
    const text = unit.kind === "bad" ? unit.submittedText : unit.expectedText;
    const prev = segments[segments.length - 1];
    if (prev && prev.kind === unit.kind) {
      prev.text += text;
    } else {
      segments.push({ kind: unit.kind, text });
    }
  }

  return segments;
}

function buildDiffHtml(
  passed: boolean,
  submitted: string,
  expected: string,
  aligned: readonly AlignedUnit[],
): string {
  if (passed) {
    if (submitted === expected) {
      return `<code id="typeans"><span class="typeGood">${escapeHtmlText(submitted)}</span></code>`;
    }
    return `<code id="typeans"><span class="typeGood">${escapeHtmlText(submitted)}</span><br><span id="typearrow">&darr;</span><br><span class="typeGood">${escapeHtmlText(expected)}</span></code>`;
  }

  // Merge consecutive runs separately for top (submitted) and bottom (expected) rows
  const topRuns: Array<{ kind: "good" | "bad" | "missed"; text: string }> = [];
  const bottomRuns: Array<{ kind: "good" | "missed"; text: string }> = [];

  for (const unit of aligned) {
    if (unit.kind === "good") {
      const prevTop = topRuns[topRuns.length - 1];
      if (prevTop && prevTop.kind === "good") {
        prevTop.text += unit.submittedText;
      } else {
        topRuns.push({ kind: "good", text: unit.submittedText });
      }
      const prevBottom = bottomRuns[bottomRuns.length - 1];
      if (prevBottom && prevBottom.kind === "good") {
        prevBottom.text += unit.expectedText;
      } else {
        bottomRuns.push({ kind: "good", text: unit.expectedText });
      }
    } else if (unit.kind === "bad") {
      const prevTop = topRuns[topRuns.length - 1];
      if (prevTop && prevTop.kind === "bad") {
        prevTop.text += unit.submittedText;
      } else {
        topRuns.push({ kind: "bad", text: unit.submittedText });
      }
    } else {
      const prevTop = topRuns[topRuns.length - 1];
      if (prevTop && prevTop.kind === "missed") {
        prevTop.text += "-";
      } else {
        topRuns.push({ kind: "missed", text: "-" });
      }
      const prevBottom = bottomRuns[bottomRuns.length - 1];
      if (prevBottom && prevBottom.kind === "missed") {
        prevBottom.text += unit.expectedText;
      } else {
        bottomRuns.push({ kind: "missed", text: unit.expectedText });
      }
    }
  }

  const classFor = (kind: "good" | "bad" | "missed"): string => {
    if (kind === "good") return "typeGood";
    if (kind === "bad") return "typeBad";
    return "typeMissed";
  };

  const renderRuns = (runs: ReadonlyArray<{ kind: "good" | "bad" | "missed"; text: string }>) =>
    runs
      .map((run) => `<span class="${classFor(run.kind)}">${escapeHtmlText(run.text)}</span>`)
      .join("");

  if (submitted.length === 0) {
    return `<code id="typeans">${renderRuns(bottomRuns)}</code>`;
  }

  return `<code id="typeans">${renderRuns(topRuns)}<br><span id="typearrow">&darr;</span><br>${renderRuns(bottomRuns)}</code>`;
}

export interface ComputedTypeInGrade {
  readonly normalizedSubmitted: string;
  readonly gradingResult: AttemptGradingResult;
  readonly diffHtml: string;
}

export function gradeTypeInAnswer(
  spec: TypeInGradingSpec,
  rawSubmitted: string,
): ComputedTypeInGrade {
  const expected = normalizeTypeInText(spec.expectedAnswer);
  const submitted = normalizeTypeInText(rawSubmitted);

  const subUnits = splitUnits(submitted);
  const expUnits = splitUnits(expected);
  const subKeys = subUnits.map((unit) =>
    comparisonKey(unit, spec.ignoreCase, spec.ignoreCombining),
  );
  const expKeys = expUnits.map((unit) =>
    comparisonKey(unit, spec.ignoreCase, spec.ignoreCombining),
  );

  const aligned = alignUnitsLcs(subUnits, expUnits, subKeys, expKeys);
  const segments = mergeSegments(aligned);
  const passed =
    subKeys.length === expKeys.length && subKeys.every((key, idx) => key === expKeys[idx]);

  const diffHtml = buildDiffHtml(passed, submitted, expected, aligned);

  return {
    normalizedSubmitted: submitted,
    gradingResult: {
      passed,
      expected,
      submitted,
      segments,
      details: {
        ignoreCase: spec.ignoreCase,
        ignoreCombining: spec.ignoreCombining,
      },
    },
    diffHtml,
  };
}
