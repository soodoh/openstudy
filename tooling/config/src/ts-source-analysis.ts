import { join, relative } from "node:path";
import { type ParseResult, parse } from "@babel/parser";
import {
  type Expression,
  type File,
  isExpression,
  isIdentifier,
  isJSXAttribute,
  isJSXElement,
  isJSXExpressionContainer,
  isJSXIdentifier,
  isJSXMemberExpression,
  isJSXNamespacedName,
  isParenthesizedExpression,
  isStringLiteral,
  isTemplateElement,
  isTemplateLiteral,
  isTSAsExpression,
  isTSNonNullExpression,
  isTSSatisfiesExpression,
  isTSTypeAssertion,
  type JSXAttribute,
  type JSXEmptyExpression,
  type JSXIdentifier,
  type JSXMemberExpression,
  type JSXNamespacedName,
  type Node,
  VISITOR_KEYS,
} from "@babel/types";
import type { BoundaryViolation } from "./workspace-boundaries";

const MODAL_COMPONENT_PATH = "packages/ui/src/components/modal.tsx";
const FOCUS_TRAP_MODULE_PATH = "packages/ui/src/lib/focus-trap.ts";
const FOCUS_TRAP_HOOK_NAME = "useModalFocusTrap";
const RAW_ARIA_MODAL = /(?<![[-\w])aria-modal(?![-\w])/g;

export function parseTsSource(source: string, filePath: string): ParseResult<File> {
  const isTsx = filePath.endsWith(".tsx");
  return parse(source, {
    sourceType: "module",
    plugins: isTsx ? ["typescript", "jsx"] : ["typescript"],
  });
}

/**
 * Replaces JS/TS/TSX comment spans with spaces while preserving line endings and offsets,
 * leaving string literals such as MIME types (`accept="audio/*"`) and URLs intact.
 */
export function stripComments(source: string, filePath: string): string {
  const ast = parseTsSource(source, filePath);
  const comments = ast.comments;
  if (!comments || comments.length === 0) {
    return source;
  }

  let out = "";
  let cursor = 0;
  for (const comment of comments) {
    const { start, end } = comment;
    if (typeof start !== "number" || typeof end !== "number" || end <= cursor) {
      continue;
    }
    const from = Math.max(start, cursor);
    out += source.slice(cursor, from);
    out += source.slice(from, end).replace(/[^\r\n]/g, " ");
    cursor = end;
  }
  return out + source.slice(cursor);
}

interface AstVisitor {
  enter?: (node: Node, parent: Node | null, key: string | null) => boolean | undefined;
  exit?: (node: Node, parent: Node | null, key: string | null) => void;
}

function walkAst(
  node: Node,
  visitor: AstVisitor,
  parent: Node | null = null,
  key: string | null = null,
): void {
  if (visitor.enter?.(node, parent, key) === false) {
    return;
  }
  const keys = VISITOR_KEYS[node.type];
  if (keys) {
    for (const childKey of keys) {
      const value = (node as unknown as Record<string, unknown>)[childKey];
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child && typeof child === "object" && "type" in child) {
            walkAst(child as Node, visitor, node, childKey);
          }
        }
      } else if (value && typeof value === "object" && "type" in value) {
        walkAst(value as Node, visitor, node, childKey);
      }
    }
  }
  visitor.exit?.(node, parent, key);
}

