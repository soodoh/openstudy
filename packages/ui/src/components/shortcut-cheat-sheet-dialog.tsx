import { Fragment, useMemo, useRef } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import {
  formatShortcutBinding,
  getShortcutDefinitionsByScope,
  SHORTCUT_SCOPES,
  type ShortcutBinding,
} from "../lib/shortcuts";
import { KeyboardIcon, XIcon } from "./icons";
import { useMacPlatform, useShortcutBindings } from "./shortcut-provider";

export interface ShortcutCheatSheetDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Optional platform override for deterministic tests / stories. */
  readonly isMac?: boolean;
}

export function ShortcutKeycaps({
  bindings,
  isMac,
}: {
  readonly bindings: readonly ShortcutBinding[];
  readonly isMac: boolean;
}) {
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
      {bindings.map((binding, bindingIndex) => {
        const steps = formatShortcutBinding(binding, isMac);
        const bindingKey = steps.map((step) => step.join("+")).join(">");
        return (
          <Fragment key={bindingKey}>
            {bindingIndex > 0 ? (
              <span className="text-[11px] text-muted-foreground" aria-hidden="true">
                /
              </span>
            ) : null}
            <span className="inline-flex items-center gap-1">
              {steps.map((tokens, stepIndex) => {
                const stepKey = `${bindingKey}-${stepIndex}`;
                return (
                  <Fragment key={stepKey}>
                    {stepIndex > 0 ? (
                      <span className="text-[10px] font-medium text-muted-foreground">then</span>
                    ) : null}
                    <span className="inline-flex items-center gap-0.5">
                      {tokens.map((token) => (
                        <kbd
                          key={`${stepKey}-${token}`}
                          className="inline-flex min-h-6 min-w-6 items-center justify-center rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground shadow-[0_1px_0_var(--border)]"
                        >
                          {token}
                        </kbd>
                      ))}
                    </span>
                  </Fragment>
                );
              })}
            </span>
          </Fragment>
        );
      })}
    </span>
  );
}

/**
 * Auto-generated `?` Keyboard Shortcut Cheat Sheet modal grouped by scope
 * with platform-aware modifier labels (`⌘` vs `Ctrl`).
 */
export function ShortcutCheatSheetDialog({
  open,
  onClose,
  isMac: explicitIsMac,
}: ShortcutCheatSheetDialogProps) {
  const detectedIsMac = useMacPlatform();
  const isMac = explicitIsMac ?? detectedIsMac;

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    onClose,
  });

  // Allow pressing `?` again to toggle the cheat sheet closed
  useShortcutBindings(
    useMemo(
      () => [
        {
          id: "global.cheat_sheet" as const,
          handler: () => {
            onClose();
            return true;
          },
          options: { priority: 100, allowInDialog: true },
        },
      ],
      [onClose],
    ),
    open,
  );

  const grouped = useMemo(() => getShortcutDefinitionsByScope(), []);

  if (!open) {
    return null;
  }

  return (
    <div
      data-testid="shortcut-cheat-sheet-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close Keyboard Shortcuts backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-black/50"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-cheat-sheet-title"
        data-testid="shortcut-cheat-sheet-dialog"
        data-platform={isMac ? "mac" : "non-mac"}
        className="relative z-10 flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <KeyboardIcon className="h-5 w-5 text-muted-foreground" />
            <div>
              <h2 id="shortcut-cheat-sheet-title" className="text-lg font-semibold tracking-tight">
                Keyboard Shortcuts
              </h2>
              <p className="text-xs text-muted-foreground">
                Single-key shortcuts pause automatically while typing in text fields.
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            aria-label="Close Keyboard Shortcuts"
            onClick={onClose}
            className="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="grid flex-1 grid-cols-1 gap-6 overflow-y-auto px-5 py-5 md:grid-cols-2">
          {SHORTCUT_SCOPES.map((scopeMeta) => {
            const defs = grouped[scopeMeta.scope];
            return (
              <section
                key={scopeMeta.scope}
                aria-labelledby={`shortcut-scope-${scopeMeta.scope}`}
                data-testid={`shortcut-scope-${scopeMeta.scope}`}
                className="space-y-2.5"
              >
                <div className="border-b border-border pb-1.5">
                  <h3
                    id={`shortcut-scope-${scopeMeta.scope}`}
                    className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    {scopeMeta.label}
                  </h3>
                </div>
                <ul className="divide-y divide-border/60">
                  {defs.map((def) => (
                    <li
                      key={def.id}
                      data-testid={`shortcut-row-${def.id}`}
                      className="flex items-center justify-between gap-3 py-2 text-sm"
                    >
                      <span className="min-w-0 flex-1 text-foreground">{def.label}</span>
                      <ShortcutKeycaps bindings={def.bindings} isMac={isMac} />
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
