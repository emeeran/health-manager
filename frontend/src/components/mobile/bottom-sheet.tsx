import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Modal } from "../shared/modal";

/**
 * Phone bottom sheet: slides up from the tab bar edge with a grab handle,
 * a title row and a close button. Built on Modal for focus trap, Esc and
 * scroll lock; content scrolls inside when it is taller than the screen.
 */
export function BottomSheet({
  title,
  onClose,
  children,
  closeOnBackdrop = true,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** False for forms where a stray tap would lose typed input. */
  closeOnBackdrop?: boolean;
}) {
  return (
    <Modal
      label={title}
      onClose={onClose}
      closeOnBackdrop={closeOnBackdrop}
      sheet
      className="w-full"
    >
      <div className="flex max-h-[85dvh] w-full flex-col rounded-t-2xl bg-card pb-[env(safe-area-inset-bottom)] shadow-2xl animate-in-sheet">
        <div className="flex justify-center pt-2" aria-hidden>
          <span className="h-1 w-10 rounded-full bg-border" />
        </div>
        <div className="flex items-center gap-2 px-4 pb-2 pt-1">
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2 flex size-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
          {children}
        </div>
      </div>
    </Modal>
  );
}