function unwrapTypeWrappers(
  node: Expression | JSXEmptyExpression,
): Expression | JSXEmptyExpression {
  let current = node;
  while (true) {
    if (
      isParenthesizedExpression(current) ||
      isTSAsExpression(current) ||
      isTSSatisfiesExpression(current) ||
      isTSTypeAssertion(current) ||
      isTSNonNullExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

function readSimpleStringValue(node: Node): string | null {
  if (isStringLiteral(node)) {
    return node.value;
  }
  if (isTemplateLiteral(node) && node.expressions.length === 0 && node.quasis.length === 1) {
    const quasi = node.quasis[0];
    return quasi ? (quasi.value.cooked ?? quasi.value.raw) : null;
  }
  return null;
}

function extractStaticStringLiteral(node: Expression | JSXEmptyExpression): string | null {
  return readSimpleStringValue(unwrapTypeWrappers(node));
}

function extractStaticJsxAttributeString(value: JSXAttribute["value"]): string | null {
  if (isStringLiteral(value)) {
    return value.value;
  }
  if (isJSXExpressionContainer(value)) {
    return extractStaticStringLiteral(value.expression);
  }
  return null;
}

function extractDialogRoleFromAttribute(
  value: JSXAttribute["value"],
): "dialog" | "alertdialog" | null {
  const raw = extractStaticJsxAttributeString(value);
  return raw === "dialog" || raw === "alertdialog" ? raw : null;
}

function formatJsxElementName(
  name: JSXIdentifier | JSXMemberExpression | JSXNamespacedName,
): string {
  if (isJSXIdentifier(name)) {
    return name.name;
  }
  if (isJSXMemberExpression(name)) {
    return `${formatJsxElementName(name.object)}.${name.property.name}`;
  }
  if (isJSXNamespacedName(name)) {
    return `${name.namespace.name}:${name.name.name}`;
  }
  return "";
}

function getLine(node: Node): number {
  return node.loc?.start.line ?? 1;
}

function countNewlines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      count++;
    }
  }
  return count;
}

function isFocusTrapName(node: Node): boolean {
  return (
    isIdentifier(node, { name: FOCUS_TRAP_HOOK_NAME }) ||
    isStringLiteral(node, { value: FOCUS_TRAP_HOOK_NAME })
  );
}

function isStaticFocusTrapKey(node: Node, computed: boolean): boolean {
  if (!computed) {
    return isStringLiteral(node, { value: FOCUS_TRAP_HOOK_NAME });
  }
  return isExpression(node) && extractStaticStringLiteral(node) === FOCUS_TRAP_HOOK_NAME;
}

function isSkippedModalSeamFile(relInPkg: string): boolean {
  return (
    relInPkg.endsWith(".test.ts") ||
    relInPkg.endsWith(".test.tsx") ||
    relInPkg.endsWith(".spec.ts") ||
    relInPkg.endsWith(".spec.tsx") ||
    relInPkg.endsWith(".story.ts") ||
    relInPkg.endsWith(".story.tsx") ||
    relInPkg === "src/routeTree.gen.ts" ||
    relInPkg.endsWith("/routeTree.gen.ts")
  );
}

/**
 * Enforces `Modal` (`packages/ui/src/components/modal.tsx`) as the sole modal overlay seam across
 * `@openstudy/ui` and every workspace under `apps/*`. Rejects raw `aria-modal`, JSX
 * `role="dialog"` / `role="alertdialog"` on non-`<Modal>` tags, and `useModalFocusTrap`
 * calls/references outside `modal.tsx` (plus its own definition in `focus-trap.ts`), while
 * ignoring comments, CSS attribute selectors, JSX prose, and test/spec/story/generated files.
 */
