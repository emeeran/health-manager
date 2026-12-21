import { useEffect, useRef, type ReactNode } from "react";
import { useEscClose } from "../../hooks/use-esc-close";
import { cn } from "../../lib/utils";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Accessible modal shell: role="dialog" + aria-modal, Esc (via the global
 * overlay stack) and backdrop click close, focus moves inside on open, Tab
 * is trapped, background scroll is locked, and focus returns to whatever
 * opened it on close. Content (forms, buttons) is up to the caller.
 */
export function Modal({
  label,
  onClose,
  children,
  className,
  align = "center",
  testId,
  initialFocus,
  closeOnBackdrop = true,
  sheet = false,
}: {
  /** Accessible name of the dialog. */
  label: string;
  onClose: () => void;
  children: ReactNode;
  /** Classes for the dialog panel. */
  className?: string;
  /** "top" for tall content that scrolls (e.g. the record wizard). */
  align?: "center" | "top";
  testId?: string;
  /** Selector inside the dialog to focus first; defaults to the first field. */
  initialFocus?: string;
  /** False for long forms where a stray click would lose work. */
  closeOnBackdrop?: boolean;
  /** Edge-to-edge bottom sheet (phones; see BottomSheet). */
  sheet?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useEscClose(true, onClose);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    if (panel) {
      const target =
        (initialFocus && panel.querySelector<HTMLElement>(initialFocus)) ||
        panel.querySelector<HTMLElement>(
          "input:not([disabled]), select:not([disabled]), textarea:not([disabled])",
        ) ||
        panel.querySelector<HTMLElement>(FOCUSABLE) ||
        panel;
      target.focus();
    }
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      // Return focus to the opener if it's still in the page.
      if (opener?.isConnected) opener.focus();
    };
  }, [initialFocus]);

  function trapTab(event: React.KeyboardEvent) {
    if (event.key !== "Tab" || !panelRef.current) return;
    // offsetParent is null for position:fixed elements, so filter on the
    // hidden/inert attributes rather than layout.
    const items = Array.from(
      panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE),
    ).filter((el) => !el.closest("[hidden], [inert]"));
    if (items.length === 0) {
      event.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div
      className={cn(
        "fixed inset-0 z-50 flex justify-center bg-foreground/40",
        // Phones: centred dialogs become bottom sheets (thumb-reachable,
        // clear of the gesture bar); tall ones stay top-aligned and scroll.
        sheet
          ? "items-end"
          : align === "top"
            ? "items-start overflow-y-auto p-3 sm:p-8"
            : "items-end overflow-y-auto px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-8 sm:items-center sm:p-4",
      )}
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
      data-testid={testId}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={trapTab}
        className={cn("max-w-full outline-none", className)}
      >
        {children}
      </div>
    </div>
  );
}
