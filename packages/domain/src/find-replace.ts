import type { NoteFieldDefinition } from "./models";

export interface CompiledFindReplacePattern {
  readonly regex: RegExp;
  readonly useRegex: boolean;
  readonly caseSensitive: boolean;
  readonly find: string;
}

export type CompileFindReplacePatternResult =
  | { readonly ok: true; readonly pattern: CompiledFindReplacePattern }
  | { readonly ok: false; readonly error: string };

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Compiles a plain-text or regular-expression Find & Replace pattern with clear syntax errors
 * for malformed regular expressions.
 */
export function compileFindReplacePattern(input: {
  readonly find: string;
  readonly useRegex: boolean;
  readonly caseSensitive: boolean;
}): CompileFindReplacePatternResult {
  if (typeof input.find !== "string" || input.find.length === 0) {
    return { ok: false, error: "Find pattern cannot be empty." };
  }

  const flags = input.caseSensitive ? "g" : "gi";
  if (!input.useRegex) {
    return {
      ok: true,
      pattern: {
        regex: new RegExp(escapeRegExpLiteral(input.find), flags),
        useRegex: false,
        caseSensitive: input.caseSensitive,
        find: input.find,
      },
    };
  }

  try {
    const regex = new RegExp(input.find, flags);
    return {
      ok: true,
      pattern: {
        regex,
        useRegex: true,
        caseSensitive: input.caseSensitive,
        find: input.find,
      },
    };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? `Invalid regular expression: ${error.message}`
          : "Invalid regular expression.",
    };
  }
}

export interface FindReplaceFieldChange {
  readonly fieldName: string;
  readonly before: string;
  readonly after: string;
  readonly matchCount: number;
}

export interface ApplyFindReplaceResult {
  readonly nextFields: Record<string, string>;
  readonly changed: boolean;
  readonly totalMatches: number;
  readonly fieldChanges: readonly FindReplaceFieldChange[];
}

function countAndReplace(
  source: string,
  compiled: CompiledFindReplacePattern,
  replace: string,
): { readonly after: string; readonly matchCount: number } {
  const matcher = new RegExp(compiled.regex.source, compiled.regex.flags);
  let matchCount = 0;

  // Count matches safely (including zero-length regex matches)
  for (;;) {
    const match = matcher.exec(source);
    if (!match) {
      break;
    }
    matchCount += 1;
    if (match[0].length === 0) {
      matcher.lastIndex += 1;
    }
  }

  if (matchCount === 0) {
    return { after: source, matchCount: 0 };
  }

  const replacer = new RegExp(compiled.regex.source, compiled.regex.flags);
  const after = compiled.useRegex
    ? source.replace(replacer, replace)
    : source.replace(replacer, () => replace);

  return { after, matchCount };
}

/**
 * Applies a compiled Find & Replace pattern to a Note's text/rich-text fields, skipping
 * `image_occlusion` JSON fields so occlusion payloads are never corrupted.
 */
export function applyFindReplaceToNoteFields(input: {
  readonly fields: Readonly<Record<string, string>>;
  readonly fieldDefinitions: readonly NoteFieldDefinition[];
  readonly compiled: CompiledFindReplacePattern;
  readonly replace: string;
  readonly fieldName: string | null;
}): ApplyFindReplaceResult {
  const { fields, fieldDefinitions, compiled, replace, fieldName } = input;
  const nextFields: Record<string, string> = { ...fields };
  const fieldChanges: FindReplaceFieldChange[] = [];
  let totalMatches = 0;
  let changed = false;

  const eligibleDefinitions = fieldDefinitions.filter((def) => {
    if (def.kind === "image_occlusion") {
      return false;
    }
    if (fieldName !== null && fieldName.length > 0) {
      return def.name === fieldName;
    }
    return true;
  });

  for (const def of eligibleDefinitions) {
    const before = fields[def.name] ?? "";
    if (before.length === 0) {
      continue;
    }
    const replaced = countAndReplace(before, compiled, replace);
    if (replaced.matchCount > 0) {
      totalMatches += replaced.matchCount;
      if (replaced.after !== before) {
        nextFields[def.name] = replaced.after;
        changed = true;
      }
      fieldChanges.push({
        fieldName: def.name,
        before,
        after: replaced.after,
        matchCount: replaced.matchCount,
      });
    }
  }

  return {
    nextFields,
    changed,
    totalMatches,
    fieldChanges,
  };
}
