import { type ReactElement, type ReactNode, type RefObject, useRef } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { cn } from "../lib/utils";

export type ModalRole = "dialog" | "alertdialog";
export type ModalPlacement = "center" | "top" | "drawer-right" | "drawer-left";

type ModalAccessibleName =
  | { readonly ariaLabel: string; readonly ariaLabelledBy?: never }
  | { readonly ariaLabelledBy: string; readonly ariaLabel?: never };

type ModalDataAttributes = {
  readonly [key: `data-${string}`]: string | number | boolean | undefined;
};

export type ModalProps = ModalAccessibleName &
  ModalDataAttributes & {
    readonly open: boolean;
    readonly onClose?: () => void;
    /** ARIA role on the dialog panel. `"alertdialog"` defaults to `z-[60]` so it stacks above `z-50` dialogs. Default: `"dialog"`. */
    readonly role?: ModalRole;
    /** Gates both Escape and backdrop clicks via an internal ref without tearing down the trap. Default: `true`. */
    readonly dismissible?: boolean;
    /** Renders a click-to-dismiss backdrop button when `true` and `onClose` is set; non-interactive backdrop `<div>` otherwise. Default: `true`. */
    readonly closeOnBackdrop?: boolean;
    /** Restores focus on close to `returnFocusRef` or the previously focused element. Default: `true`. */
    readonly restoreFocus?: boolean;
    readonly initialFocusRef?: RefObject<HTMLElement | null>;
    readonly returnFocusRef?: RefObject<HTMLElement | null>;
    /** Overlay positioning preset. Default: `"center"`. */
    readonly placement?: ModalPlacement;
    /** Accessible label for the backdrop button. Default: `"Close dialog backdrop"`. */
    readonly backdropLabel?: string;
    /** Optional Tailwind classes merged onto the `fixed inset-0` overlay wrapper. */
    readonly overlayClassName?: string;
    /** Optional Tailwind classes merged onto the `fixed inset-0 bg-black/50` backdrop layer (e.g. `"backdrop-blur-xs"`). */
    readonly backdropClassName?: string;
    /** Tailwind classes for the dialog panel (`relative z-10 ...`). */
    readonly className?: string;
    readonly children: ReactNode;
  };

const PLACEMENT_CLASSES: Record<ModalPlacement, string> = {
  center: "fixed inset-0 z-50 flex items-center justify-center p-4",
  top: "fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-3 sm:p-6",
  "drawer-right": "fixed inset-0 z-50 flex justify-end",
  "drawer-left": "fixed inset-0 z-50 flex justify-start",
};

function pickDataAttributes(rest: ModalDataAttributes): ModalDataAttributes {
  const dataAttrs: Record<`data-${string}`, string | number | boolean | undefined> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (key.startsWith("data-")) {
      dataAttrs[key as `data-${string}`] = value;
    }
  }
  return dataAttrs;
}

/**
 * WCAG 2.1 AA modal overlay shell with pre-paint focus trapping, nested & empty-stack focus
 * restoration, topmost Escape absorption, ref-stabilized busy guards, and consistent backdrop semantics.
 */
export function Modal({
  open,
  onClose,
  role = "dialog",
  dismissible = true,
  closeOnBackdrop = true,
  restoreFocus = true,
  initialFocusRef,
  returnFocusRef,
  placement = "center",
  backdropLabel = "Close dialog backdrop",
  overlayClassName,
  backdropClassName,
  className,
  ariaLabel,
  ariaLabelledBy,
  children,
  ...rest
}: ModalProps): ReactElement | null {
  const panelRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap({
    open,
    containerRef: panelRef,
    initialFocusRef,
    returnFocusRef,
    onClose,
    dismissible,
    restoreFocus,
  });

  if (!open) {
    return null;
  }

  const dataAttributes = pickDataAttributes(rest);
  const showInteractiveBackdrop = closeOnBackdrop && Boolean(onClose);

  return (
    <div
      className={cn(
        PLACEMENT_CLASSES[placement],
        role === "alertdialog" && "z-[60]",
        overlayClassName,
      )}
    >
      {showInteractiveBackdrop && onClose ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={backdropLabel}
          disabled={!dismissible}
          onClick={() => {
            if (dismissible) {
              onClose();
            }
          }}
          className={cn("fixed inset-0 bg-black/50", backdropClassName)}
        />
      ) : (
        <div aria-hidden="true" className={cn("fixed inset-0 bg-black/50", backdropClassName)} />
      )}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: ModalRole is statically "dialog" | "alertdialog", both of which support aria-modal */}
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        tabIndex={-1}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        {...dataAttributes}
        className={cn("relative z-10 focus:outline-none", className)}
      >
        {children}
      </div>
    </div>
  );
}
