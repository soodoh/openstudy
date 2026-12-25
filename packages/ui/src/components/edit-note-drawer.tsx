import type { ReactNode } from "react";
import { Modal } from "./modal";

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
  return (
    <Modal
      open={open}
      onClose={onClose}
      placement="drawer-right"
      ariaLabel={ariaLabel}
      backdropLabel="Close Edit Note backdrop"
      data-testid="edit-note-drawer"
      className="flex h-full w-full flex-col overflow-y-auto bg-card p-4 text-card-foreground shadow-2xl sm:p-6 md:max-w-4xl md:rounded-l-2xl md:border-l md:border-border"
    >
      {children}
    </Modal>
  );
}
