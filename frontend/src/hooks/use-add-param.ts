import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

/**
 * `?add=1` opens a screen's "add" sheet on phones (the top bar's + button
 * and the quick-add sheet set it). Returns whether it is open and a closer
 * that drops the param without adding a history entry.
 */
export function useAddParam(): [boolean, () => void] {
  const [searchParams, setSearchParams] = useSearchParams();
  const open = searchParams.get("add") === "1";
  const close = useCallback(() => {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("add");
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);
  return [open, close];
}
