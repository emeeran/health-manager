import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { Palette as PaletteIcon } from "lucide-react";
import { Card, CardContent } from "@groot/ui/card";
import { Text } from "@groot/ui/typography";
import { cn } from "@groot/ui/lib/utils";
import { ThemeSettings } from "@groot/shell/components/ThemeSettings";
import type { NavDestination } from "@groot/shell/lib/shell-config";
import { setPalette, usePalette, type Palette } from "../lib/palette";

const OPTIONS: Array<{ value: Palette; label: string }> = [
  { value: "default", label: "Default" },
  { value: "grey", label: "Grey" },
];

/** The shell's theme picker, then the app's colour choice (Default or Grey). */
export function AppearanceSettings() {
  return (
    <div className="space-y-4">
      <ThemeSettings />
      <PaletteSettings />
    </div>
  );
}

function PaletteSettings() {
  const palette = usePalette();
  return (
    <Card>
      <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="font-medium">Colours</p>
          <Text variant="meta" className="mt-0.5 block">
            Grey uses neutral grey surfaces, in light and dark.
          </Text>
        </div>
        <div role="group" aria-label="Colours" className="inline-flex h-9 w-fit shrink-0 items-center rounded-xl bg-muted p-[3px]">
          {OPTIONS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              onClick={() => setPalette(value)}
              aria-pressed={palette === value}
              className={cn(
                "inline-flex h-full items-center gap-1.5 rounded-lg px-2.5 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                palette === value
                  ? "bg-background text-foreground shadow-sm dark:bg-input/30"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span
                aria-hidden
                className={cn("size-3 rounded-full border border-border", value === "grey" ? "bg-[oklch(0.6_0_0)]" : "bg-[oklch(0.75_0.02_70)]")}
              />
              {label}
            </button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The account-menu and ⌘K entry for Grey: the shell's Theme submenu can't be
 * extended from the app, so Grey is its own row. It goes to /theme/grey or
 * /theme/default, which sets the palette and returns to the previous page.
 */
export function useGreyDestination(): NavDestination {
  const grey = usePalette() === "grey";
  return grey
    ? { label: "Turn off Grey theme", icon: PaletteIcon, to: "/theme/default" }
    : { label: "Grey theme", icon: PaletteIcon, to: "/theme/grey" };
}

/**
 * The /theme/grey and /theme/default routes: apply the palette once, then go
 * back to the page the row was chosen on (or Home). The history entry is
 * marked done, so reaching it again with Forward only goes back: it never
 * re-applies a palette that has changed since.
 */
export function PaletteRoute({ palette }: { palette: Palette }) {
  const navigate = useNavigate();
  const ran = useRef(false);
  useEffect(() => {
    // Strict Mode runs the effect twice per mount; navigate back only once.
    if (ran.current) return;
    ran.current = true;
    const state = (window.history.state ?? {}) as { idx?: number; paletteApplied?: boolean };
    if (!state.paletteApplied) {
      setPalette(palette);
      window.history.replaceState({ ...state, paletteApplied: true }, "");
    }
    if ((state.idx ?? 0) > 0) navigate(-1);
    else navigate("/home", { replace: true });
  }, [palette, navigate]);
  return null;
}
