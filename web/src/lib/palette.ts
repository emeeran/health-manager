// The app's colour palette, layered on the shell's light/dark theme: "grey"
// adds the `grey` class to <html>, which app.css uses to swap the warm
// surfaces for neutral mid-greys. Kept per device, like the theme.
import { useSyncExternalStore } from "react";

export type Palette = "default" | "grey";

const KEY = "health.palette";
const listeners = new Set<() => void>();

export function getPalette(): Palette {
  try {
    return localStorage.getItem(KEY) === "grey" ? "grey" : "default";
  } catch {
    return "default";
  }
}

/** Applies the stored palette; call before the first render. */
export function initPalette(): void {
  document.documentElement.classList.toggle("grey", getPalette() === "grey");
}

export function setPalette(palette: Palette): void {
  try {
    localStorage.setItem(KEY, palette);
  } catch {
    // Still applies for this visit when storage is unavailable.
  }
  document.documentElement.classList.toggle("grey", palette === "grey");
  for (const l of listeners) l();
}

export function usePalette(): Palette {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => document.documentElement.classList.contains("grey") ? "grey" : "default",
  );
}
