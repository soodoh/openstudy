import { type ReactNode, useEffect } from "react";

export interface EditNoteDrawerProps {
  readonly open: boolean;
  readonly ariaLabel?: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/**
 * Responsive Edit-in-Review container: renders a full-screen sheet on mobile (`< md`)
 * and a right-aligned slide-over drawer on desktop (`>= md`) without unmounting Active Review.
 */
export function EditNoteDrawer({
  open,
  ariaLabel = "Edit Note",
  onClose,
  children,
}: EditNoteDrawerProps) {
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // Leave inner alertdialog (e.g. Orphaned Card confirmation) to handle its own dismissal first
        if (document.querySelector('[role="alertdialog"]')) {
          return;
        }
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div data-testid="edit-note-drawer-backdrop" className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close Edit Note backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-black/50"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        data-testid="edit-note-drawer"
        className="relative z-10 flex h-full w-full flex-col overflow-y-auto bg-card p-4 text-card-foreground shadow-2xl sm:p-6 md:max-w-4xl md:rounded-l-2xl md:border-l md:border-border"
      >
        {children}
      </div>
    </div>
  );
}
