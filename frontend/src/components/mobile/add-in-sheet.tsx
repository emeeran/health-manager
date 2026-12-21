import { Plus } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { useIsMobile } from "../../hooks/use-is-mobile";
import { BottomSheet } from "./bottom-sheet";

const DoneContext = createContext<() => void>(() => {});

/**
 * An inline add form on desktop; on phones a single "+ label" row that opens
 * the same form in a bottom sheet, so lists are not buried under forms.
 * Forms call `useAddSheetDone()` after a successful save to close the sheet
 * (a no-op on desktop).
 */
export function AddInSheet({
  label,
  children,
}: {
  label: string;
  /** The form, or a render function given `done` to close the sheet. */
  children: ReactNode | ((done: () => void) => ReactNode);
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const render = (done: () => void) =>
    typeof children === "function" ? children(done) : children;
  if (!isMobile) return <>{render(() => {})}</>;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="flex min-h-11 w-full items-center gap-2 rounded-2xl border border-dashed border-primary/40 bg-card px-3 text-sm font-medium text-primary active:bg-primary/5"
      >
        <Plus className="size-4" aria-hidden />
        {label}
      </button>
      {open && (
        <BottomSheet
          title={label}
          onClose={() => setOpen(false)}
          closeOnBackdrop={false}
        >
          {/* The sheet is the card: drop the form's own chrome and its
              duplicate "Add …" heading. */}
          <div className="[&>form>h3:first-child]:hidden [&>form]:rounded-none [&>form]:border-0 [&>form]:bg-transparent [&>form]:p-0 [&>form]:shadow-none">
            <DoneContext.Provider value={() => setOpen(false)}>
              {render(() => setOpen(false))}
            </DoneContext.Provider>
          </div>
        </BottomSheet>
      )}
    </>
  );
}

/** Close the enclosing AddInSheet after a successful save. */
export function useAddSheetDone(): () => void {
  return useContext(DoneContext);
}
