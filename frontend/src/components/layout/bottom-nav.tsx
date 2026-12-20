import {
  Database,
  Home,
  MoreHorizontal,
  Pill,
  Settings,
  Stethoscope,
  Users,
} from "lucide-react";
import { useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useEscClose } from "../../hooks/use-esc-close";
import { useI18n } from "../../lib/i18n";
import { cn } from "../../lib/utils";

type NavKey = keyof ReturnType<typeof useI18n>["t"]["nav"];

const PRIMARY: { to: string; labelKey: NavKey; icon: typeof Home }[] = [
  { to: "/", labelKey: "home", icon: Home },
  { to: "/members", labelKey: "members", icon: Users },
  { to: "/medicines", labelKey: "medicines", icon: Pill },
  { to: "/providers", labelKey: "providers", icon: Stethoscope },
];

const MORE: { to: string; labelKey: NavKey; icon: typeof Home }[] = [
  { to: "/data-hygiene", labelKey: "dataHygiene", icon: Database },
  { to: "/settings", labelKey: "settings", icon: Settings },
];

const tabClass =
  "flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors";

/**
 * Phone navigation (below md): a thumb-reachable tab bar pinned to the
 * bottom, replacing the sidebar rail. The four daily destinations are tabs;
 * the rest sit under "More". Pads for the gesture bar via safe-area insets.
 */
export function BottomNav() {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  useEscClose(moreOpen, () => setMoreOpen(false));
  const moreActive = MORE.some(({ to }) => pathname.startsWith(to));

  return (
    <nav
      aria-label="Tab bar"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    >
      {moreOpen && (
        <>
          <div
            className="fixed inset-0 -z-10"
            onClick={() => setMoreOpen(false)}
            aria-hidden
          />
          <ul
            id="bottom-nav-more"
            className="absolute bottom-full right-2 mb-2 w-52 rounded-xl border border-border bg-card py-1 shadow-lg"
          >
            {MORE.map(({ to, labelKey, icon: Icon }) => (
              <li key={to}>
                <NavLink
                  to={to}
                  onClick={() => setMoreOpen(false)}
                  className={({ isActive }) =>
                    cn(
                      "flex min-h-11 items-center gap-3 px-4 text-sm font-medium",
                      isActive ? "text-primary" : "hover:bg-muted",
                    )
                  }
                >
                  <Icon className="size-4" aria-hidden />
                  {t.nav[labelKey]}
                </NavLink>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="flex">
        {PRIMARY.map(({ to, labelKey, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === "/"}
            onClick={() => setMoreOpen(false)}
            className={({ isActive }) =>
              cn(
                tabClass,
                isActive
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground",
              )
            }
          >
            {({ isActive }) => (
              <>
                <span
                  className={cn(
                    "flex h-7 w-12 items-center justify-center rounded-full transition-colors",
                    isActive && "bg-primary/15",
                  )}
                >
                  <Icon className="size-5" aria-hidden />
                </span>
                {t.nav[labelKey]}
              </>
            )}
          </NavLink>
        ))}
        <button
          type="button"
          onClick={() => setMoreOpen((open) => !open)}
          aria-expanded={moreOpen}
          aria-controls="bottom-nav-more"
          className={cn(
            tabClass,
            moreActive || moreOpen
              ? "text-primary"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span
            className={cn(
              "flex h-7 w-12 items-center justify-center rounded-full transition-colors",
              moreActive && "bg-primary/15",
            )}
          >
            <MoreHorizontal className="size-5" aria-hidden />
          </span>
          More
        </button>
      </div>
    </nav>
  );
}