export async function checkModalSeam(
  repoRoot: string,
  pkgDir: string,
  packageName: string,
  violations: BoundaryViolation[],
): Promise<void> {
  const sourceGlob = new Bun.Glob("src/**/*.{ts,tsx}");

  for await (const match of sourceGlob.scan({ cwd: pkgDir })) {
    const normalizedMatch = match.replaceAll("\\", "/");
    if (isSkippedModalSeamFile(normalizedMatch)) {
      continue;
    }
    const fullPath = join(pkgDir, match);
    const repoRel = relative(repoRoot, fullPath).replaceAll("\\", "/");
    if (repoRel === MODAL_COMPONENT_PATH) {
      continue;
    }
    const allowFocusTrapRef = repoRel === FOCUS_TRAP_MODULE_PATH;
    const source = await Bun.file(fullPath).text();
    const ast = parseTsSource(source, fullPath);

    const record = (reason: string) => {
      violations.push({ packageName, file: repoRel, reason });
    };
    const recordRawAriaModal = (line: number) => {
      record(
        `Line ${line}: Uses raw aria-modal outside ${MODAL_COMPONENT_PATH}; render Modal from @openstudy/ui instead (CODING_STANDARDS.md)`,
      );
    };
    const recordFocusTrap = (line: number) => {
      record(
        `Line ${line}: References useModalFocusTrap outside ${MODAL_COMPONENT_PATH} and ${FOCUS_TRAP_MODULE_PATH}; render Modal from @openstudy/ui instead (CODING_STANDARDS.md)`,
      );
    };

    walkAst(ast, {
      enter(node, parent, key) {
        if (node.type === "ImportSpecifier") {
          if (
            !allowFocusTrapRef &&
            (isFocusTrapName(node.imported) || isFocusTrapName(node.local))
          ) {
            recordFocusTrap(getLine(node));
          }
          return false;
        }
        if (node.type === "ExportSpecifier") {
          if (
            !allowFocusTrapRef &&
            (isFocusTrapName(node.local) || isFocusTrapName(node.exported))
          ) {
            recordFocusTrap(getLine(node));
          }
          return false;
        }
        if (node.type === "ExportNamespaceSpecifier") {
          if (!allowFocusTrapRef && isFocusTrapName(node.exported)) {
            recordFocusTrap(getLine(node));
          }
          return false;
        }
        if (!allowFocusTrapRef) {
          if (
            (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") &&
            node.computed &&
            isStaticFocusTrapKey(node.property, true)
          ) {
            recordFocusTrap(getLine(node));
          } else if (
            (node.type === "ObjectProperty" ||
              node.type === "ObjectMethod" ||
              node.type === "ClassProperty" ||
              node.type === "ClassMethod" ||
              node.type === "ClassAccessorProperty" ||
              node.type === "TSPropertySignature" ||
              node.type === "TSMethodSignature") &&
            isStaticFocusTrapKey(node.key, Boolean(node.computed))
          ) {
            recordFocusTrap(getLine(node));
          } else if (node.type === "TSIndexedAccessType") {
            let indexType = node.indexType;
            while (indexType.type === "TSParenthesizedType") {
              indexType = indexType.typeAnnotation;
            }
            if (
              indexType.type === "TSLiteralType" &&
              readSimpleStringValue(indexType.literal) === FOCUS_TRAP_HOOK_NAME
            ) {
              recordFocusTrap(getLine(node));
            }
          } else if (
            node.type === "TSEnumMember" &&
            isStringLiteral(node.id, { value: FOCUS_TRAP_HOOK_NAME })
          ) {
            recordFocusTrap(getLine(node));
          }
        }
        if (parent?.type === "ObjectProperty" && parent.shorthand && key === "key") {
          return false;
        }
        if (!allowFocusTrapRef && isIdentifier(node, { name: FOCUS_TRAP_HOOK_NAME })) {
          recordFocusTrap(getLine(node));
          return false;
        }
        if (isJSXAttribute(node) && parent?.type === "JSXOpeningElement") {
          if (isJSXIdentifier(node.name, { name: "aria-modal" })) {
            recordRawAriaModal(getLine(parent));
          } else if (
            isJSXIdentifier(node.name, { name: "role" }) &&
            !isJSXIdentifier(parent.name, { name: "Modal" })
          ) {
            const dialogRole = extractDialogRoleFromAttribute(node.value);
            if (dialogRole !== null) {
              record(
                `Line ${getLine(parent)}: Renders JSX role="${dialogRole}" on <${formatJsxElementName(parent.name)}> outside ${MODAL_COMPONENT_PATH}; render Modal from @openstudy/ui instead (CODING_STANDARDS.md)`,
              );
            }
          }
          if (isStringLiteral(node.value)) {
            return false;
          }
          return;
        }
        if (isStringLiteral(node)) {
          for (const _ of node.value.matchAll(RAW_ARIA_MODAL)) {
            recordRawAriaModal(getLine(node));
          }
          return false;
        }
        if (isTemplateElement(node)) {
          for (const hit of node.value.raw.matchAll(RAW_ARIA_MODAL)) {
            const line = getLine(node) + countNewlines(node.value.raw.slice(0, hit.index));
            recordRawAriaModal(line);
          }
          return false;
        }
      },
    });
  }
}

interface FormEntry {
  readonly line: number;
  readonly hasPostMethod: boolean;
  hasPasswordInput: boolean;
}

function findLastJsxAttribute(attributes: readonly Node[], name: string): JSXAttribute | null {
  let found: JSXAttribute | null = null;
  for (const attr of attributes) {
    if (isJSXAttribute(attr) && isJSXIdentifier(attr.name, { name })) {
      found = attr;
    }
  }
  return found;
}

function hasPostMethod(attributes: readonly Node[]): boolean {
  const attr = findLastJsxAttribute(attributes, "method");
  return attr?.value
    ? extractStaticJsxAttributeString(attr.value)?.toLowerCase() === "post"
    : false;
}

function expressionContainsPasswordLiteral(root: Node): boolean {
  let matched = false;
  walkAst(root, {
    enter(node) {
      if (matched) {
        return false;
      }
      if (readSimpleStringValue(node)?.toLowerCase() === "password") {
        matched = true;
        return false;
      }
    },
  });
  return matched;
}

function isPasswordInputType(attributes: readonly Node[]): boolean {
  const attr = findLastJsxAttribute(attributes, "type");
  if (!attr?.value) {
    return false;
  }
  if (isStringLiteral(attr.value)) {
    return attr.value.value.toLowerCase() === "password";
  }
  if (isJSXExpressionContainer(attr.value)) {
    return expressionContainsPasswordLiteral(attr.value.expression);
  }
  return false;
}

function scanPasswordFormViolationLines(source: string, filePath: string): number[] {
  const ast = parseTsSource(source, filePath);
  const violationLines: number[] = [];
  const formStack: FormEntry[] = [];

  walkAst(ast, {
    enter(node) {
      if (!isJSXElement(node)) {
        return;
      }
      const openingName = node.openingElement.name;
      if (isJSXIdentifier(openingName, { name: "form" })) {
        formStack.push({
          line: getLine(node.openingElement),
          hasPostMethod: hasPostMethod(node.openingElement.attributes),
          hasPasswordInput: false,
        });
      } else if (
        isJSXIdentifier(openingName, { name: "input" }) &&
        formStack.length > 0 &&
        isPasswordInputType(node.openingElement.attributes)
      ) {
        const innermost = formStack[formStack.length - 1];
        if (innermost) {
          innermost.hasPasswordInput = true;
        }
      }
    },
    exit(node) {
      if (isJSXElement(node) && isJSXIdentifier(node.openingElement.name, { name: "form" })) {
        const entry = formStack.pop();
        if (entry?.hasPasswordInput && !entry.hasPostMethod) {
          violationLines.push(entry.line);
        }
      }
    },
  });

  return violationLines;
}

/**
 * Every HTML `<form>` containing a password `<input>` in `@openstudy/ui` or `openstudy` must
 * declare `method="post"`. HTML forms default to `method="get"`, so submitting an SSR form with
 * named password inputs before hydration leaks plaintext passwords into the GET query string.
 */
export async function checkPasswordFormMethods(
  repoRoot: string,
  pkgDir: string,
  packageName: string,
  violations: BoundaryViolation[],
): Promise<void> {
  const tsxGlob = new Bun.Glob("src/**/*.tsx");

  for await (const match of tsxGlob.scan({ cwd: pkgDir })) {
    if (
      match.endsWith(".story.tsx") ||
      match.endsWith(".test.tsx") ||
      match.endsWith(".spec.tsx")
    ) {
      continue;
    }
    const fullPath = join(pkgDir, match);
    const source = await Bun.file(fullPath).text();
    for (const line of scanPasswordFormViolationLines(source, fullPath)) {
      violations.push({
        packageName,
        file: relative(repoRoot, fullPath),
        reason: `Line ${line}: <form> contains a password <input> without method="post"; omitting method="post" leaks plaintext passwords into GET query strings on pre-hydration submit`,
      });
    }
  }
}
