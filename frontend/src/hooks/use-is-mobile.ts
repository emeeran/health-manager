import { useSyncExternalStore } from "react";

/** Matches Tailwind's `md` breakpoint: below it the phone layout is used. */
const QUERY = "(max-width: 767.98px)";

function subscribe(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const list = window.matchMedia(QUERY);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

function snapshot(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia(QUERY).matches
    : false;
}

/**
 * True on phone-sized screens. Phones get their own layouts (not the desktop
 * ones squeezed down); environments without matchMedia (tests) get desktop.
 */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
